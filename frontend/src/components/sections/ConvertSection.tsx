import { useState, useCallback, useEffect, useRef } from "react";
import { useDropzone } from "react-dropzone";
import { useTranslation } from "react-i18next";
import { Upload, Download, Check, FileStack, Trash2, Archive, Zap as ZapIcon, Image as FileIcon, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "react-hot-toast";
import axios from "axios";
import { motion, AnimatePresence } from "framer-motion";
import JSZip from "jszip";
import { createImagePreview, IMAGE_DROP_ACCEPT } from "@/lib/imagePreview";
import { useImageWorkspaceBridge } from "@/lib/imageWorkspace";

interface ConvertItem {
  id: string;
  file: File;
  status: 'idle' | 'processing' | 'completed' | 'error';
  progress: number;
  previewUrl: string;
  resultBlob?: Blob;
  resultUrl?: string;
  newName?: string;
  size?: number;
  resultFormat?: string;
}

interface ConvertSectionProps {
  onComplete: (items: { id: string; url: string; originalName: string; newName: string; size: number }[]) => void;
}

export function ConvertSection({ onComplete }: ConvertSectionProps) {
  const { t } = useTranslation();
  const [items, setItems] = useState<ConvertItem[]>([]);
  const [targetFormat, setTargetFormat] = useState("JPG");
  const [isProcessingAll, setIsProcessingAll] = useState(false);
  
  const urlsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const urls = urlsRef.current;
    return () => {
      urls.forEach(url => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, []);

  // createUrl tracks transient blobs (previews, zip downloads) that are
  // revoked when the section unmounts. Result blobs are created with a plain
  // URL.createObjectURL so they survive tab switches and stay usable from the
  // history list (B17).
  const createUrl = (blob: Blob | File) => {
    const url = URL.createObjectURL(blob);
    urlsRef.current.add(url);
    return url;
  };

  const addLocalFiles = useCallback(async (acceptedFiles: File[]) => {
    const newItems: ConvertItem[] = acceptedFiles.map(file => ({
      id: Math.random().toString(36).substring(7),
      file,
      status: 'idle' as const,
      progress: 0,
      previewUrl: ""
    }));
    setItems(prev => [...prev, ...newItems]);

    newItems.forEach(async (item) => {
      try {
        const preview = await createImagePreview(item.file, 120);
        const url = typeof preview === "string" ? preview : createUrl(preview);
        setItems(prev => prev.map(p => p.id === item.id ? { ...p, previewUrl: url } : p));
      } catch (error) {
        console.error("Preview failed", error);
      }
    });
  }, []);

  const { publishFiles } = useImageWorkspaceBridge("convert", addLocalFiles);
  const onDrop = useCallback((acceptedFiles: File[]) => {
    publishFiles(acceptedFiles);
    void addLocalFiles(acceptedFiles);
  }, [addLocalFiles, publishFiles]);

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: IMAGE_DROP_ACCEPT,
    multiple: true
  });

  const removeItem = (id: string) => {
    const item = items.find(i => i.id === id);
    // Only revoke the transient preview; the result blob is owned by history
    // (revoked on history remove/clear) so we must not invalidate it here (B17).
    if (item?.previewUrl && !item.previewUrl.startsWith('data:')) URL.revokeObjectURL(item.previewUrl);
    setItems(prev => prev.filter(i => i.id !== id));
  };

  const clearItems = () => {
    items.forEach(item => {
      if (item.previewUrl && !item.previewUrl.startsWith('data:')) URL.revokeObjectURL(item.previewUrl);
    });
    setItems([]);
  };

  const handleConvertAll = async () => {
    if (items.length === 0) return;
    setIsProcessingAll(true);
    const completedItems: { id: string; url: string; originalName: string; newName: string; size: number }[] = [];
    
    // The rembg daemon processes requests serially, so batching more than one
    // in flight only holds extra connections/memory without improving
    // throughput (O19).
    const concurrencyLimit = 1;
    const selectedFormat = targetFormat.toLowerCase();
    const queue = [...items.filter(i => i.status !== 'completed' || i.resultFormat !== selectedFormat)];
    
    const processItem = async (item: ConvertItem) => {
      setItems(prev => prev.map((it) => it.id === item.id ? { ...it, status: 'processing', progress: 0 } : it));

      const formData = new FormData();
      formData.append("file", item.file);
      formData.append("format", targetFormat.toLowerCase());

      try {
        const response = await axios.post("/api/convert", formData, {
          responseType: 'blob',
          onUploadProgress: (progressEvent) => {
            const percentCompleted = Math.round((progressEvent.loaded * 100) / (progressEvent.total || 1));
            setItems(prev => prev.map((it) => it.id === item.id ? { ...it, progress: percentCompleted } : it));
          }
        });
        
        const blob = response.data as Blob;
        // Result URL is intentionally NOT tracked by urlsRef so it survives
        // unmount and remains usable from history (B17).
        const url = URL.createObjectURL(blob);
        const lastDotIndex = item.file.name.lastIndexOf('.');
        const baseName = lastDotIndex !== -1 ? item.file.name.substring(0, lastDotIndex) : item.file.name;
        const newName = `${baseName}.${targetFormat.toLowerCase()}`;
        
        const newItem = {
          id: Math.random().toString(36).substring(7),
          url: url,
          originalName: item.file.name,
          newName: newName,
          size: blob.size,
          resultFormat: selectedFormat,
        };
        completedItems.push(newItem);

        setItems(prev => prev.map((it) => it.id === item.id ? {
          ...it,
          status: 'completed',
          resultBlob: blob,
          resultUrl: url,
          newName: newName,
          size: blob.size,
          resultFormat: selectedFormat,
        } : it));
      } catch {
        toast.error(`Fail: ${item.file.name}`);
        setItems(prev => prev.map((it) => it.id === item.id ? { ...it, status: 'error' } : it));
      }
    };

    while (queue.length > 0) {
      const batch = queue.splice(0, concurrencyLimit);
      await Promise.all(batch.map((item) => processItem(item)));
    }

    if (completedItems.length > 0) {
      toast.success(t('toast.convert.success'));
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
    const link = document.createElement('a');
    link.href = url;
    link.download = `converted_${Date.now()}.zip`;
    link.click();
  };

  const hasCompleted = items.some(item => item.status === 'completed');
  const needsProcessing = items.some(item => item.status !== 'completed' || item.resultFormat !== targetFormat.toLowerCase());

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
          <h3 className="text-xl font-black text-zinc-900 tracking-tight">{t('convert.dropzone.idle')}</h3>
          <p className="text-[10px] text-zinc-400 mt-2 font-bold uppercase tracking-[0.2em]">{t('convert.dropzone.sub')}</p>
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
                {needsProcessing && !isProcessingAll && (
                  <Button 
                    onClick={handleConvertAll}
                    className="h-10 px-6 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-black uppercase text-[10px] tracking-widest shadow-lg shadow-indigo-100 transition-all active:scale-95 group"
                  >
                    <ZapIcon className="w-3.5 h-3.5 mr-2 group-hover:animate-pulse" />
                    Convert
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
                <button onClick={clearItems} className="p-2.5 rounded-lg bg-zinc-100 text-zinc-400 hover:bg-red-50 hover:text-red-500 transition-all">
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
            
            <div className="grid gap-3 max-h-[300px] overflow-y-auto pr-2 custom-scrollbar">
              {items.map((item) => (
                <motion.div 
                  key={item.id}
                  layout
                  className="flex items-center gap-4 p-3.5 rounded-2xl bg-white border border-zinc-100 shadow-sm group hover:border-indigo-100 transition-all duration-300 relative overflow-hidden"
                >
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
                         <>
                           <ChevronRight className="w-3 h-3 text-zinc-300" />
                           <p className="text-[10px] text-indigo-600 font-black uppercase tracking-tighter bg-indigo-50 px-2 py-0.5 rounded-md">
                             {(item.size! / 1024 / 1024).toFixed(1)} MB
                           </p>
                         </>
                       )}
                       {item.status === 'processing' && (
                         <span className="text-[9px] font-black text-indigo-500 uppercase tracking-widest animate-pulse">
                           {item.progress < 100 ? `Uploading ${item.progress}%` : 'Processing Engine...'}
                         </span>
                       )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {item.status === 'completed' && item.resultUrl && (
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
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="flex flex-col md:flex-row items-center gap-6 p-8 rounded-[1.5rem] bg-zinc-50/30 border border-zinc-200/20">
        <div className="flex-1 w-full space-y-3">
          <label className="text-[9px] font-black text-zinc-400 uppercase tracking-[0.2em] ml-1 block">Target Format</label>
          <div className="flex flex-wrap gap-2">
            {['JPG', 'PNG', 'WEBP', 'AVIF'].map(format => (
              <button
                key={format}
                onClick={() => setTargetFormat(format)}
                className={`
                  px-6 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all
                  ${targetFormat === format 
                    ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-100 scale-105' 
                    : 'bg-white text-zinc-400 border border-zinc-100 hover:border-indigo-200 hover:text-zinc-600'}
                `}
              >
                {format}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
