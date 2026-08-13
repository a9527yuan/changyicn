import { unzipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildGroupZip,
  createDirectorySink,
  createZipFallbackSink,
  downloadResultGroups,
  downloadSingleResult,
  sanitizeWindowsFilename,
  type DownloadGroup,
} from "./stream-download";
import type { DownloadQueueItem } from "./download-queue";

const group: DownloadGroup = {
  name: "客厅:主场景.jpg",
  outputs: [
    { jobId: "job-1", stepId: "wide", fileName: "客厅_04_远景.png", order: 4 },
    { jobId: "job-1", stepId: "replace", fileName: "客厅_00_替换基础图.png", order: 0 },
    { jobId: "job-1", stepId: "front", fileName: "客厅_01_正面.png", order: 1 },
  ],
};

function queueItem(fileName: string, groupName = "任务"): DownloadQueueItem {
  return { id: groupName + ":" + fileName, groupName, jobId: "job-1", stepId: fileName, fileName, order: 0, attempts: 1, state: "downloading", error: null };
}

describe("stream downloads", () => {
  afterEach(() => vi.restoreAllMocks());

  it("makes Windows-safe names without allowing reserved device names or trailing dots", () => {
    expect(sanitizeWindowsFilename(' 沙发<>:"/\\|?*.png ')).toBe("沙发_________.png");
    expect(sanitizeWindowsFilename("CON")).toBe("_CON");
    expect(sanitizeWindowsFilename("scene... ")).toBe("scene");
  });

  it("builds one group ZIP in fixed output order with safe entry and archive names", async () => {
    const fetchResult = vi.fn(async (_jobId: string, stepId: string) => new Blob([stepId]));

    const built = await buildGroupZip(group, fetchResult);
    const files = unzipSync(new Uint8Array(await built.blob.arrayBuffer()));

    expect(Object.keys(files)).toEqual([
      "客厅_00_替换基础图.png",
      "客厅_01_正面.png",
      "客厅_04_远景.png",
    ]);
    expect(built.fileName).toBe("客厅_主场景.zip");
    expect(fetchResult.mock.calls.map(([, stepId]) => stepId)).toEqual(["replace", "front", "wide"]);
  });

  it("downloads one protected blob and always revokes its object URL", async () => {
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:single");
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

    await downloadSingleResult(group.outputs[0], vi.fn().mockResolvedValue(new Blob(["png"])));

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:single");
  });

  it("falls back to sequential per-group ZIP downloads for a large batch without one aggregate Blob", async () => {
    const groups = Array.from({ length: 120 }, (_, index): DownloadGroup => ({
      name: `scene-${index}`,
      outputs: [{ jobId: `job-${index}`, stepId: `step-${index}`, fileName: `scene-${index}.png`, order: 0 }],
    }));
    const saved: Array<{ blob: Blob; fileName: string }> = [];
    const notify = vi.fn();

    const result = await downloadResultGroups(
      groups,
      vi.fn().mockResolvedValue(new Blob(["image"])),
      {
        saveBlob: async (blob, fileName) => { saved.push({ blob, fileName }); },
        notify,
      },
    );

    expect(result).toEqual({ mode: "group-zips", groupCount: 120 });
    expect(saved).toHaveLength(120);
    expect(saved.every(({ fileName }) => fileName.endsWith(".zip"))).toBe(true);
    expect(notify).toHaveBeenCalledWith(expect.stringMatching(/逐组 ZIP/));
  });

  it("writes files directly through File System Access when available", async () => {
    const writes: string[] = [];
    const directory = {
      getFileHandle: vi.fn(async (name: string) => ({
        createWritable: async () => ({
          write: async (_blob: Blob) => { writes.push(`write:${name}`); },
          close: async () => { writes.push(`close:${name}`); },
        }),
      })),
    };
    const groups = [group, { ...group, name: "餐厅.jpg", outputs: group.outputs.map((output) => ({ ...output, jobId: "job-2" })) }];

    const result = await downloadResultGroups(
      groups,
      vi.fn().mockResolvedValue(new Blob(["image"])),
      { showDirectoryPicker: vi.fn().mockResolvedValue(directory) },
    );

    expect(result).toEqual({ mode: "directory", groupCount: 2 });
    expect(writes).toEqual([
      "write:客厅_00_替换基础图.png", "close:客厅_00_替换基础图.png",
      "write:客厅_01_正面.png", "close:客厅_01_正面.png",
      "write:客厅_04_远景.png", "close:客厅_04_远景.png",
      "write:客厅_00_替换基础图.png", "close:客厅_00_替换基础图.png",
      "write:客厅_01_正面.png", "close:客厅_01_正面.png",
      "write:客厅_04_远景.png", "close:客厅_04_远景.png",
    ]);
  });
  it("writes successful files immediately and suffixes a conflicting name with a different size", async () => {
    const createdNames: string[] = []; const written: Array<{ name: string; size: number }> = []; const files = new Map([["001.png", 10]]);
    const taskDirectory = { getFileHandle: vi.fn(async (name, options) => {
      if (!files.has(name) && !options?.create) throw new DOMException("missing", "NotFoundError");
      if (!files.has(name)) { files.set(name, 0); createdNames.push(name); }
      return { getFile: async () => ({ size: files.get(name) ?? 0 }), createWritable: async () => ({ write: async (blob: Blob) => { files.set(name, blob.size); written.push({ name, size: blob.size }); }, close: async () => undefined }) };
    }) };
    const sink = createDirectorySink({ getDirectoryHandle: vi.fn(async () => taskDirectory) });
    await expect(sink.write(queueItem("001.png"), new Blob([new Uint8Array(20)]))).resolves.toEqual({ fileName: "001 (2).png", size: 20 });
    expect(createdNames).toEqual(["001 (2).png"]); expect(written).toEqual([{ name: "001 (2).png", size: 20 }]);
  });

  it("skips an existing direct file only when its size matches", async () => {
    const createWritable = vi.fn(); const taskDirectory = { getFileHandle: vi.fn(async () => ({ getFile: async () => ({ size: 20 }), createWritable })) };
    const sink = createDirectorySink({ getDirectoryHandle: vi.fn(async () => taskDirectory) });
    await expect(sink.write(queueItem("001.png"), new Blob([new Uint8Array(20)]))).resolves.toEqual({ fileName: "001.png", size: 20 });
    expect(createWritable).not.toHaveBeenCalled();
  });

  it("creates split ZIPs sequentially and includes failures in the manifest", async () => {
    const saved: Array<{ name: string; files: Record<string, Uint8Array> }> = []; const sink = createZipFallbackSink({ groupName: "任务", maxArchiveBytes: 8, saveBlob: async (blob, name) => { saved.push({ name, files: unzipSync(new Uint8Array(await blob.arrayBuffer())) }); } });
    await sink.write(queueItem("a.png"), new Blob([new Uint8Array(6)])); await sink.recordFailure(queueItem("b.png"), new Error("result expired")); await sink.write(queueItem("c.png"), new Blob([new Uint8Array(6)])); await sink.close();
    expect(saved.map(({ name }) => name)).toEqual(["任务_第1包.zip", "任务_第2包.zip"]);
    expect(Object.keys(saved[0].files)).toEqual(["a.png", "下载失败清单.txt"]); expect(new TextDecoder().decode(saved[0].files["下载失败清单.txt"])).toContain("b.png: result expired"); expect(Object.keys(saved[1].files)).toEqual(["c.png"]);
  });
});
