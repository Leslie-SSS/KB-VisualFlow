import { useCallback, useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card } from "@/components/ui/card";
import { Toaster } from "react-hot-toast";
import { motion } from "framer-motion";
import { Image as FileIcon, Zap as ZapIcon, Share2, History, LayoutDashboard, Globe, Scissors, Ratio, Workflow, Sticker as StickerIcon } from "lucide-react";
import { ConvertSection } from "./components/sections/ConvertSection";
import { CompressSection } from "./components/sections/CompressSection";
import { HostingSection } from "./components/sections/HostingSection";
import { PuzzleSection } from "./components/sections/PuzzleSection";
import { CutoutSection } from "./components/sections/CutoutSection";
import { AspectSection } from "./components/sections/AspectSection";
import { StickerSection } from "./components/sections/StickerSection";
import { PipelineSection } from "./components/sections/PipelineSection";
import { HistorySection } from "./components/sections/HistorySection";
import type { HistoryItem } from "./components/sections/HistorySection";
import { putBlob, getBlob, deleteBlob, clearBlobs } from "./lib/blobStore";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { LayoutGrid } from "lucide-react";
import { ImageWorkspaceProvider, imageFileKey } from "./lib/imageWorkspace";

const persistentTabClass = "mt-0 focus-visible:ring-0 data-[state=inactive]:hidden data-[state=active]:animate-in data-[state=active]:fade-in-0 data-[state=active]:zoom-in-95 duration-200";

