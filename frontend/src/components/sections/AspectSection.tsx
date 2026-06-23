import { useCallback, useEffect, useRef, useState } from "react";
import { useDropzone } from "react-dropzone";
import { useTranslation } from "react-i18next";
import {
  Archive,
  Check,
  Download,
  FileStack,
  Image as FileIcon,
  Loader2,
  Maximize2,
  PaintBucket,
  Plus,
  Ratio,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import axios from "axios";
import { motion, AnimatePresence } from "framer-motion";
import JSZip from "jszip";
import { toast } from "react-hot-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type AspectStatus = "idle" | "processing" | "completed" | "error";
type AspectMode = "ratio" | "size";
type AspectFormat = "jpg" | "png" | "webp";

interface RatioOption {
  id: string;
  label: string;
  width: number;
  height: number;
  custom?: boolean;
}

interface AspectItem {
  file: File;
  id: string;
  status: AspectStatus;
  progress: number;
  previewUrl: string;
  resultBlob?: Blob;
  resultUrl?: string;
  newName?: string;
  size?: number;
  resultKey?: string;
}

interface AspectSectionProps {
  onComplete: (items: { id: string; url: string; originalName: string; newName: string; size: number }[]) => void;
}

const DEFAULT_RATIOS: RatioOption[] = [
  { id: "1-1", label: "1:1", width: 1, height: 1 },
  { id: "4-5", label: "4:5", width: 4, height: 5 },
  { id: "3-4", label: "3:4", width: 3, height: 4 },
  { id: "4-3", label: "4:3", width: 4, height: 3 },
  { id: "3-2", label: "3:2", width: 3, height: 2 },
  { id: "2-3", label: "2:3", width: 2, height: 3 },
  { id: "16-9", label: "16:9", width: 16, height: 9 },
  { id: "9-16", label: "9:16", width: 9, height: 16 },
];

const COLOR_SWATCHES = ["#ffffff", "#f4f4f5", "#000000", "#f8fafc"];

const getBaseName = (name: string) => {
  const lastDot = name.lastIndexOf(".");
  return lastDot === -1 ? name : name.slice(0, lastDot);
};

const gcd = (a: number, b: number): number => {
  const x = Math.abs(Math.round(a));
  const y = Math.abs(Math.round(b));
  return y === 0 ? x : gcd(y, x % y);
};

const normalizeHex = (value: string) => {
  const color = value.trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(color) ? color : "#ffffff";
};

const getMimeType = (format: AspectFormat) => {
  if (format === "png") return "image/png";
  if (format === "webp") return "image/webp";
  return "image/jpeg";
};

export function AspectSection({ onComplete }: AspectSectionProps) {
  const { t } = useTranslation();
  const [items, setItems] = useState<AspectItem[]>([]);
  const [mode, setMode] = useState<AspectMode>("ratio");
  const [selectedRatioId, setSelectedRatioId] = useState("1-1");
  const [customRatios, setCustomRatios] = useState<RatioOption[]>(() => {
    try {
      const saved = localStorage.getItem("kbimage_aspect_ratios");
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const [customWidth, setCustomWidth] = useState("5");
  const [customHeight, setCustomHeight] = useState("4");
  const [outputWidth, setOutputWidth] = useState("1080");
  const [outputHeight, setOutputHeight] = useState("1080");
  const [background, setBackground] = useState("#ffffff");
  const [format, setFormat] = useState<AspectFormat>("jpg");
  const [isProcessingAll, setIsProcessingAll] = useState(false);

  const urlsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    localStorage.setItem("kbimage_aspect_ratios", JSON.stringify(customRatios));
  }, [customRatios]);

  useEffect(() => {
    const urls = urlsRef.current;
    return () => {
      urls.forEach(url => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, []);

  const ratioOptions = [...DEFAULT_RATIOS, ...customRatios];
  const selectedRatio = ratioOptions.find(option => option.id === selectedRatioId) || DEFAULT_RATIOS[0];
  const safeBackground = normalizeHex(background);

  const createUrl = (blob: Blob | File) => {
    const url = URL.createObjectURL(blob);
    urlsRef.current.add(url);
    return url;
  };

  const generateClientThumbnail = (file: File): Promise<string> => {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d");
        const max = 144;
        let w = img.width;
        let h = img.height;
        if (w > h) {
          if (w > max) { h *= max / w; w = max; }
        } else if (h > max) {
          w *= max / h;
          h = max;
        }
        canvas.width = w;
        canvas.height = h;
        ctx?.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        resolve(canvas.toDataURL("image/jpeg", 0.75));
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        resolve("");
      };
      img.src = url;
    });
  };

  const onDrop = useCallback(async (acceptedFiles: File[]) => {
    const newItems: AspectItem[] = acceptedFiles.map(file => ({
      file,
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      status: "idle",
      progress: 0,
      previewUrl: "",
    }));

    setItems(prev => [...prev, ...newItems]);

    newItems.forEach(async (item) => {
      const isHeic = item.file.name.toLowerCase().endsWith(".heic") || item.file.name.toLowerCase().endsWith(".heif");

      if (isHeic) {
        const formData = new FormData();
        formData.append("file", item.file);
        try {
          const res = await axios.post("/api/thumbnail", formData, { responseType: "blob" });
          const url = createUrl(res.data);
          setItems(prev => prev.map(p => p.id === item.id ? { ...p, previewUrl: url } : p));
        } catch (e) {
          console.error("Preview failed", e);
        }
      } else {
        const url = await generateClientThumbnail(item.file);
        setItems(prev => prev.map(p => p.id === item.id ? { ...p, previewUrl: url } : p));
      }
    });
  }, []);

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: { "image/*": [], ".heic": [], ".heif": [] },
    multiple: true,
  });

  const clearItems = () => {
    items.forEach(item => {
      if (item.previewUrl && !item.previewUrl.startsWith("data:")) URL.revokeObjectURL(item.previewUrl);
      if (item.resultUrl) URL.revokeObjectURL(item.resultUrl);
    });
    setItems([]);
  };

  const removeItem = (id: string) => {
    const item = items.find(i => i.id === id);
    if (item?.previewUrl && !item.previewUrl.startsWith("data:")) URL.revokeObjectURL(item.previewUrl);
    if (item?.resultUrl) URL.revokeObjectURL(item.resultUrl);
    setItems(prev => prev.filter(item => item.id !== id));
  };

  const addCustomRatio = () => {
    const width = Number(customWidth);
    const height = Number(customHeight);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      toast.error(t("aspect.custom.invalid"));
      return;
    }

    const divisor = gcd(width, height) || 1;
    const reducedWidth = Math.round(width / divisor);
    const reducedHeight = Math.round(height / divisor);
    const label = `${reducedWidth}:${reducedHeight}`;
    const exists = ratioOptions.some(option => option.width === reducedWidth && option.height === reducedHeight);
    if (exists) {
      const option = ratioOptions.find(option => option.width === reducedWidth && option.height === reducedHeight);
      if (option) setSelectedRatioId(option.id);
      return;
    }

    const option = {
      id: `custom-${reducedWidth}-${reducedHeight}-${Date.now()}`,
      label,
      width: reducedWidth,
      height: reducedHeight,
      custom: true,
    };
    setCustomRatios(prev => [...prev, option]);
    setSelectedRatioId(option.id);
  };

  const removeCustomRatio = (id: string) => {
    setCustomRatios(prev => prev.filter(option => option.id !== id));
    if (selectedRatioId === id) {
      setSelectedRatioId("1-1");
    }
  };

  const getTarget = () => {
    if (mode === "size") {
      const width = Number(outputWidth);
      const height = Number(outputHeight);
      if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
        return null;
      }
      return {
        ratioWidth: width,
        ratioHeight: height,
        outputWidth: width,
        outputHeight: height,
        label: `${width}x${height}`,
      };
    }

    return {
      ratioWidth: selectedRatio.width,
      ratioHeight: selectedRatio.height,
      outputWidth: 0,
      outputHeight: 0,
      label: selectedRatio.label.replace(":", "x"),
    };
  };

  const target = getTarget();
  const optionKey = target ? `${mode}|${target.ratioWidth}:${target.ratioHeight}|${target.outputWidth}x${target.outputHeight}|${safeBackground}|${format}` : "";
  const needsProcessing = items.some(item => item.status !== "completed" || item.resultKey !== optionKey);

  const handleAspectAll = async () => {
    if (items.length === 0) return;
    const currentTarget = getTarget();
    if (!currentTarget) {
      toast.error(t("aspect.size.invalid"));
      return;
    }

    setIsProcessingAll(true);
    const completedItems: { id: string; url: string; originalName: string; newName: string; size: number }[] = [];
    const queue = items.filter(item => item.status !== "completed" || item.resultKey !== optionKey);

    const processItem = async (item: AspectItem) => {
      setItems(prev => prev.map(p => p.id === item.id ? { ...p, status: "processing", progress: 0 } : p));

      const formData = new FormData();
      formData.append("file", item.file);
      formData.append("ratio_width", currentTarget.ratioWidth.toString());
      formData.append("ratio_height", currentTarget.ratioHeight.toString());
      formData.append("format", format);
      formData.append("background", safeBackground);
      formData.append("quality", "95");
      if (mode === "size") {
        formData.append("output_width", currentTarget.outputWidth.toString());
        formData.append("output_height", currentTarget.outputHeight.toString());
      }

      try {
        const response = await axios.post("/api/aspect", formData, {
          responseType: "blob",
          onUploadProgress: (progressEvent) => {
            const percent = Math.round((progressEvent.loaded * 80) / (progressEvent.total || 1));
            setItems(prev => prev.map(p => p.id === item.id ? { ...p, progress: Math.min(percent, 80) } : p));
          },
        });

        const blob = new Blob([response.data], { type: getMimeType(format) });
        const url = createUrl(blob);
        const newName = `${getBaseName(item.file.name)}-${mode === "size" ? "size" : "ratio"}-${currentTarget.label}.${format}`;

        completedItems.push({
          id: Math.random().toString(36).slice(2),
          url,
          originalName: item.file.name,
          newName,
          size: blob.size,
        });

        setItems(prev => prev.map(p => p.id === item.id ? {
          ...p,
          status: "completed",
          progress: 100,
          resultBlob: blob,
          resultUrl: url,
          newName,
          size: blob.size,
          resultKey: optionKey,
        } : p));
      } catch (error) {
        console.error("Aspect padding failed:", error);
        setItems(prev => prev.map(p => p.id === item.id ? { ...p, status: "error" } : p));
        toast.error(`Fail: ${item.file.name}`);
      }
    };

	    const concurrencyLimit = 1;
    while (queue.length > 0) {
      const batch = queue.splice(0, concurrencyLimit);
      await Promise.all(batch.map(item => processItem(item)));
    }

    if (completedItems.length > 0) {
      toast.success(t("toast.aspect.success"));
      onComplete(completedItems);
    }
    setIsProcessingAll(false);
  };

  const handleDownloadAll = async () => {
    const completed = items.filter(item => item.status === "completed" && item.resultBlob && item.newName);
    if (completed.length === 0) return;

    if (completed.length === 1) {
      const link = document.createElement("a");
      link.href = completed[0].resultUrl!;
      link.download = completed[0].newName!;
      link.click();
      return;
    }

    const zip = new JSZip();
    completed.forEach(item => {
      zip.file(item.newName!, item.resultBlob!);
    });

    const content = await zip.generateAsync({ type: "blob" });
    const url = createUrl(content);
    const link = document.createElement("a");
    link.href = url;
    link.download = `aspect_images_${Date.now()}.zip`;
    link.click();
  };

  const hasCompleted = items.some(item => item.status === "completed");

  return (
    <div className="space-y-8">
      <div
        {...getRootProps()}
        className={`
          border-2 border-dashed rounded-[2rem] p-12 text-center transition-all cursor-pointer group relative overflow-hidden
          ${isDragActive ? "border-indigo-500 bg-indigo-50/30" : "border-zinc-200 hover:border-indigo-200 hover:bg-zinc-50/30"}
          ${items.length > 0 ? "py-8 border-indigo-100 bg-indigo-50/10" : ""}
        `}
      >
        <input {...getInputProps()} />
        <div className="flex flex-col items-center relative z-10">
          <div className={`w-14 h-14 rounded-2xl flex items-center justify-center mb-4 transition-all duration-500 ${items.length > 0 ? "bg-indigo-600 shadow-xl" : "bg-zinc-100"}`}>
            <Upload className={items.length > 0 ? "text-white w-6 h-6" : "text-zinc-400 w-6 h-6"} />
          </div>
          <h3 className="text-xl font-black text-zinc-900 tracking-tight">{t("aspect.dropzone.idle")}</h3>
          <p className="text-[10px] text-zinc-400 mt-2 font-bold uppercase tracking-[0.2em]">{t("aspect.dropzone.sub")}</p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[1.2fr_0.8fr] gap-4">
        <div className="p-5 rounded-[1.5rem] bg-zinc-50/40 border border-zinc-200/30 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <label className="text-[9px] font-black text-zinc-400 uppercase tracking-[0.2em] ml-1 block">{t("aspect.mode")}</label>
            <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-white border border-zinc-100">
              {([
                { value: "ratio", icon: Ratio, label: t("aspect.mode.ratio") },
                { value: "size", icon: Maximize2, label: t("aspect.mode.size") },
              ] as const).map(option => {
                const Icon = option.icon;
                return (
                  <button
                    key={option.value}
                    onClick={() => setMode(option.value)}
                    className={`h-9 px-4 rounded-lg text-[9px] font-black uppercase tracking-widest transition-all flex items-center justify-center gap-2 ${
                      mode === option.value ? "bg-zinc-900 text-white shadow-sm" : "text-zinc-400 hover:text-zinc-700"
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>

          {mode === "ratio" ? (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {ratioOptions.map(option => (
                  <button
                    key={option.id}
                    onClick={() => setSelectedRatioId(option.id)}
                    className={`h-12 rounded-xl text-[11px] font-black uppercase tracking-widest transition-all flex items-center justify-center gap-2 relative ${
                      selectedRatioId === option.id
                        ? "bg-indigo-600 text-white shadow-lg shadow-indigo-100"
                        : "bg-white text-zinc-500 border border-zinc-100 hover:border-indigo-200 hover:text-indigo-600"
                    }`}
                  >
                    {option.label}
                    {option.custom && (
                      <span
                        role="button"
                        tabIndex={0}
                        onClick={(event) => {
                          event.stopPropagation();
                          removeCustomRatio(option.id);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.stopPropagation();
                            removeCustomRatio(option.id);
                          }
                        }}
                        className="absolute right-1.5 top-1.5 p-1 rounded-md bg-black/10 hover:bg-black/20"
                        aria-label={t("aspect.custom.remove")}
                      >
                        <X className="w-3 h-3" />
                      </span>
                    )}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-[1fr_auto_1fr_auto] gap-2 items-center">
                <Input
                  value={customWidth}
                  onChange={(event) => setCustomWidth(event.target.value)}
                  inputMode="numeric"
                  className="h-11 rounded-xl bg-white border-zinc-100 text-center font-black"
                />
                <span className="text-zinc-300 font-black">:</span>
                <Input
                  value={customHeight}
                  onChange={(event) => setCustomHeight(event.target.value)}
                  inputMode="numeric"
                  className="h-11 rounded-xl bg-white border-zinc-100 text-center font-black"
                />
                <Button
                  onClick={addCustomRatio}
                  className="h-11 w-11 rounded-xl bg-zinc-900 hover:bg-zinc-800 text-white"
                  size="icon"
                  aria-label={t("aspect.custom.add")}
                >
                  <Plus className="w-4 h-4" />
                </Button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-[1fr_auto_1fr] gap-2 items-center">
              <Input
                value={outputWidth}
                onChange={(event) => setOutputWidth(event.target.value)}
                inputMode="numeric"
                className="h-12 rounded-xl bg-white border-zinc-100 text-center font-black"
              />
              <span className="text-[10px] text-zinc-400 font-black uppercase tracking-widest">px</span>
              <Input
                value={outputHeight}
                onChange={(event) => setOutputHeight(event.target.value)}
                inputMode="numeric"
                className="h-12 rounded-xl bg-white border-zinc-100 text-center font-black"
              />
            </div>
          )}
        </div>

        <div className="p-5 rounded-[1.5rem] bg-zinc-50/40 border border-zinc-200/30 space-y-4">
          <div className="space-y-3">
            <label className="text-[9px] font-black text-zinc-400 uppercase tracking-[0.2em] ml-1 flex items-center gap-2">
              <PaintBucket className="w-3.5 h-3.5" />
              {t("aspect.background")}
            </label>
            <div className="flex items-center gap-2">
              {COLOR_SWATCHES.map(color => (
                <button
                  key={color}
                  onClick={() => setBackground(color)}
                  className={`w-9 h-9 rounded-xl border transition-all ${safeBackground === color ? "border-indigo-500 ring-2 ring-indigo-100" : "border-zinc-200"}`}
                  style={{ backgroundColor: color }}
                  aria-label={color}
                />
              ))}
              <Input
                type="color"
                value={safeBackground}
                onChange={(event) => setBackground(event.target.value)}
                className="w-12 h-9 p-1 rounded-xl bg-white border-zinc-100"
              />
            </div>
          </div>

          <div className="space-y-3">
            <label className="text-[9px] font-black text-zinc-400 uppercase tracking-[0.2em] ml-1 block">{t("aspect.format")}</label>
            <div className="grid grid-cols-3 gap-2">
              {(["jpg", "png", "webp"] as AspectFormat[]).map(option => (
                <button
                  key={option}
                  onClick={() => setFormat(option)}
                  className={`h-10 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${
                    format === option
                      ? "bg-indigo-600 text-white shadow-lg shadow-indigo-100"
                      : "bg-white text-zinc-400 border border-zinc-100 hover:border-indigo-200 hover:text-zinc-700"
                  }`}
                >
                  {option}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      <AnimatePresence>
        {items.length > 0 && (
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="space-y-4"
          >
            <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3 px-2">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center">
                  <FileStack className="w-4 h-4 text-white" />
                </div>
                <span className="text-[10px] font-black text-zinc-900 uppercase tracking-widest">{items.length} Files</span>
              </div>
              <div className="flex items-center gap-3">
                {needsProcessing && !isProcessingAll && (
                  <Button
                    onClick={handleAspectAll}
                    className="h-10 px-6 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-black uppercase text-[10px] tracking-widest shadow-lg shadow-indigo-100 transition-all active:scale-95 group"
                  >
                    <Ratio className="w-3.5 h-3.5 mr-2" />
                    {t("aspect.button")}
                  </Button>
                )}
                {isProcessingAll && (
                  <Button disabled className="h-10 px-6 rounded-xl bg-indigo-600 text-white font-black uppercase text-[10px] tracking-widest">
                    <Loader2 className="w-3.5 h-3.5 mr-2 animate-spin" />
                    {t("aspect.processing")}
                  </Button>
                )}
                {hasCompleted && (
                  <Button
                    onClick={handleDownloadAll}
                    variant="outline"
                    className="h-10 px-6 rounded-xl border-2 border-emerald-500 text-emerald-600 hover:bg-emerald-50 font-black uppercase text-[10px] tracking-widest transition-all"
                  >
                    <Archive className="w-3.5 h-3.5 mr-2" />
                    {t("aspect.download")}
                  </Button>
                )}
                <button onClick={clearItems} className="p-2.5 rounded-lg bg-zinc-100 text-zinc-400 hover:bg-red-50 hover:text-red-500 transition-all">
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="grid gap-3 max-h-[360px] overflow-y-auto pr-2 custom-scrollbar">
              {items.map((item) => {
                const displayUrl = item.status === "completed" && item.resultUrl ? item.resultUrl : item.previewUrl;

                return (
                  <motion.div
                    key={item.id}
                    layout
                    className="flex items-center gap-4 p-3.5 rounded-2xl bg-white border border-zinc-100 shadow-sm group hover:border-indigo-100 transition-all duration-300 relative overflow-hidden"
                  >
                    {item.status === "processing" && (
                      <div className="absolute bottom-0 left-0 h-0.5 bg-indigo-500 transition-all duration-300" style={{ width: `${item.progress}%` }} />
                    )}

                    <div className="w-14 h-14 rounded-xl overflow-hidden border border-zinc-100 flex-shrink-0 relative" style={{ backgroundColor: safeBackground }}>
                      {displayUrl ? (
                        <img src={displayUrl} alt={item.file.name} className="w-full h-full object-contain" />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center animate-pulse bg-zinc-50">
                          <FileIcon className="w-5 h-5 text-zinc-200" />
                        </div>
                      )}
                      {item.status === "completed" && (
                        <div className="absolute inset-0 bg-emerald-500/15 flex items-center justify-center backdrop-blur-[1px]">
                          <Check className="w-5 h-5 text-emerald-600" />
                        </div>
                      )}
                    </div>

                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-black text-zinc-900 truncate tracking-tight">{item.file.name}</p>
                      <div className="flex flex-wrap items-center gap-2 mt-1">
                        <span className="text-[9px] text-zinc-400 font-bold uppercase tracking-tight bg-zinc-50 px-1.5 py-0.5 rounded">
                          {(item.file.size / 1024 / 1024).toFixed(1)}MB
                        </span>
                        {target && (
                          <span className="text-[9px] text-zinc-500 font-black uppercase tracking-tight bg-zinc-50 px-1.5 py-0.5 rounded">
                            {target.label}
                          </span>
                        )}
                        {item.status === "processing" && (
                          <span className="text-[9px] font-black text-indigo-500 uppercase tracking-widest animate-pulse">
                            {item.progress < 80 ? `Uploading ${item.progress}%` : t("aspect.engine")}
                          </span>
                        )}
                        {item.status === "completed" && (
                          <span className="text-[9px] font-black text-emerald-600 uppercase tracking-widest bg-emerald-50 px-2 py-0.5 rounded">
                            {(item.size! / 1024 / 1024).toFixed(1)} MB
                          </span>
                        )}
                        {item.status === "error" && (
                          <span className="text-[9px] font-black text-red-500 uppercase tracking-widest bg-red-50 px-2 py-0.5 rounded">
                            {t("aspect.error")}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      {item.status === "completed" && item.resultUrl && (
                        <Button size="icon" variant="ghost" className="h-8 w-8 rounded-lg hover:bg-emerald-50 hover:text-emerald-600 transition-all" asChild>
                          <a href={item.resultUrl} download={item.newName}>
                            <Download className="w-3.5 h-3.5" />
                          </a>
                        </Button>
                      )}
                      <button
                        onClick={() => removeItem(item.id)}
                        className="p-2 rounded-lg text-zinc-300 hover:text-red-500 hover:bg-red-50 transition-all"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </motion.div>
                );
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
