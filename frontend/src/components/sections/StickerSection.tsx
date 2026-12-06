import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useDropzone } from "react-dropzone";
import { useTranslation } from "react-i18next";
import {
  Download,
  Trash2,
  X,
  Eye,
  EyeOff,
  GripVertical,
  ChevronsUp,
  ChevronUp,
  ChevronDown,
  ChevronsDown,
  Layers,
  Lock,
  Unlock,
  Sticker as StickerIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "react-hot-toast";
import { motion, AnimatePresence, Reorder } from "framer-motion";
import { createCanvasImageSource, IMAGE_DROP_ACCEPT } from "@/lib/imagePreview";
import { useImageWorkspaceBridge } from "@/lib/imageWorkspace";

interface DecodedImage {
  url: string;
  img: HTMLImageElement;
}

interface StickerLayer {
  id: string;
  name: string;
  image: DecodedImage;
  /** Layer center position in canvas logical pixels. */
  x: number;
  y: number;
  /** Scale relative to the image's natural size (1 = 100%). */
  scaleX: number;
  scaleY: number;
  /** Rotation in degrees. */
  rotation: number;
  /** 0..1 */
  opacity: number;
  visible: boolean;
}

interface EditorState {
  /** The canvas base image. Its (capped) natural size defines the canvas. */
  bg: DecodedImage | null;
  /** Z-order: array order = bottom to top. */
  layers: StickerLayer[];
  /** Active layer; kept in the same state so updates stay atomic. */
  selectedId: string | null;
}

interface StickerSectionProps {
  onComplete: (items: { id: string; url: string; originalName: string; newName: string; size: number }[]) => void;
}

const MAX_DIM = 16384;
const MAX_AREA = 150 * 1024 * 1024;
const DEFAULT_CANVAS = 1200;
const MIN_SCALE = 0.01;
const MAX_SCALE = 20;
const HANDLE_HIT_RADIUS = 14;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Scale a canvas size down so it stays within browser canvas limits. */
const capCanvasSize = (width: number, height: number) => {
  let w = Math.max(1, Math.round(width));
  let h = Math.max(1, Math.round(height));
  const dimScale = Math.min(1, MAX_DIM / Math.max(w, h));
  w = Math.round(w * dimScale);
  h = Math.round(h * dimScale);
  const areaScale = Math.min(1, Math.sqrt(MAX_AREA / (w * h)));
  return { w: Math.max(1, Math.round(w * areaScale)), h: Math.max(1, Math.round(h * areaScale)) };
};

const loadImage = (url: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Image decode failed"));
    img.src = url;
  });

const drawCover = (
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
) => {
  const imgRatio = img.naturalWidth / img.naturalHeight;
  const targetRatio = w / h;
  let sw: number;
  let sh: number;
  let sx: number;
  let sy: number;
  if (imgRatio > targetRatio) {
    sh = img.naturalHeight;
    sw = img.naturalHeight * targetRatio;
    sx = (img.naturalWidth - sw) / 2;
    sy = 0;
  } else {
    sw = img.naturalWidth;
    sh = img.naturalWidth / targetRatio;
    sx = 0;
    sy = (img.naturalHeight - sh) / 2;
  }
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
};

