import { useTranslation } from "react-i18next";
import { Download, ExternalLink, Trash2, Clock, Image as FileIcon } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { Button } from "@/components/ui/button";

export interface HistoryItem {
  id: string;
  type: 'pipeline' | 'convert' | 'compress' | 'cutout' | 'aspect' | 'puzzle' | 'sticker' | 'host';
  url: string;
  originalName: string;
  newName: string;
  size: number;
  timestamp: number;
}

interface HistorySectionProps {
  items: HistoryItem[];
  onRemove: (id: string) => void;
  onClear: () => void;
}

export function HistorySection({ items, onRemove, onClear }: HistorySectionProps) {
  const { t } = useTranslation();

  if (items.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-32 text-center space-y-8">
        <div className="w-24 h-24 bg-zinc-50 rounded-[2.5rem] flex items-center justify-center border border-zinc-200/50 shadow-inner">
          <Clock className="text-zinc-200 w-12 h-12" />
        </div>
        <div className="space-y-2">
           <p className="text-zinc-900 font-black text-sm uppercase tracking-[0.3em]">{t('history.empty')}</p>
           <p className="text-zinc-400 text-[10px] font-bold uppercase tracking-widest">Your recent activities will appear here</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex justify-between items-center px-4">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-zinc-100 flex items-center justify-center">
             <Clock className="w-4 h-4 text-zinc-500" />
          </div>
          <h3 className="text-[11px] font-black text-zinc-500 uppercase tracking-[0.25em]">{t('tab.history')} ({items.length})</h3>
        </div>
        <Button 
          variant="ghost" 
          size="sm" 
          onClick={onClear}
          className="text-[11px] font-black text-red-500 hover:text-red-600 hover:bg-red-50 tracking-[0.2em] uppercase px-4 rounded-xl"
        >
          {t('history.clear')}
        </Button>
      </div>

      <div className="grid gap-4 max-h-[480px] overflow-y-auto pr-3 custom-scrollbar px-1">
        <AnimatePresence mode="popLayout">
          {items.map((item) => (
            <motion.div
              layout
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              key={`${item.id}-${item.timestamp}`}
              className="group flex items-center gap-5 p-5 rounded-[1.5rem] bg-white border border-zinc-200/60 hover:border-indigo-200 hover:shadow-xl hover:shadow-zinc-100 transition-all duration-300"
            >
              <div className="w-14 h-14 rounded-2xl bg-zinc-50 flex items-center justify-center flex-shrink-0 border border-zinc-100/50 group-hover:bg-indigo-50 transition-colors">
                <FileIcon className="w-7 h-7 text-zinc-300 group-hover:text-indigo-400 transition-colors" />
              </div>
              
              <div className="flex-1 min-w-0">
                <p className="text-sm font-black text-zinc-900 truncate tracking-tight">{item.originalName}</p>
                <div className="flex items-center gap-4 mt-2">
                  <span className={`text-[9px] font-black uppercase px-2.5 py-1 rounded-lg tracking-tighter ${
                    item.type === 'pipeline' ? 'bg-violet-50 text-violet-600' :
                    item.type === 'convert' ? 'bg-indigo-50 text-indigo-600' :
                    item.type === 'compress' ? 'bg-blue-50 text-blue-600' :
                    item.type === 'cutout' ? 'bg-fuchsia-50 text-fuchsia-600' :
                    item.type === 'aspect' ? 'bg-cyan-50 text-cyan-600' :
                    item.type === 'puzzle' ? 'bg-amber-50 text-amber-600' :
                    item.type === 'sticker' ? 'bg-teal-50 text-teal-600' :
                    'bg-emerald-50 text-emerald-600'
                  }`}>
                    {t(`tab.${item.type}`)}
                  </span>
                  <div className="flex items-center gap-2">
                    <div className="w-1 h-1 rounded-full bg-zinc-200" />
                    <span className="text-[10px] text-zinc-400 font-bold uppercase tracking-widest">
                      {new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>
                  <span className="text-[10px] text-zinc-400 font-bold uppercase tracking-tighter bg-zinc-50 px-2 py-0.5 rounded-md">
                    {(item.size / 1024).toFixed(1)} KB
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2 md:opacity-0 group-hover:opacity-100 transition-all duration-300 translate-x-2 group-hover:translate-x-0">
                <Button size="icon" variant="ghost" asChild className="h-10 w-10 rounded-xl bg-zinc-50 hover:bg-white hover:shadow-lg border border-transparent hover:border-zinc-200/50 transition-all">
                  <a href={item.url} download={item.newName}>
                    <Download className="w-4.5 h-4.5 text-zinc-600" />
                  </a>
                </Button>
                <Button size="icon" variant="ghost" asChild className="h-10 w-10 rounded-xl bg-zinc-50 hover:bg-white hover:shadow-lg border border-transparent hover:border-zinc-200/50 transition-all">
                  <a href={item.url} target="_blank" rel="noopener noreferrer">
                    <ExternalLink className="w-4.5 h-4.5 text-zinc-600" />
                  </a>
                </Button>
                <Button 
                  size="icon" 
                  variant="ghost" 
                  onClick={() => onRemove(item.id)}
                  className="h-10 w-10 rounded-xl bg-zinc-50 hover:bg-red-50 hover:text-red-500 hover:border-red-100 border border-transparent transition-all"
                >
                  <Trash2 className="w-4.5 h-4.5" />
                </Button>
              </div>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </div>
  );
}
