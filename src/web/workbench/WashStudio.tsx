import { useEffect, useMemo, useRef, useState } from "react";
import { BATCH_OUTPUT_COUNT, BATCH_OUTPUTS, buildScenePlan, naturalCompare } from "../../shared/naming";
import type { CreateBatchJobInput, CreatedBatchJob, DuplicateBatchScene } from "./types";
import { DRAFT_SCHEMA_VERSION, createDraftStore, sha256Blob, type DraftImageAsset, type DraftStore, type WashDraft } from "./draft-store";
import { BuyerReviewTemplatePicker } from "./BuyerReviewTemplatePicker";

const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const BATCH_UPLOAD_CONCURRENCY = 3;
const OUTPUT_LABELS = BATCH_OUTPUTS.map((output) => ({
  number: output.angleNumber,
  label: output.kind === "replace" ? "替换基础" : output.angleName,
}));
const SUPPORTED_TYPES = new Set(["image/png", "image/jpeg", "image/jpg", "image/webp"]);

export type WashStudioApi = {
  createBatchJob(input: CreateBatchJobInput, signal?: AbortSignal): Promise<CreatedBatchJob>;
  saveGeneralReviewTemplate?(text: string): Promise<{ candidateCount: number; updatedAt: string }>;
  uploadBatchMain(jobId: string, body: Blob, signal?: AbortSignal): Promise<void>;
  uploadBatchSupport(jobId: string, referenceId: string, body: Blob, signal?: AbortSignal): Promise<void>;
  uploadBatchScene(jobId: string, sceneId: string, body: Blob, signal?: AbortSignal): Promise<void>;
  confirmBatchJob(jobId: string, signal?: AbortSignal): Promise<{ id: string; status: "queued" }>;
};

type Dimensions = { width: number; height: number };
type AssetKind = "product" | "supports" | "scenes";

function freshSubmitKey(): string {
  const random = typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `wash-${random}`;
}

function emptyDraft(): WashDraft {
  return {
    id: "active",
    schemaVersion: DRAFT_SCHEMA_VERSION,
    displayName: `批量洗图 ${new Date().toLocaleDateString("zh-CN")}`,
    customInstructions: "",
    reviewTemplateType: "general",
    submitKey: freshSubmitKey(),
    confirmed: false,
    updatedAt: Date.now(),
    product: null,
    supports: [],
    scenes: [],
  };
}

function inferType(file: File): string {
  if (file.type) return file.type.toLowerCase();
  const extension = file.name.split(".").pop()?.toLowerCase();
  return extension === "png" ? "image/png" : extension === "webp" ? "image/webp" : extension === "jpg" || extension === "jpeg" ? "image/jpeg" : "";
}

export async function inspectLocalImage(file: File): Promise<Dimensions> {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(file);
    const dimensions = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    if (!dimensions.width || !dimensions.height) throw new Error("图片文件已损坏或无法解码");
    return dimensions;
  }
  return new Promise<Dimensions>((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      if (!image.naturalWidth || !image.naturalHeight) reject(new Error("图片文件已损坏或无法解码"));
      else resolve({ width: image.naturalWidth, height: image.naturalHeight });
    };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error("图片文件已损坏或无法解码")); };
    image.src = url;
  });
}

function messageOf(error: unknown): string {
  if (error && typeof error === "object" && "code" in error && error.code === "idempotency-conflict") {
    return "提交标识与服务器已有任务不一致。请保留当前文件并新建本地草稿后再试。";
  }
  return error instanceof Error ? error.message : "操作失败，请重试";
}

export async function runWithLimit<T>(items: T[], limit: number, task: (item: T) => Promise<void>): Promise<void> {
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
  if (firstError !== undefined) throw firstError;
}

function globalHashConflicts(draft: WashDraft): string[] {
  const byHash = new Map<string, string[]>();
  const add = (asset: DraftImageAsset, group: string) => {
    const owners = byHash.get(asset.hash) ?? [];
    owners.push(`${group}“${asset.name}”`);
    byHash.set(asset.hash, owners);
  };
  if (draft.product) add(draft.product, "主产品");
  draft.supports.forEach((asset) => add(asset, "结构参考图"));
  draft.scenes.forEach((asset) => add(asset, "场景图片"));
  return [...byHash.values()].filter((owners) => owners.length > 1).map((owners) => owners.join(" 与 "));
}

type InFlightExecution = { generation: number; controller: AbortController };

function invalidContract(detail: string): Error {
  return new Error(`服务器返回的上传契约无效：${detail}`);
}

const SHA256 = /^[0-9a-f]{64}$/;

