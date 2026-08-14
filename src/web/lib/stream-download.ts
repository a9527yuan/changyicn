import { zipSync } from "fflate";
import { createDownloadQueue, type DownloadQueueInput, type DownloadQueueItem, type DownloadQueueSnapshot } from "./download-queue";

export type DownloadOutput = {
  jobId: string;
  stepId: string;
  fileName: string;
  order: number;
  itemKind?: "image" | "text";
  folderPath?: string[];
  textContent?: string;
  downloadable?: boolean;
  expired?: boolean;
};

export type DownloadGroup = {
  name: string;
  outputs: DownloadOutput[];
};

export type ResultBlobFetcher = (jobId: string, stepId: string, signal?: AbortSignal) => Promise<Blob>;

type WritableFile = {
  write(data: Blob): Promise<void>;
  close(): Promise<void>;
};

type FileHandle = { getFile?(): Promise<{ size: number }>; createWritable(): Promise<WritableFile>; };
type DirectoryHandle = {
  getFileHandle?(name: string, options?: { create?: boolean }): Promise<FileHandle>;
  getDirectoryHandle?(name: string, options?: { create?: boolean }): Promise<DirectoryHandle>;
};

export interface DownloadSink {
  write(item: DownloadQueueItem, blob: Blob): Promise<{ fileName: string; size: number }>;
  recordFailure(item: DownloadQueueItem, error?: unknown): Promise<void>;
  close(): Promise<void>;
}

export type DownloadEnvironment = {
  showDirectoryPicker?: () => Promise<DirectoryHandle>;
  saveBlob?: (blob: Blob, fileName: string) => Promise<void> | void;
  notify?: (message: string) => void;
};

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

export function sanitizeWindowsFilename(value: string, fallback = "未命名"): string {
  let safe = value.trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/[ .]+$/g, "");
  if (!safe) safe = fallback;
  if (WINDOWS_RESERVED.test(safe)) safe = `_${safe}`;
  return safe.slice(0, 180);
}

function stem(value: string): string {
  const lastDot = value.lastIndexOf(".");
  return lastDot > 0 ? value.slice(0, lastDot) : value;
}

function uniqueName(name: string, used: Set<string>): string {
  if (!used.has(name.toLocaleLowerCase())) {
    used.add(name.toLocaleLowerCase());
    return name;
  }
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : "";
  let suffix = 2;
  while (used.has(`${base} (${suffix})${extension}`.toLocaleLowerCase())) suffix += 1;
  const unique = `${base} (${suffix})${extension}`;
  used.add(unique.toLocaleLowerCase());
  return unique;
}

async function existingSize(directory: DirectoryHandle, name: string): Promise<number | null> {
  try { const handle = await directory.getFileHandle!(name, { create: false }); return handle.getFile ? (await handle.getFile()).size : null; }
  catch (error) { if (error instanceof DOMException && error.name === "NotFoundError") return null; throw error; }
}

function suffixedName(name: string, suffix: number): string {
  const dot = name.lastIndexOf("."); const base = dot > 0 ? name.slice(0, dot) : name; const extension = dot > 0 ? name.slice(dot) : "";
  return `${base} (${suffix})${extension}`;
}

