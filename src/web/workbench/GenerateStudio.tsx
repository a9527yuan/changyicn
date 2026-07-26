import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sha256Blob } from "./draft-store";
import { createImageDraftStore, type ImageDraftStore } from "./image-draft-store";
import type { CreateImageJobInput, CreatedImageJob, ImageContextMessage, ImageJobOutput, ImageJobStatus, ImageRatio } from "./types";

const MAX_PROMPT_LENGTH = 8000;
const MAX_REFERENCES = 10;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const SUPPORTED_TYPES = new Set(["image/png", "image/jpeg", "image/jpg", "image/webp"]);

export type GenerateStudioApi = {
  listImageModels(signal?: AbortSignal): Promise<string[]>;
  createImageJob(input: CreateImageJobInput, signal?: AbortSignal): Promise<CreatedImageJob>;
  uploadImageReference(jobId: string, referenceId: string, body: Blob, signal?: AbortSignal): Promise<void>;
  confirmImageJob(jobId: string, signal?: AbortSignal): Promise<{ id: string; status: "queued" }>;
  getImageJob(jobId: string, signal?: AbortSignal): Promise<ImageJobStatus>;
  getImageResultBlob(jobId: string, stepId: string, signal?: AbortSignal): Promise<Blob>;
  retryImageOutput(jobId: string, stepId: string, signal?: AbortSignal): Promise<{ id: string; status: "pending" }>;
};

type ReferenceUploadStatus = "pending" | "uploading" | "uploaded" | "failed";
type ReferenceAsset = {
  localId: string;
  file: File;
  name: string;
  hash: string;
  type: string;
  remoteId?: string;
  uploadStatus: ReferenceUploadStatus;
  uploadError?: string;
};
type ResultAsset = { blob: Blob; url: string };
type ActiveDraft = { jobId: string };

export function deriveImageRatio(hasReferences: boolean, explicitRatio: ImageRatio | null): ImageRatio {
  return explicitRatio ?? (hasReferences ? "source" : "auto");
}

function inferredType(file: File): string {
  const declared = file.type.toLowerCase();
  if (declared) return declared;
  const extension = file.name.split(".").pop()?.toLowerCase();
  if (extension === "png") return "image/png";
  if (extension === "jpg" || extension === "jpeg") return "image/jpeg";
  if (extension === "webp") return "image/webp";
  return "";
}

export function validateGenerationInput(input: { prompt: string; model: string; count: number; references: File[] }): string[] {
  const errors: string[] = [];
  if (!input.prompt.trim()) errors.push("请输入提示词");
  if (input.prompt.length > MAX_PROMPT_LENGTH) errors.push("提示词不能超过 8000 字");
  if (!input.model.trim()) errors.push("请选择可用模型");
  if (!Number.isInteger(input.count) || input.count < 1 || input.count > 8) errors.push("生成数量必须是 1 到 8 的整数");
  if (input.references.length > MAX_REFERENCES) errors.push("参考图最多 10 张");
  if (input.references.some((file) => !SUPPORTED_TYPES.has(inferredType(file)))) errors.push("仅支持 PNG/JPG/JPEG/WEBP");
  if (input.references.some((file) => file.size > MAX_FILE_BYTES)) errors.push("单张参考图不能超过 25 MiB");
  return errors;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "操作失败，请重试";
}