function validateHashedContract(draft: WashDraft, created: CreatedBatchJob): void {
  if (!("newScenes" in created)) return;
  const raw = created as unknown as Record<string, unknown>;
  if (!Array.isArray(raw.newScenes) || !Array.isArray(raw.duplicateScenes)) throw invalidContract("去重场景清单缺失");
  const validIdentity = (raw.status === "draft" && typeof raw.id === "string" && !!raw.id.trim())
    || (raw.status === "duplicate" && raw.id === null);
  if (!validIdentity) throw invalidContract("任务 ID 与状态不一致");
  if ((raw.status === "draft" && raw.newScenes.length === 0) || (raw.status === "duplicate" && raw.newScenes.length !== 0)) throw invalidContract("任务状态与新增场景不一致");
  if (!Number.isInteger(raw.sceneCount) || raw.sceneCount !== raw.newScenes.length) throw invalidContract("新增场景数量不一致");

  const selectedHashes = new Set(draft.scenes.filter((asset) => asset.selected !== false).map((asset) => asset.hash));
  const newHashes = new Set<string>();
  for (const item of raw.newScenes as Array<Record<string, unknown>>) {
    if (typeof item.id !== "string" || !item.id.trim()) throw invalidContract("新增场景 ID 缺失");
    if (typeof item.hash !== "string" || !SHA256.test(item.hash) || !selectedHashes.has(item.hash) || newHashes.has(item.hash)) {
      throw invalidContract("新增场景 hash 缺失、非法、重复或不匹配");
    }
    newHashes.add(item.hash);
  }

  const duplicateHashes = new Set<string>();
  for (const item of raw.duplicateScenes as Array<Record<string, unknown>>) {
    if (typeof item.jobId !== "string" || !item.jobId.trim() || typeof item.sceneId !== "string" || !item.sceneId.trim()) {
      throw invalidContract("重复场景任务或场景 ID 缺失");
    }
    if (typeof item.hash !== "string" || !SHA256.test(item.hash) || !selectedHashes.has(item.hash) || duplicateHashes.has(item.hash) || newHashes.has(item.hash)) {
      throw invalidContract("重复场景 hash 缺失、非法、重复或与新增场景重叠");
    }
    duplicateHashes.add(item.hash);
  }
  if (newHashes.size + duplicateHashes.size !== selectedHashes.size
    || [...selectedHashes].some((hash) => !newHashes.has(hash) && !duplicateHashes.has(hash))) {
    throw invalidContract("场景 hash 清单未精确覆盖本次选择");
  }
}

function applyCreatedContract(draft: WashDraft, created: CreatedBatchJob, expectedJobId?: string): WashDraft {
  if (typeof created.id !== "string" || !created.id.trim()) throw invalidContract("任务 ID 缺失");
  if (expectedJobId && created.id !== expectedJobId) throw invalidContract("任务 ID 与已恢复草稿不一致");

  const selectedScenes = draft.scenes.filter((asset) => asset.selected !== false);
  const hashedContract = "newScenes" in created;
  const returnedScenes = hashedContract ? created.newScenes : created.scenes;
  if (!Array.isArray(returnedScenes) || !Array.isArray(created.references)) throw invalidContract("资源清单缺失");
  if (created.sceneCount !== returnedScenes.length || (!hashedContract && returnedScenes.length !== selectedScenes.length)) {
    throw invalidContract("场景数量不完整");
  }
  if (created.references.length !== draft.supports.length) throw invalidContract("结构参考数量不完整");

  const sceneIds = new Map<number, string>();
  const sceneIdsByHash = new Map<string, string>();
  for (const scene of returnedScenes) {
    if (typeof scene.id !== "string" || !scene.id.trim()) throw invalidContract("场景 ID 缺失");
    if (hashedContract) {
      const hash = (scene as { hash?: unknown }).hash;
      if (typeof hash !== "string" || !SHA256.test(hash) || !selectedScenes.some((asset) => asset.hash === hash) || sceneIdsByHash.has(hash)) {
        throw invalidContract("场景 hash 缺失、非法、重复或不匹配");
      }
      sceneIdsByHash.set(hash, scene.id);
      continue;
    }
    if (!Number.isInteger(scene.position) || scene.position < 0 || scene.position >= selectedScenes.length || sceneIds.has(scene.position)) {
      throw invalidContract("场景 position 缺失、重复或越界");
    }
    if (scene.sourceName !== selectedScenes[scene.position]?.name) throw invalidContract("场景文件名与 position 不匹配");
    sceneIds.set(scene.position, scene.id);
  }

  const supportIds = new Map<number, string>();
  for (const reference of created.references) {
    if (typeof reference.id !== "string" || !reference.id.trim()) throw invalidContract("结构参考 ID 缺失");
    if (!Number.isInteger(reference.position) || reference.position < 0 || reference.position >= draft.supports.length || supportIds.has(reference.position)) {
      throw invalidContract("结构参考 position 缺失、重复或越界");
    }
    if (reference.originalName !== draft.supports[reference.position]?.name) throw invalidContract("结构参考文件名与 position 不匹配");
    supportIds.set(reference.position, reference.id);
  }

  let selectedPosition = 0;
  return {
    ...draft,
    jobId: created.id,
    product: draft.product ? { ...draft.product, remoteId: "main" } : null,
    supports: draft.supports.map((asset, position) => ({ ...asset, remoteId: supportIds.get(position)! })),
    scenes: draft.scenes.map((asset) => {
      if (asset.selected === false) return asset;
      const remoteId = hashedContract ? sceneIdsByHash.get(asset.hash) : sceneIds.get(selectedPosition);
      selectedPosition += 1;
      return remoteId ? { ...asset, remoteId } : asset;
    }),
  };
}
function FileThumb({ asset }: { asset: DraftImageAsset }) {
  const [source, setSource] = useState("");
  useEffect(() => {
    if (typeof URL.createObjectURL !== "function") return;
    const next = URL.createObjectURL(asset.blob);
    setSource(next);
    return () => URL.revokeObjectURL(next);
  }, [asset.blob]);
  return source ? <img src={source} alt="" /> : <span className="wash-thumb-placeholder" aria-hidden="true">IMG</span>;
}

