import { useEffect, useMemo, useState } from "react";
import type { WorkbenchApi } from "../lib/workbench-api";
import type { WatermarkSourceInput } from "./types";

const MAX_FILES = 200;
const MAX_BYTES = 25 * 1024 * 1024;
const TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

export type WatermarkValidation = { ok: true } | { ok: false; code: "too-many-files" | "unsupported-type" | "file-too-large"; fileName?: string };

export function validateWatermarkFiles(files: File[]): WatermarkValidation {
  if (files.length > MAX_FILES) return { ok: false, code: "too-many-files" };
  const unsupported = files.find((file) => !TYPES.has(file.type));
  if (unsupported) return { ok: false, code: "unsupported-type", fileName: unsupported.name };
  const huge = files.find((file) => file.size > MAX_BYTES);
  if (huge) return { ok: false, code: "file-too-large", fileName: huge.name };
  return { ok: true };
}

function validationMessage(result: WatermarkValidation): string {
  if (result.ok) return "";
  if (result.code === "too-many-files") return "单次最多上传 200 张图片";
  if (result.code === "unsupported-type") return `${result.fileName ?? "图片"} 格式不支持，仅支持 JPG、PNG、WebP`;
  return `${result.fileName ?? "图片"} 超过 25 MiB`;
}

async function dimensions(file: File): Promise<{ width: number; height: number }> {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(file);
    try { return { width: bitmap.width, height: bitmap.height }; } finally { bitmap.close(); }
  }
  return await new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file), image = new Image();
    image.onload = () => { URL.revokeObjectURL(url); resolve({ width: image.naturalWidth, height: image.naturalHeight }); };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error("无法读取图片尺寸")); };
    image.src = url;
  });
}

export function WatermarkRemovalPage({ api, onOpenTask }: { api: WorkbenchApi; onOpenTask: (id: string) => void }) {
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [bridgeOnline, setBridgeOnline] = useState<boolean | null>(null);
  const validation = useMemo(() => validateWatermarkFiles(files), [files]);

  useEffect(() => {
    const controller = new AbortController();
    void api.getBridgeStatus(controller.signal).then((status) => setBridgeOnline(status.online)).catch(() => setBridgeOnline(false));
    return () => controller.abort();
  }, [api]);

  const choose = (selected: File[]) => {
    const next = selected.slice(0, MAX_FILES + 1), checked = validateWatermarkFiles(next);
    setFiles(next); setError(validationMessage(checked));
  };

  const submit = async () => {
    const checked = validateWatermarkFiles(files);
    if (!checked.ok) { setError(validationMessage(checked)); return; }
    if (!files.length || bridgeOnline !== true) return;
    setBusy(true); setError("");
    try {
      const metadata: WatermarkSourceInput[] = [];
      for (const file of files) {
        const size = await dimensions(file);
        metadata.push({ name: file.name, type: file.type as WatermarkSourceInput["type"], ...size });
      }
      const created = await api.createWatermarkJob({ displayName: `自动去水印-${new Date().toLocaleString("zh-CN")}`, sources: metadata });
      let cursor = 0;
      await Promise.all(Array.from({ length: Math.min(3, files.length) }, async () => {
        while (cursor < files.length) {
          const index = cursor++;
          await api.uploadWatermarkSource(created.id, created.sources[index].id, files[index]);
        }
      }));
      await api.confirmWatermarkJob(created.id);
      onOpenTask(created.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "上传失败，请重试");
    } finally { setBusy(false); }
  };

  return <section className="watermark-page" aria-labelledby="watermark-title">
    <header className="watermark-heading">
      <div><h1 id="watermark-title">自动去水印</h1><p>AI 自动识别并自然修复，单次最多 200 张</p></div>
      <span className={bridgeOnline ? "service-pill online" : "service-pill offline"}>{bridgeOnline ? "处理服务在线" : "处理服务离线"}</span>
    </header>
    <label className="watermark-dropzone">
      <strong>拖入图片或点击选择</strong><span>JPG / PNG / WEBP · 单张最大 25 MiB</span>
      <input type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={(event) => choose(Array.from(event.currentTarget.files ?? []))} />
    </label>
    <div className="watermark-toolbar"><b>已选择 {files.length} / 200 张</b><button type="button" onClick={() => { setFiles([]); setError(""); }} disabled={!files.length || busy}>清空</button></div>
    {!!files.length && <ul className="watermark-files">{files.map((file, index) => <li key={`${file.name}-${index}`}><span>{file.name}</span><button type="button" disabled={busy} onClick={() => choose(files.filter((_, item) => item !== index))}>移除</button></li>)}</ul>}
    <p className="watermark-notice">请仅处理你拥有或已获授权编辑的图片</p>
    <div aria-live="polite" className="form-error">{error || (!validation.ok ? validationMessage(validation) : "")}</div>
    <button className="primary-submit" type="button" disabled={busy || !files.length || !validation.ok || bridgeOnline !== true} onClick={() => void submit()}>{busy ? "正在上传…" : "开始处理"}</button>
  </section>;
}
