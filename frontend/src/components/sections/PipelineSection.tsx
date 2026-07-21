import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDropzone } from "react-dropzone";
import { useTranslation } from "react-i18next";
import axios from "axios";
import JSZip from "jszip";
import { Reorder, motion } from "framer-motion";
import {
  Check, ChevronDown, ChevronUp, Copy, Download, FileStack,
  GripVertical, Image as ImageIcon, Layers3, LayoutGrid, Plus, Save, Scissors,
  Share2, Sparkles, Trash2, Upload, WandSparkles, Workflow, X, Zap,
} from "lucide-react";
import { toast } from "react-hot-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { createImagePreview, IMAGE_DROP_ACCEPT } from "@/lib/imagePreview";
import { imageFileKey, useImageWorkspaceBridge } from "@/lib/imageWorkspace";

type StepType = "cutout" | "aspect" | "compress" | "convert" | "puzzle" | "hosting";

interface PipelineStep {
  id: string;
  type: StepType;
  format?: string;
  quality?: number;
  scale?: number;
  maxSizeMB?: number;
  ratioWidth?: number;
  ratioHeight?: number;
  background?: string;
  model?: string;
  columns?: number;
  gap?: number;
  padding?: number;
  radius?: number;
  expiry?: string;
}

interface SavedRule {
  id: string;
  name: string;
  version: 1;
  steps: PipelineStep[];
  updatedAt: number;
}

interface PipelineItem {
  id: string;
  file: File;
  previewUrl: string;
  status: "idle" | "processing" | "completed" | "error";
  progress: number;
  resultBlob?: Blob;
  resultUrl?: string;
  newName?: string;
  resultRule?: string;
  hostedUrl?: string;
}

interface PipelineSectionProps {
  onComplete: (items: { id: string; url: string; originalName: string; newName: string; size: number }[]) => void;
}

const DRAFT_KEY = "kbimage_pipeline_draft_v1";
const RULES_KEY = "kbimage_pipeline_rules_v1";
const STEP_TYPES = new Set<StepType>(["cutout", "aspect", "compress", "convert", "puzzle", "hosting"]);
const CONVERT_FORMATS = new Set(["jpg", "png", "webp", "avif", "heic", "heif", "tiff", "gif", "bmp"]);
const COMPRESS_FORMATS = new Set(["jpg", "png", "webp", "avif"]);
const ASPECT_FORMATS = new Set(["jpg", "png", "webp"]);

const makeId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const defaultStep = (type: StepType): PipelineStep => {
  if (type === "cutout") return { id: makeId(), type, background: "transparent", model: "fast" };
  if (type === "aspect") return { id: makeId(), type, ratioWidth: 1, ratioHeight: 1, background: "#ffffff", format: "jpg", quality: 92 };
  if (type === "compress") return { id: makeId(), type, quality: 82, scale: 100, maxSizeMB: 0 };
  if (type === "puzzle") return { id: makeId(), type, columns: 2, gap: 16, padding: 16, radius: 12, background: "#ffffff", format: "jpg", quality: 92 };
  if (type === "hosting") return { id: makeId(), type, expiry: "24h" };
  return { id: makeId(), type, format: "webp", quality: 85 };
};

const presets: { id: string; nameKey: string; descKey: string; steps: Omit<PipelineStep, "id">[] }[] = [
  {
    id: "web",
    nameKey: "pipeline.preset.web",
    descKey: "pipeline.preset.web.desc",
    steps: [
      // Encode directly to the delivery format. Keeping HEIC first and then
      // converting would perform an expensive intermediate HEIC encode.
      { type: "compress", format: "webp", quality: 84, scale: 75, maxSizeMB: 0 },
    ],
  },
  {
    id: "commerce",
    nameKey: "pipeline.preset.commerce",
    descKey: "pipeline.preset.commerce.desc",
    steps: [
      { type: "cutout", background: "transparent", model: "fast" },
      { type: "aspect", ratioWidth: 1, ratioHeight: 1, background: "#ffffff", format: "jpg", quality: 92 },
      { type: "compress", format: "jpg", quality: 86, scale: 100, maxSizeMB: 2 },
    ],
  },
  {
    id: "social",
    nameKey: "pipeline.preset.social",
    descKey: "pipeline.preset.social.desc",
    steps: [
      { type: "aspect", ratioWidth: 4, ratioHeight: 5, background: "#ffffff", format: "jpg", quality: 92 },
      { type: "compress", format: "jpg", quality: 85, scale: 100, maxSizeMB: 2 },
    ],
  },
  {
    id: "puzzle-share",
    nameKey: "pipeline.preset.puzzleShare",
    descKey: "pipeline.preset.puzzleShare.desc",
    steps: [
      { type: "puzzle", columns: 2, gap: 16, padding: 16, radius: 12, background: "#ffffff", format: "webp", quality: 90 },
      { type: "compress", format: "webp", quality: 82, scale: 100, maxSizeMB: 4 },
      { type: "hosting", expiry: "24h" },
    ],
  },
];

