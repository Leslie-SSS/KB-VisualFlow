#!/usr/bin/env python3
"""
Persistent image processing daemon for KB VisualFlow.
Communicates with Go parent process over stdin/stdout using JSON Lines.

Protocol:
  Request  (Go → Python, one JSON per line):  {"id":"...","type":"cutout|aspect|ping|shutdown", ...}
  Response (Python → Go, one JSON per line): {"id":"...","success":true/false,"error":"..."}

Startup: loads both BiRefNet-general and isnet-general-use models at init.
Lifetime: runs until stdin closes or "shutdown" command is received.
"""

import argparse
import gc
import json
import math
import os
import re
import sys
import time
import traceback

import onnxruntime as ort
from PIL import Image, ImageChops, ImageColor, ImageOps
from rembg import new_session, remove

try:
    from pillow_heif import register_heif_opener
    register_heif_opener()
except Exception:
    pass

# ---------------------------------------------------------------------------
# Limits (P0.2)
# ---------------------------------------------------------------------------
# Hard limits to protect 4C16G server from resource exhaustion
MAX_IMAGE_PX = 5000  # longest side in pixels
MAX_IMAGE_BYTES = 80 * 1024 * 1024  # 80 MB — iPhone HEIC can be 30-50MB raw
MAX_BATCH_ITEMS = 20  # items per batch request

# ---------------------------------------------------------------------------
# ONNX Runtime session options (P0.3)
# On 4C machine: intra_op=3 leaves 1 core for Go, I/O, system
# ---------------------------------------------------------------------------
def make_session_options() -> ort.SessionOptions:
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = int(os.environ.get("ORT_INTRA_OP_THREADS", "3"))
    opts.inter_op_num_threads = int(os.environ.get("ORT_INTER_OP_THREADS", "1"))
    opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    # Prevent spin-waiting in worker threads; yields CPU to other processes
    opts.add_session_config_entry("session.intra_op.allow_spinning", "0")
    opts.add_session_config_entry("session.set_denormal_as_zero", "1")
    return opts

# ---------------------------------------------------------------------------
# Model sessions (loaded once at startup)
# ---------------------------------------------------------------------------
SESSIONS: dict[str, "BaseSession"] = {}
READY = False


def load_models(model_dir: str | None = None):
    """Preload all configured model sessions at startup with explicit ONNX Runtime options."""
    global READY

    if "U2NET_HOME" not in os.environ:
        os.environ["U2NET_HOME"] = model_dir or "/app/models"

    sess_opts = make_session_options()

    models = ["birefnet-general", "isnet-general-use"]
    for name in models:
        try:
            SESSIONS[name] = new_session(name, providers=["CPUExecutionProvider"], sess_options=sess_opts)
            print(f"[daemon] Model '{name}' loaded (intra_op={sess_opts.intra_op_num_threads}).", file=sys.stderr, flush=True)
        except Exception as exc:
            print(f"[daemon] WARNING: failed to load model '{name}': {exc}", file=sys.stderr, flush=True)

    READY = True
    print("[daemon] Ready.", file=sys.stderr, flush=True)


# ---------------------------------------------------------------------------
# Image helpers
# ---------------------------------------------------------------------------

def load_image(path: str) -> Image.Image:
    image = Image.open(path)
    image = ImageOps.exif_transpose(image)
    if image.mode not in ("RGB", "RGBA"):
        image = image.convert("RGBA" if "A" in image.getbands() else "RGB")
    return image


def resize_for_mask(image: Image.Image, max_side: int) -> Image.Image:
    if max_side <= 0:
        return image
    width, height = image.size
    longest_side = max(width, height)
    if longest_side <= max_side:
        return image
    scale = max_side / longest_side
    size = (max(1, round(width * scale)), max(1, round(height * scale)))
    return image.resize(size, Image.Resampling.LANCZOS)


def apply_mask_to_original(original: Image.Image, masked: Image.Image) -> Image.Image:
    alpha = masked.convert("RGBA").getchannel("A")
    if alpha.size != original.size:
        alpha = alpha.resize(original.size, Image.Resampling.LANCZOS)
    if "A" in original.getbands():
        alpha = ImageChops.multiply(original.getchannel("A"), alpha)
    result = original.convert("RGBA")
    result.putalpha(alpha)
    return result


# ---------------------------------------------------------------------------
# Request handlers
# ---------------------------------------------------------------------------