async function runWithLimit<T>(items: T[], limit: number, task: (item: T) => Promise<void>): Promise<void> {
  let cursor = 0;
  let firstError: unknown;
  const worker = async () => {
    while (cursor < items.length) {
      const item = items[cursor];
      cursor += 1;
      try {
        await task(item);
      } catch (error) {
        firstError ??= error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (firstError) throw firstError;
}

function normalizedCreatedOutputs(outputs: CreatedImageJob["outputs"]): ImageJobOutput[] {
  return outputs.map((output) => ({
    ...output,
    error: null,
    resultAvailable: false,
    expiresAt: null,
    expired: false,
  }));
}

function ReferencePreview({ asset }: { asset: ReferenceAsset }) {
  const [source, setSource] = useState("");
  useEffect(() => {
    if (typeof URL.createObjectURL !== "function") return;
    const url = URL.createObjectURL(asset.file);
    setSource(url);
    return () => URL.revokeObjectURL(url);
  }, [asset.file]);
  return source ? <img src={source} alt={`${asset.name} 参考图`} /> : <span aria-hidden="true">IMG</span>;
}

const outputStatusLabel: Record<ImageJobOutput["status"], string> = {
  pending: "等待中",
  claimed: "生成中",
  succeeded: "已完成",
  failed: "失败",
};

export type EmbeddedStudioProps = {
  embedded?: boolean;
  onOpenTask?: (id: string) => void;
};

type GenerateStudioProps = EmbeddedStudioProps & {
  api: GenerateStudioApi;
  initialMessages?: ImageContextMessage[];
  hashFile?: (file: File) => Promise<string>;
  variant?: "reference" | "prompt";
  selectedModel?: string;
  draftStore?: ImageDraftStore;
};

export function GenerateStudio({
  api,
  initialMessages = [],
  hashFile = sha256Blob,
  embedded = false,
  variant,
  onOpenTask,
  selectedModel,
  draftStore,
}: GenerateStudioProps) {
  const store = useMemo(() => draftStore ?? createImageDraftStore(), [draftStore]);
  const [models, setModels] = useState<string[] | null>(null);
  const [model, setModel] = useState("");
  const [prompt, setPrompt] = useState("");
  const [count, setCount] = useState(4);
  const [explicitRatio, setExplicitRatio] = useState<ImageRatio | null>(null);
  const [references, setReferences] = useState<ReferenceAsset[]>([]);
  const referencesRef = useRef(references);
  const [messages, setMessages] = useState<ImageContextMessage[]>(initialMessages);
  const [outputs, setOutputs] = useState<ImageJobOutput[]>([]);
  const [jobStatus, setJobStatus] = useState("");
  const [watchJobId, setWatchJobId] = useState("");
  const [draftJobId, setDraftJobId] = useState("");
  const activeDraftRef = useRef<ActiveDraft | null>(null);
  const [resultAssets, setResultAssets] = useState<Record<string, ResultAsset>>({});
  const resultAssetsRef = useRef<Record<string, ResultAsset>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [draftReady, setDraftReady] = useState(!variant);
  const submitControllerRef = useRef<AbortController | null>(null);

  const ratio = variant === "prompt" ? (explicitRatio ?? "auto") : deriveImageRatio(references.length > 0, explicitRatio);
  const locked = !!draftJobId;

  const commitReferences = useCallback((next: ReferenceAsset[]) => {
    referencesRef.current = next;
    setReferences(next);
  }, []);

  const patchReference = useCallback((localId: string, patch: Partial<ReferenceAsset>) => {
    commitReferences(referencesRef.current.map((asset) => asset.localId === localId ? { ...asset, ...patch } : asset));
  }, [commitReferences]);

  useEffect(() => {
    if (!variant) return;
    let active = true;
    void store.load(variant).then((draft) => {
      if (!active || !draft) return;
      setPrompt(draft.prompt);
      if (!selectedModel) setModel(draft.model);
      setCount(draft.count);
      setExplicitRatio(draft.explicitRatio);
      commitReferences(draft.references.map((reference) => ({
        localId: reference.localId,
        file: new File([reference.blob], reference.name, { type: reference.type, lastModified: reference.lastModified }),
        name: reference.name,
        hash: reference.hash,
        type: reference.type,
        uploadStatus: "pending" as const,
      })));
    }).catch(() => {
      if (active) setNotice("草稿无法恢复，请重新选择图片");
    }).finally(() => {
      if (active) setDraftReady(true);
    });
    return () => { active = false; };
  }, [commitReferences, store, variant]);

  useEffect(() => {
    if (!variant || !draftReady || locked) return;
    const timer = window.setTimeout(() => {
      void store.save({
        mode: variant,
        prompt,
        model,
        count,
        explicitRatio,
        references: references.map((asset) => ({
          localId: asset.localId,
          name: asset.name,
          hash: asset.hash,
          type: asset.type,
          lastModified: asset.file.lastModified,
          blob: asset.file,
        })),
        updatedAt: Date.now(),
      });
    }, 100);
    return () => window.clearTimeout(timer);
  }, [count, draftReady, explicitRatio, locked, model, prompt, references, store, variant]);

  useEffect(() => {
    if (selectedModel) {
      setModels([selectedModel]);
      setModel(selectedModel);
      return;
    }
    const controller = new AbortController();
    setModels(null);
    setError("");
    void api.listImageModels(controller.signal).then((next) => {
      if (controller.signal.aborted) return;
      setModels(next);
      if (!next.length) {
        setModel("");
        setError("未检测到可用图像模型，请确认图像服务已连接");
        return;
      }
      setModel((current) => next.includes(current) ? current : next[0]);
    }).catch((reason) => {
      if (!controller.signal.aborted) {
        setModels([]);
        setModel("");
        setError(messageOf(reason));
      }
    });
    return () => controller.abort();
  }, [api, selectedModel]);

  const loadJob = useCallback(async (jobId: string, signal: AbortSignal) => {
    const next = await api.getImageJob(jobId, signal);
    if (signal.aborted) return;
    setJobStatus(next.status);
    setOutputs(next.outputs);
    for (const output of next.outputs) {
      if (output.status !== "succeeded" || !output.resultAvailable || resultAssetsRef.current[output.id]) continue;
      try {
        const blob = await api.getImageResultBlob(jobId, output.id, signal);
        if (signal.aborted) return;
        const asset = { blob, url: URL.createObjectURL(blob) };
        resultAssetsRef.current = { ...resultAssetsRef.current, [output.id]: asset };
        setResultAssets(resultAssetsRef.current);
      } catch (reason) {
        if (!signal.aborted) setError(messageOf(reason));
      }
    }
  }, [api]);

  useEffect(() => {
    if (!watchJobId) return;
    const controller = new AbortController();
    const refresh = () => void loadJob(watchJobId, controller.signal).catch((reason) => {
      if (!controller.signal.aborted) setError(messageOf(reason));
    });
    refresh();
    const timer = window.setInterval(refresh, 2500);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [loadJob, watchJobId]);

  useEffect(() => () => {
    submitControllerRef.current?.abort();
    for (const asset of Object.values(resultAssetsRef.current)) URL.revokeObjectURL(asset.url);
  }, []);

  const addFiles = async (fileList: FileList | File[]) => {
    if (locked) return;
    setError("");
    setNotice("");
    const incoming = Array.from(fileList);
    const available = Math.max(0, MAX_REFERENCES - referencesRef.current.length);
    const accepted: ReferenceAsset[] = [];
    const hashes = new Set(referencesRef.current.map((asset) => asset.hash));
    let skippedDuplicate = false;
    let skippedInvalid = "";
    for (const file of incoming.slice(0, available)) {
      const type = inferredType(file);
      if (!SUPPORTED_TYPES.has(type)) {
        skippedInvalid ||= `${file.name}：仅支持 PNG/JPG/JPEG/WEBP`;
        continue;
      }
      if (file.size > MAX_FILE_BYTES) {
        skippedInvalid ||= `${file.name}：单张参考图不能超过 25 MiB`;
        continue;
      }
      try {
        const hash = await hashFile(file);
        if (hashes.has(hash)) {
          skippedDuplicate = true;
          continue;
        }
        hashes.add(hash);
        accepted.push({
          localId: `${hash}-${file.name}-${file.lastModified}`,
          file,
          name: file.name,
          hash,
          type,
          uploadStatus: "pending",
        });
      } catch (reason) {
        skippedInvalid ||= messageOf(reason);
      }
    }
    commitReferences([...referencesRef.current, ...accepted]);
    if (incoming.length > available) setNotice("参考图最多 10 张，超出部分已跳过");
    else if (skippedDuplicate) setNotice("已跳过重复参考图（SHA-256 相同）");
    else if (skippedInvalid) setError(skippedInvalid);
  };

  const moveReference = (index: number, direction: -1 | 1) => {
    if (locked) return;
    const target = index + direction;
    if (target < 0 || target >= referencesRef.current.length) return;
    const next = [...referencesRef.current];
    [next[index], next[target]] = [next[target], next[index]];
    commitReferences(next);
  };

  const removeReference = (localId: string) => {
    if (locked) return;
    const next = referencesRef.current.filter((asset) => asset.localId !== localId);
    commitReferences(next);
    if (!next.length && explicitRatio === "source") setExplicitRatio(null);
  };

  const execute = async () => {
    if (busy) return;
    const inputErrors = validateGenerationInput({ prompt, model, count, references: referencesRef.current.map((asset) => asset.file) });
    if (variant === "reference" && referencesRef.current.length === 0) inputErrors.push("单张改图请至少添加一张参考图");
    if (ratio === "source" && referencesRef.current.length === 0) inputErrors.push("跟随原图比例需要至少一张参考图");
    if (inputErrors.length) {
      setError(inputErrors[0]);
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    const controller = new AbortController();
    submitControllerRef.current?.abort();
    submitControllerRef.current = controller;
    try {
      let activeDraft = activeDraftRef.current;
      if (!activeDraft) {
        setNotice("正在创建任务…");
        const currentReferences = referencesRef.current;
        const created = await api.createImageJob({
          prompt: prompt.trim(),
          model,
          ratio,
          count,
          references: currentReferences.map((asset) => asset.name),
          messages: messages.slice(-8),
        }, controller.signal);
        const remoteByPosition = new Map(created.references.map((reference) => [reference.position, reference.id]));
        const boundReferences = currentReferences.map((asset, position) => ({
          ...asset,
          remoteId: remoteByPosition.get(position),
          uploadStatus: "pending" as const,
          uploadError: undefined,
        }));
        commitReferences(boundReferences);
        activeDraft = { jobId: created.id };
        activeDraftRef.current = activeDraft;
        setDraftJobId(created.id);
        setOutputs(normalizedCreatedOutputs(created.outputs));
        setJobStatus("draft");
      }
      const missing = referencesRef.current.filter((asset) => asset.uploadStatus !== "uploaded");
      if (missing.length) setNotice("正在上传参考图…");
      await runWithLimit(missing, 2, async (asset) => {
        if (!asset.remoteId) throw new Error(`${asset.name}：服务未返回参考图上传标识`);
        patchReference(asset.localId, { uploadStatus: "uploading", uploadError: undefined });
        try {
          await api.uploadImageReference(activeDraft!.jobId, asset.remoteId, asset.file, controller.signal);
          patchReference(asset.localId, { uploadStatus: "uploaded", uploadError: undefined });
        } catch (reason) {
          patchReference(asset.localId, { uploadStatus: "failed", uploadError: messageOf(reason) });
          throw reason;
        }
      });
      setNotice("正在确认任务…");
      await api.confirmImageJob(activeDraft.jobId, controller.signal);
      const assistantSummary = `已提交 ${count} 张生成任务`;
      setMessages((current) => [...current, { role: "user" as const, content: prompt.trim() }, { role: "assistant" as const, content: assistantSummary }].slice(-8));
      setPrompt("");
      setNotice(onOpenTask ? "任务已确认，正在前往结果页" : "任务已确认，正在读取结果");
      setJobStatus("queued");
      if (onOpenTask) onOpenTask(activeDraft.jobId);
      else setWatchJobId(activeDraft.jobId);
      if (variant) {
        setDraftReady(false);
        await store.clear(variant);
      }
      activeDraftRef.current = null;
      setDraftJobId("");
    } catch (reason) {
      if (!controller.signal.aborted) {
        setError(messageOf(reason));
        setNotice(activeDraftRef.current ? "上传进度已保留，只会重试缺失参考图" : "");
      }
    } finally {
      setBusy(false);
    }
  };

  const retryOutput = async (output: ImageJobOutput) => {
    if (!watchJobId) return;
    setError("");
    const controller = new AbortController();
    try {
      await api.retryImageOutput(watchJobId, output.id, controller.signal);
      setOutputs((current) => current.map((item) => item.id === output.id ? { ...item, status: "pending", error: null, resultAvailable: false } : item));
      setJobStatus("queued");
    } catch (reason) {
      setError(messageOf(reason));
    }
  };

  const continueFromResult = async (output: ImageJobOutput) => {
    if (!watchJobId) return;
    setError("");
    try {
      let result = resultAssetsRef.current[output.id];
      if (!result) {
        const blob = await api.getImageResultBlob(watchJobId, output.id);
        result = { blob, url: URL.createObjectURL(blob) };
        resultAssetsRef.current = { ...resultAssetsRef.current, [output.id]: result };
        setResultAssets(resultAssetsRef.current);
      }
      const nextFile = new File([result.blob], output.outputName, { type: result.blob.type || "image/png", lastModified: Date.now() });
      const hash = await hashFile(nextFile);
      const first: ReferenceAsset = {
        localId: `${hash}-${nextFile.name}-${nextFile.lastModified}`,
        file: nextFile,
        name: nextFile.name,
        hash,
        type: inferredType(nextFile),
        uploadStatus: "pending",
      };
      commitReferences([first, ...referencesRef.current.filter((asset) => asset.hash !== hash)].slice(0, MAX_REFERENCES));
      setExplicitRatio(null);
      setMessages((current) => [...current, { role: "assistant" as const, content: `已选择 V${output.position + 1} 作为下一轮第一张参考图` }].slice(-8));
      setNotice("已将所选结果放入参考图，请输入下一轮要求");
    } catch (reason) {
      setError(messageOf(reason));
    }
  };

  const sortedOutputs = useMemo(() => [...outputs].sort((a, b) => a.position - b.position), [outputs]);

  return <div className={`generate-studio page-stack${embedded ? " is-embedded" : ""}`}>
    {!embedded ? <header className="page-heading generate-heading">
      <p className="eyebrow">CONVERSATIONAL IMAGE</p>
      <h1>提示词创作</h1>
      <p>用提示词和最多 10 张参考图持续创作；每一轮都会进入真实任务队列。</p>
    </header> : null}

    {error ? <div className="generate-alert" role="alert">{error}</div> : null}
    {notice ? <p className="generate-notice" role="status">{notice}</p> : null}

    <section className="generate-conversation" aria-label="已确认对话上下文">
      {messages.length ? messages.slice(-8).map((message, index) => <p key={`${message.role}-${index}`} className={`message-${message.role}`}><b>{message.role === "user" ? "你" : "创作助手"}</b><span>{message.content}</span></p>) : <p className="generate-empty-context">还没有已确认的对话。输入本轮要求开始创作。</p>}
    </section>

    <section className="generate-compose" aria-label="生图输入">
      <label className="generate-prompt"><span>本轮提示词 <small>{prompt.length}/{MAX_PROMPT_LENGTH}</small></span><textarea aria-label="提示词" maxLength={MAX_PROMPT_LENGTH} disabled={locked} value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="描述你要生成或修改的画面…" /></label>
      <div className="generate-controls">
        {!embedded ? <label><span>模型</span><select aria-label="模型" disabled={locked || models === null || models.length === 0} value={model} onChange={(event) => setModel(event.target.value)}>{models?.map((item) => <option key={item} value={item}>{item}</option>)}</select></label> : null}
        <label><span>画面比例</span><select aria-label="画面比例" disabled={locked} value={ratio} onChange={(event) => setExplicitRatio(event.target.value as ImageRatio)}>
          <option value="auto">自动</option>
          <option value="source" disabled={!references.length}>跟随第一张参考图</option>
          <option value="square">方形</option>
          <option value="landscape">横向</option>
          <option value="portrait">竖向</option>
          <option value="wide">宽幅</option>
        </select></label>
        <label><span>生成数量</span><select aria-label="生成数量" disabled={locked} value={String(count)} onChange={(event) => setCount(Number(event.target.value))}>{Array.from({ length: 8 }, (_, index) => index + 1).map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
      </div>

      {variant !== "prompt" ? <div className="generate-dropzone" aria-label="参考图拖放区" onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); void addFiles(event.dataTransfer.files); }}>
        <div><b>参考图 1–10 张</b><span>第一张是主要参考，可拖入 PNG/JPG/JPEG/WEBP</span></div>
        <label className="generate-file-button">选择图片<input aria-label="添加参考图" type="file" multiple disabled={locked} accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp" onChange={(event) => { const input = event.currentTarget; void addFiles(input.files ?? []).finally(() => { input.value = ""; }); }} /></label>
      </div> : null}

      {variant !== "prompt" && references.length ? <div className="generate-reference-list" aria-label="参考图列表">{references.map((asset, index) => <article key={asset.localId}>
        <ReferencePreview asset={asset} />
        <div><b data-testid="reference-name">{asset.name}</b><small>{asset.uploadStatus === "uploaded" ? "已上传" : asset.uploadStatus === "failed" ? "上传失败" : asset.uploadStatus === "uploading" ? "上传中" : "待上传"}</small></div>
        <div className="generate-reference-actions"><button type="button" aria-label={`上移 ${asset.name}`} disabled={locked || index === 0} onClick={() => moveReference(index, -1)}>↑</button><button type="button" aria-label={`下移 ${asset.name}`} disabled={locked || index === references.length - 1} onClick={() => moveReference(index, 1)}>↓</button><button type="button" aria-label={`删除 ${asset.name}`} disabled={locked} onClick={() => removeReference(asset.localId)}>删除</button></div>
      </article>)}</div> : null}

      <button className="primary-action generate-submit" type="button" disabled={busy || !model || models === null} onClick={() => void execute()}>{busy ? "提交中…" : draftJobId ? "重试缺失上传" : "开始生成"}</button>
    </section>

    {!onOpenTask && sortedOutputs.length ? <section className="generate-results" aria-label="本轮结果">
      <header><div><p className="eyebrow">LIVE OUTPUTS</p><h2>本轮结果</h2></div><span>{jobStatus || "draft"}</span></header>
      <div className="generate-result-grid">{sortedOutputs.map((output) => {
        const label = `V${output.position + 1}`;
        const result = resultAssets[output.id];
        return <article key={output.id} data-testid="image-slot" data-position={output.position} className={`result-${output.status}`}>
          <header><b>{label}</b><span>{outputStatusLabel[output.status]}</span></header>
          {result ? <img src={result.url} alt={`${label} 生成结果`} /> : <div className="generate-result-state" aria-hidden="true"><span>{output.status === "claimed" ? "生成中" : "等待结果"}</span></div>}
          {output.error ? <p>{output.error}</p> : null}
          {output.status === "failed" ? <button type="button" aria-label={`重试 ${label}`} onClick={() => void retryOutput(output)}>重试</button> : null}
          {output.status === "succeeded" && result ? <button type="button" aria-label={`继续修改 ${label}`} onClick={() => void continueFromResult(output)}>继续修改</button> : null}
        </article>;
      })}</div>
    </section> : null}
  </div>;
}