export function WashStudio({ api, onOpenTask, draftStore, inspectImage = inspectLocalImage, embedded = false, model = "gpt-image-2" }: {
  api: WashStudioApi;
  onOpenTask?: (id: string) => void;
  draftStore?: DraftStore;
  inspectImage?: (file: File) => Promise<Dimensions>;
  embedded?: boolean;
  model?: string;
}) {
  const store = useMemo(() => draftStore ?? createDraftStore(), [draftStore]);
  const [draft, setDraft] = useState<WashDraft>(() => emptyDraft());
  const draftRef = useRef(draft);
  const dirtyRef = useRef(false);
  const [ready, setReady] = useState(false);
  const [stage, setStage] = useState<"editing" | "confirm">("editing");
  const [notices, setNotices] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [dedupeResult, setDedupeResult] = useState<{ newCount: number; duplicates: DuplicateBatchScene[] } | null>(null);
  const [removedScenes, setRemovedScenes] = useState<DraftImageAsset[] | null>(null);
  const inFlightRef = useRef<InFlightExecution | null>(null);
  const nextGenerationRef = useRef(0);
  const mountedRef = useRef(true);
  const selectionTokensRef = useRef({ product: 0, supports: 0, scenes: 0 });

  useEffect(() => {
    mountedRef.current = true;
    let active = true;
    void (async () => {
      await store.cleanup();
      const restored = await store.load();
      if (active && restored && !dirtyRef.current) {
        const normalized = { ...restored, reviewTemplateType: restored.reviewTemplateType ?? "general" };
        draftRef.current = normalized;
        setDraft(normalized);
        if (restored.jobId) setStatus(restored.confirmed ? "任务已提交，可前往结果查看" : "已恢复本机草稿，可继续上传缺失文件");
      }
      if (active) setReady(true);
    })();
    return () => {
      active = false;
      mountedRef.current = false;
      inFlightRef.current?.controller.abort();
    };
  }, [store]);

  const isCurrentExecution = (execution: InFlightExecution) => mountedRef.current && inFlightRef.current === execution;

  const commit = async (next: WashDraft, execution?: InFlightExecution) => {
    if (execution && !isCurrentExecution(execution)) return draftRef.current;
    const saved = { ...next, updatedAt: Date.now() };
    draftRef.current = saved;
    setDraft(saved);
    await store.save(saved);
    return saved;
  };

  const edit = (change: (current: WashDraft) => WashDraft) => {
    if (draftRef.current.jobId) return;
    dirtyRef.current = true;
    setStage("editing");
    setDedupeResult(null);
    const next = { ...change(draftRef.current), updatedAt: Date.now() };
    draftRef.current = next;
    setDraft(next);
    void store.save(next);
  };

  const toAsset = async (file: File, selected?: boolean): Promise<DraftImageAsset> => {
    const type = inferType(file);
    if (!SUPPORTED_TYPES.has(type)) throw new Error(`${file.name}：仅支持 PNG/JPG/JPEG/WEBP`);
    if (file.size > MAX_FILE_BYTES) throw new Error(`${file.name}：单个文件不能超过 25 MiB`);
    let dimensions: Dimensions;
    try { dimensions = await inspectImage(file); } catch (error) { throw new Error(`${file.name}：${messageOf(error)}`); }
    const hash = await sha256Blob(file);
    return {
      localId: `${hash}-${file.name}-${file.lastModified}`,
      blob: file,
      name: file.name,
      type,
      size: file.size,
      width: dimensions.width,
      height: dimensions.height,
      hash,
      ...(selected === undefined ? {} : { selected }),
      uploadStatus: "pending",
    };
  };

  const chooseProduct = async (files: FileList | null) => {
    const token = selectionTokensRef.current.product + 1;
    selectionTokensRef.current.product = token;
    if (!files?.length || draftRef.current.jobId) return;
    setNotices([]);
    try {
      const product = await toAsset(files[0]);
      if (selectionTokensRef.current.product !== token) return;
      const latest = draftRef.current;
      if (latest.jobId) return;
      const support = latest.supports.find((asset) => asset.hash === product.hash);
      const scene = latest.scenes.find((asset) => asset.hash === product.hash);
      if (support || scene) {
        setNotices([`${product.name}：与已选${support ? "结构参考图" : "场景图片"}重复`]);
        return;
      }
      edit((current) => ({ ...current, product, confirmed: false, submitKey: freshSubmitKey() }));
    } catch (error) {
      if (selectionTokensRef.current.product === token && !draftRef.current.jobId) setNotices([messageOf(error)]);
    }
  };

  const chooseMany = async (kind: "supports" | "scenes", files: FileList | File[] | null) => {
    const token = selectionTokensRef.current[kind] + 1;
    selectionTokensRef.current[kind] = token;
    if (!files || draftRef.current.jobId) return;
    const max = kind === "supports" ? 4 : 100;
    const incomingFiles = Array.from(files);
    const incoming = incomingFiles.slice(0, max);
    const candidates: DraftImageAsset[] = [];
    const collectionLabel = kind === "supports" ? "结构参考图" : "场景图片";
    const messages: string[] = incomingFiles.length > max ? [`${collectionLabel}最多 ${max} 张`] : [];
    const incomingHashes = new Set<string>();
    for (const file of incoming) {
      try {
        const asset = await toAsset(file, kind === "scenes" ? true : undefined);
        if (selectionTokensRef.current[kind] !== token || draftRef.current.jobId) return;
        if (incomingHashes.has(asset.hash)) {
          messages.push(`${file.name}：已跳过重复图片`);
          continue;
        }
        incomingHashes.add(asset.hash);
        candidates.push(asset);
      } catch (error) {
        if (selectionTokensRef.current[kind] !== token || draftRef.current.jobId) return;
        messages.push(messageOf(error));
      }
    }
    if (selectionTokensRef.current[kind] !== token) return;
    const latest = draftRef.current;
    if (latest.jobId) return;
    const existing = latest[kind];
    const existingHashes = new Set(existing.map((asset) => asset.hash));
    const otherCollection = kind === "supports" ? latest.scenes : latest.supports;
    const otherLabel = kind === "supports" ? "场景图片" : "结构参考图";
    const accepted: DraftImageAsset[] = [];
    for (const asset of candidates) {
      if (asset.hash === latest.product?.hash) {
        messages.push(`${asset.name}：主产品不能同时作为场景或结构参考`);
        continue;
      }
      if (existingHashes.has(asset.hash)) {
        messages.push(`${asset.name}：已在${collectionLabel}清单中`);
        continue;
      }
      if (otherCollection.some((item) => item.hash === asset.hash)) {
        messages.push(`${asset.name}：已与${otherLabel}重复`);
        continue;
      }
      existingHashes.add(asset.hash);
      accepted.push(asset);
    }
    const capacity = Math.max(0, max - existing.length);
    const added = accepted.slice(0, capacity);
    if (accepted.length > capacity && !messages.includes(`${collectionLabel}最多 ${max} 张`)) {
      messages.push(`${collectionLabel}最多 ${max} 张`);
    }
    const next = [...existing, ...added];
    if (kind === "scenes") next.sort((a, b) => naturalCompare(a.name, b.name));
    setNotices(messages);
    if (added.length) edit((current) => ({ ...current, [kind]: next, confirmed: false, submitKey: freshSubmitKey() }));
  };
  const removeSelectedScenes = () => {
    if (draftRef.current.jobId) return;
    const selected = draftRef.current.scenes.filter((asset) => asset.selected !== false);
    if (!selected.length) return;
    setRemovedScenes(draftRef.current.scenes);
    edit((current) => ({ ...current, scenes: current.scenes.filter((asset) => asset.selected === false) }));
  };
  const undoRemovedScenes = () => {
    if (!removedScenes || draftRef.current.jobId) return;
    const snapshot = removedScenes;
    setRemovedScenes(null);
    edit((current) => ({ ...current, scenes: snapshot }));
  };

  const moveScene = (index: number, direction: -1 | 1) => edit((current) => {
    const next = [...current.scenes];
    const target = index + direction;
    if (target < 0 || target >= next.length) return current;
    [next[index], next[target]] = [next[target], next[index]];
    return { ...current, scenes: next };
  });

  const contractLocked = !!draft.jobId;
  const hashConflicts = globalHashConflicts(draft);
  const selectedScenes = draft.scenes.filter((asset) => asset.selected !== false);
  const duplicateNames = new Set<string>();
  const seenNames = new Set<string>();
  for (const scene of selectedScenes) {
    const key = scene.name.toLocaleLowerCase("zh-CN");
    if (seenNames.has(key)) duplicateNames.add(scene.name);
    seenNames.add(key);
  }
  const uploadAssets = [...(draft.product ? [draft.product] : []), ...draft.supports, ...selectedScenes];
  const uploadedCount = uploadAssets.filter((asset) => asset.uploadStatus === "uploaded").length;
  const remainingUploadCount = uploadAssets.length - uploadedCount;
  const customTooLong = draft.customInstructions.length > 1200;
  const canScan = ready && !contractLocked && !!draft.product && selectedScenes.length >= 1 && selectedScenes.length <= 100 && !customTooLong && !!draft.displayName.trim() && !!model.trim() && duplicateNames.size === 0 && hashConflicts.length === 0 && !busy;

  const scan = () => {
    if (!canScan) return;
    setNotices([]);
    setStage("confirm");
    setStatus("本地预检完成，尚未创建服务器任务");
  };

  const patchAsset = async (kind: AssetKind, localId: string, patch: Partial<DraftImageAsset>, execution: InFlightExecution) => {
    if (!isCurrentExecution(execution)) return;
    const current = draftRef.current;
    const next = kind === "product"
      ? { ...current, product: current.product?.localId === localId ? { ...current.product, ...patch } : current.product }
      : { ...current, [kind]: current[kind].map((asset) => asset.localId === localId ? { ...asset, ...patch } : asset) };
    await commit(next, execution);
  };

  const uploadAsset = async (kind: AssetKind, asset: DraftImageAsset, jobId: string, execution: InFlightExecution) => {
    if (!isCurrentExecution(execution) || asset.uploadStatus === "uploaded") return;
    if (kind !== "product" && !asset.remoteId?.trim()) throw invalidContract(`${asset.name} 缺少远程资源 ID`);
    await patchAsset(kind, asset.localId, { uploadStatus: "uploading", uploadError: undefined }, execution);
    if (!isCurrentExecution(execution)) return;
    try {
      if (kind === "product") await api.uploadBatchMain(jobId, asset.blob, execution.controller.signal);
      else if (kind === "supports") await api.uploadBatchSupport(jobId, asset.remoteId!, asset.blob, execution.controller.signal);
      else await api.uploadBatchScene(jobId, asset.remoteId!, asset.blob, execution.controller.signal);
      await patchAsset(kind, asset.localId, { uploadStatus: "uploaded", uploadError: undefined }, execution);
    } catch (error) {
      if (isCurrentExecution(execution)) await patchAsset(kind, asset.localId, { uploadStatus: "failed", uploadError: messageOf(error) }, execution);
      throw error;
    }
  };

  const removeProduct = () => {
    if (draftRef.current.jobId) return;
    setStage("editing");
    setNotices([]);
    edit((current) => ({ ...current, product: null, confirmed: false, submitKey: freshSubmitKey() }));
  };
  const removeSupport = (localId: string) => {
    if (draftRef.current.jobId) return;
    setStage("editing");
    setNotices([]);
    edit((current) => ({ ...current, supports: current.supports.filter((asset) => asset.localId !== localId), confirmed: false, submitKey: freshSubmitKey() }));
  };
  const clearSelectedImages = () => {
    if (draftRef.current.jobId) return;
    setStage("editing");
    setRemovedScenes(null);
    setNotices([]);
    setStatus("已清空本次选择，可重新添加图片");
    edit((current) => ({ ...current, product: null, supports: [], scenes: [], confirmed: false, submitKey: freshSubmitKey() }));
  };

  const clearBatch = async () => {
    if (busy || inFlightRef.current) return;
    selectionTokensRef.current.product += 1;
    selectionTokensRef.current.supports += 1;
    selectionTokensRef.current.scenes += 1;
    const next = emptyDraft();
    dirtyRef.current = true;
    draftRef.current = next;
    setDraft(next);
    setStage("editing");
    setNotices([]);
    setDedupeResult(null);
    setStatus("已清空本批，可重新选择文件创建新任务");
    await store.clear();
  };

  const createInput = (current: WashDraft): CreateBatchJobInput => ({
    productHash: current.product!.hash,
    scenes: current.scenes.filter((asset) => asset.selected !== false).map((asset) => ({ name: asset.name, hash: asset.hash })),
    keepReplacement: true,
    submitKey: current.submitKey,
    displayName: current.displayName.trim(),
    model: model.trim(),
    reviewTemplateType: current.reviewTemplateType ?? "general",
    customInstructions: current.customInstructions.trim(),
    supportReferences: current.supports.map((asset) => asset.name),
    conflictStrategy: "resume",
  });

  const execute = async () => {
    if (inFlightRef.current) return;
    const startingDraft = draftRef.current;
    const currentConflicts = globalHashConflicts(startingDraft);
    if (currentConflicts.length > 0) {
      setNotices(["草稿存在重复图片，必须清空本批后重新创建任务"]);
      setStatus("已阻止冲突草稿继续提交");
      return;
    }
    if (!startingDraft.product) return;

    const execution: InFlightExecution = {
      generation: nextGenerationRef.current + 1,
      controller: new AbortController(),
    };
    nextGenerationRef.current = execution.generation;
    inFlightRef.current = execution;
    setBusy(true);
    setNotices([]);
    const setCurrentStatus = (next: string) => { if (isCurrentExecution(execution)) setStatus(next); };
    try {
      let current = draftRef.current;
      let jobId = current.jobId;
      const selected = current.scenes.filter((asset) => asset.selected !== false);
      const needsRemoteContract = current.supports.some((asset) => !asset.remoteId?.trim()) || selected.some((asset) => !asset.remoteId?.trim());
      if (!jobId || needsRemoteContract) {
        setCurrentStatus(jobId ? "正在恢复上传契约…" : "正在创建任务草稿…");
        const created = await api.createBatchJob(createInput(current), execution.controller.signal);
        if (!isCurrentExecution(execution)) return;
        validateHashedContract(current, created);
        if ("newScenes" in created) {
          setDedupeResult({ newCount: created.newScenes.length, duplicates: created.duplicateScenes });
          if (created.id === null) {
            setCurrentStatus("本批图片已提交过");
            return;
          }
        }
        current = applyCreatedContract(current, created, jobId);
        await commit(current, execution);
        if (!isCurrentExecution(execution)) return;
        jobId = current.jobId;
      }
      if (!jobId) throw new Error("服务器未返回任务 ID");
      current = draftRef.current;
      const product = current.product;
      if (!product) throw new Error("主产品草稿已丢失，请重新选择");
      if (!product.remoteId) await patchAsset("product", product.localId, { remoteId: "main" }, execution);
      if (!isCurrentExecution(execution)) return;
      setCurrentStatus("正在上传主产品…");
      await uploadAsset("product", draftRef.current.product!, jobId, execution);
      if (!isCurrentExecution(execution)) return;
      setCurrentStatus("正在上传结构参考图…");
      await runWithLimit(draftRef.current.supports.filter((asset) => asset.uploadStatus !== "uploaded"), BATCH_UPLOAD_CONCURRENCY, (asset) => uploadAsset("supports", asset, jobId!, execution));
      if (!isCurrentExecution(execution)) return;
      setCurrentStatus("正在上传场景图…");
      await runWithLimit(draftRef.current.scenes.filter((asset) => asset.selected !== false && !!asset.remoteId && asset.uploadStatus !== "uploaded"), BATCH_UPLOAD_CONCURRENCY, (asset) => uploadAsset("scenes", asset, jobId!, execution));
      if (!isCurrentExecution(execution)) return;
      setCurrentStatus("正在确认任务…");
      await api.confirmBatchJob(jobId, execution.controller.signal);
      if (!isCurrentExecution(execution)) return;
      await store.clear();
      if (!isCurrentExecution(execution)) return;
      const next = emptyDraft();
      dirtyRef.current = true;
      draftRef.current = next;
      setDraft(next);
      setStage("editing");
      setNotices([]);
      setCurrentStatus("任务已提交，上传页已清空，可继续创建下一批");
      onOpenTask?.(jobId);
    } catch (error) {
      if (isCurrentExecution(execution) && !execution.controller.signal.aborted) {
        setNotices([messageOf(error)]);
        setStatus("上传未完成，已保存进度；可仅重试缺失文件");
      }
    } finally {
      if (inFlightRef.current === execution) {
        inFlightRef.current = null;
        if (mountedRef.current) setBusy(false);
      }
    }
  };
  return <div className={`wash-studio page-stack${embedded ? " is-embedded" : ""}`}>
    {!embedded ? <header className="page-heading wash-heading"><p className="eyebrow">SCENE BATCH</p><h1>批量洗图</h1><p>文件只从浏览器选择，不复制、不移动、不修改原文件。网页不能指定任意 Windows 输出目录；完成结果仍保存到服务器结果库。</p></header> : null}
    {store.kind === "memory" ? <p className="wash-warning" role="status">当前浏览器无法使用持久草稿，刷新后可能需要重新选择文件。</p> : <p className="wash-local-note">草稿仅保存在本机浏览器，24 小时后自动清理。</p>}
    {notices.length ? <div className="wash-notices" role="alert">{notices.map((notice, index) => <p key={`${notice}-${index}`}>{notice}</p>)}</div> : null}
    {contractLocked ? <section className="wash-warning wash-lock-notice" aria-label="上次上传任务">
      <div><b>{draft.confirmed ? "上次任务已提交" : "上次上传没有完成"}</b><p>{draft.confirmed ? "任务已经进入结果页，本地上传草稿可以清空。" : "任务已创建，继续上传缺失文件；如需修改请清空本批新建任务。"}</p><small>已上传 {uploadedCount} / {uploadAssets.length}，剩余 {remainingUploadCount}</small></div>
      <div className="wash-lock-actions">
        {!draft.confirmed ? <button className="primary-action" type="button" aria-label="继续上传缺失文件" disabled={busy || hashConflicts.length > 0} onClick={() => void execute()}>{busy ? "正在继续上传…" : `继续上传（剩余 ${remainingUploadCount}）`}</button> : <button className="primary-action" type="button" onClick={() => onOpenTask?.(draft.jobId!)}>查看结果</button>}
        <button type="button" aria-label="清空本批新建任务" disabled={busy || !!inFlightRef.current} onClick={() => void clearBatch()}>清空卡住任务</button>
      </div>
    </section> : null}

    <section className="wash-panel wash-inputs">
      <header><span>01</span><div><h2>产品与规则</h2><p>所有图片支持 PNG/JPG/JPEG/WEBP，单张不超过 25 MiB。</p></div></header>
      <div className="wash-field-grid">
        <label><span>任务名称</span><input value={draft.displayName} maxLength={120} disabled={contractLocked} onChange={(event) => edit((current) => ({ ...current, displayName: event.target.value }))} /></label>
        <label><span>补充要求 <small>{draft.customInstructions.length}/1200</small></span><textarea aria-label="补充要求" value={draft.customInstructions} disabled={contractLocked} onChange={(event) => edit((current) => ({ ...current, customInstructions: event.target.value }))} /></label>
      </div>
      {customTooLong ? <p className="field-error">补充要求最多 1200 字</p> : null}
      <BuyerReviewTemplatePicker
        value={draft.reviewTemplateType ?? "general"}
        disabled={contractLocked}
        onChange={(reviewTemplateType) => edit((current) => ({ ...current, reviewTemplateType }))}
        onSaveGeneralTemplate={(text) => {
          if (!api.saveGeneralReviewTemplate) return Promise.reject(new Error("评价模板接口不可用"));
          return api.saveGeneralReviewTemplate(text);
        }}
      />
      <div className="wash-pickers">
        <label className="wash-picker"><b>唯一主产品</b><span>选择 1 张产品原图</span><input aria-label="选择主产品图片" type="file" disabled={contractLocked} accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp" onChange={(event) => { const input = event.currentTarget; void chooseProduct(input.files).finally(() => { input.value = ""; }); }} /></label>
        <label className="wash-picker"><b>结构参考</b><span>可选 0–4 张</span><input aria-label="选择结构参考图" type="file" multiple disabled={contractLocked} accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp" onChange={(event) => { const input = event.currentTarget; void chooseMany("supports", input.files).finally(() => { input.value = ""; }); }} /></label>
        <label className="wash-picker"><b>场景图片</b><span>选择 1–100 张</span><input aria-label="选择场景图片" type="file" multiple disabled={contractLocked} accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp" onChange={(event) => { const input = event.currentTarget; void chooseMany("scenes", input.files).finally(() => { input.value = ""; }); }} /></label>
      </div>
      {draft.product || draft.supports.length || draft.scenes.length ? <div className="wash-picker-tools"><span>删除只会移出网页清单，不会删除电脑原文件。</span><button type="button" aria-label="清空全部已选图片" disabled={contractLocked} onClick={clearSelectedImages}>清空全部图片</button></div> : null}
      {draft.product ? <AssetCard asset={draft.product} label="主产品" disabled={contractLocked} onRemove={removeProduct} /> : null}
      {draft.supports.length ? <div className="wash-support-grid">{draft.supports.map((asset) => <AssetCard key={asset.localId} asset={asset} label="结构参考" disabled={contractLocked} onRemove={() => removeSupport(asset.localId)} />)}</div> : null}
    </section>

    <section className="wash-panel">
      <header><span>02</span><div><h2>场景清单</h2><p>首次选择按文件名自然排序；调整与删除只改变本地清单，不会操作原文件。</p></div><strong>{selectedScenes.length} / {draft.scenes.length}</strong></header>
      <div className="wash-list-tools"><button type="button" disabled={contractLocked} onClick={() => edit((current) => ({ ...current, scenes: current.scenes.map((asset) => ({ ...asset, selected: true })) }))}>全选</button><button type="button" disabled={contractLocked} onClick={() => edit((current) => ({ ...current, scenes: current.scenes.map((asset) => ({ ...asset, selected: false })) }))}>取消全选</button><button type="button" disabled={contractLocked || !selectedScenes.length} onClick={removeSelectedScenes}>删除选中</button><button type="button" disabled={contractLocked || !removedScenes} onClick={undoRemovedScenes}>撤销删除</button></div>
      <div className="wash-scene-list" aria-label="场景清单">{draft.scenes.map((asset, index) => <article key={asset.localId} className={asset.selected === false ? "is-muted" : ""}>
        <input aria-label={`勾选 ${asset.name}`} type="checkbox" checked={asset.selected !== false} disabled={contractLocked} onChange={() => edit((current) => ({ ...current, scenes: current.scenes.map((item) => item.localId === asset.localId ? { ...item, selected: item.selected === false } : item) }))} />
        <FileThumb asset={asset} />
        <div><b data-testid="scene-name">{asset.name}</b><small>{asset.width} × {asset.height} · {(asset.size / 1048576).toFixed(2)} MiB</small><small>{asset.uploadStatus === "uploaded" ? "已上传" : asset.uploadStatus === "failed" ? "上传失败，待重试" : "仅本机"}</small></div>
        <div className="wash-row-actions"><button type="button" aria-label={`上移 ${asset.name}`} disabled={contractLocked || index === 0} onClick={() => moveScene(index, -1)}>↑</button><button type="button" aria-label={`下移 ${asset.name}`} disabled={contractLocked || index === draft.scenes.length - 1} onClick={() => moveScene(index, 1)}>↓</button><button type="button" aria-label={`删除 ${asset.name}`} disabled={contractLocked} onClick={() => edit((current) => ({ ...current, scenes: current.scenes.filter((item) => item.localId !== asset.localId) }))}>删除</button></div>
      </article>)}</div>
    </section>

    <section className="wash-panel wash-submit-panel">
      <header><span>03</span><div><h2>本地预检与提交</h2><p>“扫描并预览”只在本机验证，不会调用 API 或创建输出。</p></div></header>
      <div className="fixed-output-strip" aria-label="固定输出">{OUTPUT_LABELS.map((output) => <span key={output.number}><b>{output.number}</b>{output.label}</span>)}</div>
      {duplicateNames.size ? <p className="field-error">场景文件名不能重复：{[...duplicateNames].join("、")}</p> : null}
      {hashConflicts.length ? <p className="field-error">草稿存在跨集合重复图片：{hashConflicts.join("；")}</p> : null}
      <button className="wash-scan-button" type="button" onClick={scan} disabled={!canScan}>扫描并预览</button>
      {stage === "confirm" ? <section className="wash-confirm" aria-label="执行确认">
        <div><p className="eyebrow">CONFIRM</p><h3>确认正式提交</h3><p>已选 {selectedScenes.length} 个场景，每个场景固定生成 {BATCH_OUTPUT_COUNT} 张。</p><strong>预计调用 {selectedScenes.length * BATCH_OUTPUT_COUNT} 次</strong><div className="wash-confirm-outputs">{OUTPUT_LABELS.map((output) => <span key={output.number}>{output.label}</span>)}</div></div>
        <div className="wash-preview-list">{selectedScenes.map((scene) => <article key={scene.localId}><b>{scene.name}</b>{buildScenePlan(scene.name, true).map((step) => <small key={step.kind}>{step.outputName}</small>)}</article>)}</div>
        {!contractLocked ? <button className="primary-action" type="button" disabled={busy || hashConflicts.length > 0} onClick={() => void execute()}>{busy ? "正在上传…" : "确认执行"}</button> : null}
      </section> : null}
      {draft.jobId && draft.confirmed ? <button className="primary-action" type="button" onClick={() => onOpenTask?.(draft.jobId!)}>查看结果</button> : null}
      {status ? <p className="wash-status" aria-live="polite">{status}</p> : null}
      {dedupeResult ? <div className="wash-status"><p>{`重复 ${dedupeResult.duplicates.length} 张，新增 ${dedupeResult.newCount} 张`}</p>{[...new Set(dedupeResult.duplicates.map((scene) => scene.jobId))].map((jobId) => <button key={jobId} type="button" aria-label={`查看原任务 ${jobId}`} onClick={() => onOpenTask?.(jobId)}>查看原任务 {jobId}</button>)}</div> : null}
    </section>
  </div>;
}

function AssetCard({ asset, label, disabled, onRemove }: { asset: DraftImageAsset; label: string; disabled?: boolean; onRemove: () => void }) {
  return <article className="wash-asset-card"><FileThumb asset={asset} /><div><small>{label}</small><b>{asset.name}</b><span>{asset.width} × {asset.height} · {(asset.size / 1048576).toFixed(2)} MiB</span></div><button type="button" aria-label={`删除${label} ${asset.name}`} disabled={disabled} onClick={onRemove}>删除</button></article>;
}
