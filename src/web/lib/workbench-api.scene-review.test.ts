import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkbenchApi } from "./workbench-api";

const json = (value: unknown) => new Response(JSON.stringify(value), {
  status: 200,
  headers: { "Content-Type": "application/json" },
});

describe("WorkbenchApi scene reviews", () => {
  beforeEach(() => vi.stubGlobal("fetch", vi.fn()));
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("maps scene reviews from task detail", async () => {
    vi.mocked(fetch).mockResolvedValue(json({
      job: { id: "job 1", display_name: "客厅批次", task_type: "sofa_pipeline", status: "completed" },
      steps: [],
      sceneReviews: [{
        sceneId: "scene/1", position: 1, sourceName: "001.png", groupName: "客厅",
        automaticText: "画面自然。", automaticSource: "local", promptSnapshot: "保持颜色", manualText: "", updatedAt: "2026-08-13T00:00:00.000Z",
      }],
    }));

    await expect(new WorkbenchApi().getTask("job 1")).resolves.toMatchObject({
      sceneReviews: [{ sceneId: "scene/1", groupName: "客厅", automaticSource: "local" }],
    });
  });

  it("saves manual text and regenerates through encoded authenticated actions", async () => {
    const saved = { sceneId: "scene/1", manualText: "颜色很耐看", automaticText: "画面自然。", automaticSource: "local" };
    const regenerated = { ...saved, automaticText: "光线柔和。", automaticSource: "ai" };
    vi.mocked(fetch).mockResolvedValueOnce(json(saved)).mockResolvedValueOnce(json(regenerated));
    const api = new WorkbenchApi();

    await expect(api.updateSceneReview("job 1", "scene/1", "颜色很耐看")).resolves.toMatchObject(saved);
    await expect(api.regenerateSceneReview("job 1", "scene/1")).resolves.toMatchObject(regenerated);
    expect(vi.mocked(fetch).mock.calls).toEqual([
      ["/api/jobs/job%201/scenes/scene%2F1/review", expect.objectContaining({
        method: "PATCH", credentials: "same-origin", body: JSON.stringify({ manualText: "颜色很耐看" }),
        headers: { "Content-Type": "application/json", "X-Changyi-Request": "workbench" },
      })],
      ["/api/jobs/job%201/scenes/scene%2F1/review/regenerate", expect.objectContaining({
        method: "POST", credentials: "same-origin", headers: { "X-Changyi-Request": "workbench" },
      })],
    ]);
  });
});
