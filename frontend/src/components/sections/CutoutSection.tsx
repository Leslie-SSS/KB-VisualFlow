import { useState, useCallback, useEffect, useRef } from "react";
import { useDropzone } from "react-dropzone";
import { useTranslation } from "react-i18next";
import {
  Archive,
  Check,
  Download,
  FileStack,
  Image as FileIcon,
  Layers,
  Loader2,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Zap as ZapIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "react-hot-toast";
import axios from "axios";
import { motion, AnimatePresence } from "framer-motion";
import JSZip from "jszip";

type CutoutStatus = "idle" | "processing" | "completed" | "error";
type CutoutBackground = "transparent" | "white";
type CutoutModel = "birefnet-general" | "isnet-general-use";

interface CutoutItem {
  file: File;
  id: string;
  status: CutoutStatus;
  progress: number;
  previewUrl: string;
  resultBlob?: Blob;
  resultUrl?: string;
  newName?: string;
  size?: number;
  resultBackground?: CutoutBackground;
  resultModel?: CutoutModel;
}

interface CutoutSectionProps {
  onComplete: (items: { id: string; url: string; originalName: string; newName: string; size: number }[]) => void;
}

const getBaseName = (name: string) => {
  const lastDot = name.lastIndexOf(".");
  return lastDot === -1 ? name : name.slice(0, lastDot);
};

export function CutoutSection({ onComplete }: CutoutSectionProps) {
  const { t } = useTranslation();
  const [items, setItems] = useState<CutoutItem[]>([]);
  const [background, setBackground] = useState<CutoutBackground>("transparent");
  const [model, setModel] = useState<CutoutModel>("birefnet-general");
  const [isProcessingAll, setIsProcessingAll] = useState(false);

  const urlsRef = useRef<Set<string>>(new Set());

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
    const newItems: CutoutItem[] = acceptedFiles.map(file => ({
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

  const removeItem = (id: string) => {
    const item = items.find(i => i.id === id);
    if (item?.previewUrl && !item.previewUrl.startsWith("data:")) URL.revokeObjectURL(item.previewUrl);
    if (item?.resultUrl) URL.revokeObjectURL(item.resultUrl);
    setItems(prev => prev.filter(item => item.id !== id));
  };

  const clearItems = () => {
    items.forEach(item => {
      if (item.previewUrl && !item.previewUrl.startsWith("data:")) URL.revokeObjectURL(item.previewUrl);
      if (item.resultUrl) URL.revokeObjectURL(item.resultUrl);
    });
    setItems([]);
  };

  const needsProcessing = items.some(item =>
    item.status !== "completed" ||
    item.resultBackground !== background ||
    item.resultModel !== model
  );

  const handleCutoutAll = async () => {
    if (items.length === 0) return;

    setIsProcessingAll(true);
    const completedItems: { id: string; url: string; originalName: string; newName: string; size: number }[] = [];
    const queue = items.filter(item =>
      item.status !== "completed" ||
      item.resultBackground !== background ||
      item.resultModel !== model
    );

    const processItem = async (item: CutoutItem) => {
      setItems(prev => prev.map(p => p.id === item.id ? { ...p, status: "processing", progress: 0 } : p));

      const formData = new FormData();
      formData.append("file", item.file);
      formData.append("background", background);
      formData.append("model", model);

      try {
        const response = await axios.post("/api/cutout", formData, {
          responseType: "blob",
          onUploadProgress: (progressEvent) => {
            const percent = Math.round((progressEvent.loaded * 70) / (progressEvent.total || 1));
            setItems(prev => prev.map(p => p.id === item.id ? { ...p, progress: Math.min(percent, 70) } : p));
          },
        });

        const blob = new Blob([response.data], { type: "image/png" });
        const url = createUrl(blob);
        const suffix = background === "white" ? "white-bg" : "transparent";
        const newName = `${getBaseName(item.file.name)}-${suffix}.png`;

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
          resultBackground: background,
          resultModel: model,
        } : p));
      } catch (error) {
        console.error("Cutout failed:", error);
        setItems(prev => prev.map(p => p.id === item.id ? { ...p, status: "error" } : p));
        toast.error(`Fail: ${item.file.name}`);
      }
    };

    for (const item of queue) {
      await processItem(item);
    }

    if (completedItems.length > 0) {
      toast.success(t("toast.cutout.success"));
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
    link.download = `cutout_images_${Date.now()}.zip`;
    link.click();
  };

  const hasCompleted = items.some(item => item.status === "completed");
  const backgroundOptions: { value: CutoutBackground; icon: typeof Layers; label: string }[] = [
    { value: "transparent", icon: Layers, label: t("cutout.background.transparent") },
    { value: "white", icon: Square, label: t("cutout.background.white") },
  ];
  const modelOptions: { value: CutoutModel; label: string }[] = [
    { value: "birefnet-general", label: t("cutout.model.studio") },
    { value: "isnet-general-use", label: t("cutout.model.fast") },
  ];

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
          <h3 className="text-xl font-black text-zinc-900 tracking-tight">{t("cutout.dropzone.idle")}</h3>
          <p className="text-[10px] text-zinc-400 mt-2 font-bold uppercase tracking-[0.2em]">{t("cutout.dropzone.sub")}</p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="p-5 rounded-[1.5rem] bg-zinc-50/40 border border-zinc-200/30 space-y-3">
          <label className="text-[9px] font-black text-zinc-400 uppercase tracking-[0.2em] ml-1 block">{t("cutout.background")}</label>
          <div className="grid grid-cols-2 gap-2">
            {backgroundOptions.map(option => {
              const Icon = option.icon;
              return (
                <button
                  key={option.value}
                  onClick={() => setBackground(option.value)}
                  className={`
                    h-11 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all flex items-center justify-center gap-2
                    ${background === option.value
                      ? "bg-indigo-600 text-white shadow-lg shadow-indigo-100"
                      : "bg-white text-zinc-400 border border-zinc-100 hover:border-indigo-200 hover:text-zinc-700"}
                  `}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="p-5 rounded-[1.5rem] bg-zinc-50/40 border border-zinc-200/30 space-y-3">
          <label className="text-[9px] font-black text-zinc-400 uppercase tracking-[0.2em] ml-1 block">{t("cutout.model")}</label>
          <div className="grid grid-cols-2 gap-2">
            {modelOptions.map(option => (
              <button
                key={option.value}
                onClick={() => setModel(option.value)}
                className={`
                  h-11 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all flex items-center justify-center gap-2
                  ${model === option.value
                    ? "bg-zinc-900 text-white shadow-lg shadow-zinc-200"
                    : "bg-white text-zinc-400 border border-zinc-100 hover:border-zinc-300 hover:text-zinc-700"}
                `}
              >
                {option.value === "birefnet-general" ? <Sparkles className="w-3.5 h-3.5" /> : <ZapIcon className="w-3.5 h-3.5" />}
                {option.label}
              </button>
            ))}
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
                    onClick={handleCutoutAll}
                    className="h-10 px-6 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-black uppercase text-[10px] tracking-widest shadow-lg shadow-indigo-100 transition-all active:scale-95 group"
                  >
                    <Sparkles className="w-3.5 h-3.5 mr-2 group-hover:animate-pulse" />
                    {t("cutout.button")}
                  </Button>
                )}
                {isProcessingAll && (
                  <Button disabled className="h-10 px-6 rounded-xl bg-indigo-600 text-white font-black uppercase text-[10px] tracking-widest">
                    <Loader2 className="w-3.5 h-3.5 mr-2 animate-spin" />
                    {t("cutout.processing")}
                  </Button>
                )}
                {hasCompleted && (
                  <Button
                    onClick={handleDownloadAll}
                    variant="outline"
                    className="h-10 px-6 rounded-xl border-2 border-emerald-500 text-emerald-600 hover:bg-emerald-50 font-black uppercase text-[10px] tracking-widest transition-all"
                  >
                    <Archive className="w-3.5 h-3.5 mr-2" />
                    {t("cutout.download")}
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
                const showChecker = item.status === "completed" && item.resultBackground === "transparent";

                return (
                  <motion.div
                    key={item.id}
                    layout
                    className="flex items-center gap-4 p-3.5 rounded-2xl bg-white border border-zinc-100 shadow-sm group hover:border-indigo-100 transition-all duration-300 relative overflow-hidden"
                  >
                    <div
                      className="w-14 h-14 rounded-xl overflow-hidden border border-zinc-100 flex-shrink-0 relative bg-zinc-50"
                      style={showChecker ? {
                        backgroundImage: "linear-gradient(45deg, #e4e4e7 25%, transparent 25%), linear-gradient(-45deg, #e4e4e7 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e4e4e7 75%), linear-gradient(-45deg, transparent 75%, #e4e4e7 75%)",
                        backgroundSize: "14px 14px",
                        backgroundPosition: "0 0, 0 7px, 7px -7px, -7px 0px",
                      } : undefined}
                    >
                      {displayUrl ? (
                        <img src={displayUrl} alt={item.file.name} className="w-full h-full object-contain" />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center animate-pulse">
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
                        {item.status === "processing" && (
                          <span className="text-[9px] font-black text-indigo-500 uppercase tracking-widest animate-pulse">
                            {item.progress < 70 ? `Uploading ${item.progress}%` : t("cutout.ai")}
                          </span>
                        )}
                        {item.status === "completed" && (
                          <span className="text-[9px] font-black text-emerald-600 uppercase tracking-widest bg-emerald-50 px-2 py-0.5 rounded">
                            {(item.size! / 1024 / 1024).toFixed(1)} MB
                          </span>
                        )}
                        {item.status === "error" && (
                          <span className="text-[9px] font-black text-red-500 uppercase tracking-widest bg-red-50 px-2 py-0.5 rounded">
                            {t("cutout.error")}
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
