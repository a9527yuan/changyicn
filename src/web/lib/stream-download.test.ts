import { unzipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildGroupZip,
  downloadResultGroups,
  downloadSingleResult,
  sanitizeWindowsFilename,
  type DownloadGroup,
} from "./stream-download";

const group: DownloadGroup = {
  name: "客厅:主场景.jpg",
  outputs: [
    { jobId: "job-1", stepId: "wide", fileName: "客厅_04_远景.png", order: 4 },
    { jobId: "job-1", stepId: "replace", fileName: "客厅_00_替换基础图.png", order: 0 },
    { jobId: "job-1", stepId: "front", fileName: "客厅_01_正面.png", order: 1 },
  ],
};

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

  it("writes one ZIP at a time through File System Access when available", async () => {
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
      "write:客厅_主场景.zip",
      "close:客厅_主场景.zip",
      "write:餐厅.zip",
      "close:餐厅.zip",
    ]);
  });
});
