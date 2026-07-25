import { zipSync } from "fflate";

export type DownloadOutput = {
  jobId: string;
  stepId: string;
  fileName: string;
  order: number;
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

type DirectoryHandle = {
  getFileHandle(name: string, options: { create: true }): Promise<{
    createWritable(): Promise<WritableFile>;
  }>;
};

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

export async function downloadResultGroups(
  groups: DownloadGroup[],
  fetchResult: ResultBlobFetcher,
  environment: DownloadEnvironment = {},
): Promise<{ mode: "directory" | "group-zips"; groupCount: number }> {
  const available = groups.filter((group) => group.outputs.some((output) => output.downloadable !== false && !output.expired));
  const picker = environment.showDirectoryPicker
    ?? (typeof window !== "undefined"
      ? (window as unknown as { showDirectoryPicker?: () => Promise<DirectoryHandle> }).showDirectoryPicker
      : undefined);

  if (picker) {
    const directory = await picker();
    for (const group of available) {
      const built = await buildGroupZip(group, fetchResult);
      const file = await directory.getFileHandle(built.fileName, { create: true });
      const writable = await file.createWritable();
      await writable.write(built.blob);
      await writable.close();
    }
    return { mode: "directory", groupCount: available.length };
  }

  const save = environment.saveBlob ?? saveBlobInBrowser;
  for (const group of available) {
    const built = await buildGroupZip(group, fetchResult);
    await save(built.blob, built.fileName);
  }
  environment.notify?.("浏览器不支持文件夹增量保存，已改为逐组 ZIP 下载，避免一次性占用大量内存。");
  return { mode: "group-zips", groupCount: available.length };
}