export function StickerSection({ onComplete }: StickerSectionProps) {
  const { t } = useTranslation();
  const [editor, setEditor] = useState<EditorState>({ bg: null, layers: [], selectedId: null });
  const [lockAspect, setLockAspect] = useState(true);
  const [format, setFormat] = useState<"png" | "jpg">("png");
  const [isExporting, setIsExporting] = useState(false);

  const urlsRef = useRef<Set<string>>(new Set());
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef(editor);
  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);
  const gestureRef = useRef<{
    pointerId: number;
    layerId: string;
    mode: "move" | "resize";
    startX: number;
    startY: number;
    startScaleX: number;
    startScaleY: number;
    handle: { sx: number; sy: number } | null;
  } | null>(null);

  useEffect(() => {
    const urls = urlsRef.current;
    return () => {
      urls.forEach(url => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, []);

  const createUrl = (blob: Blob | File) => {
    const url = URL.createObjectURL(blob);
    urlsRef.current.add(url);
    return url;
  };

  const canvasSize = useMemo(
    () =>
      editor.bg
        ? capCanvasSize(editor.bg.img.naturalWidth, editor.bg.img.naturalHeight)
        : { w: DEFAULT_CANVAS, h: DEFAULT_CANVAS },
    [editor.bg],
  );

  const selectedLayer = editor.layers.find(layer => layer.id === editor.selectedId) ?? null;

  // ---------------------------------------------------------------- drawing

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const rect = container.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const viewW = Math.max(1, rect.width);
    const viewH = Math.max(1, rect.height);
    canvas.width = Math.round(viewW * dpr);
    canvas.height = Math.round(viewH * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    const ds = viewW / canvasSize.w;

    // Transparent checkerboard backdrop.
    const cell = 10;
    ctx.fillStyle = "#f4f4f5";
    ctx.fillRect(0, 0, viewW, viewH);
    ctx.fillStyle = "#ffffff";
    for (let y = 0; y < viewH; y += cell) {
      for (let x = (y / cell) % 2 === 0 ? 0 : cell; x < viewW; x += cell * 2) {
        ctx.fillRect(x, y, cell, cell);
      }
    }

    if (editor.bg) {
      drawCover(ctx, editor.bg.img, 0, 0, viewW, viewH);
    }

    for (const layer of editor.layers) {
      if (!layer.visible) continue;
      ctx.save();
      ctx.globalAlpha = layer.opacity;
      ctx.translate(layer.x * ds, layer.y * ds);
      ctx.rotate((layer.rotation * Math.PI) / 180);
      const dw = layer.image.img.naturalWidth * layer.scaleX * ds;
      const dh = layer.image.img.naturalHeight * layer.scaleY * ds;
      ctx.drawImage(layer.image.img, -dw / 2, -dh / 2, dw, dh);
      ctx.restore();
    }

    // Selection outline + corner handles for the active layer.
    const active = editor.layers.find(layer => layer.id === editor.selectedId) ?? null;
    if (active && active.visible) {
      const layer = active;
      const rad = (layer.rotation * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const cx = layer.x * ds;
      const cy = layer.y * ds;
      const hw = (layer.image.img.naturalWidth * layer.scaleX * ds) / 2;
      const hh = (layer.image.img.naturalHeight * layer.scaleY * ds) / 2;
      // Perimeter order (tl -> tr -> br -> bl) so the path outlines the box
      // instead of crossing it diagonally.
      const corners = (
        [
          { sx: -1, sy: -1 },
          { sx: 1, sy: -1 },
          { sx: 1, sy: 1 },
          { sx: -1, sy: 1 },
        ] as const
      ).map(({ sx, sy }) => ({
        sx,
        sy,
        x: cx + sx * hw * cos - sy * hh * sin,
        y: cy + sx * hw * sin + sy * hh * cos,
      }));
      ctx.strokeStyle = "#6366f1";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      corners.forEach((corner, index) => {
        if (index === 0) ctx.moveTo(corner.x, corner.y);
        else ctx.lineTo(corner.x, corner.y);
      });
      ctx.closePath();
      ctx.stroke();
      ctx.setLineDash([]);
      for (const corner of corners) {
        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = "#6366f1";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.rect(corner.x - 5, corner.y - 5, 10, 10);
        ctx.fill();
        ctx.stroke();
      }
    }
  }, [editor, canvasSize]);

  useEffect(() => {
    redraw();
  }, [redraw]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(redraw);
    observer.observe(container);
    return () => observer.disconnect();
  }, [redraw]);

  // ------------------------------------------------------- importing files

  const addLocalFiles = useCallback(
    (acceptedFiles: File[]) => {
      if (acceptedFiles.length === 0) return;
      void (async () => {
        const decoded: { source: DecodedImage; file: File }[] = [];
        for (const file of acceptedFiles) {
          let source: Blob | File | null = null;
          try {
            source = await createCanvasImageSource(file, 2400);
          } catch (error) {
            console.error("Sticker source conversion failed", file.name, error);
          }
          if (!source) continue;
          const url = createUrl(source);
          try {
            const img = await loadImage(url);
            decoded.push({ source: { url, img }, file });
          } catch (error) {
            console.error("Sticker decode failed", file.name, error);
            URL.revokeObjectURL(url);
            urlsRef.current.delete(url);
          }
        }
        if (decoded.length === 0) return;

        // Best-effort warning: the first image of this batch becomes the
        // background (unless one already exists) and may exceed canvas limits.
        if (!editorRef.current.bg) {
          const first = decoded[0].source;
          const capped = capCanvasSize(first.img.naturalWidth, first.img.naturalHeight);
          if (capped.w !== first.img.naturalWidth || capped.h !== first.img.naturalHeight) {
            toast.error(t("sticker.canvasScaled"));
          }
        }

        // Decoding is async, so the merge must run inside the state updater —
        // two quick uploads would otherwise both read a stale snapshot and one
        // batch's layers would be lost. Selection is committed atomically with
        // the layers inside the same update.
        setEditor(prev => {
          const size = prev.bg
            ? capCanvasSize(prev.bg.img.naturalWidth, prev.bg.img.naturalHeight)
            : { w: DEFAULT_CANVAS, h: DEFAULT_CANVAS };
          const next: EditorState = { ...prev, layers: [...prev.layers] };
          // The canvas may be established by the first image in this same
          // batch, so re-anchor every layer to the canvas as currently known.
          let effectiveSize = size;
          let lastAddedId: string | null = null;
          for (const { source, file } of decoded) {
            if (!next.bg) {
              const capped = capCanvasSize(source.img.naturalWidth, source.img.naturalHeight);
              next.bg = source;
              effectiveSize = capped;
              continue;
            }
            const id = Math.random().toString(36).substring(7);
            const maxSide = Math.max(source.img.naturalWidth, source.img.naturalHeight);
            const scale = clamp((0.35 * Math.min(effectiveSize.w, effectiveSize.h)) / maxSide, 0.05, 2);
            next.layers.push({
              id,
              name: file.name,
              image: source,
              x: effectiveSize.w / 2,
              y: effectiveSize.h / 2,
              scaleX: scale,
              scaleY: scale,
              rotation: 0,
              opacity: 1,
              visible: true,
            });
            lastAddedId = id;
          }
          if (lastAddedId) next.selectedId = lastAddedId;
          return next;
        });
      })();
    },
    [t],
  );

  const { publishFiles } = useImageWorkspaceBridge("sticker", addLocalFiles);
  const onDrop = useCallback(
    (acceptedFiles: File[]) => {
      publishFiles(acceptedFiles);
      addLocalFiles(acceptedFiles);
    },
    [addLocalFiles, publishFiles],
  );

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: IMAGE_DROP_ACCEPT,
    multiple: true,
  });

  // ------------------------------------------------------------ layer ops

  const updateLayer = (id: string, patch: Partial<StickerLayer>) => {
    setEditor(prev => ({
      ...prev,
      layers: prev.layers.map(layer => (layer.id === id ? { ...layer, ...patch } : layer)),
    }));
  };

  const removeLayer = (id: string) => {
    setEditor(prev => {
      const target = prev.layers.find(layer => layer.id === id);
      if (target) {
        URL.revokeObjectURL(target.image.url);
        urlsRef.current.delete(target.image.url);
      }
      return {
        ...prev,
        layers: prev.layers.filter(layer => layer.id !== id),
        selectedId: prev.selectedId === id ? null : prev.selectedId,
      };
    });
  };

  const moveLayer = (id: string, delta: number) => {
    setEditor(prev => {
      const index = prev.layers.findIndex(layer => layer.id === id);
      if (index < 0) return prev;
      const target = index + delta;
      if (target < 0 || target >= prev.layers.length) return prev;
      const layers = [...prev.layers];
      const [layer] = layers.splice(index, 1);
      layers.splice(target, 0, layer);
      return { ...prev, layers };
    });
  };

  const moveLayerToEnd = (id: string, toBottom: boolean) => {
    setEditor(prev => {
      const index = prev.layers.findIndex(layer => layer.id === id);
      if (index < 0) return prev;
      const layers = prev.layers.filter(layer => layer.id !== id);
      const layer = prev.layers[index];
      if (toBottom) layers.unshift(layer);
      else layers.push(layer);
      return { ...prev, layers };
    });
  };

  const setAsBackground = (id: string) => {
    setEditor(prev => {
      const layer = prev.layers.find(item => item.id === id);
      if (!layer) return prev;
      const oldBg = prev.bg;
      const oldCanvas = oldBg
        ? capCanvasSize(oldBg.img.naturalWidth, oldBg.img.naturalHeight)
        : { w: DEFAULT_CANVAS, h: DEFAULT_CANVAS };
      const newCanvas = capCanvasSize(layer.image.img.naturalWidth, layer.image.img.naturalHeight);
      const layers = prev.layers.filter(item => item.id !== id);
      // Keep every layer's relative placement when the canvas size changes.
      const mapped = layers.map(item => ({
        ...item,
        x: (item.x * newCanvas.w) / oldCanvas.w,
        y: (item.y * newCanvas.h) / oldCanvas.h,
      }));
      // The old background keeps its exact canvas footprint as a bottom layer.
      if (oldBg) {
        mapped.unshift({
          id: Math.random().toString(36).substring(7),
          name: t("sticker.bg"),
          image: oldBg,
          x: oldCanvas.w / 2,
          y: oldCanvas.h / 2,
          scaleX: oldCanvas.w / oldBg.img.naturalWidth,
          scaleY: oldCanvas.h / oldBg.img.naturalHeight,
          rotation: 0,
          opacity: 1,
          visible: true,
        });
      }
      return { bg: layer.image, layers: mapped, selectedId: null };
    });
  };

  const removeBackground = () => {
    setEditor(prev => {
      if (!prev.bg) return prev;
      URL.revokeObjectURL(prev.bg.url);
      urlsRef.current.delete(prev.bg.url);
      const oldCanvas = capCanvasSize(prev.bg.img.naturalWidth, prev.bg.img.naturalHeight);
      const layers = prev.layers.map(layer => ({
        ...layer,
        x: (layer.x * DEFAULT_CANVAS) / oldCanvas.w,
        y: (layer.y * DEFAULT_CANVAS) / oldCanvas.h,
      }));
      return { ...prev, bg: null, layers };
    });
  };

  const clearAll = () => {
    editor.layers.forEach(layer => {
      URL.revokeObjectURL(layer.image.url);
      urlsRef.current.delete(layer.image.url);
    });
    if (editor.bg) {
      URL.revokeObjectURL(editor.bg.url);
      urlsRef.current.delete(editor.bg.url);
    }
    setEditor({ bg: null, layers: [], selectedId: null });
  };

  const onReorder = (reordered: StickerLayer[]) => {
    // The list renders topmost first, so flip back to bottom-to-top order.
    setEditor(prev => ({ ...prev, layers: [...reordered].reverse() }));
  };

  // ------------------------------------------------------- canvas gestures

  const displayScale = () => {
    const container = containerRef.current;
    return container ? container.getBoundingClientRect().width / canvasSize.w : 1;
  };

  const layerCenter = (layer: StickerLayer, ds: number) => ({ x: layer.x * ds, y: layer.y * ds });

  const pointInLayer = (layer: StickerLayer, px: number, py: number, ds: number) => {
    const center = layerCenter(layer, ds);
    const rad = (layer.rotation * Math.PI) / 180;
    const dx = px - center.x;
    const dy = py - center.y;
    const lx = dx * Math.cos(rad) + dy * Math.sin(rad);
    const ly = -dx * Math.sin(rad) + dy * Math.cos(rad);
    const hw = (layer.image.img.naturalWidth * layer.scaleX * ds) / 2;
    const hh = (layer.image.img.naturalHeight * layer.scaleY * ds) / 2;
    return Math.abs(lx) <= hw && Math.abs(ly) <= hh;
  };

  const handleAt = (layer: StickerLayer, px: number, py: number, ds: number) => {
    const rad = (layer.rotation * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const center = layerCenter(layer, ds);
    const hw = (layer.image.img.naturalWidth * layer.scaleX * ds) / 2;
    const hh = (layer.image.img.naturalHeight * layer.scaleY * ds) / 2;
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        const x = center.x + sx * hw * cos - sy * hh * sin;
        const y = center.y + sx * hw * sin + sy * hh * cos;
        if ((px - x) ** 2 + (py - y) ** 2 <= HANDLE_HIT_RADIUS ** 2) {
          return { sx, sy };
        }
      }
    }
    return null;
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const px = event.clientX - rect.left;
    const py = event.clientY - rect.top;
    const ds = displayScale();

    if (selectedLayer && selectedLayer.visible) {
      const handle = handleAt(selectedLayer, px, py, ds);
      if (handle) {
        gestureRef.current = {
          pointerId: event.pointerId,
          layerId: selectedLayer.id,
          mode: "resize",
          startX: px,
          startY: py,
          startScaleX: selectedLayer.scaleX,
          startScaleY: selectedLayer.scaleY,
          handle,
        };
        canvas.setPointerCapture(event.pointerId);
        return;
      }
    }

    for (const layer of [...editor.layers].reverse()) {
      if (!layer.visible) continue;
      if (pointInLayer(layer, px, py, ds)) {
        setEditor(prev => ({ ...prev, selectedId: layer.id }));
        gestureRef.current = {
          pointerId: event.pointerId,
          layerId: layer.id,
          mode: "move",
          startX: px,
          startY: py,
          startScaleX: layer.scaleX,
          startScaleY: layer.scaleY,
          handle: null,
        };
        canvas.setPointerCapture(event.pointerId);
        return;
      }
    }
    setEditor(prev => ({ ...prev, selectedId: null }));
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const px = event.clientX - rect.left;
    const py = event.clientY - rect.top;

    const gesture = gestureRef.current;
    if (gesture) {
      if (event.pointerId !== gesture.pointerId) return;
      const ds = displayScale();
      const dx = px - gesture.startX;
      const dy = py - gesture.startY;

      if (gesture.mode === "move") {
        updateLayer(gesture.layerId, {
          x: (gesture.startX + dx) / ds,
          y: (gesture.startY + dy) / ds,
        });
        return;
      }

      // Resize. Uniform mode scales from the layer center; free mode scales
      // along the layer's own (rotated) axes.
      const layer = editor.layers.find(item => item.id === gesture.layerId);
      if (!layer || !gesture.handle) return;
      const rad = (layer.rotation * Math.PI) / 180;
      if (lockAspect) {
        const cx = layer.x * ds;
        const cy = layer.y * ds;
        const startDist = Math.hypot(gesture.startX - cx, gesture.startY - cy);
        const dist = Math.hypot(px - cx, py - cy);
        if (startDist > 0) {
          const scale = clamp(gesture.startScaleX * (dist / startDist), MIN_SCALE, MAX_SCALE);
          updateLayer(gesture.layerId, { scaleX: scale, scaleY: scale });
        }
      } else {
        const dlx = dx * Math.cos(rad) + dy * Math.sin(rad);
        const dly = -dx * Math.sin(rad) + dy * Math.cos(rad);
        const hx = gesture.handle.sx * (layer.image.img.naturalWidth * gesture.startScaleX * ds) / 2;
        const hy = gesture.handle.sy * (layer.image.img.naturalHeight * gesture.startScaleY * ds) / 2;
        updateLayer(gesture.layerId, {
          scaleX: clamp(1 + dlx / hx, MIN_SCALE, MAX_SCALE) * gesture.startScaleX,
          scaleY: clamp(1 + dly / hy, MIN_SCALE, MAX_SCALE) * gesture.startScaleY,
        });
      }
      return;
    }

    // Hover cursor feedback.
    const ds = displayScale();
    let cursor = "default";
    if (selectedLayer && selectedLayer.visible && handleAt(selectedLayer, px, py, ds)) {
      cursor = "nwse-resize";
    } else if ([...editor.layers].reverse().some(layer => layer.visible && pointInLayer(layer, px, py, ds))) {
      cursor = "move";
    }
    canvas.style.cursor = cursor;
  };

  const endGesture = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    gestureRef.current = null;
    try {
      canvasRef.current?.releasePointerCapture(event.pointerId);
    } catch {
      // Pointer may already be released.
    }
  };

  // ---------------------------------------------------------------- export

  const handleExport = async () => {
    if (!editor.bg && editor.layers.length === 0) return;
    setIsExporting(true);
    try {
      const { w, h } = canvasSize;
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas context failed");

      if (format === "jpg") {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, w, h);
      }
      if (editor.bg) drawCover(ctx, editor.bg.img, 0, 0, w, h);
      for (const layer of editor.layers) {
        if (!layer.visible) continue;
        ctx.save();
        ctx.globalAlpha = layer.opacity;
        ctx.translate(layer.x, layer.y);
        ctx.rotate((layer.rotation * Math.PI) / 180);
        const dw = layer.image.img.naturalWidth * layer.scaleX;
        const dh = layer.image.img.naturalHeight * layer.scaleY;
        ctx.drawImage(layer.image.img, -dw / 2, -dh / 2, dw, dh);
        ctx.restore();
      }

      const mime = format === "png" ? "image/png" : "image/jpeg";
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(result => (result ? resolve(result) : reject(new Error("Canvas export failed"))), mime, 0.95);
      });
      // Keep this URL alive across tab switches for the History list; do not
      // add it to urlsRef (which is revoked on unmount).
      const url = URL.createObjectURL(blob);
      const fileName = `kb_sticker_${Date.now()}.${format}`;
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      link.click();

      onComplete([{ id: Math.random().toString(36).substring(7), url, originalName: fileName, newName: fileName, size: blob.size }]);
      toast.success(t("toast.sticker.success"));
    } catch (error) {
      console.error(error);
      toast.error(t("toast.sticker.fail"));
    } finally {
      setIsExporting(false);
    }
  };

  const hasContent = Boolean(editor.bg) || editor.layers.length > 0;
  const displayLayers = [...editor.layers].reverse();

  return (
    <div className="space-y-8">
      {/* Dropzone */}
      <div
        {...getRootProps()}
        className={`
          border-2 border-dashed rounded-[2rem] p-12 text-center transition-all cursor-pointer group relative overflow-hidden
          ${isDragActive ? "border-indigo-500 bg-indigo-50/30" : "border-zinc-200 hover:border-indigo-200 hover:bg-zinc-50/30"}
          ${hasContent ? "py-8 border-indigo-100 bg-indigo-50/10" : ""}
        `}
      >
        <input {...getInputProps()} />
        <div className="flex flex-col items-center relative z-10">
          <div
            className={`w-14 h-14 rounded-2xl flex items-center justify-center mb-4 transition-all duration-500 ${
              hasContent ? "bg-indigo-600 shadow-xl" : "bg-zinc-100"
            }`}
          >
            <StickerIcon className={hasContent ? "text-white w-6 h-6" : "text-zinc-400 w-6 h-6"} />
          </div>
          <h3 className="text-xl font-black text-zinc-900 tracking-tight">
            {hasContent ? t("sticker.dropzone.more") : t("sticker.dropzone.idle")}
          </h3>
          <p className="text-[10px] text-zinc-400 mt-2 font-bold uppercase tracking-[0.2em]">
            {t("sticker.dropzone.sub")}
          </p>
        </div>
      </div>

      <AnimatePresence>
        {hasContent && (
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="space-y-6"
          >
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
              {/* Left: layers & settings */}
              <div className="lg:col-span-4 space-y-6">
                {/* Background slot */}
                <div className="p-6 rounded-[2rem] bg-white border border-zinc-100 shadow-sm">
                  <div className="flex items-center justify-between px-1 mb-3">
                    <span className="text-[10px] font-black text-zinc-500 uppercase tracking-widest flex items-center gap-1.5">
                      <Layers className="w-3.5 h-3.5 text-indigo-400" />
                      {t("sticker.bg")}
                    </span>
                    {editor.bg && (
                      <span className="text-[10px] font-bold text-zinc-400 tabular-nums">
                        {canvasSize.w} × {canvasSize.h}
                      </span>
                    )}
                  </div>
                  {editor.bg ? (
                    <div className="flex items-center gap-3 p-2 bg-zinc-50 rounded-xl border border-zinc-100">
                      <div className="w-11 h-11 rounded-lg overflow-hidden flex-shrink-0 bg-zinc-100">
                        <img src={editor.bg.url} alt="" className="w-full h-full object-cover" />
                      </div>
                      <span className="text-[10px] font-bold text-zinc-500 truncate flex-1">{t("sticker.bg")}</span>
                      <button
                        onClick={removeBackground}
                        title={t("sticker.removeBg")}
                        className="p-1.5 hover:bg-red-50 text-zinc-300 hover:text-red-500 rounded-lg transition-colors"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <p className="text-[10px] font-bold text-zinc-400 leading-relaxed px-1">{t("sticker.bg.empty")}</p>
                  )}
                </div>

                {/* Layer list */}
                <div className="p-6 rounded-[2rem] bg-zinc-50 border border-zinc-100 space-y-4">
                  <div className="flex items-center justify-between px-1">
                    <span className="text-[10px] font-black text-zinc-500 uppercase tracking-widest">{t("sticker.layers")}</span>
                    <span className="text-[10px] font-bold text-zinc-400">{t("sticker.layerCount", { count: editor.layers.length })}</span>
                  </div>
                  {editor.layers.length === 0 ? (
                    <p className="text-[10px] font-bold text-zinc-400 leading-relaxed px-1">{t("sticker.layers.empty")}</p>
                  ) : (
                    <Reorder.Group
                      axis="y"
                      values={displayLayers}
                      onReorder={onReorder}
                      className="space-y-2 max-h-[260px] overflow-y-auto pr-2 custom-scrollbar"
                    >
                      {displayLayers.map(layer => (
                        <Reorder.Item
                          key={layer.id}
                          value={layer}
                          onClick={() => setEditor(prev => ({ ...prev, selectedId: layer.id }))}
                          className={`flex items-center gap-3 p-2 bg-white rounded-xl border cursor-grab active:cursor-grabbing transition-colors ${
                            editor.selectedId === layer.id ? "border-indigo-300 ring-2 ring-indigo-100" : "border-zinc-200/50 hover:border-indigo-200"
                          }`}
                        >
                          <GripVertical className="w-3.5 h-3.5 text-zinc-300 flex-shrink-0" />
                          <div className="w-10 h-10 rounded-lg overflow-hidden flex-shrink-0 bg-zinc-100 relative">
                            <img
                              src={layer.image.url}
                              alt=""
                              className={`w-full h-full object-contain ${layer.visible ? "" : "opacity-30"}`}
                            />
                          </div>
                          <span className="text-[10px] font-bold text-zinc-500 truncate flex-1">{layer.name}</span>
                          <span className="text-[9px] font-bold text-zinc-400 tabular-nums flex-shrink-0">
                            {Math.round(layer.scaleX * 100)}%
                          </span>
                          <button
                            onClick={event => {
                              event.stopPropagation();
                              updateLayer(layer.id, { visible: !layer.visible });
                            }}
                            title={layer.visible ? t("sticker.hide") : t("sticker.show")}
                            className="p-1.5 hover:bg-zinc-100 text-zinc-400 rounded-lg transition-colors"
                          >
                            {layer.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5 text-zinc-300" />}
                          </button>
                          <button
                            onClick={event => {
                              event.stopPropagation();
                              removeLayer(layer.id);
                            }}
                            className="p-1.5 hover:bg-red-50 text-zinc-300 hover:text-red-500 rounded-lg transition-colors"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </Reorder.Item>
                      ))}
                    </Reorder.Group>
                  )}
                </div>

                {/* Selected layer settings */}
                {selectedLayer && (
                  <motion.div
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="p-6 rounded-[2rem] bg-white border border-zinc-100 shadow-sm space-y-5"
                  >
                    <div className="flex items-center justify-between px-1">
                      <span className="text-[10px] font-black text-zinc-500 uppercase tracking-widest truncate">
                        {selectedLayer.name}
                      </span>
                      <button
                        onClick={() => setEditor(prev => ({ ...prev, selectedId: null }))}
                        className="p-1 hover:bg-zinc-100 text-zinc-400 rounded-lg transition-colors"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="space-y-2">
                      <label className="text-[9px] font-black text-zinc-400 uppercase tracking-[0.2em] ml-1 block">
                        {t("sticker.scale")}
                      </label>
                      <div className="flex items-center gap-3">
                        <Slider
                          value={[Math.round(selectedLayer.scaleX * 100)]}
                          onValueChange={([value]) => updateLayer(selectedLayer.id, { scaleX: value / 100, scaleY: value / 100 })}
                          min={5}
                          max={500}
                          step={1}
                          className="flex-1"
                        />
                        <span className="text-[10px] font-black text-zinc-900 w-12 tabular-nums text-right">
                          {Math.round(selectedLayer.scaleX * 100)}%
                        </span>
                      </div>
                      <button
                        onClick={() => setLockAspect(prev => !prev)}
                        className="flex items-center gap-1.5 text-[9px] font-black uppercase tracking-widest ml-1 text-zinc-400 hover:text-indigo-600 transition-colors"
                      >
                        {lockAspect ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                        {t("sticker.lockAspect")}
                      </button>
                    </div>

                    <div className="space-y-2">
                      <label className="text-[9px] font-black text-zinc-400 uppercase tracking-[0.2em] ml-1 block">
                        {t("sticker.rotation")}
                      </label>
                      <div className="flex items-center gap-3">
                        <Slider
                          value={[Math.round(selectedLayer.rotation)]}
                          onValueChange={([value]) => updateLayer(selectedLayer.id, { rotation: value })}
                          min={-180}
                          max={180}
                          step={1}
                          className="flex-1"
                        />
                        <span className="text-[10px] font-black text-zinc-900 w-12 tabular-nums text-right">
                          {Math.round(selectedLayer.rotation)}°
                        </span>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <label className="text-[9px] font-black text-zinc-400 uppercase tracking-[0.2em] ml-1 block">
                        {t("sticker.opacity")}
                      </label>
                      <div className="flex items-center gap-3">
                        <Slider
                          value={[Math.round(selectedLayer.opacity * 100)]}
                          onValueChange={([value]) => updateLayer(selectedLayer.id, { opacity: value / 100 })}
                          min={5}
                          max={100}
                          step={1}
                          className="flex-1"
                        />
                        <span className="text-[10px] font-black text-zinc-900 w-12 tabular-nums text-right">
                          {Math.round(selectedLayer.opacity * 100)}%
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 pt-1">
                      <button
                        onClick={() => moveLayerToEnd(selectedLayer.id, true)}
                        title={t("sticker.toBottom")}
                        className="flex-1 h-9 rounded-xl bg-zinc-100 text-zinc-500 hover:bg-indigo-50 hover:text-indigo-600 transition-all flex items-center justify-center"
                      >
                        <ChevronsDown className="w-4 h-4" />
                      </button>
                      <button
                        onClick={() => moveLayer(selectedLayer.id, -1)}
                        title={t("sticker.down")}
                        className="flex-1 h-9 rounded-xl bg-zinc-100 text-zinc-500 hover:bg-indigo-50 hover:text-indigo-600 transition-all flex items-center justify-center"
                      >
                        <ChevronDown className="w-4 h-4" />
                      </button>
                      <button
                        onClick={() => moveLayer(selectedLayer.id, 1)}
                        title={t("sticker.up")}
                        className="flex-1 h-9 rounded-xl bg-zinc-100 text-zinc-500 hover:bg-indigo-50 hover:text-indigo-600 transition-all flex items-center justify-center"
                      >
                        <ChevronUp className="w-4 h-4" />
                      </button>
                      <button
                        onClick={() => moveLayerToEnd(selectedLayer.id, false)}
                        title={t("sticker.toTop")}
                        className="flex-1 h-9 rounded-xl bg-zinc-100 text-zinc-500 hover:bg-indigo-50 hover:text-indigo-600 transition-all flex items-center justify-center"
                      >
                        <ChevronsUp className="w-4 h-4" />
                      </button>
                    </div>

                    <div className="flex gap-2">
                      <button
                        onClick={() => setAsBackground(selectedLayer.id)}
                        className="flex-1 h-9 rounded-xl bg-indigo-50 text-indigo-600 hover:bg-indigo-100 font-black text-[9px] uppercase tracking-widest transition-all flex items-center justify-center gap-1.5"
                      >
                        <Layers className="w-3.5 h-3.5" />
                        {t("sticker.setBg")}
                      </button>
                      <button
                        onClick={() => removeLayer(selectedLayer.id)}
                        className="flex-1 h-9 rounded-xl bg-red-50 text-red-500 hover:bg-red-100 font-black text-[9px] uppercase tracking-widest transition-all flex items-center justify-center gap-1.5"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        {t("sticker.delete")}
                      </button>
                    </div>
                  </motion.div>
                )}

                <div className="flex gap-3">
                  <Select value={format} onValueChange={value => setFormat(value as "png" | "jpg")}>
                    <SelectTrigger className="w-24 h-12 rounded-2xl bg-white border-zinc-200 text-[10px] font-black uppercase tracking-widest">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="bg-white border-zinc-200 rounded-xl shadow-2xl">
                      <SelectItem value="png" className="text-xs font-bold">PNG</SelectItem>
                      <SelectItem value="jpg" className="text-xs font-bold">JPG</SelectItem>
                    </SelectContent>
                  </Select>
                  <Button
                    onClick={handleExport}
                    disabled={isExporting || !hasContent}
                    className="flex-1 h-12 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white font-black uppercase text-[10px] tracking-widest shadow-xl shadow-indigo-100 transition-all active:scale-95 group disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    {isExporting ? (
                      <StickerIcon className="w-4 h-4 mr-2 animate-spin" />
                    ) : (
                      <Download className="w-4 h-4 mr-2 group-hover:-translate-y-0.5 transition-transform" />
                    )}
                    {t("sticker.export")}
                  </Button>
                  <button
                    onClick={clearAll}
                    title={t("sticker.clear")}
                    className="w-12 h-12 rounded-2xl bg-zinc-100 text-zinc-400 hover:bg-red-50 hover:text-red-500 transition-all flex items-center justify-center"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Right: live canvas preview */}
              <div className="lg:col-span-8">
                <div className="rounded-[2.5rem] bg-white border border-zinc-100 shadow-xl overflow-hidden">
                  <div
                    ref={containerRef}
                    className="relative w-full mx-auto"
                    style={{
                      aspectRatio: `${canvasSize.w} / ${canvasSize.h}`,
                      maxWidth: `calc(640px * ${canvasSize.w} / ${canvasSize.h})`,
                    }}
                  >
                    <canvas
                      ref={canvasRef}
                      className="absolute inset-0 w-full h-full"
                      style={{ touchAction: "none" }}
                      onPointerDown={onPointerDown}
                      onPointerMove={onPointerMove}
                      onPointerUp={endGesture}
                      onPointerCancel={endGesture}
                    />
                  </div>
                  <div className="px-6 py-4 border-t border-zinc-100 flex items-center justify-between">
                    <span className="text-[10px] font-bold text-zinc-400">
                      {t("sticker.hint")}
                    </span>
                    <span className="text-[10px] font-black text-zinc-500 tabular-nums">
                      {canvasSize.w} × {canvasSize.h}px
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
