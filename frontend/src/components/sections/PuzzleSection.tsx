import { useState, useCallback, useEffect, useRef } from "react";
import { useDropzone } from "react-dropzone";
import { useTranslation } from "react-i18next";
import { Upload, Download, Trash2, FileStack, Image as FileIcon, X, GripVertical, Sliders, LayoutGrid } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { toast } from "react-hot-toast";
import { motion, AnimatePresence, Reorder } from "framer-motion";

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
  const [padding, setPadding] = useState(16);
  const [radius, setRadius] = useState(12);
  const [isExporting, setIsExporting] = useState(false);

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

  const onDrop = useCallback((acceptedFiles: File[]) => {
    const newItems: PuzzleItem[] = acceptedFiles.map(file => ({
      id: Math.random().toString(36).substring(7),
      file,
      previewUrl: createUrl(file)
    }));
    setItems(prev => [...prev, ...newItems]);
  }, []);

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: { 'image/*': [] },
    multiple: true
  });

  const removeItem = (id: string) => {
    setItems(prev => {
      const item = prev.find(i => i.id === id);
      if (item) URL.revokeObjectURL(item.previewUrl);
      return prev.filter(i => i.id !== id);
    });
  };

  const handleExport = async () => {
    if (items.length === 0) return;
    setIsExporting(true);

    try {
      // Create a canvas to draw the puzzle
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error("Canvas context failed");

      // Load all images
      const loadedImages = await Promise.all(items.map(item => {
        return new Promise<HTMLImageElement>((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = reject;
          img.src = item.previewUrl;
        });
      }));

      // Calculate canvas size
      // We'll use the first image's width as a baseline for cell size to maintain quality
      const cellWidth = loadedImages[0].naturalWidth;
      const cellHeight = loadedImages[0].naturalHeight;
      
      const rows = Math.ceil(items.length / columns);
      const totalWidth = cellWidth * columns + gap * (columns - 1) + padding * 2;
      const totalHeight = cellHeight * rows + gap * (rows - 1) + padding * 2;

      canvas.width = totalWidth;
      canvas.height = totalHeight;

      // Draw background
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, totalWidth, totalHeight);

      // Draw each image
      loadedImages.forEach((img, i) => {
        const row = Math.floor(i / columns);
        const col = i % columns;
        const x = padding + col * (cellWidth + gap);
        const y = padding + row * (cellHeight + gap);

        // Draw rounded corners if needed
        if (radius > 0) {
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(x + radius, y);
          ctx.lineTo(x + cellWidth - radius, y);
          ctx.quadraticCurveTo(x + cellWidth, y, x + cellWidth, y + radius);
          ctx.lineTo(x + cellWidth, y + cellHeight - radius);
          ctx.quadraticCurveTo(x + cellWidth, y + cellHeight, x + cellWidth - radius, y + cellHeight);
          ctx.lineTo(x + radius, y + cellHeight);
          ctx.quadraticCurveTo(x, y + cellHeight, x, y + cellHeight - radius);
          ctx.lineTo(x, y + radius);
          ctx.quadraticCurveTo(x, y, x + radius, y);
          ctx.closePath();
          ctx.clip();
        }

        ctx.drawImage(img, x, y, cellWidth, cellHeight);
        if (radius > 0) ctx.restore();
      });

      canvas.toBlob((blob) => {
        if (!blob) return;
        const url = createUrl(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `puzzle_${Date.now()}.jpg`;
        link.click();
        
        onComplete([{
          id: Math.random().toString(36).substring(7),
          url: url,
          originalName: "puzzle.jpg",
          newName: "puzzle.jpg",
          size: blob.size
        }]);
        
        toast.success(t('toast.export.success', { defaultValue: 'Puzzle exported successfully!' }));
      }, 'image/jpeg', 0.9);

    } catch (error) {
      console.error(error);
      toast.error(t('toast.export.fail', { defaultValue: 'Failed to export puzzle.' }));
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
            {items.length > 0 ? t('puzzle.dropzone.more', { defaultValue: 'Add More Images' }) : t('puzzle.dropzone.idle', { defaultValue: 'Drop images to create puzzle' })}
          </h3>
          <p className="text-[10px] text-zinc-400 mt-2 font-bold uppercase tracking-[0.2em]">
            {t('puzzle.dropzone.sub', { defaultValue: 'Drag to reorder after uploading' })}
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
            {/* Control Bar */}
            <div className="flex flex-wrap items-center justify-between gap-4 px-2">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center shadow-lg shadow-indigo-100">
                   <FileStack className="w-4 h-4 text-white" />
                </div>
                <span className="text-[10px] font-black text-zinc-900 uppercase tracking-widest">{items.length} Files</span>
              </div>
              
              <div className="flex items-center gap-3">
                <Button 
                  onClick={handleExport}
                  disabled={isExporting}
                  className="h-10 px-6 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-black uppercase text-[10px] tracking-widest shadow-lg shadow-indigo-100 transition-all active:scale-95 group"
                >
                  {isExporting ? <LayoutGrid className="w-3.5 h-3.5 mr-2 animate-spin" /> : <Download className="w-3.5 h-3.5 mr-2 group-hover:-translate-y-0.5 transition-transform" />}
                  {t('puzzle.export', { defaultValue: 'Export Puzzle' })}
                </Button>
                <button 
                  onClick={() => setItems([])} 
                  className="p-2.5 rounded-lg bg-zinc-100 text-zinc-400 hover:bg-red-50 hover:text-red-500 transition-all"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Config Panel */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 p-8 rounded-[2rem] bg-white border border-zinc-100 shadow-sm">
              <div className="space-y-3">
                <label className="text-[9px] font-black text-zinc-400 uppercase tracking-[0.2em] ml-1 block">{t('puzzle.cols', { defaultValue: 'Columns' })}</label>
                <div className="flex items-center gap-4">
                  <Slider value={[columns]} onValueChange={([v]) => setColumns(v)} min={1} max={5} step={1} className="flex-1" />
                  <span className="text-[10px] font-black text-zinc-900 w-4 tabular-nums">{columns}</span>
                </div>
              </div>
              <div className="space-y-3">
                <label className="text-[9px] font-black text-zinc-400 uppercase tracking-[0.2em] ml-1 block">{t('puzzle.gap', { defaultValue: 'Spacing' })}</label>
                <div className="flex items-center gap-4">
                  <Slider value={[gap]} onValueChange={([v]) => setGap(v)} min={0} max={50} step={2} className="flex-1" />
                  <span className="text-[10px] font-black text-zinc-900 w-8 tabular-nums">{gap}px</span>
                </div>
              </div>
              <div className="space-y-3">
                <label className="text-[9px] font-black text-zinc-400 uppercase tracking-[0.2em] ml-1 block">{t('puzzle.radius', { defaultValue: 'Round Corners' })}</label>
                <div className="flex items-center gap-4">
                  <Slider value={[radius]} onValueChange={([v]) => setRadius(v)} min={0} max={50} step={2} className="flex-1" />
                  <span className="text-[10px] font-black text-zinc-900 w-8 tabular-nums">{radius}px</span>
                </div>
              </div>
            </div>

            {/* Puzzle Preview Area */}
            <div 
              className="p-8 rounded-[2.5rem] bg-zinc-50/50 border border-zinc-200/20 overflow-hidden"
              style={{ padding: `${padding}px` }}
            >
              <Reorder.Group 
                axis="y" 
                values={items} 
                onReorder={setItems}
                className="grid gap-4"
                style={{ 
                  gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                  gap: `${gap}px`
                }}
              >
                {items.map((item) => (
                  <Reorder.Item 
                    key={item.id} 
                    value={item}
                    className="relative group cursor-grab active:cursor-grabbing aspect-square"
                    style={{ borderRadius: `${radius}px`, overflow: 'hidden' }}
                  >
                    <motion.div className="w-full h-full relative">
                      <img 
                        src={item.previewUrl} 
                        alt="" 
                        className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-110"
                      />
                      <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-all duration-300 flex items-center justify-center opacity-0 group-hover:opacity-100">
                        <div className="flex gap-2">
                           <div className="p-2 bg-white/20 backdrop-blur-md rounded-lg text-white">
                              <GripVertical className="w-4 h-4" />
                           </div>
                           <button 
                             onClick={(e) => { e.stopPropagation(); removeItem(item.id); }}
                             className="p-2 bg-red-500/80 backdrop-blur-md rounded-lg text-white hover:bg-red-500 transition-colors"
                           >
                              <X className="w-4 h-4" />
                           </button>
                        </div>
                      </div>
                    </motion.div>
                  </Reorder.Item>
                ))}
              </Reorder.Group>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
