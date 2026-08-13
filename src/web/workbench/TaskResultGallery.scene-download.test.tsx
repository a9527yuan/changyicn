import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TaskResultGallery } from "./TaskResultGallery";
import type { SceneReview, TaskStep } from "./types";

const step = (id: string, sceneId: string, outputName: string, position: number): TaskStep => ({
  id,
  sceneId,
  outputName,
  position,
  sourceName: `${sceneId}.png`,
  kind: "front",
  status: "succeeded",
  error: null,
  downloadable: true,
});

const review = (sceneId: string, position: number, groupName: string): SceneReview => ({
  sceneId,
  position,
  sourceName: `${sceneId}.png`,
  groupName,
  automaticText: `${groupName}整体自然协调。`,
  automaticSource: "local",
  promptSnapshot: "保持沙发主体",
  manualText: `补充 ${groupName}`,
  updatedAt: "2026-08-13T00:00:00.000Z",
});

describe("TaskResultGallery scene downloads", () => {
  beforeEach(() => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("downloads every scene and one review TXT per scene even when the gallery is filtered", async () => {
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
      steps={[allSteps[0]]}
      downloadSteps={allSteps}
      sceneReviews={sceneReviews}
      downloadEnvironment={{ saveBlob: async (blob) => { saved.push(blob); } }}
    />);

    expect(screen.queryByRole("listitem", { name: "002_01_正面.png" })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "打包下载 2 张" }));

    await waitFor(() => expect(saved).toHaveLength(1));
    const files = unzipSync(new Uint8Array(await saved[0].arrayBuffer()));
    expect(Object.keys(files).sort()).toEqual([
      "01_奶油风客厅/01_正面.png",
      "01_奶油风客厅/评价.txt",
      "02_原木风客厅/01_正面.png",
      "02_原木风客厅/评价.txt",
    ].sort());
    expect(new TextDecoder().decode(files["01_奶油风客厅/评价.txt"])).toContain("奶油风客厅整体自然协调。");
    expect(fetchResult.mock.calls.filter(([, stepId]) => stepId === "front-1")).toHaveLength(2);
    expect(fetchResult).toHaveBeenCalledWith("job-scenes", "front-2", expect.any(AbortSignal));
    expect(await screen.findByText("下载完成：2 张图片、2 个评价 TXT 已保存到您选择的文件夹")).toBeInTheDocument();
  });
});
