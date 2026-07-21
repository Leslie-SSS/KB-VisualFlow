import { useState, useCallback, useEffect, useRef } from "react";
import { useDropzone } from "react-dropzone";
import { useTranslation } from "react-i18next";
import { Upload, Download, Trash2, X, GripVertical, LayoutGrid } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { toast } from "react-hot-toast";
import { motion, AnimatePresence, Reorder } from "framer-motion";
import { createCanvasImageSource, IMAGE_DROP_ACCEPT } from "@/lib/imagePreview";
import { useImageWorkspaceBridge } from "@/lib/imageWorkspace";

interface PuzzleItem {
  id: string;
  file: File;
  previewUrl: string;
}

interface PuzzleSectionProps {
  onComplete: (items: { id: string; url: string; originalName: string; newName: string; size: number }[]) => void;
}

export function PuzzleSection({ onComplete }: PuzzleSectionProps) {
  const { t } = useTranslation();
  const [items, setItems] = useState<PuzzleItem[]>([]);
  const [columns, setColumns] = useState(2);
  const [gap, setGap] = useState(16);
  const padding = 16;
  const [radius, setRadius] = useState(12);
  const [isExporting, setIsExporting] = useState(false);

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

  const addLocalFiles = useCallback((acceptedFiles: File[]) => {
    const newItems: PuzzleItem[] = acceptedFiles.map(file => ({
      id: Math.random().toString(36).substring(7),
      file,
      previewUrl: createUrl(file),
    }));
    setItems(prev => [...prev, ...newItems]);

    // Verify actual browser decodability instead of guessing from the suffix.
    // Unsupported camera/container formats transparently get a large,
    // autorotated server-generated JPEG working copy for canvas export.
    newItems.forEach(async item => {
      try {
        const source = await createCanvasImageSource(item.file, 2400);
        const previewUrl = createUrl(source);
        setItems(prev => prev.map(current => {
          if (current.id !== item.id) return current;
          URL.revokeObjectURL(current.previewUrl);
          urlsRef.current.delete(current.previewUrl);
          return { ...current, previewUrl };
        }));
      } catch (error) {
        console.error("Preview conversion failed", error);
      }
    });
  }, []);

  const { publishFiles } = useImageWorkspaceBridge("puzzle", addLocalFiles);
  const onDrop = useCallback((acceptedFiles: File[]) => {
    publishFiles(acceptedFiles);
    addLocalFiles(acceptedFiles);
  }, [addLocalFiles, publishFiles]);

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: IMAGE_DROP_ACCEPT,
    multiple: true
  });

  const removeItem = (id: string) => {
    setItems(prev => {
      const item = prev.find(i => i.id === id);
      if (item) URL.revokeObjectURL(item.previewUrl);
      return prev.filter(i => i.id !== id);
    });
  };

  const clearItems = () => {
    items.forEach(item => {
      URL.revokeObjectURL(item.previewUrl);
      urlsRef.current.delete(item.previewUrl);
    });
    setItems([]);
  };

  const handleExport = async () => {
    if (items.length === 0) return;
    setIsExporting(true);

    try {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error("Canvas context failed");

      const loadedImages = await Promise.all(items.map(item => {
        return new Promise<HTMLImageElement>((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = reject;
          img.src = item.previewUrl;
        });
      }));

      // High quality export size
      const cellWidth = 1200;
      const cellHeight = 1200;
      
      const rows = Math.ceil(items.length / columns);
      const totalWidth = cellWidth * columns + gap * (columns - 1) + padding * 2;
      const totalHeight = cellHeight * rows + gap * (rows - 1) + padding * 2;

      // Guard against browser canvas limits. Most engines cap a single
      // dimension (~16384px) and the total pixel area; exceeding them makes
      // toBlob() silently fail (B19/O15).
      const MAX_DIM = 16384;
      const MAX_AREA = 150 * 1024 * 1024; // ~150M pixels, comfortably under limits
      if (totalWidth > MAX_DIM || totalHeight > MAX_DIM || totalWidth * totalHeight > MAX_AREA) {
        toast.error(t('puzzle.export.tooLarge'));
        setIsExporting(false);
        return;
      }

      canvas.width = totalWidth;
      canvas.height = totalHeight;

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, totalWidth, totalHeight);

      loadedImages.forEach((img, i) => {
        const row = Math.floor(i / columns);
        const col = i % columns;
        const x = padding + col * (cellWidth + gap);
        const y = padding + row * (cellHeight + gap);

        ctx.save();
        
        // Draw rounded corners
        if (radius > 0) {
          const r = (radius / 100) * cellWidth; // proportional radius
          ctx.beginPath();
          ctx.moveTo(x + r, y);
          ctx.lineTo(x + cellWidth - r, y);
          ctx.quadraticCurveTo(x + cellWidth, y, x + cellWidth, y + r);
          ctx.lineTo(x + cellWidth, y + cellHeight - r);
          ctx.quadraticCurveTo(x + cellWidth, y + cellHeight, x + cellWidth - r, y + cellHeight);
          ctx.lineTo(x + r, y + cellHeight);
          ctx.quadraticCurveTo(x, y + cellHeight, x, y + cellHeight - r);
          ctx.lineTo(x, y + r);
          ctx.quadraticCurveTo(x, y, x + r, y);
          ctx.closePath();
          ctx.clip();
        }

        // Cover logic
        const imgRatio = img.naturalWidth / img.naturalHeight;
        const targetRatio = cellWidth / cellHeight;
        let sw, sh, sx, sy;
        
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

        ctx.drawImage(img, sx, sy, sw, sh, x, y, cellWidth, cellHeight);
        ctx.restore();
      });

      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(result => result ? resolve(result) : reject(new Error("Canvas export failed")), 'image/jpeg', 0.95);
      });
      // Result URL must survive component unmount (tab switch) so it stays valid
      // in History; do NOT add it to urlsRef (which is revoked on unmount).
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `kb_puzzle_${Date.now()}.jpg`;
      link.click();

      onComplete([{
        id: Math.random().toString(36).substring(7),
        url,
        originalName: "puzzle.jpg",
        newName: "puzzle.jpg",
        size: blob.size
      }]);

      toast.success(t('toast.export.success'));

    } catch (error) {
      console.error(error);
      toast.error(t('toast.export.fail'));
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Dropzone */}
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
          <h3 className="text-xl font-black text-zinc-900 tracking-tight">
            {items.length > 0 ? t('puzzle.dropzone.more') : t('puzzle.dropzone.idle')}
          </h3>
          <p className="text-[10px] text-zinc-400 mt-2 font-bold uppercase tracking-[0.2em]">
            {t('puzzle.dropzone.sub')}
          </p>
        </div>
      </div>

      <AnimatePresence>
        {items.length > 0 && (
          <motion.div 
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="space-y-6"
          >
            {/* Split View: Left Controls, Right Preview */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
               {/* Controls & Order Management */}
               <div className="lg:col-span-4 space-y-6">
                  {/* Settings */}
                  <div className="p-6 rounded-[2rem] bg-white border border-zinc-100 shadow-sm space-y-6">
                    <div className="space-y-3">
                      <label className="text-[9px] font-black text-zinc-400 uppercase tracking-[0.2em] ml-1 block">{t('puzzle.cols')}</label>
                      <div className="flex items-center gap-4">
                        <Slider value={[columns]} onValueChange={([v]) => setColumns(v)} min={1} max={5} step={1} className="flex-1" />
                        <span className="text-[10px] font-black text-zinc-900 w-4 tabular-nums">{columns}</span>
                      </div>
                    </div>
                    <div className="space-y-3">
                      <label className="text-[9px] font-black text-zinc-400 uppercase tracking-[0.2em] ml-1 block">{t('puzzle.gap')}</label>
                      <div className="flex items-center gap-4">
                        <Slider value={[gap]} onValueChange={([v]) => setGap(v)} min={0} max={50} step={2} className="flex-1" />
                        <span className="text-[10px] font-black text-zinc-900 w-8 tabular-nums">{gap}px</span>
                      </div>
                    </div>
                    <div className="space-y-3">
                      <label className="text-[9px] font-black text-zinc-400 uppercase tracking-[0.2em] ml-1 block">{t('puzzle.radius')}</label>
                      <div className="flex items-center gap-4">
                        <Slider value={[radius]} onValueChange={([v]) => setRadius(v)} min={0} max={50} step={2} className="flex-1" />
                        <span className="text-[10px] font-black text-zinc-900 w-8 tabular-nums">{radius}px</span>
                      </div>
                    </div>
                  </div>

                  {/* Order Management - Stable Reordering */}
                  <div className="p-6 rounded-[2rem] bg-zinc-50 border border-zinc-100 space-y-4">
                    <div className="flex items-center justify-between px-1">
                       <span className="text-[10px] font-black text-zinc-500 uppercase tracking-widest">{t('puzzle.order', { defaultValue: 'Order Management' })}</span>
                       <span className="text-[10px] font-bold text-zinc-400">{items.length} items</span>
                    </div>
                    <Reorder.Group 
                      axis="y" 
                      values={items} 
                      onReorder={setItems} 
                      className="space-y-2 max-h-[320px] overflow-y-auto pr-2 custom-scrollbar"
                    >
                      {items.map((item) => (
                        <Reorder.Item 
                          key={item.id} 
                          value={item}
                          className="flex items-center gap-3 p-2 bg-white rounded-xl border border-zinc-200/50 cursor-grab active:cursor-grabbing hover:border-indigo-200 transition-colors"
                        >
                          <GripVertical className="w-3.5 h-3.5 text-zinc-300" />
                          <div className="w-10 h-10 rounded-lg overflow-hidden flex-shrink-0 bg-zinc-100">
                             <img src={item.previewUrl} className="w-full h-full object-cover" />
                          </div>
                          <span className="text-[10px] font-bold text-zinc-500 truncate flex-1">
                             {item.file.name}
                          </span>
                          <button 
                            onClick={() => removeItem(item.id)}
                            className="p-1.5 hover:bg-red-50 text-zinc-300 hover:text-red-500 rounded-lg transition-colors"
                          >
                             <X className="w-3.5 h-3.5" />
                          </button>
                        </Reorder.Item>
                      ))}
                    </Reorder.Group>
                  </div>

                  <div className="flex gap-3">
                    <Button 
                      onClick={handleExport}
                      disabled={isExporting}
                      className="flex-1 h-12 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white font-black uppercase text-[10px] tracking-widest shadow-xl shadow-indigo-100 transition-all active:scale-95 group"
                    >
                      {isExporting ? <LayoutGrid className="w-4 h-4 mr-2 animate-spin" /> : <Download className="w-4 h-4 mr-2 group-hover:-translate-y-0.5 transition-transform" />}
                      {t('puzzle.export')}
                    </Button>
                    <button 
                      onClick={clearItems}
                      className="w-12 h-12 rounded-2xl bg-zinc-100 text-zinc-400 hover:bg-red-50 hover:text-red-500 transition-all flex items-center justify-center"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
               </div>

               {/* Live Preview - Large & Beautiful */}
               <div className="lg:col-span-8">
                  <div 
                    className="p-8 rounded-[2.5rem] bg-white border border-zinc-100 shadow-xl overflow-hidden min-h-[500px] flex items-center justify-center"
                    style={{ padding: `${padding}px` }}
                  >
                    <div 
                      className="grid w-full transition-all duration-500 ease-out"
                      style={{ 
                        gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                        gap: `${gap}px`
                      }}
                    >
                      {items.map((item) => (
                        <motion.div
                          key={item.id}
                          layout
                          className="relative aspect-square bg-zinc-50 overflow-hidden"
                          style={{ borderRadius: `${radius}px` }}
                        >
                          <img 
                            src={item.previewUrl} 
                            alt="" 
                            className="w-full h-full object-cover"
                          />
                        </motion.div>
                      ))}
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
