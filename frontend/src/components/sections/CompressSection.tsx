import { useState, useCallback, useEffect, useRef } from "react";
import { useDropzone } from "react-dropzone";
import { useTranslation } from "react-i18next";
import { Upload, Download, Loader2, Check, FileStack, Trash2, Sliders, Archive, Image as FileIcon, X, ChevronRight, Gauge, Zap as ZapIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { Input } from "@/components/ui/input";
import { toast } from "react-hot-toast";
import axios from "axios";
import { motion, AnimatePresence } from "framer-motion";
import JSZip from "jszip";

interface CompressItem {
  file: File;
  id: string;
  status: 'idle' | 'processing' | 'completed' | 'error';
  progress: number;
  previewUrl: string;
  resultBlob?: Blob;
  resultUrl?: string;
  size?: number;
}

interface CompressSectionProps {
  onComplete: (items: { id: string; url: string; originalName: string; newName: string; size: number }[]) => void;
}

export function CompressSection({ onComplete }: CompressSectionProps) {
  const { t } = useTranslation();
  const [items, setItems] = useState<CompressItem[]>([]);
  const [quality, setQuality] = useState(75);
  const [scale, setScale] = useState(100);
  const [isProcessingAll, setIsProcessingAll] = useState(false);

  const urlsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    return () => {
      urlsRef.current.forEach(url => URL.revokeObjectURL(url));
      urlsRef.current.clear();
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
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        const max = 120;
        let w = img.width;
        let h = img.height;
        if (w > h) {
          if (w > max) { h *= max / w; w = max; }
        } else {
          if (h > max) { w *= max / h; h = max; }
        }
        canvas.width = w;
        canvas.height = h;
        ctx?.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        resolve(canvas.toDataURL('image/jpeg', 0.7));
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        resolve("");
      };
      img.src = url;
    });
  };

  const onDrop = useCallback(async (acceptedFiles: File[]) => {
    const newItems: CompressItem[] = acceptedFiles.map(file => ({
      file,
      id: Math.random().toString(36).substring(7),
      status: 'idle' as const,
      progress: 0,
      previewUrl: ""
    }));

    setItems(prev => [...prev, ...newItems]);

    newItems.forEach(async (item) => {
      const isHeic = item.file.name.toLowerCase().endsWith(".heic") || item.file.name.toLowerCase().endsWith(".heif");
      
      if (isHeic) {
        const formData = new FormData();
        formData.append("file", item.file);
        try {
          const res = await axios.post("/api/thumbnail", formData, { responseType: 'blob' });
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
    accept: { 'image/*': [], '.heic': [], '.heif': [] },
    multiple: true
  });

  const removeItem = (id: string) => {
    const item = items.find(i => i.id === id);
    if (item) {
      if (item.previewUrl && !item.previewUrl.startsWith('data:')) URL.revokeObjectURL(item.previewUrl);
      if (item.resultUrl) URL.revokeObjectURL(item.resultUrl);
    }
    setItems(prev => prev.filter(item => item.id !== id));
  };

  const handleCompressAll = async () => {
    if (items.length === 0) return;

    setIsProcessingAll(true);
    const completedItems: { id: string; url: string; originalName: string; newName: string; size: number }[] = [];
    
    const concurrencyLimit = 2;
    
    const processItem = async (item: CompressItem) => {
      setItems(prev => prev.map(p => p.id === item.id ? { ...p, status: 'processing', progress: 0 } : p));

      const formData = new FormData();
      formData.append("file", item.file);
      formData.append("quality", quality.toString());
      formData.append("scale", (scale / 100).toString());

      try {
        const response = await axios.post("/api/compress", formData, {
          responseType: 'blob',
          onUploadProgress: (progressEvent) => {
            const percentCompleted = Math.round((progressEvent.loaded * 100) / (progressEvent.total || 1));
            setItems(prev => prev.map(p => p.id === item.id ? { ...p, progress: percentCompleted } : p));
          }
        });
        
        const blob = new Blob([response.data]);
        const url = createUrl(blob);
        
        const newItem = {
          id: Math.random().toString(36).substring(7),
          url: url,
          originalName: item.file.name,
          newName: item.file.name,
          size: blob.size
        };

        completedItems.push(newItem);

        setItems(prev => prev.map(p => p.id === item.id ? { 
          ...p, 
          status: 'completed', 
          resultBlob: blob, 
          resultUrl: url, 
          size: blob.size 
        } : p));
      } catch (error: any) {
        console.error("Compression failed:", error);
        setItems(prev => prev.map(p => p.id === item.id ? { ...p, status: 'error' } : p));
        toast.error(`Fail: ${item.file.name}`);
      }
    };

    const queue = [...items.filter(i => i.status !== 'completed')];
    while (queue.length > 0) {
      const batch = queue.splice(0, concurrencyLimit);
      await Promise.all(batch.map(item => processItem(item)));
    }

    if (completedItems.length > 0) {
      toast.success(t('toast.compress.success'));
      onComplete(completedItems);
    }
    setIsProcessingAll(false);
  };

  const handleDownloadAll = async () => {
    const completed = items.filter(item => item.status === 'completed' && item.resultBlob);
    if (completed.length === 0) return;

    if (completed.length === 1) {
      const link = document.createElement('a');
      link.href = completed[0].resultUrl!;
      link.download = `compressed-${completed[0].file.name}`;
      link.click();
      return;
    }

    const zip = new JSZip();
    completed.forEach(item => {
      zip.file(`compressed-${item.file.name}`, item.resultBlob!);
    });

    const content = await zip.generateAsync({ type: "blob" });
    const url = createUrl(content);
    const link = document.createElement('a');
    link.href = url;
    link.download = `compressed_images_${Date.now()}.zip`;
    link.click();
  };

  const hasCompleted = items.some(item => item.status === 'completed');

  return (
    <div className="space-y-8">
      <div 
        {...getRootProps()} 
        className={`
          border-2 border-dashed rounded-[2rem] p-12 text-center transition-all cursor-pointer group relative overflow-hidden
          ${isDragActive ? 'border-indigo-500 bg-indigo-50/30' : 'border-zinc-200 hover:border-indigo-200 hover:bg-zinc-50/30'}
          ${items.length > 0 ? 'py-8 border-indigo-100 bg-indigo-50/10' : ''}
        `}
      >
        <input {...getInputProps()} />
        <div className="flex flex-col items-center relative z-10">
          <div className={`w-14 h-14 rounded-2xl flex items-center justify-center mb-4 transition-all duration-500 ${items.length > 0 ? 'bg-indigo-600 shadow-xl' : 'bg-zinc-100'}`}>
            <Upload className={items.length > 0 ? 'text-white w-6 h-6' : 'text-zinc-400 w-6 h-6'} />
          </div>
          <h3 className="text-xl font-black text-zinc-900 tracking-tight">{t('compress.dropzone.idle')}</h3>
          <p className="text-[10px] text-zinc-400 mt-2 font-bold uppercase tracking-[0.2em]">{t('compress.dropzone.sub')}</p>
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
            <div className="flex justify-between items-center px-2">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center">
                   <FileStack className="w-4 h-4 text-white" />
                </div>
                <span className="text-[10px] font-black text-zinc-900 uppercase tracking-widest">{items.length} Files</span>
              </div>
              <div className="flex items-center gap-3">
                {!hasCompleted && !isProcessingAll && (
                  <Button 
                    onClick={handleCompressAll}
                    className="h-10 px-6 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-black uppercase text-[10px] tracking-widest shadow-lg shadow-indigo-100 transition-all active:scale-95 group"
                  >
                    <ZapIcon className="w-3.5 h-3.5 mr-2 group-hover:animate-pulse" />
                    Compress
                  </Button>
                )}
                {hasCompleted && (
                  <Button 
                    onClick={handleDownloadAll}
                    variant="outline"
                    className="h-10 px-6 rounded-xl border-2 border-emerald-500 text-emerald-600 hover:bg-emerald-50 font-black uppercase text-[10px] tracking-widest transition-all"
                  >
                    <Archive className="w-3.5 h-3.5 mr-2" />
                    Download
                  </Button>
                )}
                <button onClick={() => setItems([])} className="p-2.5 rounded-lg bg-zinc-100 text-zinc-400 hover:bg-red-50 hover:text-red-500 transition-all">
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
            
            <div className="grid gap-3 max-h-[300px] overflow-y-auto pr-2 custom-scrollbar">
              {items.map((item, idx) => (
                <motion.div 
                  key={item.id}
                  layout
                  className="flex items-center gap-4 p-3.5 rounded-2xl bg-white border border-zinc-100 shadow-sm group hover:border-indigo-100 transition-all duration-300 relative overflow-hidden"
                >
                  {item.status === 'processing' && (
                    <div className="absolute bottom-0 left-0 h-0.5 bg-indigo-500 transition-all duration-300" style={{ width: `${item.progress}%` }} />
                  )}
                  
                  <div className="w-12 h-12 rounded-xl overflow-hidden bg-zinc-50 border border-zinc-100 flex-shrink-0 relative">
                    {item.previewUrl ? (
                      <img src={item.previewUrl} alt={item.file.name} className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center animate-pulse">
                        <FileIcon className="w-5 h-5 text-zinc-200" />
                      </div>
                    )}
                    {item.status === 'completed' && (
                      <div className="absolute inset-0 bg-emerald-500/20 flex items-center justify-center backdrop-blur-[1px]">
                        <Check className="w-5 h-5 text-emerald-600" />
                      </div>
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-black text-zinc-900 truncate tracking-tight">{item.file.name}</p>
                    <div className="flex items-center gap-2 mt-1">
                       <span className="text-[9px] text-zinc-400 font-bold uppercase tracking-tight bg-zinc-50 px-1.5 py-0.5 rounded">
                         {(item.file.size / 1024 / 1024).toFixed(1)}MB
                       </span>
                       {item.status === 'completed' && (
                         <span className="text-[9px] text-indigo-600 font-black uppercase tracking-tight bg-indigo-50 px-1.5 py-0.5 rounded">
                           {(item.size! / 1024 / 1024).toFixed(1)}MB
                         </span>
                       )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {item.status === 'completed' && item.resultUrl && (
                      <Button size="icon" variant="ghost" className="h-8 w-8 rounded-lg hover:bg-emerald-50 hover:text-emerald-600 transition-all" asChild>
                        <a href={item.resultUrl} download={`compressed-${item.file.name}`}>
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
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      <div className="flex flex-col md:flex-row items-center gap-6 p-8 rounded-[1.5rem] bg-zinc-50/30 border border-zinc-200/20">
        <div className="flex-1 w-full space-y-3">
          <label className="text-[9px] font-black text-zinc-400 uppercase tracking-[0.2em] ml-1 block">{t('compress.quality')}</label>
          <div className="flex items-center gap-6">
            <Slider 
              value={[quality]} 
              onValueChange={([v]) => setQuality(v)} 
              max={100} 
              step={1} 
              className="flex-1"
            />
            <span className="text-[10px] font-black text-zinc-900 w-8 tabular-nums">{quality}%</span>
          </div>
        </div>
        <div className="h-10 w-px bg-zinc-200/50 hidden md:block" />
        <div className="flex-1 w-full space-y-3">
          <label className="text-[9px] font-black text-zinc-400 uppercase tracking-[0.2em] ml-1 block">{t('compress.scale')}</label>
          <div className="flex items-center gap-6">
            <Slider 
              value={[scale]} 
              onValueChange={([v]) => setScale(v)} 
              min={10}
              max={100} 
              step={5} 
              className="flex-1"
            />
            <span className="text-[10px] font-black text-zinc-900 w-8 tabular-nums">{scale}%</span>
          </div>
        </div>
      </div>
    </div>
  );
}