def handle_cutout(req: dict) -> dict:
    """Process a background removal request.

    P0.1: On failure of HQ model (birefnet-general), auto-fallback to Fast (isnet-general-use).
    P0.2: Rejects oversized inputs before processing.
    """
    model = req.get("model", "isnet-general-use")
    is_hq = (model == "birefnet-general")
    session = SESSIONS.get(model)
    if session is None:
        session = SESSIONS.get("birefnet-general" if not is_hq else "isnet-general-use")
    if session is None:
        return {"success": False, "error": "No usable model session available"}

    background = req.get("background", "transparent")
    max_mask_side = int(req.get("max_mask_side", os.environ.get("REMBG_MAX_MASK_SIDE", "2560")))
    alpha_matting = bool(req.get("alpha_matting", True))
    fg_threshold = int(req.get("foreground_threshold", 240))
    bg_threshold = int(req.get("background_threshold", 10))
    erode_size = int(req.get("erode_size", 4))

    input_path = req["input"]
    output_path = req["output"]

    # P0.2: Auto-resize oversized images instead of rejecting
    # iPhone high-res mode (5712x5712) exceeds our 5000px safety limit.
    # We resize to max side before processing to protect server memory.
    try:
        with Image.open(input_path) as probe:
            w, h = probe.size
            if max(w, h) > MAX_IMAGE_PX:
                resize_input = True
                print(f"[daemon] Auto-resizing {w}x{h} to fit {MAX_IMAGE_PX}px max side.",
                      file=sys.stderr, flush=True)
            else:
                resize_input = False
            size = os.path.getsize(input_path)
            if size > MAX_IMAGE_BYTES:
                return {"success": False,
                        "error": f"File too large: {size / 1024 / 1024:.1f}MB (max {MAX_IMAGE_BYTES / 1024 / 1024:.0f}MB)"}
    except Exception as exc:
        return {"success": False, "error": f"Cannot probe input image: {exc}"}

    def _process(model_name: str, sess) -> dict:
        """Actual processing — separate fn so we can retry fallback."""
        try:
            image = load_image(input_path)
            # P0.2: Auto-resize original if too large (protects server memory)
            if resize_input:
                image = resize_for_mask(image, MAX_IMAGE_PX)
            mask_input = resize_for_mask(image, max_mask_side)

            result = remove(
                mask_input,
                session=sess,
                alpha_matting=alpha_matting,
                alpha_matting_foreground_threshold=fg_threshold,
                alpha_matting_background_threshold=bg_threshold,
                alpha_matting_erode_size=erode_size,
                post_process_mask=True,
            )
            result = apply_mask_to_original(image, result)

            rgba = result.convert("RGBA")
            if background == "white":
                canvas = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
                rgba = Image.alpha_composite(canvas, rgba).convert("RGB")

            os.makedirs(os.path.dirname(output_path) or ".", exist_ok=True)
            rgba.save(output_path, "PNG")

            # Force GC after each large image to keep RSS stable
            del image, mask_input, result, rgba
            gc.collect()

            return {"success": True}
        except Exception as exc:
            traceback.print_exc(file=sys.stderr)
            return {"success": False, "error": str(exc)}

    result = _process(model, session)

    # P0.1: If HQ failed, fallback to Fast (isnet) automatically
    if is_hq and not result.get("success"):
        print(f"[daemon] HQ cutout failed ({result.get('error','?')}), falling back to Fast (isnet-general-use).",
              file=sys.stderr, flush=True)
        fallback_sess = SESSIONS.get("isnet-general-use")
        if fallback_sess is not None:
            result = _process("isnet-general-use", fallback_sess)
            if result.get("success"):
                result["fallback"] = True
        else:
            print("[daemon] Fallback model not available.", file=sys.stderr, flush=True)

    return result