function freshSteps(steps: Omit<PipelineStep, "id">[]): PipelineStep[] {
  return steps.map(step => ({ ...step, id: makeId() }));
}

function withoutStepId(step: PipelineStep): Omit<PipelineStep, "id"> {
  const copy = { ...step };
  delete (copy as Partial<PipelineStep>).id;
  return copy;
}

function finiteNumber(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

function sanitizeStoredSteps(value: unknown): PipelineStep[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 8) return null;
  const sanitized: PipelineStep[] = [];
  let hasPuzzle = false;
  let hasHosting = false;
  for (const candidate of value) {
    if (!candidate || typeof candidate !== "object") return null;
    const raw = candidate as Record<string, unknown>;
    if (typeof raw.type !== "string" || !STEP_TYPES.has(raw.type as StepType)) return null;
    const type = raw.type as StepType;
    const step = defaultStep(type);
    // Re-key hydrated steps so duplicate/corrupt stored IDs can never produce
    // unstable React list identity after a browser restore.
    step.id = makeId();

    if (type === "cutout") {
      step.background = raw.background === "white" ? "white" : "transparent";
      step.model = raw.model === "birefnet-general" ? "birefnet-general" : "fast";
    } else if (type === "aspect") {
      step.ratioWidth = finiteNumber(raw.ratioWidth, 1, 0.01, 100);
      step.ratioHeight = finiteNumber(raw.ratioHeight, 1, 0.01, 100);
      step.background = typeof raw.background === "string" && /^#[0-9a-f]{6}$/i.test(raw.background) ? raw.background : "#ffffff";
      step.format = typeof raw.format === "string" && ASPECT_FORMATS.has(raw.format) ? raw.format : "jpg";
      step.quality = finiteNumber(raw.quality, 92, 1, 100);
    } else if (type === "compress") {
      step.quality = finiteNumber(raw.quality, 82, 20, 100);
      step.scale = finiteNumber(raw.scale, 100, 10, 100);
      step.maxSizeMB = finiteNumber(raw.maxSizeMB, 0, 0, 100);
      step.format = typeof raw.format === "string" && COMPRESS_FORMATS.has(raw.format) ? raw.format : undefined;
    } else if (type === "convert") {
      step.format = typeof raw.format === "string" && CONVERT_FORMATS.has(raw.format) ? raw.format : "webp";
      step.quality = finiteNumber(raw.quality, 85, 1, 100);
    } else if (type === "puzzle") {
      if (hasPuzzle) return null;
      hasPuzzle = true;
      step.columns = finiteNumber(raw.columns, 2, 1, 8);
      step.gap = finiteNumber(raw.gap, 16, 0, 100);
      step.padding = finiteNumber(raw.padding, 16, 0, 100);
      step.radius = finiteNumber(raw.radius, 12, 0, 50);
      step.background = raw.background === "transparent" || (typeof raw.background === "string" && /^#[0-9a-f]{6}$/i.test(raw.background)) ? raw.background : "#ffffff";
      step.format = typeof raw.format === "string" && ASPECT_FORMATS.has(raw.format) ? raw.format : "jpg";
      step.quality = finiteNumber(raw.quality, 92, 1, 100);
    } else {
      if (hasHosting) return null;
      hasHosting = true;
      step.expiry = ["1h", "24h", "168h", "720h", "permanent"].includes(String(raw.expiry)) ? String(raw.expiry) : "24h";
    }
    sanitized.push(step);
  }
  if (hasHosting && sanitized[sanitized.length - 1].type !== "hosting") return null;
  return sanitized;
}

function persistLocal(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    // Storage can be disabled or full (notably in private browsing). The
    // current session remains fully usable even when persistence is denied.
    console.warn(`Unable to persist ${key}`, error);
  }
}

function loadDraft(): PipelineStep[] {
  try {
    const value = JSON.parse(localStorage.getItem(DRAFT_KEY) || "[]");
    const sanitized = sanitizeStoredSteps(value);
    if (sanitized) return sanitized;
  } catch { /* use the friendly default */ }
  return freshSteps(presets[0].steps);
}

function loadRules(): SavedRule[] {
  try {
    const value = JSON.parse(localStorage.getItem(RULES_KEY) || "[]");
    if (!Array.isArray(value)) return [];
    return value.slice(0, 20).flatMap((candidate): SavedRule[] => {
      if (!candidate || typeof candidate !== "object") return [];
      const raw = candidate as Record<string, unknown>;
      const steps = sanitizeStoredSteps(raw.steps);
      if (!steps || (raw.version !== undefined && raw.version !== 1) || typeof raw.name !== "string" || !raw.name.trim()) return [];
      return [{
        id: makeId(),
        name: raw.name.trim().slice(0, 30),
        version: 1,
        steps,
        updatedAt: finiteNumber(raw.updatedAt, 0, 0, Number.MAX_SAFE_INTEGER),
      }];
    });
  } catch { return []; }
}