function App() {
  const { t, i18n } = useTranslation();
  const [activeTab, setActiveTab] = useState("pipeline");
  const [workspaceFiles, setWorkspaceFiles] = useState<File[]>([]);
  const [history, setHistory] = useState<HistoryItem[]>(() => {
    const savedHistory = localStorage.getItem("kbimage_history");
    if (!savedHistory) return [];

    try {
      return JSON.parse(savedHistory);
    } catch (e) {
      console.error("Failed to parse history", e);
      return [];
    }
  });

  const changeLanguage = (lng: string) => {
    i18n.changeLanguage(lng);
  };

  const currentLang = i18n.language?.startsWith('zh') ? 'zh' : 'en';

  const addWorkspaceFiles = useCallback((files: File[]) => {
    setWorkspaceFiles(previous => {
      const known = new Set(previous.map(imageFileKey));
      const additions = files.filter(file => {
        const key = imageFileKey(file);
        if (known.has(key)) return false;
        known.add(key);
        return true;
      });
      // Bound retained browser File objects while keeping the newest uploads.
      return [...previous, ...additions].slice(-50);
    });
  }, []);

  useEffect(() => {
    localStorage.setItem("kbimage_history", JSON.stringify(history));
  }, [history]);

  // Persist locally-generated result blobs in IndexedDB so the history list
  // stays valid after a full page reload (blob: URLs are invalidated on
  // unload). Server-backed URLs (http/https, e.g. from the Hosting tab) are
  // left as-is (O13).
  const addToHistory = async (items: Omit<HistoryItem, "timestamp">[]) => {
    const newItems: HistoryItem[] = items.map(item => ({
      ...item,
      timestamp: Date.now(),
    }));

    await Promise.all(
      newItems.map(async (it) => {
        if (typeof it.url === "string" && it.url.startsWith("blob:")) {
          try {
            const blob = await (await fetch(it.url)).blob();
            await putBlob(it.id, blob);
          } catch (e) {
            console.error("Failed to persist result blob", e);
          }
        }
      })
    );

    setHistory((prev) => {
      const combined = [...newItems, ...prev];
      // Items pushed past the 50-entry cap are evicted: revoke their object
      // URLs and delete their persisted blobs so memory/IndexedDB don't grow
      // without bound (O13/B14/B17).
      combined.slice(50).forEach((it) => {
        if (it.url && typeof it.url === "string" && it.url.startsWith("blob:")) {
          URL.revokeObjectURL(it.url);
        }
        deleteBlob(it.id).catch(() => {});
      });
      return combined.slice(0, 50);
    });
  };

  // On load, rehydrate any persisted blobs into fresh object URLs so the
  // history previews/downloads work after a reload (O13).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const saved = localStorage.getItem("kbimage_history");
      if (!saved) return;
      let parsed: HistoryItem[];
      try {
        parsed = JSON.parse(saved);
      } catch {
        return;
      }
      const hydrated = await Promise.all(
        parsed.map(async (it) => {
          if (typeof it.url === "string" && it.url.startsWith("blob:")) {
            try {
              const blob = await getBlob(it.id);
              if (blob) return { ...it, url: URL.createObjectURL(blob) };
            } catch (e) {
              console.error("Failed to hydrate result blob", e);
            }
          }
          return it;
        })
      );
      if (!cancelled) setHistory(hydrated);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const removeFromHistory = (id: string) => {
    setHistory((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target?.url?.startsWith("blob:")) URL.revokeObjectURL(target.url);
      return prev.filter((item) => item.id !== id);
    });
    deleteBlob(id).catch((e) => console.error("Failed to delete blob", e));
  };

  const clearHistory = () => {
    setHistory((prev) => {
      prev.forEach((item) => {
        if (item.url?.startsWith("blob:")) URL.revokeObjectURL(item.url);
      });
      return [];
    });
    clearBlobs().catch((e) => console.error("Failed to clear blobs", e));
  };

  return (
    <div className="min-h-screen bg-[#fafafa] text-zinc-900 selection:bg-indigo-500/10 selection:text-indigo-600 overflow-x-hidden font-sans">
      {/* Dynamic Background */}
      <div className="fixed inset-0 overflow-hidden pointer-events-none">
        <div className="absolute top-[-20%] left-[-10%] w-[70%] h-[70%] bg-gradient-to-br from-indigo-100/40 to-transparent rounded-full blur-[140px] animate-pulse" />
        <div className="absolute bottom-[-20%] right-[-10%] w-[70%] h-[70%] bg-gradient-to-tl from-purple-100/40 to-transparent rounded-full blur-[140px] animate-pulse" style={{ animationDelay: '2s' }} />
      </div>

      <header className="relative z-50 border-b border-zinc-200/50 bg-white/70 backdrop-blur-xl sticky top-0 shadow-sm">
        <div className="container mx-auto px-6 h-16 flex justify-between items-center">
          <div className="flex items-center gap-3.5 group cursor-pointer">
            <div className="w-10 h-10 bg-indigo-600 rounded-2xl flex items-center justify-center shadow-xl shadow-indigo-200 ring-1 ring-white/20 group-hover:scale-105 transition-transform">
              <FileIcon className="text-white w-5.5 h-5.5" />
            </div>
            <div className="flex flex-col">
              <span className="text-lg font-black tracking-tight text-zinc-900 leading-none">KB VisualFlow</span>
              <span className="text-[10px] font-bold text-indigo-500 uppercase tracking-widest mt-0.5">Studio</span>
            </div>
          </div>
          
          <div className="flex items-center gap-6">
            <nav className="hidden md:flex items-center gap-8">
              {['tools', 'history'].map(item => (
                <button key={item} onClick={() => setActiveTab(item === 'tools' ? 'pipeline' : 'history')} className="text-[11px] font-black uppercase tracking-[0.2em] text-zinc-400 hover:text-indigo-600 transition-colors">
                  {t(`nav.${item}`)}
                </button>
              ))}
            </nav>
            <div className="h-4 w-px bg-zinc-200 hidden md:block" />
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-zinc-100/80 border border-zinc-200/50 hover:bg-zinc-200/50 transition-colors">
              <Globe className="w-3.5 h-3.5 text-zinc-500" />
              <Select value={currentLang} onValueChange={changeLanguage}>
                <SelectTrigger className="w-[60px] h-6 bg-transparent border-none text-zinc-600 focus:ring-0 text-[11px] font-bold uppercase tracking-wider p-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="bg-white border-zinc-200 rounded-xl shadow-2xl">
                  <SelectItem value="zh" className="text-xs font-bold">中文</SelectItem>
                  <SelectItem value="en" className="text-xs font-bold">English</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>
      </header>

      <main className="relative z-10 container mx-auto px-6 py-16 md:py-24 flex flex-col items-center">
        {/* Streamlined Hero Section */}
        <div className="text-center max-w-2xl mb-10 space-y-4">
          <motion.h1 
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            className="text-4xl md:text-5xl font-black tracking-tighter text-zinc-900 leading-[1.1]"
          >
            {t('app.hero.title')}
            <span className="ml-3 bg-gradient-to-r from-indigo-600 to-purple-600 bg-clip-text text-transparent">
              {t('app.hero.subtitle')}
            </span>
          </motion.h1>
          <motion.p 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ delay: 0.1 }}
            className="text-zinc-400 text-sm md:text-base font-medium max-w-lg mx-auto"
          >
            {t('app.hero.desc')}
          </motion.p>
        </div>

        {/* Main Interface - Studio Card */}
        <div className="w-full max-w-5xl">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
          >
            <Card className="border border-zinc-200/50 bg-white/90 backdrop-blur-2xl shadow-[0_30px_80px_-15px_rgba(0,0,0,0.08)] rounded-[2.5rem] overflow-hidden">
              <ImageWorkspaceProvider value={{ files: workspaceFiles, activeTool: activeTab, addFiles: addWorkspaceFiles }}>
              <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
                <div className="px-6 md:px-10 pt-8">
                  <TabsList className="flex bg-zinc-100/50 p-1 h-14 border border-zinc-200/20 rounded-2xl">
                    {[
                      { id: 'pipeline', icon: Workflow, label: t('tab.pipeline') },
                      { id: 'convert', icon: LayoutDashboard, label: t('tab.convert') },
                      { id: 'compress', icon: ZapIcon, label: t('tab.compress') },
                      { id: 'cutout', icon: Scissors, label: t('tab.cutout') },
                      { id: 'aspect', icon: Ratio, label: t('tab.aspect') },
                      { id: 'puzzle', icon: LayoutGrid, label: t('tab.puzzle') },
                      { id: 'sticker', icon: StickerIcon, label: t('tab.sticker') },
                      { id: 'hosting', icon: Share2, label: t('tab.host') },
                      { id: 'history', icon: History, label: t('tab.history') }
                    ].map(tab => (
                      <TabsTrigger 
                        key={tab.id}
                        value={tab.id}
                        aria-label={tab.label}
                        title={tab.label}
                        className="flex-1 rounded-xl data-[state=active]:bg-white data-[state=active]:text-indigo-600 data-[state=active]:shadow-sm transition-all duration-300"
                      >
                        <tab.icon className="w-3.5 h-3.5 md:mr-2" />
                        <span className="hidden md:inline text-[10px] font-black uppercase tracking-widest">{tab.label}</span>
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </div>
                
                <div className="p-6 md:p-10 min-h-[480px]">
                  <TabsContent forceMount value="pipeline" className={persistentTabClass}>
                    <PipelineSection onComplete={(items) => addToHistory(items.map(i => ({ ...i, type: 'pipeline' })))} />
                  </TabsContent>
                  <TabsContent forceMount value="convert" className={persistentTabClass}>
                    <ConvertSection onComplete={(items) => addToHistory(items.map(i => ({ ...i, type: 'convert' })))} />
                  </TabsContent>
                  <TabsContent forceMount value="compress" className={persistentTabClass}>
                    <CompressSection onComplete={(items) => addToHistory(items.map(i => ({ ...i, type: 'compress' })))} />
                  </TabsContent>
                  <TabsContent forceMount value="cutout" className={persistentTabClass}>
                    <CutoutSection onComplete={(items) => addToHistory(items.map(i => ({ ...i, type: 'cutout' })))} />
                  </TabsContent>
                  <TabsContent forceMount value="aspect" className={persistentTabClass}>
                    <AspectSection onComplete={(items) => addToHistory(items.map(i => ({ ...i, type: 'aspect' })))} />
                  </TabsContent>
                  <TabsContent forceMount value="puzzle" className={persistentTabClass}>
                    <PuzzleSection onComplete={(items) => addToHistory(items.map(i => ({ ...i, type: 'puzzle' })))} />
                  </TabsContent>
                  <TabsContent forceMount value="sticker" className={persistentTabClass}>
                    <StickerSection onComplete={(items) => addToHistory(items.map(i => ({ ...i, type: 'sticker' })))} />
                  </TabsContent>
                  <TabsContent forceMount value="hosting" className={persistentTabClass}>
                    <HostingSection onComplete={(items) => addToHistory(items.map(i => ({ ...i, type: 'host' })))} />
                  </TabsContent>
                  <TabsContent forceMount value="history" className={persistentTabClass}>
                    <HistorySection
                      items={history}
                      onRemove={removeFromHistory}
                      onClear={clearHistory}
                    />
                  </TabsContent>
                </div>
              </Tabs>
              </ImageWorkspaceProvider>
            </Card>
          </motion.div>
        </div>
      </main>

      <footer className="border-t border-zinc-200/50 py-16 bg-white/50 backdrop-blur-md mt-32">
        <div className="container mx-auto px-10 flex flex-col md:flex-row justify-between items-center gap-10">
          <div className="flex flex-col items-center md:items-start gap-4">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 bg-zinc-900 rounded-xl flex items-center justify-center shadow-lg">
                <FileIcon className="text-white w-4 h-4" />
              </div>
              <span className="text-base font-black text-zinc-900 tracking-tighter uppercase">KB VisualFlow</span>
            </div>
            <p className="text-zinc-400 text-[10px] font-black uppercase tracking-[0.2em]">{t('footer.copyright')}</p>
          </div>
          <div className="flex gap-10">
            {['Privacy', 'Terms', 'Contact'].map(item => (
              <a key={item} href="#" className="text-[11px] font-black uppercase tracking-[0.3em] text-zinc-400 hover:text-indigo-600 transition-colors">{item}</a>
            ))}
          </div>
        </div>
      </footer>

      <Toaster position="bottom-right" toastOptions={{
        style: {
          background: '#ffffff',
          color: '#18181b',
          border: '1px solid #e4e4e7',
          borderRadius: '1.5rem',
          padding: '16px 24px',
          fontSize: '13px',
          fontWeight: '800',
          boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.08)'
        }
      }} />
    </div>
  );
}

export default App;