def handle_aspect(req: dict) -> dict:
    """Process an aspect-ratio padding request."""
    input_path = req["input"]
    output_path = req["output"]
    ratio_width = float(req.get("ratio_width", 1))
    ratio_height = float(req.get("ratio_height", 1))
    bg_color = req.get("background", "#ffffff")
    fmt = req.get("format", "jpg")
    quality = int(req.get("quality", 95))
    output_width = int(req.get("output_width", 0))
    output_height = int(req.get("output_height", 0))

    # Normalise format
    fmt = fmt.lower().strip().lstrip(".")
    if fmt in ("jpeg",):
        fmt = "jpg"
    if fmt not in ("jpg", "png", "webp"):
        fmt = "jpg"

    # Parse background colour
    bg_color = bg_color.strip().lower()
    if bg_color in ("white", ""):
        bg_color_rgb = (255, 255, 255, 255)
    elif bg_color == "black":
        bg_color_rgb = (0, 0, 0, 255)
    elif re.fullmatch(r"#[0-9a-f]{6}", bg_color):
        r, g, b = ImageColor.getrgb(bg_color)
        bg_color_rgb = (r, g, b, 255)
    else:
        return {"success": False, "error": f"Invalid background colour: {bg_color}"}

    try:
        image = load_image(input_path).convert("RGBA")

        # Calculate canvas size
        if output_width > 0 and output_height > 0:
            canvas_w, canvas_h = output_width, output_height
            fixed_size = True
        else:
            if ratio_width <= 0 or ratio_height <= 0:
                return {"success": False, "error": "Ratio dimensions must be positive"}
            source_ratio = image.width / image.height
            target_ratio = ratio_width / ratio_height
            if math.isclose(source_ratio, target_ratio, rel_tol=1e-6):
                canvas_w, canvas_h = image.width, image.height
            elif source_ratio > target_ratio:
                canvas_w = image.width
                canvas_h = int(math.ceil(image.width / target_ratio))
            else:
                canvas_w = int(math.ceil(image.height * target_ratio))
                canvas_h = image.height
            fixed_size = False

        # Scale image down if fixed-size canvas is smaller
        if fixed_size:
            scale = min(canvas_w / image.width, canvas_h / image.height)
            sw = max(1, int(round(image.width * scale)))
            sh = max(1, int(round(image.height * scale)))
            if (sw, sh) != image.size:
                image = image.resize((sw, sh), Image.Resampling.LANCZOS)

        # Composite onto canvas
        canvas = Image.new("RGBA", (canvas_w, canvas_h), bg_color_rgb)
        x = (canvas_w - image.width) // 2
        y = (canvas_h - image.height) // 2
        canvas.alpha_composite(image, (x, y))

        # Save
        os.makedirs(os.path.dirname(output_path) or ".", exist_ok=True)
        quality = max(1, min(100, quality))

        save_kwargs = {}
        icc = canvas.info.get("icc_profile")
        if icc:
            save_kwargs["icc_profile"] = icc

        rgb = canvas.convert("RGB")
        if fmt == "png":
            rgb.save(output_path, "PNG", optimize=True, **save_kwargs)
        elif fmt == "webp":
            rgb.save(output_path, "WEBP", quality=quality, method=6, **save_kwargs)
        else:
            rgb.save(
                output_path, "JPEG",
                quality=quality, optimize=True, progressive=True,
                subsampling=0, **save_kwargs,
            )

        return {"success": True}
    except Exception as exc:
        traceback.print_exc(file=sys.stderr)
        return {"success": False, "error": str(exc)}


# ---------------------------------------------------------------------------
# Main event loop
# ---------------------------------------------------------------------------

HANDLERS = {
    "cutout": handle_cutout,
    "aspect": handle_aspect,
}


def main():
    parser = argparse.ArgumentParser(description="KB VisualFlow persistent processing daemon.")
    parser.add_argument("--models-dir", default=os.environ.get("U2NET_HOME", "/app/models"),
                        help="Directory containing ONNX model files.")
    args = parser.parse_args()

    # Load models before accepting requests
    load_models(args.models_dir)

    # Signal readiness to Go parent
    print(json.dumps({"type": "ready"}), flush=True)

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue

        try:
            req = json.loads(line)
        except json.JSONDecodeError as exc:
            # Malformed input – respond with error
            print(json.dumps({"id": None, "success": False, "error": f"JSON parse error: {exc}"}), flush=True)
            continue

        req_id = req.get("id", "")
        req_type = req.get("type", "")

        if req_type == "ping":
            print(json.dumps({"id": req_id, "success": True, "type": "pong"}), flush=True)
            continue

        if req_type == "shutdown":
            print(json.dumps({"id": req_id, "success": True}), flush=True)
            print("[daemon] Shutting down gracefully.", file=sys.stderr, flush=True)
            break

        handler = HANDLERS.get(req_type)
        if handler is None:
            print(json.dumps({"id": req_id, "success": False, "error": f"Unknown request type: {req_type}"}), flush=True)
            continue

        try:
            result = handler(req)
            result["id"] = req_id
            print(json.dumps(result), flush=True)
        except Exception as exc:
            print(json.dumps({"id": req_id, "success": False, "error": f"Handler panic: {exc}"}), flush=True)
            traceback.print_exc(file=sys.stderr)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
