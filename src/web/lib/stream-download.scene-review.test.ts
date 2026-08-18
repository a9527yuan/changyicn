import { unzipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";
import { createDirectorySink, createResultDownloadQueue } from "./stream-download";
import type { DownloadQueueItem } from "./download-queue";

function item(overrides: Partial<DownloadQueueItem> = {}): DownloadQueueItem {
  return {
    id: "job-1:front",
    groupName: "客厅洗图-结果",
    jobId: "job-1",
    stepId: "front",
    fileName: "01_正面.png",
    order: 1,
    attempts: 1,
    state: "downloading",
    error: null,
    ...overrides,
  };
}

describe("scene review downloads", () => {
  it("stores an image and its review TXT in the same scene folder inside the fallback ZIP", async () => {
    const saved: Blob[] = [];
    const fetchResult = vi.fn().mockResolvedValue(new Blob(["image"], { type: "image/png" }));
    const queue = createResultDownloadQueue([
      {
        id: "job-1:front",
        groupName: "客厅洗图-结果",
        jobId: "job-1",
        stepId: "front",
        fileName: "01_正面.png",
        order: 1,
        folderPath: ["01_奶油风客厅"],
        itemKind: "image" as const,
      },
      {
        id: "job-1:review:scene-1",
        groupName: "客厅洗图-结果",
        jobId: "job-1",
        stepId: "review:scene-1",
        fileName: "评价.txt",
        order: 99,
        folderPath: ["01_奶油风客厅"],
        itemKind: "text" as const,
        textContent: "【自动买家评价】\n整体自然协调。",
      },
    ], fetchResult, {
      saveBlob: async (blob) => { saved.push(blob); },
    });

    await queue.start();

    expect(fetchResult).toHaveBeenCalledTimes(1);
    expect(fetchResult).toHaveBeenCalledWith("job-1", "front", expect.any(AbortSignal));
    expect(saved).toHaveLength(1);
    const files = unzipSync(new Uint8Array(await saved[0].arrayBuffer()));
    expect(Object.keys(files).sort()).toEqual([
      "01_奶油风客厅/01_正面.png",
      "01_奶油风客厅/评价.txt",
    ].sort());
    expect(new TextDecoder().decode(files["01_奶油风客厅/评价.txt"])).toBe("【自动买家评价】\n整体自然协调。");
  });

  it("creates the task and scene directories before writing files", async () => {
    const writes: string[] = [];
    const sceneDirectory = {
      getFileHandle: vi.fn(async (name: string) => ({
        createWritable: async () => ({
          write: async () => { writes.push(name); },
          close: async () => undefined,
        }),
      })),
    };
    const taskDirectory = {
      getDirectoryHandle: vi.fn(async () => sceneDirectory),
    };
    const root = {
      getDirectoryHandle: vi.fn(async () => taskDirectory),
    };
    const sink = createDirectorySink(root);

    await sink.write(item({ folderPath: ["01_奶油风客厅"] }), new Blob(["image"]));
    await sink.write(item({ id: "review", fileName: "评价.txt", folderPath: ["01_奶油风客厅"], itemKind: "text" }), new Blob(["review"]));

    expect(root.getDirectoryHandle).toHaveBeenCalledWith("客厅洗图-结果", { create: true });
    expect(taskDirectory.getDirectoryHandle).toHaveBeenCalledWith("01_奶油风客厅", { create: true });
    expect(writes).toEqual(["01_正面.png", "评价.txt"]);
  });

  it("always replaces the fixed review TXT instead of skipping or suffixing it", async () => {
    const contents = new Map([["评价.txt", "旧内容"]]);
    const writes: Array<{ name: string; content: string }> = [];
    const sceneDirectory = {
      getFileHandle: vi.fn(async (name: string, options?: { create?: boolean }) => {
        if (!contents.has(name) && !options?.create) throw new DOMException("missing", "NotFoundError");
        return {
          getFile: async () => ({ size: new Blob([contents.get(name) ?? ""]).size }),
          createWritable: async () => ({
            write: async (blob: Blob) => { const content = await blob.text(); contents.set(name, content); writes.push({ name, content }); },
            close: async () => undefined,
          }),
        };
      }),
    };
    const sink = createDirectorySink({ getDirectoryHandle: vi.fn(async () => ({ getDirectoryHandle: vi.fn(async () => sceneDirectory) })) });

    await sink.write(item({ id: "review", fileName: "评价.txt", folderPath: ["01_客厅"], itemKind: "text" }), new Blob(["新内容"]));

    expect(writes).toEqual([{ name: "评价.txt", content: "新内容" }]);
    expect([...contents.keys()]).toEqual(["评价.txt"]);
  });

});