const stepIcon = { cutout: Scissors, aspect: Layers3, compress: Zap, convert: WandSparkles, puzzle: LayoutGrid, hosting: Share2 };

function canonicalStepOrder(next: PipelineStep[]): PipelineStep[] {
  const hosting = next.find(step => step.type === "hosting");
  const regular = next.filter(step => step.type !== "hosting");
  return hosting ? [...regular, hosting] : regular;
}

export function PipelineSection({ onComplete }: PipelineSectionProps) {
  const { t } = useTranslation();
  const [steps, setSteps] = useState<PipelineStep[]>(loadDraft);
  const [rules, setRules] = useState<SavedRule[]>(loadRules);
  const [ruleName, setRuleName] = useState("");
  const [items, setItems] = useState<PipelineItem[]>([]);
  const [running, setRunning] = useState(false);
  const previewUrls = useRef(new Set<string>());

  const ruleSignature = useMemo(() => JSON.stringify(steps.map(withoutStepId)), [steps]);
  const hasPuzzle = steps.some(step => step.type === "puzzle");
  const hasHosting = steps.some(step => step.type === "hosting");
  const executionSignature = useMemo(() => hasPuzzle
    ? `${ruleSignature}|${items.map(item => imageFileKey(item.file)).join("|")}`
    : ruleSignature, [hasPuzzle, items, ruleSignature]);
  const staleItems = items.filter(item => item.status !== "completed" || item.resultRule !== executionSignature);
  const readyCount = hasPuzzle ? (staleItems.length ? items.length : 0) : staleItems.length;
  const completed = items.filter(item => item.status === "completed" && item.resultRule === executionSignature && (item.resultBlob || item.hostedUrl));
  const downloadableCompleted = completed.filter(item => item.resultBlob);
  const hostedCompleted = completed.filter(item => item.hostedUrl);

  useEffect(() => persistLocal(DRAFT_KEY, steps), [steps]);
  useEffect(() => persistLocal(RULES_KEY, rules), [rules]);
  useEffect(() => {
    const urls = previewUrls.current;
    return () => urls.forEach(url => URL.revokeObjectURL(url));
  }, []);

  const updateStep = (id: string, patch: Partial<PipelineStep>) => {
    setSteps(current => current.map(step => step.id === id ? { ...step, ...patch } : step));
  };

  const addLocalFiles = useCallback(async (files: File[]) => {
    const additions: PipelineItem[] = files.slice(0, 50).map(file => ({
      id: makeId(), file, previewUrl: "", status: "idle", progress: 0,
    }));
    setItems(current => [...current, ...additions].slice(-50));
    additions.forEach(async item => {
      try {
        const preview = await createImagePreview(item.file, 120);
        let url = preview as string;
        if (typeof preview !== "string") {
          url = URL.createObjectURL(preview);
          previewUrls.current.add(url);
        }
        setItems(current => current.map(candidate => candidate.id === item.id ? { ...candidate, previewUrl: url } : candidate));
      } catch (error) {
        console.error("Pipeline preview failed", error);
      }
    });
  }, []);

  const { publishFiles } = useImageWorkspaceBridge("pipeline", addLocalFiles);
  const onDrop = useCallback((files: File[]) => {
    publishFiles(files);
    void addLocalFiles(files);
  }, [addLocalFiles, publishFiles]);
  const { getRootProps, getInputProps, isDragActive } = useDropzone({ onDrop, accept: IMAGE_DROP_ACCEPT, multiple: true });

  const applyPreset = (preset: typeof presets[number]) => {
    setSteps(canonicalStepOrder(freshSteps(preset.steps)));
    toast.success(t("pipeline.preset.applied"));
  };

  const addStep = (type: StepType) => {
    setSteps(current => {
      if ((type === "puzzle" || type === "hosting") && current.some(step => step.type === type)) return current;
      return canonicalStepOrder([...current, defaultStep(type)]);
    });
  };

  const moveStep = (index: number, direction: -1 | 1) => {
    setSteps(current => {
      const target = index + direction;
      if (target < 0 || target >= current.length || current[index].type === "hosting" || current[target].type === "hosting") return current;
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return canonicalStepOrder(next);
    });
  };

  const saveRule = () => {
    const name = ruleName.trim() || `${t("pipeline.rule.defaultName")} ${rules.length + 1}`;
    const rule: SavedRule = { id: makeId(), name, version: 1, steps: freshSteps(steps), updatedAt: Date.now() };
    setRules(current => [rule, ...current].slice(0, 20));
    setRuleName("");
    toast.success(t("pipeline.rule.saved"));
  };

  const removeItem = (id: string) => {
    const target = items.find(item => item.id === id);
    if (target?.previewUrl && !target.previewUrl.startsWith("data:")) {
      URL.revokeObjectURL(target.previewUrl);
      previewUrls.current.delete(target.previewUrl);
    }
    setItems(current => current.filter(item => item.id !== id));
  };

  const clearItems = () => {
    items.forEach(item => {
      if (item.previewUrl && !item.previewUrl.startsWith("data:")) {
        URL.revokeObjectURL(item.previewUrl);
        previewUrls.current.delete(item.previewUrl);
      }
    });
    setItems([]);
  };

  const apiSteps = steps.map(source => {
    const { maxSizeMB, scale, ratioWidth, ratioHeight, ...step } = withoutStepId(source);
    return {
      ...step,
      scale: step.type === "compress" ? (scale || 100) / 100 : undefined,
      max_size: step.type === "compress" && maxSizeMB ? Math.round(maxSizeMB * 1024 * 1024) : undefined,
      ratio_width: step.type === "aspect" ? ratioWidth : undefined,
      ratio_height: step.type === "aspect" ? ratioHeight : undefined,
    };
  });

  const runPipeline = async () => {
    if (!items.length || !steps.length || running) return;
    if (hasPuzzle && items.length < 2) {
      toast.error(t("pipeline.puzzle.min"));
      return;
    }
    setRunning(true);
    const results: { id: string; url: string; originalName: string; newName: string; size: number }[] = [];

    const processGroup = async (targets: PipelineItem[]) => {
      const targetIds = new Set(targets.map(item => item.id));
      const primaryId = targets[0].id;
      setItems(current => current.map(candidate => targetIds.has(candidate.id) ? { ...candidate, status: "processing", progress: 4 } : candidate));
      const data = new FormData();
      if (hasPuzzle) targets.forEach(item => data.append("files", item.file));
      else data.append("file", targets[0].file);
      data.append("pipeline", JSON.stringify({ version: 1, steps: apiSteps }));
      try {
        const response = await axios.post("/api/pipeline", data, {
          responseType: hasHosting ? "json" : "blob",
          onUploadProgress: event => {
            const upload = Math.round((event.loaded * 100) / (event.total || 1));
            const progress = Math.min(35, Math.max(5, Math.round(upload * 0.35)));
            setItems(current => current.map(candidate => targetIds.has(candidate.id) ? { ...candidate, progress } : candidate));
          },
        });
        const originalName = targets.length > 1 ? t("pipeline.puzzle.resultName", { count: targets.length }) : targets[0].file.name;
        if (hasHosting) {
          const payload = response.data?.data as { id: string; url: string; name: string; size: number };
          if (!payload?.url) throw new Error("Invalid hosted pipeline response");
          const url = /^https?:\/\//.test(payload.url) ? payload.url : `${window.location.origin}${payload.url}`;
          const result = { id: payload.id || makeId(), url, originalName, newName: payload.name, size: payload.size };
          results.push(result);
          setItems(current => current.map(candidate => targetIds.has(candidate.id) ? {
            ...candidate, status: "completed", progress: 100, resultBlob: undefined,
            resultUrl: candidate.id === primaryId ? url : undefined,
            hostedUrl: candidate.id === primaryId ? url : undefined,
            newName: candidate.id === primaryId ? payload.name : undefined,
            resultRule: executionSignature,
          } : candidate));
        } else {
          const blob = response.data as Blob;
          const url = URL.createObjectURL(blob);
          const format = String(response.headers["x-output-format"] || "jpg");
          const base = targets.length > 1 ? "puzzle" : targets[0].file.name.replace(/\.[^.]+$/, "");
          const newName = `${base}-flow.${format}`;
          results.push({ id: makeId(), url, originalName, newName, size: blob.size });
          setItems(current => current.map(candidate => targetIds.has(candidate.id) ? {
            ...candidate, status: "completed", progress: 100,
            resultBlob: candidate.id === primaryId ? blob : undefined,
            resultUrl: candidate.id === primaryId ? url : undefined,
            hostedUrl: undefined,
            newName: candidate.id === primaryId ? newName : undefined,
            resultRule: executionSignature,
          } : candidate));
        }
      } catch (error) {
        console.error("Pipeline processing failed", error);
        setItems(current => current.map(candidate => targetIds.has(candidate.id) ? { ...candidate, status: "error", progress: 0 } : candidate));
      }
    };

    try {
      if (hasPuzzle) {
        if (staleItems.length) await processGroup(items);
      } else {
        for (const item of staleItems) await processGroup([item]);
      }
      if (results.length) {
        onComplete(results);
        toast.success(t(hasHosting ? "pipeline.hosting.success" : "pipeline.run.success", { count: results.length }));
      } else if (staleItems.length) {
        toast.error(t("pipeline.run.fail"));
      }
    } finally {
      setRunning(false);
    }
  };

  const downloadAll = async () => {
    if (downloadableCompleted.length === 1) {
      const link = document.createElement("a");
      link.href = downloadableCompleted[0].resultUrl!;
      link.download = downloadableCompleted[0].newName!;
      link.click();
      return;
    }
    const zip = new JSZip();
    downloadableCompleted.forEach(item => zip.file(item.newName!, item.resultBlob!));
    const blob = await zip.generateAsync({ type: "blob" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "visualflow-results.zip";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const copyHostedLinks = async () => {
    const links = hostedCompleted.flatMap(item => item.hostedUrl ? [item.hostedUrl] : []);
    if (!links.length) return;
    await navigator.clipboard.writeText(links.join("\n"));
    toast.success(t("toast.copy.success"));
  };

  return (
    <div className="space-y-7">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-indigo-600 mb-2">
            <Sparkles className="w-4 h-4" />
            <span className="text-[10px] font-black uppercase tracking-[0.25em]">VisualFlow Pipeline</span>
          </div>
          <h2 className="text-2xl font-black tracking-tight text-zinc-900">{t("pipeline.title")}</h2>
          <p className="text-sm text-zinc-400 font-medium mt-1">{t("pipeline.desc")}</p>
        </div>
        <div className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-indigo-50 border border-indigo-100 text-indigo-700">
          <Workflow className="w-4 h-4" />
          <span className="text-[10px] font-black uppercase tracking-wider">{t("pipeline.summary", { count: steps.length })}</span>
        </div>
      </div>

      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {presets.map(preset => (
          <button key={preset.id} onClick={() => applyPreset(preset)} className="text-left p-4 rounded-2xl border border-zinc-200 hover:border-indigo-300 hover:bg-indigo-50/40 transition-all group">
            <div className="flex items-center justify-between">
              <span className="text-xs font-black text-zinc-900">{t(preset.nameKey)}</span>
              <Sparkles className="w-3.5 h-3.5 text-zinc-300 group-hover:text-indigo-500" />
            </div>
            <p className="text-[10px] leading-relaxed text-zinc-400 font-medium mt-1">{t(preset.descKey)}</p>
          </button>
        ))}
      </div>

      {rules.length > 0 && (
        <div className="flex gap-2 overflow-x-auto pb-1">
          {rules.map(rule => (
            <div key={rule.id} className="flex flex-none items-center rounded-xl bg-zinc-100 border border-zinc-200 overflow-hidden">
              <button onClick={() => setSteps(freshSteps(rule.steps))} className="px-3 py-2 text-[10px] font-black text-zinc-600 hover:text-indigo-600">{rule.name}</button>
              <button aria-label={t("pipeline.rule.delete")} onClick={() => setRules(current => current.filter(candidate => candidate.id !== rule.id))} className="p-2 text-zinc-300 hover:text-red-500 border-l border-zinc-200"><X className="w-3 h-3" /></button>
            </div>
          ))}
        </div>
      )}

      <div className="grid lg:grid-cols-[1.15fr_.85fr] gap-6 items-start">
        <div className="space-y-4">
          <div className="flex items-center justify-between px-1">
            <div className="flex items-center gap-2">
              <Layers3 className="w-4 h-4 text-indigo-500" />
              <span className="text-[10px] font-black uppercase tracking-[0.2em] text-zinc-600">{t("pipeline.steps")}</span>
            </div>
            <span className="text-[10px] font-bold text-zinc-400">{steps.length}/8</span>
          </div>

          <Reorder.Group axis="y" values={steps} onReorder={next => setSteps(canonicalStepOrder(next))} className="space-y-3">
            {steps.map((step, index) => {
              const Icon = stepIcon[step.type];
              return (
                <Reorder.Item key={step.id} value={step} className="rounded-2xl bg-white border border-zinc-200 shadow-sm overflow-hidden">
                  <div className="flex items-center gap-3 px-4 py-3 bg-zinc-50/60 border-b border-zinc-100">
                    <GripVertical className="w-4 h-4 text-zinc-300 cursor-grab active:cursor-grabbing" />
                    <div className="w-7 h-7 rounded-lg bg-indigo-600 flex items-center justify-center"><Icon className="w-3.5 h-3.5 text-white" /></div>
                    <div className="flex-1">
                      <span className="text-xs font-black text-zinc-900">{index + 1}. {t(`pipeline.step.${step.type}`)}</span>
                    </div>
                    <button disabled={index === 0 || step.type === "hosting"} onClick={() => moveStep(index, -1)} className="p-1 text-zinc-300 hover:text-indigo-500 disabled:opacity-20" aria-label={t("pipeline.move.up")}><ChevronUp className="w-3.5 h-3.5" /></button>
                    <button disabled={index === steps.length - 1 || step.type === "hosting" || steps[index + 1]?.type === "hosting"} onClick={() => moveStep(index, 1)} className="p-1 text-zinc-300 hover:text-indigo-500 disabled:opacity-20" aria-label={t("pipeline.move.down")}><ChevronDown className="w-3.5 h-3.5" /></button>
                    <button onClick={() => setSteps(current => current.filter(candidate => candidate.id !== step.id))} className="p-1 text-zinc-300 hover:text-red-500" aria-label={t("pipeline.step.delete")}><Trash2 className="w-3.5 h-3.5" /></button>
                  </div>
                  <div className="p-4">
                    <StepControls step={step} update={patch => updateStep(step.id, patch)} />
                  </div>
                </Reorder.Item>
              );
            })}
          </Reorder.Group>

          {steps.length < 8 && (
            <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
              {(["cutout", "aspect", "compress", "convert", "puzzle", "hosting"] as StepType[]).map(type => {
                const disabled = (type === "puzzle" || type === "hosting") && steps.some(step => step.type === type);
                return <button key={type} disabled={disabled} onClick={() => addStep(type)} className="flex items-center justify-center gap-1.5 py-2.5 rounded-xl border border-dashed border-zinc-300 text-[9px] font-black text-zinc-500 hover:border-indigo-400 hover:text-indigo-600 transition-colors disabled:opacity-35 disabled:cursor-not-allowed">
                  <Plus className="w-3 h-3" />{t(`pipeline.step.${type}`)}
                </button>;
              })}
            </div>
          )}

          <div className="flex gap-2">
            <Input value={ruleName} maxLength={30} onChange={event => setRuleName(event.target.value)} placeholder={t("pipeline.rule.placeholder")} className="h-10 rounded-xl text-xs" />
            <Button onClick={saveRule} disabled={!steps.length} variant="outline" className="h-10 rounded-xl font-black text-[10px] uppercase tracking-wider"><Save className="w-3.5 h-3.5 mr-2" />{t("pipeline.rule.save")}</Button>
          </div>
        </div>

        <div className="lg:sticky lg:top-24 space-y-4">
          <div {...getRootProps()} className={`border-2 border-dashed rounded-[2rem] px-6 py-9 text-center cursor-pointer transition-all ${isDragActive ? "border-indigo-500 bg-indigo-50" : "border-zinc-200 hover:border-indigo-300 hover:bg-zinc-50"}`}>
            <input {...getInputProps()} />
            <div className="w-12 h-12 rounded-2xl bg-indigo-600 text-white mx-auto flex items-center justify-center shadow-lg shadow-indigo-100"><Upload className="w-5 h-5" /></div>
            <h3 className="text-sm font-black text-zinc-900 mt-3">{t("pipeline.upload")}</h3>
            <p className="text-[10px] text-zinc-400 font-bold mt-1">{t("pipeline.upload.desc")}</p>
          </div>

          {items.length > 0 && (
            <div className="rounded-2xl border border-zinc-200 overflow-hidden bg-white">
              <div className="px-4 py-3 border-b border-zinc-100 flex justify-between items-center">
                <div className="flex items-center gap-2"><FileStack className="w-4 h-4 text-indigo-500" /><span className="text-[10px] font-black uppercase tracking-wider">{items.length} {t("pipeline.files")}</span></div>
                <button disabled={running} onClick={clearItems} className="text-[9px] font-black text-zinc-400 hover:text-red-500 uppercase">{t("pipeline.clear")}</button>
              </div>
              <div className="max-h-56 overflow-y-auto divide-y divide-zinc-100">
                {items.map(item => (
                  <div key={item.id} className="flex items-center gap-3 px-4 py-3">
                    <div className="w-10 h-10 rounded-xl bg-zinc-100 overflow-hidden flex items-center justify-center">
                      {item.previewUrl ? <img src={item.previewUrl} alt="" className="w-full h-full object-cover" /> : <ImageIcon className="w-4 h-4 text-zinc-300" />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-[11px] font-black truncate text-zinc-800">{item.file.name}</p>
                      <p className={`text-[9px] font-bold mt-0.5 ${item.status === "error" ? "text-red-500" : item.status === "completed" && item.resultRule === executionSignature ? "text-emerald-500" : "text-zinc-400"}`}>
                        {item.status === "processing" ? t("pipeline.processing") : item.status === "error" ? t("pipeline.error") : item.status === "completed" && item.resultRule === executionSignature ? t("pipeline.done") : t("pipeline.ready")}
                      </p>
                      {item.status === "processing" && <div className="h-1 bg-zinc-100 rounded-full mt-1.5 overflow-hidden"><motion.div className="h-full bg-indigo-500" animate={{ width: `${Math.max(item.progress, 45)}%` }} /></div>}
                    </div>
                    {item.status === "completed" && item.resultRule === executionSignature ? <Check className="w-4 h-4 text-emerald-500" /> : <button disabled={running} onClick={() => removeItem(item.id)} className="p-1 text-zinc-300 hover:text-red-500"><X className="w-4 h-4" /></button>}
                  </div>
                ))}
              </div>
            </div>
          )}

          <Button onClick={runPipeline} disabled={!items.length || !steps.length || running || readyCount === 0} className="w-full h-14 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white font-black text-xs tracking-wider shadow-xl shadow-indigo-100">
            {running ? <><Workflow className="w-4 h-4 mr-2 animate-pulse" />{t("pipeline.running")}</> : <><Sparkles className="w-4 h-4 mr-2" />{t("pipeline.run", { count: readyCount })}</>}
          </Button>
          {downloadableCompleted.length > 0 && (
            <Button onClick={downloadAll} variant="outline" className="w-full h-12 rounded-2xl font-black text-[10px] uppercase tracking-wider"><Download className="w-4 h-4 mr-2" />{t("pipeline.download", { count: downloadableCompleted.length })}</Button>
          )}
          {hostedCompleted.length > 0 && (
            <Button onClick={copyHostedLinks} variant="outline" className="w-full h-12 rounded-2xl border-indigo-200 text-indigo-600 font-black text-[10px] uppercase tracking-wider"><Copy className="w-4 h-4 mr-2" />{t("pipeline.copyLinks", { count: hostedCompleted.length })}</Button>
          )}
        </div>
      </div>
    </div>
  );
}

function StepControls({ step, update }: { step: PipelineStep; update: (patch: Partial<PipelineStep>) => void }) {
  const { t } = useTranslation();
  const selectClass = "h-9 rounded-xl border border-zinc-200 bg-white px-3 text-[11px] font-bold text-zinc-700 focus:outline-none focus:ring-2 focus:ring-indigo-100";

  if (step.type === "cutout") return (
    <div className="grid grid-cols-2 gap-3">
      <label className="grid gap-1.5 text-[9px] font-black uppercase tracking-wider text-zinc-400">{t("pipeline.background")}
        <select value={step.background} onChange={event => update({ background: event.target.value })} className={selectClass}><option value="transparent">{t("cutout.background.transparent")}</option><option value="white">{t("cutout.background.white")}</option></select>
      </label>
      <label className="grid gap-1.5 text-[9px] font-black uppercase tracking-wider text-zinc-400">{t("pipeline.engine")}
        <select value={step.model} onChange={event => update({ model: event.target.value })} className={selectClass}><option value="fast">{t("cutout.model.fast")}</option><option value="birefnet-general">{t("cutout.model.studio")}</option></select>
      </label>
    </div>
  );

  if (step.type === "aspect") return (
    <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
      <label className="grid gap-1.5 text-[9px] font-black uppercase tracking-wider text-zinc-400">{t("pipeline.ratio")}
        <select value={`${step.ratioWidth}:${step.ratioHeight}`} onChange={event => { const [ratioWidth, ratioHeight] = event.target.value.split(":").map(Number); update({ ratioWidth, ratioHeight }); }} className={selectClass}><option value="1:1">1:1</option><option value="4:5">4:5</option><option value="3:4">3:4</option><option value="16:9">16:9</option><option value="9:16">9:16</option></select>
      </label>
      <label className="grid gap-1.5 text-[9px] font-black uppercase tracking-wider text-zinc-400">{t("pipeline.background")}
        <span className="h-9 rounded-xl border border-zinc-200 px-2 flex items-center gap-2"><input type="color" value={step.background} onChange={event => update({ background: event.target.value })} className="w-5 h-5 rounded border-0" /><span className="text-[10px] font-mono">{step.background}</span></span>
      </label>
      <label className="grid gap-1.5 text-[9px] font-black uppercase tracking-wider text-zinc-400">{t("pipeline.format")}
        <select value={step.format} onChange={event => update({ format: event.target.value })} className={selectClass}><option value="jpg">JPG</option><option value="png">PNG</option><option value="webp">WebP</option></select>
      </label>
    </div>
  );

  if (step.type === "puzzle") return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
        <label className="grid gap-1.5 text-[9px] font-black uppercase tracking-wider text-zinc-400">{t("puzzle.cols")}
          <select value={step.columns} onChange={event => update({ columns: Number(event.target.value) })} className={selectClass}>{[1, 2, 3, 4, 5].map(value => <option key={value} value={value}>{value}</option>)}</select>
        </label>
        <label className="grid gap-1.5 text-[9px] font-black uppercase tracking-wider text-zinc-400">{t("pipeline.format")}
          <select value={step.format} onChange={event => update({ format: event.target.value })} className={selectClass}><option value="jpg">JPG</option><option value="png">PNG</option><option value="webp">WebP</option></select>
        </label>
        <label className="grid gap-1.5 text-[9px] font-black uppercase tracking-wider text-zinc-400">{t("pipeline.background")}
          <span className="h-9 rounded-xl border border-zinc-200 px-2 flex items-center gap-2"><input type="color" value={step.background === "transparent" ? "#ffffff" : step.background} onChange={event => update({ background: event.target.value })} className="w-5 h-5 rounded border-0" /><span className="text-[10px] font-mono">{step.background}</span></span>
        </label>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <label className="grid gap-2 text-[9px] font-black uppercase tracking-wider text-zinc-400"><span>{t("puzzle.gap")} · {step.gap}px</span><Slider value={[step.gap || 0]} min={0} max={50} step={2} onValueChange={value => update({ gap: value[0] })} /></label>
        <label className="grid gap-2 text-[9px] font-black uppercase tracking-wider text-zinc-400"><span>{t("puzzle.radius")} · {step.radius}%</span><Slider value={[step.radius || 0]} min={0} max={50} step={2} onValueChange={value => update({ radius: value[0] })} /></label>
      </div>
    </div>
  );

  if (step.type === "hosting") return (
    <div className="grid grid-cols-1 gap-3">
      <label className="grid gap-1.5 text-[9px] font-black uppercase tracking-wider text-zinc-400">{t("host.expiry")}
        <select value={step.expiry} onChange={event => update({ expiry: event.target.value })} className={selectClass}>
          <option value="1h">{t("pipeline.expiry.1h")}</option><option value="24h">{t("pipeline.expiry.24h")}</option><option value="168h">{t("pipeline.expiry.7d")}</option><option value="720h">{t("pipeline.expiry.30d")}</option><option value="permanent">{t("pipeline.expiry.permanent")}</option>
        </select>
      </label>
      <p className="text-[10px] text-zinc-400 font-medium">{t("pipeline.hosting.terminalHint")}</p>
    </div>
  );

  if (step.type === "compress") return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <label className="grid gap-2 text-[9px] font-black uppercase tracking-wider text-zinc-400"><span>{t("compress.quality")} · {step.quality}</span><Slider value={[step.quality || 82]} min={20} max={100} step={1} onValueChange={value => update({ quality: value[0] })} /></label>
        <label className="grid gap-2 text-[9px] font-black uppercase tracking-wider text-zinc-400"><span>{t("compress.scale")} · {step.scale}%</span><Slider value={[step.scale || 100]} min={10} max={100} step={5} onValueChange={value => update({ scale: value[0] })} /></label>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <label className="grid gap-1.5 text-[9px] font-black uppercase tracking-wider text-zinc-400">{t("pipeline.format")}
          <select value={step.format || "keep"} onChange={event => update({ format: event.target.value === "keep" ? undefined : event.target.value })} className={selectClass}><option value="keep">{t("pipeline.keepFormat")}</option><option value="jpg">JPG</option><option value="png">PNG</option><option value="webp">WebP</option><option value="avif">AVIF</option></select>
        </label>
        <label className="grid gap-1.5 text-[9px] font-black uppercase tracking-wider text-zinc-400">{t("pipeline.maxSize")}
          <Input type="number" min="0" max="100" step="0.1" value={step.maxSizeMB || ""} placeholder={t("pipeline.unlimited")} onChange={event => update({ maxSizeMB: Math.min(100, Math.max(0, Number(event.target.value))) })} className="h-9 rounded-xl text-[11px]" />
        </label>
      </div>
    </div>
  );

  return (
    <div className="grid grid-cols-2 gap-3">
      <label className="grid gap-1.5 text-[9px] font-black uppercase tracking-wider text-zinc-400">{t("pipeline.format")}
        <select value={step.format} onChange={event => update({ format: event.target.value })} className={selectClass}><option value="jpg">JPG</option><option value="png">PNG</option><option value="webp">WebP</option><option value="avif">AVIF</option><option value="heic">HEIC</option><option value="heif">HEIF</option><option value="tiff">TIFF</option><option value="gif">GIF</option><option value="bmp">BMP</option></select>
      </label>
      <label className="grid gap-2 text-[9px] font-black uppercase tracking-wider text-zinc-400"><span>{t("compress.quality")} · {step.quality}</span><Slider value={[step.quality || 85]} min={20} max={100} step={1} onValueChange={value => update({ quality: value[0] })} /></label>
    </div>
  );
}
