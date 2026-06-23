import { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card } from "@/components/ui/card";
import { Toaster } from "react-hot-toast";
import { motion, AnimatePresence } from "framer-motion";
import { Image as FileIcon, Zap as ZapIcon, Share2, History, LayoutDashboard, Globe, Scissors, Ratio } from "lucide-react";
import { ConvertSection } from "./components/sections/ConvertSection";
import { CompressSection } from "./components/sections/CompressSection";
import { HostingSection } from "./components/sections/HostingSection";
import { PuzzleSection } from "./components/sections/PuzzleSection";
import { CutoutSection } from "./components/sections/CutoutSection";
import { AspectSection } from "./components/sections/AspectSection";
import { HistorySection, HistoryItem } from "./components/sections/HistorySection";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { LayoutGrid } from "lucide-react";

function App() {
  const { t, i18n } = useTranslation();
  const [activeTab, setActiveTab] = useState("convert");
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

  useEffect(() => {
    localStorage.setItem("kbimage_history", JSON.stringify(history));
  }, [history]);

  const addToHistory = (items: Omit<HistoryItem, "timestamp">[]) => {
    const newItems: HistoryItem[] = items.map(item => ({
      ...item,
      timestamp: Date.now(),
    }));
    setHistory((prev) => [...newItems, ...prev].slice(0, 50));
  };

  const removeFromHistory = (id: string) => {
    setHistory((prev) => prev.filter((item) => item.id !== id));
  };

  const clearHistory = () => {
    setHistory([]);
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
                <button key={item} onClick={() => setActiveTab(item === 'tools' ? 'convert' : 'history')} className="text-[11px] font-black uppercase tracking-[0.2em] text-zinc-400 hover:text-indigo-600 transition-colors">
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
              <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
                <div className="px-6 md:px-10 pt-8">
                  <TabsList className="flex bg-zinc-100/50 p-1 h-14 border border-zinc-200/20 rounded-2xl">
                    {[
                      { id: 'convert', icon: LayoutDashboard, label: t('tab.convert') },
                      { id: 'compress', icon: ZapIcon, label: t('tab.compress') },
                      { id: 'cutout', icon: Scissors, label: t('tab.cutout') },
                      { id: 'aspect', icon: Ratio, label: t('tab.aspect') },
                      { id: 'puzzle', icon: LayoutGrid, label: t('tab.puzzle') },
                      { id: 'hosting', icon: Share2, label: t('tab.host') },
                      { id: 'history', icon: History, label: t('tab.history') }
                    ].map(tab => (
                      <TabsTrigger 
                        key={tab.id}
                        value={tab.id} 
                        className="flex-1 rounded-xl data-[state=active]:bg-white data-[state=active]:text-indigo-600 data-[state=active]:shadow-sm transition-all duration-300"
                      >
                        <tab.icon className="w-3.5 h-3.5 md:mr-2" />
                        <span className="hidden md:inline text-[10px] font-black uppercase tracking-widest">{tab.label}</span>
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </div>
                
                <div className="p-6 md:p-10 min-h-[480px]">
                  <AnimatePresence mode="wait">
                    <motion.div
                      key={activeTab}
                      initial={{ opacity: 0, scale: 0.98 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 1.02 }}
                      transition={{ duration: 0.2 }}
                    >
                      <TabsContent value="convert" className="mt-0 focus-visible:ring-0">
                        <ConvertSection onComplete={(items) => addToHistory(items.map(i => ({ ...i, type: 'convert' })))} />
                      </TabsContent>
                      <TabsContent value="compress" className="mt-0 focus-visible:ring-0">
                        <CompressSection onComplete={(items) => addToHistory(items.map(i => ({ ...i, type: 'compress' })))} />
                      </TabsContent>
                      <TabsContent value="cutout" className="mt-0 focus-visible:ring-0">
                        <CutoutSection onComplete={(items) => addToHistory(items.map(i => ({ ...i, type: 'cutout' })))} />
                      </TabsContent>
                      <TabsContent value="aspect" className="mt-0 focus-visible:ring-0">
                        <AspectSection onComplete={(items) => addToHistory(items.map(i => ({ ...i, type: 'aspect' })))} />
                      </TabsContent>
                      <TabsContent value="puzzle" className="mt-0 focus-visible:ring-0">
                        <PuzzleSection onComplete={(items) => addToHistory(items.map(i => ({ ...i, type: 'puzzle' })))} />
                      </TabsContent>
                      <TabsContent value="hosting" className="mt-0 focus-visible:ring-0">
                        <HostingSection onComplete={(items) => addToHistory(items.map(i => ({ ...i, type: 'host' })))} />
                      </TabsContent>
                      <TabsContent value="history" className="mt-0 focus-visible:ring-0">
                        <HistorySection 
                          items={history} 
                          onRemove={removeFromHistory} 
                          onClear={clearHistory} 
                        />
                      </TabsContent>
                    </motion.div>
                  </AnimatePresence>
                </div>
              </Tabs>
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
