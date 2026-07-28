import { useEffect, useMemo, useState } from "react";
import type { WorkbenchApi } from "../lib/workbench-api";
import { createDraftStore, type DraftStore } from "./draft-store";
import { GenerateStudio } from "./GenerateStudio";
import { createImageDraftStore, type ImageDraftStore } from "./image-draft-store";
import { WashStudio } from "./WashStudio";
import { PRIMARY_IMAGE_MODEL, resolveImageModelPolicy } from "./image-model-policy";

const MODES = [
  { id: "batch", label: "批量处理", hint: "主产品批量替换场景，并生成四个正式视角" },
  { id: "reference", label: "单张改图", hint: "上传 1–10 张参考图，按顺序结合提示词修改" },
  { id: "prompt", label: "提示词生图", hint: "不上传参考图，直接用提示词生成" },
] as const;

type Mode = typeof MODES[number]["id"];
type UploadApi = WorkbenchApi;

export function UploadWorkspace({
  api,
  onOpenTask,
  batchDraftStore,
  imageDraftStore,
  initialMode,
}: {
  api: UploadApi;
  onOpenTask: (id: string) => void;
  batchDraftStore?: DraftStore;
  imageDraftStore?: ImageDraftStore;
  initialMode?: Mode;
}) {
  const [mode, setMode] = useState<Mode>(initialMode ?? "batch");
  const [models, setModels] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const batchStore = useMemo(() => batchDraftStore ?? createDraftStore(), [batchDraftStore]);
  const imageStore = useMemo(() => imageDraftStore ?? createImageDraftStore(), [imageDraftStore]);

  useEffect(() => {
    if (initialMode) setMode(initialMode);
  }, [initialMode]);

  useEffect(() => {
    const controller = new AbortController();
    setModels(null);
    setError("");
    void api.listImageModels(controller.signal).then((next) => {
      if (controller.signal.aborted) return;
      setModels(next);
      if (!resolveImageModelPolicy(next).ready) {
        setError(`未检测到 ${PRIMARY_IMAGE_MODEL}，请先连接本地 Gemini 生图通道`);
      }
    }).catch((reason) => {
      if (controller.signal.aborted) return;
      setModels([]);
      setError(reason instanceof Error ? reason.message : "图片模型读取失败");
    });
    return () => controller.abort();
  }, [api]);

  const policy = models === null ? null : resolveImageModelPolicy(models);

  return <div className="upload-workspace page-stack">
    <header className="upload-workspace-heading">
      <div><p className="eyebrow">UPLOAD</p><h1>上传与创作</h1><p>选择一种工作方式，任务确认后统一到“结果”查看进度和下载。</p></div>
      <div className="image-model-policy" aria-label="图片生成通道"><span>主通道</span><b>Gemini 3.1 Flash Image</b><small>GPT Image 2 自动备用</small></div>
    </header>

    <nav className="upload-mode-switcher" aria-label="上传模式">
      {MODES.map((item) => <button key={item.id} type="button" aria-label={item.label} aria-pressed={mode === item.id} onClick={() => setMode(item.id)}><b>{item.label}</b><span>{item.hint}</span></button>)}
    </nav>
    {error ? <div className="generate-alert" role="alert">{error}</div> : null}
    {models === null ? <p className="generate-notice" role="status">正在读取图片模型…</p> : null}

    {policy?.ready ? <div className="upload-mode-panes">
      <section data-testid="upload-pane-batch" hidden={mode !== "batch"}>
        <WashStudio api={api} embedded model={PRIMARY_IMAGE_MODEL} draftStore={batchStore} onOpenTask={onOpenTask} />
      </section>
      <section data-testid="upload-pane-reference" hidden={mode !== "reference"}>
        <GenerateStudio api={api} embedded variant="reference" selectedModel={PRIMARY_IMAGE_MODEL} draftStore={imageStore} onOpenTask={onOpenTask} />
      </section>
      <section data-testid="upload-pane-prompt" hidden={mode !== "prompt"}>
        <GenerateStudio api={api} embedded variant="prompt" selectedModel={PRIMARY_IMAGE_MODEL} draftStore={imageStore} onOpenTask={onOpenTask} />
      </section>
    </div> : null}
  </div>;
}