export function createDirectorySink(root: DirectoryHandle): DownloadSink {
  const directories = new Map<string, Promise<DirectoryHandle>>(); const failures = new Map<string, string[]>();
  const directoryFor = (groupName: string) => {
    const safe = sanitizeWindowsFilename(stem(groupName), "结果"); let value = directories.get(safe);
    if (!value) { value = root.getDirectoryHandle ? root.getDirectoryHandle(safe, { create: true }) : Promise.resolve(root); directories.set(safe, value); } return value;
  };
  const nestedDirectories = new Map<string, Promise<DirectoryHandle>>();
  const directoryForItem = async (item: DownloadQueueItem) => {
    let directory = await directoryFor(item.groupName);
    const safeParts = (item.folderPath ?? [])
      .map((part) => sanitizeWindowsFilename(part, "scene"))
      .filter(Boolean);
    let key = sanitizeWindowsFilename(stem(item.groupName), "result");
    for (const part of safeParts) {
      key += `/${part}`;
      let next = nestedDirectories.get(key);
      if (!next) {
        next = directory.getDirectoryHandle ? directory.getDirectoryHandle(part, { create: true }) : Promise.resolve(directory);
        nestedDirectories.set(key, next);
      }
      directory = await next;
    }
    return directory;
  };
  return {
    async write(item, blob) {
      const directory = await directoryForItem(item);
      const original = sanitizeWindowsFilename(item.fileName, item.itemKind === "text" ? "review.txt" : "result.png");
      if (item.itemKind === "text") {
        const handle = await directory.getFileHandle!(original, { create: true });
        const writable = await handle.createWritable();
        await writable.write(blob);
        await writable.close();
        return { fileName: original, size: blob.size };
      }
      let name = original; let size = await existingSize(directory, name);
      if (size === blob.size) return { fileName: name, size: blob.size };
      for (let suffix = 2; size !== null; suffix += 1) { name = suffixedName(original, suffix); size = await existingSize(directory, name); if (size === blob.size) return { fileName: name, size: blob.size }; }
      const handle = await directory.getFileHandle!(name, { create: true }); const writable = await handle.createWritable(); await writable.write(blob); await writable.close(); return { fileName: name, size: blob.size };
    },
    async recordFailure(item, error) { const list = failures.get(item.groupName) ?? []; list.push(`${item.fileName}: ${error instanceof Error ? error.message : String(error ?? "下载失败")}`); failures.set(item.groupName, list); },
    async close() {
      for (const [groupName, lines] of failures) { const directory = await directoryFor(groupName); const handle = await directory.getFileHandle!("下载失败清单.txt", { create: true }); const writable = await handle.createWritable(); await writable.write(new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" })); await writable.close(); failures.set(groupName, []); }
    },
  };
}

export function createZipFallbackSink(options: { groupName: string; maxArchiveBytes?: number; saveBlob: (blob: Blob, fileName: string) => Promise<void> | void }): DownloadSink {
  const max = options.maxArchiveBytes ?? 256 * 1024 * 1024; let entries: Record<string, Uint8Array> = {}; let bytes = 0; let part = 0; let failures: string[] = []; const used = new Set<string>();
  const flush = async (final = false) => { if (!Object.keys(entries).length && !failures.length) return; if (failures.length) entries["下载失败清单.txt"] = new TextEncoder().encode(failures.join("\n")); const archive = zipSync(entries, { level: 0 }); const buffer = new ArrayBuffer(archive.byteLength); new Uint8Array(buffer).set(archive); part += 1; const base = sanitizeWindowsFilename(stem(options.groupName), "结果"); const fileName = final && part === 1 ? `${base}.zip` : `${base}_第${part}包.zip`; await options.saveBlob(new Blob([buffer], { type: "application/zip" }), fileName); entries = {}; bytes = 0; failures = []; used.clear(); };
  return {
    async write(item, blob) { if (bytes > 0 && bytes + blob.size > max) await flush(false); const folder = (item.folderPath ?? []).map((part) => sanitizeWindowsFilename(part, "scene")).join("/"); const fileName = sanitizeWindowsFilename(item.fileName, item.itemKind === "text" ? "review.txt" : "result.png"); const name = uniqueName(folder ? `${folder}/${fileName}` : fileName, used); entries[name] = new Uint8Array(await blob.arrayBuffer()); bytes += blob.size; return { fileName: name, size: blob.size }; },
    async recordFailure(item, error) { failures.push(`${item.fileName}: ${error instanceof Error ? error.message : String(error ?? "下载失败")}`); },
    close: () => flush(true),
  };
}
export async function buildGroupZip(
  group: DownloadGroup,
  fetchResult: ResultBlobFetcher,
  signal?: AbortSignal,
): Promise<{ blob: Blob; fileName: string; entryNames: string[] }> {
  const entries: Record<string, Uint8Array> = {};
  const used = new Set<string>();
  const outputs = group.outputs
    .filter((output) => output.downloadable !== false && !output.expired)
    .sort((a, b) => a.order - b.order || a.fileName.localeCompare(b.fileName, "zh-CN"));

  for (const output of outputs) {
    const blob = await fetchResult(output.jobId, output.stepId, signal);
    const name = uniqueName(sanitizeWindowsFilename(output.fileName, "result.png"), used);
    entries[name] = new Uint8Array(await blob.arrayBuffer());
  }

  const archive = zipSync(entries, { level: 0 });
  const archiveBuffer = new ArrayBuffer(archive.byteLength);
  new Uint8Array(archiveBuffer).set(archive);
  return {
    blob: new Blob([archiveBuffer], { type: "application/zip" }),
    fileName: `${sanitizeWindowsFilename(stem(group.name), "结果")}.zip`,
    entryNames: Object.keys(entries),
  };
}

async function saveBlobInBrowser(blob: Blob, fileName: string): Promise<void> {
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = sanitizeWindowsFilename(fileName);
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function downloadSingleResult(
  output: DownloadOutput,
  fetchResult: ResultBlobFetcher,
  environment: DownloadEnvironment = {},
): Promise<void> {
  if (output.downloadable === false || output.expired) return;
  const blob = await fetchResult(output.jobId, output.stepId);
  await (environment.saveBlob ?? saveBlobInBrowser)(blob, sanitizeWindowsFilename(output.fileName, "result.png"));
}

export function createResultDownloadQueue(inputs: DownloadQueueInput[], fetchResult: ResultBlobFetcher, environment: DownloadEnvironment = {}) {
  type Context = { directory: DownloadSink | null; zips: Map<string, DownloadSink> };
  let contextPromise: Promise<Context> | null = null;
  const context = () => contextPromise ??= (async () => {
    const picker = environment.showDirectoryPicker ?? (typeof window !== "undefined" ? (window as unknown as { showDirectoryPicker?: () => Promise<DirectoryHandle> }).showDirectoryPicker : undefined);
    const root = picker ? await picker() : null;
    if (!root) environment.notify?.("浏览器不支持文件夹增量保存，已改为逐组 ZIP 分卷下载。");
    return { directory: root ? createDirectorySink(root) : null, zips: new Map<string, DownloadSink>() };
  })();
  const sinkFor = async (item: DownloadQueueItem) => {
    const current = await context(); if (current.directory) return current.directory;
    let sink = current.zips.get(item.groupName); if (!sink) { sink = createZipFallbackSink({ groupName: item.groupName, saveBlob: environment.saveBlob ?? saveBlobInBrowser }); current.zips.set(item.groupName, sink); } return sink;
  };
  const queue = createDownloadQueue(inputs, async (item, signal) => { const blob = item.itemKind === "text" ? new Blob([item.textContent ?? ""], { type: "text/plain;charset=utf-8" }) : await fetchResult(item.jobId, item.stepId, signal); await (await sinkFor(item as DownloadQueueItem)).write(item as DownloadQueueItem, blob); });
  const finalize = async (snapshot: DownloadQueueSnapshot) => { const current = await context(); for (const item of snapshot.items) if (item.state === "failed") await (await sinkFor(item as DownloadQueueItem)).recordFailure(item as DownloadQueueItem, item.error); if (current.directory) await current.directory.close(); else for (const sink of current.zips.values()) await sink.close(); return snapshot; };
  return { getSnapshot: () => queue.getSnapshot(), subscribe: (listener: (value: DownloadQueueSnapshot) => void) => queue.subscribe(listener), pause: () => queue.pause(), resume: () => queue.resume(), cancel: () => queue.cancel(), start: async () => finalize(await queue.start()), retryFailed: async () => finalize(await queue.retryFailed()) };
}

export async function downloadResultGroups(
  groups: DownloadGroup[],
  fetchResult: ResultBlobFetcher,
  environment: DownloadEnvironment = {},
): Promise<{ mode: "directory" | "group-zips"; groupCount: number }> {
  const available = groups.filter((group) => group.outputs.some((output) => output.downloadable !== false && !output.expired));
  const picker = environment.showDirectoryPicker ?? (typeof window !== "undefined" ? (window as unknown as { showDirectoryPicker?: () => Promise<DirectoryHandle> }).showDirectoryPicker : undefined);
  const root = picker ? await picker() : null; const save = environment.saveBlob ?? saveBlobInBrowser; const directorySink = root ? createDirectorySink(root) : null; let failed = 0;
  for (const group of available) {
    const sink = directorySink ?? createZipFallbackSink({ groupName: group.name, saveBlob: save });
    const outputs = group.outputs.filter((output) => output.downloadable !== false && !output.expired).sort((a,b) => a.order-b.order || a.fileName.localeCompare(b.fileName, "zh-CN"));
    for (const [index, output] of outputs.entries()) {
      const item: DownloadQueueItem = { ...output, id: `${output.jobId}:${output.stepId}`, groupName: group.name, attempts: 1, state: "downloading", error: null };
      try { await sink.write(item, await fetchResult(output.jobId, output.stepId)); } catch (error) { failed += 1; await sink.recordFailure(item, error); }
      environment.notify?.(`正在下载 ${group.name}：${index + 1} / ${outputs.length}`);
    }
    if (!directorySink) await sink.close();
  }
  if (directorySink) await directorySink.close();
  if (!root) environment.notify?.("浏览器不支持文件夹增量保存，已改为逐组 ZIP 分卷下载。");
  if (failed > 0) throw new Error(`${failed} 个结果下载失败，请重试失败项`);
  return { mode: root ? "directory" : "group-zips", groupCount: available.length };
}
