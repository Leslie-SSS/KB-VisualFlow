#!/usr/bin/env python3
import argparse
import math
import os
import re
import sys

from PIL import Image, ImageColor, ImageOps

try:
    from pillow_heif import register_heif_opener

    register_heif_opener()
except Exception:
    pass


Image.MAX_IMAGE_PIXELS = None


def parse_args():
    parser = argparse.ArgumentParser(description="Pad images to a target aspect ratio or exact canvas size.")
    parser.add_argument("--input", required=True, help="Source image path.")
    parser.add_argument("--output", required=True, help="Output image path.")
    parser.add_argument("--ratio-width", type=float, required=True)
    parser.add_argument("--ratio-height", type=float, required=True)
    parser.add_argument("--output-width", type=int, default=0)
    parser.add_argument("--output-height", type=int, default=0)
    parser.add_argument("--background", default="#ffffff")
    parser.add_argument("--format", default="jpg")
    parser.add_argument("--quality", type=int, default=95)
    return parser.parse_args()


def normalize_format(value):
    fmt = value.lower().strip().lstrip(".")
    if fmt == "jpeg":
        return "jpg"
    if fmt not in {"jpg", "png", "webp"}:
        return "jpg"
    return fmt


def parse_background(value):
    value = value.strip().lower()
    if value in {"white", ""}:
        return (255, 255, 255, 255)
    if value == "black":
        return (0, 0, 0, 255)
    if re.fullmatch(r"#[0-9a-f]{6}", value):
        r, g, b = ImageColor.getrgb(value)
        return (r, g, b, 255)
    raise ValueError("background must be white, black, or a #rrggbb color")


def load_image(path):
    image = Image.open(path)
    image = ImageOps.exif_transpose(image)
    if image.mode not in ("RGB", "RGBA"):
        image = image.convert("RGBA" if "A" in image.getbands() else "RGB")
    return image


def calculate_canvas_size(width, height, ratio_width, ratio_height, output_width, output_height):
    if ratio_width <= 0 or ratio_height <= 0:
        raise ValueError("ratio width and height must be greater than zero")

    if output_width > 0 or output_height > 0:
        if output_width <= 0 or output_height <= 0:
            raise ValueError("output width and height must both be set for fixed-size output")
        return output_width, output_height

    source_ratio = width / height
    target_ratio = ratio_width / ratio_height

    if math.isclose(source_ratio, target_ratio, rel_tol=1e-6):
        return width, height
    if source_ratio > target_ratio:
        return width, int(math.ceil(width / target_ratio))
    return int(math.ceil(height * target_ratio)), height


def contain_image(image, canvas_width, canvas_height, fixed_size):
    if not fixed_size:
        return image

    scale = min(canvas_width / image.width, canvas_height / image.height)
    scaled_width = max(1, int(round(image.width * scale)))
    scaled_height = max(1, int(round(image.height * scale)))
    if (scaled_width, scaled_height) == image.size:
        return image
    return image.resize((scaled_width, scaled_height), Image.Resampling.LANCZOS)


def save_image(image, output_path, fmt, quality):
    os.makedirs(os.path.dirname(output_path) or ".", exist_ok=True)
    quality = max(1, min(100, quality))

    save_kwargs = {}
    icc_profile = image.info.get("icc_profile")
    if icc_profile:
        save_kwargs["icc_profile"] = icc_profile

    if fmt == "png":
        image.convert("RGB").save(output_path, "PNG", optimize=True, **save_kwargs)
        return

    if fmt == "webp":
        image.convert("RGB").save(output_path, "WEBP", quality=quality, method=6, **save_kwargs)
        return

    image.convert("RGB").save(
        output_path,
        "JPEG",
        quality=quality,
        optimize=True,
        progressive=True,
        subsampling=0,
        **save_kwargs,
    )


def main():
    args = parse_args()
    fmt = normalize_format(args.format)
    background = parse_background(args.background)
    image = load_image(args.input).convert("RGBA")

    canvas_width, canvas_height = calculate_canvas_size(
        image.width,
        image.height,
        args.ratio_width,
        args.ratio_height,
        args.output_width,
        args.output_height,
    )
    fixed_size = args.output_width > 0 and args.output_height > 0
    image = contain_image(image, canvas_width, canvas_height, fixed_size)

    canvas = Image.new("RGBA", (canvas_width, canvas_height), background)
    x = (canvas_width - image.width) // 2
    y = (canvas_height - image.height) // 2
    canvas.alpha_composite(image, (x, y))

    save_image(canvas, args.output, fmt, args.quality)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(str(exc), file=sys.stderr)
        raise SystemExit(1)
