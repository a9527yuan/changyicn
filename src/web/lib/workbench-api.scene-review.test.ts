import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkbenchApi } from "./workbench-api";

const json = (value: unknown) => new Response(JSON.stringify(value), {
  status: 200,
  headers: { "Content-Type": "application/json" },
});

describe("WorkbenchApi scene reviews", () => {
  beforeEach(() => vi.stubGlobal("fetch", vi.fn()));
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("maps final buyer reviews from task detail", async () => {
    vi.mocked(fetch).mockResolvedValue(json({
      job: { id: "job 1", display_name: "客厅批次", created_at: "2026-08-13T00:00:00.000Z", task_type: "sofa_pipeline", status: "completed" },
      steps: [],
      sceneReviews: [{
        sceneId: "scene/1", position: 1, sourceName: "001.png", groupName: "客厅",
        templateType: "fabric", finalText: "布料柔软，坐感舒服。", source: "template", updatedAt: "2026-08-13T00:00:00.000Z",
      }],
    }));

    await expect(new WorkbenchApi().getTask("job 1")).resolves.toMatchObject({
      createdAt: "2026-08-13T00:00:00.000Z",
      sceneReviews: [{ sceneId: "scene/1", groupName: "客厅", templateType: "fabric", source: "template" }],
    });
  });

  it("saves final text and regenerates through encoded authenticated actions", async () => {
    const saved = { sceneId: "scene/1", finalText: "颜色很耐看", templateType: "fabric", source: "manual" };
    const regenerated = { ...saved };
    vi.mocked(fetch).mockResolvedValueOnce(json(saved)).mockResolvedValueOnce(json(regenerated));
    const api = new WorkbenchApi();

    await expect(api.updateSceneReview("job 1", "scene/1", "颜色很耐看")).resolves.toMatchObject(saved);
    await expect(api.regenerateSceneReview("job 1", "scene/1", "step/current")).resolves.toMatchObject(regenerated);
    expect(vi.mocked(fetch).mock.calls).toEqual([
      ["/api/jobs/job%201/scenes/scene%2F1/review", expect.objectContaining({
        method: "PATCH", credentials: "same-origin", body: JSON.stringify({ finalText: "颜色很耐看" }),
        headers: { "Content-Type": "application/json", "X-Changyi-Request": "workbench" },
      })],
      ["/api/jobs/job%201/scenes/scene%2F1/review/regenerate", expect.objectContaining({
        method: "POST", credentials: "same-origin", body: JSON.stringify({ stepId: "step/current" }),
        headers: { "Content-Type": "application/json", "X-Changyi-Request": "workbench" },
      })],
    ]);
  });

  it("saves the reusable general TXT template", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ templateType: "general", candidateCount: 2, updatedAt: "now" }));
    await expect(new WorkbenchApi().saveGeneralReviewTemplate("第一条买家秀评价内容\n\n第二条买家秀评价内容")).resolves.toMatchObject({ candidateCount: 2 });
    expect(vi.mocked(fetch)).toHaveBeenCalledWith("/api/review-templates/general", expect.objectContaining({
      method: "PUT",
      body: JSON.stringify({ text: "第一条买家秀评价内容\n\n第二条买家秀评价内容" }),
    }));
  });
});
