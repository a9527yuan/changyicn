import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TaskResultGallery } from "./TaskResultGallery";
import type { SceneReview, TaskStep } from "./types";

const step = (id: string, sceneId: string, outputName: string, position: number): TaskStep => ({
  id, sceneId, outputName, position, sourceName: `${sceneId}.png`,
  kind: "front", status: "succeeded", error: null, downloadable: true,
});

const review = (sceneId: string, position: number, groupName: string): SceneReview => ({
  sceneId, position, sourceName: `${sceneId}.png`, groupName,
  templateType: "general", finalText: `${groupName}这款沙发很好看，坐着也很舒服。`, source: "template",
  automaticText: `${groupName}这款沙发很好看，坐着也很舒服。`,
  automaticSource: "local", promptSnapshot: "", manualText: "",
  updatedAt: "2026-08-13T00:00:00.000Z",
});

describe("TaskResultGallery selected scene downloads", () => {
  beforeEach(() => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it("downloads only checked images and one clean review TXT for their scenes", async () => {
    const allSteps = [
      step("front-1", "scene-1", "001_01_正面.png", 1),
      step("front-2", "scene-2", "002_01_正面.png", 2),
    ];
    const sceneReviews = [review("scene-1", 1, "奶油风客厅"), review("scene-2", 2, "原木风客厅")];
    const fetchResult = vi.fn().mockResolvedValue(new Blob(["image"], { type: "image/png" }));
    const saved: Blob[] = [];

    render(<TaskResultGallery
      api={{ fetchResult }}
      jobId="job-scenes"
      taskName="批量洗图"
      steps={allSteps}
      downloadSteps={allSteps}
      sceneReviews={sceneReviews}
      selectedResultId="front-1"
      selectedDownloadIds={new Set(["front-1"])}
      onToggleDownload={vi.fn()}
      downloadEnvironment={{ saveBlob: async (blob) => { saved.push(blob); } }}
    />);

    expect(await screen.findByRole("link", { name: "下载当前图片" })).toHaveAttribute("download", "001_01_正面.png");
    fireEvent.click(await screen.findByRole("button", { name: "下载已选 1 张" }));

    await waitFor(() => expect(saved).toHaveLength(1));
    const files = unzipSync(new Uint8Array(await saved[0].arrayBuffer()));
    expect(Object.keys(files).sort()).toEqual([
      "01_奶油风客厅/01_正面.png",
      "01_奶油风客厅/评价.txt",
    ].sort());
    expect(new TextDecoder().decode(files["01_奶油风客厅/评价.txt"])).toBe("奶油风客厅这款沙发很好看，坐着也很舒服。");
    expect(fetchResult).not.toHaveBeenCalledWith("job-scenes", "front-2", expect.any(AbortSignal));
    expect(await screen.findByText("下载完成：1 张图片、1 个评价 TXT 已保存到您选择的文件夹")).toBeInTheDocument();
  });

  it("disables downloading when no result is checked", async () => {
    render(<TaskResultGallery
      api={{ fetchResult: vi.fn().mockResolvedValue(new Blob(["image"])) }}
      jobId="job-none"
      steps={[step("front-1", "scene-1", "001_01_正面.png", 1)]}
      selectedDownloadIds={new Set()}
      onToggleDownload={vi.fn()}
    />);
    expect(await screen.findByRole("button", { name: "下载已选 0 张" })).toBeDisabled();
  });
});
