import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "./router";

afterEach(() => {
  vi.useRealTimers();
});

type ReviewRow = {
  automatic_text: string;
  automatic_source: "local" | "ai";
  prompt_snapshot: string;
  manual_text: string;
  updated_at: string;
  final_source: "manual" | "automatic";
};

class SceneReviewDb {
  readonly job: Record<string, unknown> = {
    id: "job-1", owner_id: "owner", status: "completed", task_type: "sofa_pipeline",
    display_name: "客厅批次", custom_instructions: "保持沙发颜色不变", prompt: null,
    review_template_type: "fabric",
    updated_at: "2026-08-13T00:00:00.000Z", created_at: "2026-08-13T00:00:00.000Z",
  };
  readonly scene = { id: "scene-1", job_id: "job-1", position: 1, source_name: "e9ebdff1cdd27ff93171aa1eb791dbf0.png", group_name: "奶油风客厅" };
  readonly step: { id: string; scene_id: string; job_id: string; status: string; result_asset_key: string | null; result_expires_at: string | null; output_name: string } = { id: "wide", scene_id: "scene-1", job_id: "job-1", status: "succeeded", result_asset_key: "jobs/job-1/results/scene-1/wide.jpg", result_expires_at: "2099-08-13T00:00:00.000Z", output_name: "001_04_远景.jpg" };
  stepMismatch: "owner" | "job" | "scene" | null = null;
  review: ReviewRow | null = null;
  generalTemplate: { body: string; updated_at: string } | null = null;
  refreshMismatch: "owner" | "job" | "scene" | null = null;
  bulkScenes: Array<{ id: string; job_id: string; position: number; source_name: string; group_name: string; review: ReviewRow }> | null = null;
  batchSizes: number[] = [];
  refreshUpdateRuns = 0;
  aiUpsertRuns = 0;
  refreshRunsOutsideBatch = 0;
  runningBatch = false;

  prepare(sql: string) {
    const statement = {
      args: [] as unknown[],
      bind: (...args: unknown[]) => { statement.args = args; return statement; },
      first: async () => {
        if (sql.includes("FROM steps JOIN jobs") && sql.includes("steps.result_asset_key")) {
          const isStrict = sql.includes("steps.id=?") && sql.includes("steps.scene_id=?") && sql.includes("steps.job_id=?")
            && sql.includes("steps.status='succeeded'") && sql.includes("jobs.owner_id=?");
          const [stepId, sceneId, jobId, ownerId] = statement.args;
          const expectedOwner = this.stepMismatch === "owner" ? "other-owner" : this.job.owner_id;
          const expectedJob = this.stepMismatch === "job" ? "other-job" : this.step.job_id;
          const expectedScene = this.stepMismatch === "scene" ? "other-scene" : this.step.scene_id;
          if (!isStrict || stepId !== this.step.id || sceneId !== expectedScene || jobId !== expectedJob || ownerId !== expectedOwner) return null;
          return this.step;
        }
        if (sql.startsWith("SELECT body,updated_at FROM buyer_review_templates")) return this.generalTemplate;
        if (sql.startsWith("SELECT * FROM jobs WHERE id=? AND owner_id=?")) {
          return statement.args[0] === this.job.id && statement.args[1] === this.job.owner_id ? this.job : null;
        }
        if (sql.includes("FROM scenes JOIN jobs") && sql.includes("LEFT JOIN scene_reviews")) {
          if (statement.args[0] !== this.scene.id || statement.args[1] !== this.job.id || statement.args[2] !== this.job.owner_id) return null;
          return { ...this.scene, ...this.review };
        }
        return null;
      },
      all: async () => {
        if (sql.includes("FROM steps JOIN scenes")) return { results: [] };
        if (sql.includes("FROM scenes LEFT JOIN scene_reviews")) return { results: this.bulkScenes ? this.bulkScenes.map(({ review, ...scene }) => ({ ...scene, ...review })) : [{ ...this.scene, ...this.review }] };
        return { results: [] };
      },
      run: async () => {
        if (sql.startsWith("INSERT INTO buyer_review_templates")) {
          this.generalTemplate = { body: String(statement.args[1]), updated_at: String(statement.args[2]) };
          return { meta: { changes: 1 } };
        }
        if (sql.startsWith("INSERT INTO scene_reviews")) {
          if (sql.includes("DO UPDATE SET automatic_text=excluded.automatic_text")) {
            this.aiUpsertRuns += 1;
            const [jobId, sceneId, automaticText, automaticSource, promptSnapshot, manualText, finalSource, updatedAt] = statement.args;
            const isStrictAiUpsert = jobId === this.job.id && sceneId === this.scene.id && automaticSource === "ai" && finalSource === "automatic"
              && sql.includes("automatic_source='ai'") && sql.includes("prompt_snapshot=excluded.prompt_snapshot")
              && sql.includes("final_source='automatic'") && !sql.includes("manual_text=excluded.manual_text");
            if (!isStrictAiUpsert) return { meta: { changes: 0 } };
            this.review = {
              automatic_text: String(automaticText), automatic_source: "ai", prompt_snapshot: String(promptSnapshot),
              manual_text: this.review?.manual_text ?? String(manualText), final_source: "automatic", updated_at: String(updatedAt),
            };
            return { meta: { changes: 1 } };
          }
          const [, , automaticText, automaticSource, promptSnapshot, manualText, updatedAt] = statement.args;
          if (sql.includes("DO UPDATE SET manual_text")) {
            this.review = {
              automatic_text: this.review?.automatic_text ?? String(automaticText),
              automatic_source: this.review?.automatic_source ?? automaticSource as "local" | "ai",
              prompt_snapshot: this.review?.prompt_snapshot ?? String(promptSnapshot),
              manual_text: String(manualText), final_source: "manual", updated_at: String(updatedAt),
            };
          } else if (!this.review) {
            this.review = { automatic_text: String(automaticText), automatic_source: automaticSource as "local" | "ai", prompt_snapshot: String(promptSnapshot), manual_text: String(manualText), final_source: "manual", updated_at: String(updatedAt) };
          }
          return { meta: { changes: 1 } };
        }
        if (sql.startsWith("UPDATE scene_reviews SET automatic_text")) {
          if (!this.review && !this.bulkScenes) return { meta: { changes: 0 } };
          if (sql.includes("automatic_source='local'")) {
            this.refreshUpdateRuns += 1;
            if (!this.runningBatch) this.refreshRunsOutsideBatch += 1;
            const [, promptSnapshot, updatedAt, jobId, sceneId, legacyText, ownerId] = statement.args;
            const bulkScene = this.bulkScenes?.find((scene) => scene.id === sceneId);
            const targetReview = bulkScene?.review ?? this.review;
            if (!targetReview) return { meta: { changes: 0 } };
            const expectedJobId = this.refreshMismatch === "job" ? "other-job" : this.job.id;
            const expectedSceneId = this.refreshMismatch === "scene" ? "other-scene" : (bulkScene?.id ?? this.scene.id);
            const expectedOwnerId = this.refreshMismatch === "owner" ? "other-owner" : this.job.owner_id;
            const matchesAtomicRefresh = sql.includes("TRIM(COALESCE(automatic_text,''))='' OR instr(automatic_text,?)>0")
              && jobId === expectedJobId && sceneId === expectedSceneId && ownerId === expectedOwnerId
              && targetReview.automatic_source === "local" && !targetReview.manual_text.trim()
              && (!targetReview.automatic_text.trim() || targetReview.automatic_text.includes(String(legacyText)));
            if (!matchesAtomicRefresh) return { meta: { changes: 0 } };
            const refreshed = { ...targetReview, automatic_text: String(statement.args[0]), automatic_source: "local" as const, prompt_snapshot: String(promptSnapshot), final_source: "automatic" as const, updated_at: String(updatedAt) };
            if (bulkScene) bulkScene.review = refreshed;
            else this.review = refreshed;
            return { meta: { changes: 1 } };
          }
          if (!this.review) return { meta: { changes: 0 } };
          const [automaticText, updatedAt, jobId, sceneId] = statement.args;
          if (jobId !== this.job.id || sceneId !== this.scene.id || !sql.includes("automatic_source='ai'") || !sql.includes("final_source='automatic'")) return { meta: { changes: 0 } };
          this.review = { ...this.review, automatic_text: String(automaticText), automatic_source: "ai", final_source: "automatic", updated_at: String(updatedAt) };
          return { meta: { changes: 1 } };
        }
        return { meta: { changes: 0 } };
      },
    };
    return statement;
  }

  async batch(statements: Array<{ run(): Promise<unknown> }>) {
    this.batchSizes.push(statements.length);
    this.runningBatch = true;
    try { return await Promise.all(statements.map((statement) => statement.run())); }
    finally { this.runningBatch = false; }
  }
}

class SceneReviewKv {
  value: ArrayBuffer | null = Uint8Array.from([0xff, 0xd8, 0xff]).buffer;
  metadata: { contentType?: string } | null = { contentType: "image/jpeg" };
  readonly getWithMetadata = vi.fn(async (key: string, type: string) => {
    if (key !== "jobs/job-1/results/scene-1/wide.jpg" || type !== "arrayBuffer") return { value: null, metadata: null };
    return { value: this.value, metadata: this.metadata };
  });
}

const request = (path: string, init: RequestInit = {}, DB = new SceneReviewDb(), AI?: { run: ReturnType<typeof vi.fn> }, ASSETS_KV = new SceneReviewKv()) => createApp().request(path, {
  ...init,
  headers: { Authorization: "Bearer owner", ...(init.headers ?? {}) },
}, { OWNER_KEY: "owner", BRIDGE_KEY: "bridge", DB, AI, ASSETS_KV } as never);

describe("scene review routes", () => {
  it("returns and persists a clean category review without filename hashes", async () => {
    const DB = new SceneReviewDb();
    const response = await request("/api/jobs/job-1", {}, DB);

    expect(response.status).toBe(200);
    const body = await response.json() as { sceneReviews: Array<Record<string, unknown>> };
    expect(body.sceneReviews[0]).toMatchObject({
      sceneId: "scene-1", groupName: "奶油风客厅", templateType: "fabric",
      source: "template", finalText: expect.stringContaining("布"),
    });
    expect(String(body.sceneReviews[0].finalText)).not.toContain("e9ebdff1");
    expect(DB.review?.automatic_source).toBe("local");
  });

  it("saves final buyer-review text for an owned scene and rejects oversized text", async () => {
    const DB = new SceneReviewDb();
    const saved = await request("/api/jobs/job-1/scenes/scene-1/review", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ finalText: "  布料质感很好，坐着也舒服。  " }),
    }, DB);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ sceneId: "scene-1", finalText: "布料质感很好，坐着也舒服。", source: "manual" });

    const oversized = await request("/api/jobs/job-1/scenes/scene-1/review", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ finalText: "长".repeat(4001) }),
    }, DB);
    expect(oversized.status).toBe(413);
    expect(DB.review?.manual_text).toBe("布料质感很好，坐着也舒服。");
  });

  it("stores a valid reusable general TXT and never overwrites it with bad input", async () => {
    const DB = new SceneReviewDb();
    const text = "第一条通用买家秀评价内容完整自然\n\n第二条通用买家秀评价内容真实耐看";
    const saved = await request("/api/review-templates/general", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }),
    }, DB);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ templateType: "general", candidateCount: 2 });

    const loaded = await request("/api/review-templates/general", {}, DB);
    expect(await loaded.json()).toMatchObject({ text, candidateCount: 2 });

    const bad = await request("/api/review-templates/general", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "太短" }),
    }, DB);
    expect(bad.status).toBe(400);
    expect(DB.generalTemplate?.body).toBe(text);

    const oversized = await request("/api/review-templates/general", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "好".repeat(262145) }),
    }, DB);
    expect(oversized.status).toBe(413);
    expect(DB.generalTemplate?.body).toBe(text);
  });


  it("refreshes an empty-manual legacy local review from safe general-library candidates", async () => {
    const DB = new SceneReviewDb();
    DB.job.review_template_type = "general";
    DB.generalTemplate = { body: "物流很快，包装也仔细，收到后非常满意。\n\n客厅里的沙发和光线搭配自然，整体很耐看。", updated_at: "2026-08-14T00:00:00.000Z" };
    DB.review = {
      automatic_text: "这组画面整体自然协调，沙发主体清晰，和空间的色彩、光线搭配舒服，作为家居展示图很耐看。",
      automatic_source: "local", prompt_snapshot: "旧提示", manual_text: "", final_source: "automatic", updated_at: "2026-08-13T00:00:00.000Z",
    };

    const response = await request("/api/jobs/job-1", {}, DB);
    const body = await response.json() as { sceneReviews: Array<Record<string, unknown>> };

    expect(body.sceneReviews[0]).toMatchObject({
      automaticText: "客厅里的沙发和光线搭配自然，整体很耐看。",
      automaticSource: "local", source: "template",
    });
    expect(String(body.sceneReviews[0].automaticText)).not.toContain("e9ebdff1");
    expect(DB.review).toMatchObject({
      automatic_text: "客厅里的沙发和光线搭配自然，整体很耐看。",
      automatic_source: "local", final_source: "automatic",
    });
  });


  it("falls back to the built-in category library when every general candidate is image-unsafe", async () => {
    const DB = new SceneReviewDb();
    DB.job.review_template_type = "general";
    DB.generalTemplate = { body: "物流很快，包装也仔细，收到后非常满意。", updated_at: "2026-08-14T00:00:00.000Z" };
    DB.review = {
      automatic_text: "这组画面整体自然协调，沙发主体清晰，和空间的色彩、光线搭配舒服，作为家居展示图很耐看。",
      automatic_source: "local", prompt_snapshot: "旧提示", manual_text: "", final_source: "automatic", updated_at: "2026-08-13T00:00:00.000Z",
    };

    const response = await request("/api/jobs/job-1", {}, DB);
    const body = await response.json() as { sceneReviews: Array<Record<string, unknown>> };

    expect(String(body.sceneReviews[0].automaticText)).not.toContain("物流");
    expect(String(body.sceneReviews[0].automaticText)).toContain("沙发");
    expect(String(body.sceneReviews[0].automaticText)).not.toContain("e9ebdff1");
  });
  it("never refreshes a legacy local review when manual text is non-empty", async () => {
    const DB = new SceneReviewDb();
    DB.job.review_template_type = "general";
    DB.generalTemplate = { body: "客厅里的沙发和光线搭配自然，整体很耐看。", updated_at: "2026-08-14T00:00:00.000Z" };
    DB.review = {
      automatic_text: "这组画面整体自然协调，沙发主体清晰，和空间的色彩、光线搭配舒服，作为家居展示图很耐看。",
      automatic_source: "local", prompt_snapshot: "旧提示", manual_text: "保留我手写的评价", final_source: "manual", updated_at: "2026-08-13T00:00:00.000Z",
    };

    const response = await request("/api/jobs/job-1", {}, DB);
    const body = await response.json() as { sceneReviews: Array<Record<string, unknown>> };

    expect(body.sceneReviews[0]).toMatchObject({
      automaticText: "这组画面整体自然协调，沙发主体清晰，和空间的色彩、光线搭配舒服，作为家居展示图很耐看。",
      finalText: "保留我手写的评价", source: "manual",
    });
    expect(DB.review?.automatic_text).toBe("这组画面整体自然协调，沙发主体清晰，和空间的色彩、光线搭配舒服，作为家居展示图很耐看。");
  });

  it("refreshes a blank local automatic review when manual text is only whitespace", async () => {
    const DB = new SceneReviewDb();
    DB.job.review_template_type = "general";
    DB.generalTemplate = { body: "客厅里的沙发和光线搭配自然，整体很耐看。", updated_at: "2026-08-14T00:00:00.000Z" };
    DB.review = {
      automatic_text: "  ", automatic_source: "local", prompt_snapshot: "旧提示", manual_text: "  ",
      final_source: "automatic", updated_at: "2026-08-13T00:00:00.000Z",
    };

    const response = await request("/api/jobs/job-1", {}, DB);
    const body = await response.json() as { sceneReviews: Array<Record<string, unknown>> };

    expect(body.sceneReviews[0]).toMatchObject({ automaticText: "客厅里的沙发和光线搭配自然，整体很耐看。", automaticSource: "local" });
    expect(DB.review).toMatchObject({ automatic_text: "客厅里的沙发和光线搭配自然，整体很耐看。", manual_text: "  " });
  });

  it("does not refresh a non-legacy local automatic review", async () => {
    const DB = new SceneReviewDb();
    DB.review = {
      automatic_text: "这条本地自动评价已经是新的内容。", automatic_source: "local", prompt_snapshot: "旧提示", manual_text: "",
      final_source: "automatic", updated_at: "2026-08-13T00:00:00.000Z",
    };

    const response = await request("/api/jobs/job-1", {}, DB);
    const body = await response.json() as { sceneReviews: Array<Record<string, unknown>> };

    expect(body.sceneReviews[0]).toMatchObject({ automaticText: "这条本地自动评价已经是新的内容。", automaticSource: "local" });
  });

  it("does not refresh a legacy-text AI review", async () => {
    const DB = new SceneReviewDb();
    DB.review = {
      automatic_text: "这组画面整体自然协调，沙发主体清晰，和空间的色彩、光线搭配舒服，作为家居展示图很耐看。",
      automatic_source: "ai", prompt_snapshot: "旧提示", manual_text: "", final_source: "automatic", updated_at: "2026-08-13T00:00:00.000Z",
    };

    const response = await request("/api/jobs/job-1", {}, DB);
    const body = await response.json() as { sceneReviews: Array<Record<string, unknown>> };

    expect(body.sceneReviews[0]).toMatchObject({ automaticText: DB.review.automatic_text, automaticSource: "ai", source: "ai" });
  });

  it.each(["owner", "job", "scene"] as const)("keeps the selected review when the atomic refresh misses its %s constraint", async (constraint) => {
    const DB = new SceneReviewDb();
    DB.refreshMismatch = constraint;
    DB.review = {
      automatic_text: "这组画面整体自然协调，沙发主体清晰，和空间的色彩、光线搭配舒服，作为家居展示图很耐看。",
      automatic_source: "local", prompt_snapshot: "旧提示", manual_text: "", final_source: "automatic", updated_at: "2026-08-13T00:00:00.000Z",
    };

    const response = await request("/api/jobs/job-1", {}, DB);
    const body = await response.json() as { sceneReviews: Array<Record<string, unknown>> };

    expect(body.sceneReviews[0]).toMatchObject({ automaticText: "这组画面整体自然协调，沙发主体清晰，和空间的色彩、光线搭配舒服，作为家居展示图很耐看。", automaticSource: "local" });
    expect(DB.review?.automatic_text).toBe("这组画面整体自然协调，沙发主体清晰，和空间的色彩、光线搭配舒服，作为家居展示图很耐看。");
  });

  it("refreshes 120 legacy local reviews in sequential batches of at most fifty", async () => {
    const DB = new SceneReviewDb();
    const legacyText = "这组画面整体自然协调，沙发主体清晰，和空间的色彩、光线搭配舒服，作为家居展示图很耐看。";
    DB.bulkScenes = Array.from({ length: 120 }, (_, position) => ({
      id: `scene-${position}`, job_id: "job-1", position, source_name: `hash-${position}.png`, group_name: "奶油风客厅",
      review: { automatic_text: legacyText, automatic_source: "local", prompt_snapshot: "旧提示", manual_text: "", final_source: "automatic", updated_at: "2026-08-13T00:00:00.000Z" },
    }));

    const response = await request("/api/jobs/job-1", {}, DB);
    const body = await response.json() as { sceneReviews: Array<Record<string, unknown>> };

    expect(response.status).toBe(200);
    expect(body.sceneReviews).toHaveLength(120);
    expect(DB.batchSizes).toEqual([50, 50, 20]);
    expect(Math.max(...DB.batchSizes)).toBeLessThanOrEqual(50);
    expect(DB.refreshUpdateRuns).toBe(120);
    expect(DB.refreshRunsOutsideBatch).toBe(0);
  });
  it.each([
    null,
    JSON.stringify([]),
    JSON.stringify({}),
    JSON.stringify({ stepId: " " }),
    JSON.stringify({ stepId: "x".repeat(257) }),
  ])("rejects a bad result step body before AI runs", async (body) => {
    const AI = { run: vi.fn() };
    const response = await request("/api/jobs/job-1/scenes/scene-1/review/regenerate", {
      method: "POST", headers: { "content-type": "application/json" }, ...(body === null ? {} : { body }),
    }, new SceneReviewDb(), AI);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "bad-result-step" });
    expect(AI.run).not.toHaveBeenCalled();
  });

  it.each(["owner", "job", "scene"] as const)("rejects a result whose %s does not match without calling AI", async (constraint) => {
    const DB = new SceneReviewDb();
    DB.stepMismatch = constraint;
    const AI = { run: vi.fn() };
    const response = await request("/api/jobs/job-1/scenes/scene-1/review/regenerate", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ stepId: "wide" }),
    }, DB, AI);

    expect(response.status).toBe(404);
    expect(AI.run).not.toHaveBeenCalled();
  });

  it("does not create a review or call AI when KV has no selected image", async () => {
    const DB = new SceneReviewDb();
    const ASSETS_KV = new SceneReviewKv();
    ASSETS_KV.value = null;
    const AI = { run: vi.fn() };

    const response = await request("/api/jobs/job-1/scenes/scene-1/review/regenerate", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ stepId: "wide" }),
    }, DB, AI, ASSETS_KV);

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "review-image-unavailable" });
    expect(DB.review).toBeNull();
    expect(AI.run).not.toHaveBeenCalled();
  });

  it("sends the selected image and strict visible-only category rules to Gemma and makes choices text final", async () => {
    const DB = new SceneReviewDb();
    await request("/api/jobs/job-1", {}, DB);
    const AI = { run: vi.fn().mockResolvedValue({
      choices: [{ message: { content: [{ type: "text", text: "奶油色沙发造型简洁，和客厅暖光及浅色软装搭配自然，画面清爽又温馨。" }] } }],
    }) };
    const ASSETS_KV = new SceneReviewKv();

    const response = await request("/api/jobs/job-1/scenes/scene-1/review/regenerate", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ stepId: "wide" }),
    }, DB, AI, ASSETS_KV);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ source: "ai", finalText: "奶油色沙发造型简洁，和客厅暖光及浅色软装搭配自然，画面清爽又温馨。" });
    expect(ASSETS_KV.getWithMetadata).toHaveBeenCalledWith("jobs/job-1/results/scene-1/wide.jpg", "arrayBuffer");
    expect(AI.run).toHaveBeenCalledTimes(1);
    const [model, input] = AI.run.mock.calls[0] as [string, Record<string, unknown>];
    expect(model).toBe("@cf/google/gemma-4-26b-a4b-it");
    const messages = input.messages as Array<{ role: string; content: unknown }>;
    expect(messages[1].content).toEqual(expect.arrayContaining([
      { type: "image_url", image_url: { url: "data:image/jpeg;base64,/9j/", detail: "low" } },
    ]));
    const rules = JSON.stringify(messages);
    expect(rules).toContain("布艺");
    expect(rules).toContain("仅描述画面可见");
    for (const forbidden of ["物流", "发货", "安装", "客服", "售后", "价格", "尺寸", "材质真假", "皮质真伪", "坐感", "使用体验"]) expect(rules).toContain(forbidden);
    expect(input).toMatchObject({ max_completion_tokens: 180, temperature: 0.4, chat_template_kwargs: { enable_thinking: false } });
    expect(input).not.toHaveProperty("thinking");
    expect(DB.review).toMatchObject({ automatic_source: "ai", final_source: "automatic", automatic_text: "奶油色沙发造型简洁，和客厅暖光及浅色软装搭配自然，画面清爽又温馨。" });
  });

  it.each([
    ["application/json", "render.JPG", "image/jpeg"],
    ["image/png; charset=binary", "render.unknown", "image/png"],
  ])("normalizes metadata %s and output %s to %s", async (metadataContentType, outputName, expectedContentType) => {
    const DB = new SceneReviewDb();
    DB.step.output_name = outputName;
    await request("/api/jobs/job-1", {}, DB);
    const ASSETS_KV = new SceneReviewKv();
    ASSETS_KV.metadata = { contentType: metadataContentType };
    const AI = { run: vi.fn().mockResolvedValue({ choices: [{ message: { content: "画面里的浅色沙发造型简洁，和暖光客厅搭配自然，整体氛围清爽温馨。" } }] }) };

    const response = await request("/api/jobs/job-1/scenes/scene-1/review/regenerate", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ stepId: "wide" }),
    }, DB, AI, ASSETS_KV);

    expect(response.status).toBe(200);
    const input = AI.run.mock.calls[0][1] as Record<string, unknown>;
    const messages = input.messages as Array<{ content: unknown }>;
    expect(messages[1].content).toEqual(expect.arrayContaining([
      { type: "image_url", image_url: { url: `data:${expectedContentType};base64,/9j/`, detail: "low" } },
    ]));
  });

  it("rejects an invalid metadata type with an unknown extension before AI", async () => {
    const DB = new SceneReviewDb();
    DB.step.output_name = "render.gif";
    const ASSETS_KV = new SceneReviewKv();
    ASSETS_KV.metadata = { contentType: "application/json" };
    const AI = { run: vi.fn() };

    const response = await request("/api/jobs/job-1/scenes/scene-1/review/regenerate", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ stepId: "wide" }),
    }, DB, AI, ASSETS_KV);

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "review-image-unavailable" });
    expect(DB.review).toBeNull();
    expect(AI.run).not.toHaveBeenCalled();
  });

  it.each([
    ["expired", 410],
    ["null-key", 404],
    ["oversized", 503],
  ] as const)("rejects an %s result before AI without creating a review", async (reason, expectedStatus) => {
    const DB = new SceneReviewDb();
    const ASSETS_KV = new SceneReviewKv();
    if (reason === "expired") DB.step.result_expires_at = "2000-01-01T00:00:00.000Z";
    if (reason === "null-key") DB.step.result_asset_key = null;
    if (reason === "oversized") ASSETS_KV.value = new ArrayBuffer(10 * 1024 * 1024 + 1);
    const AI = { run: vi.fn() };

    const response = await request("/api/jobs/job-1/scenes/scene-1/review/regenerate", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ stepId: "wide" }),
    }, DB, AI, ASSETS_KV);

    expect(response.status).toBe(expectedStatus);
    expect(DB.review).toBeNull();
    expect(AI.run).not.toHaveBeenCalled();
  });

  it("creates an AI final review after valid generation when scene_reviews has no row", async () => {
    const DB = new SceneReviewDb();
    const AI = { run: vi.fn().mockResolvedValue({ choices: [{ message: { content: [{ type: "text", text: "奶油色沙发轮廓简洁，搭配客厅暖光和浅色软装，画面显得自然又温馨。" }] } }] }) };

    const response = await request("/api/jobs/job-1/scenes/scene-1/review/regenerate", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ stepId: "wide" }),
    }, DB, AI);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ source: "ai", finalText: "奶油色沙发轮廓简洁，搭配客厅暖光和浅色软装，画面显得自然又温馨。" });
    expect(DB.review).toMatchObject({ automatic_source: "ai", final_source: "automatic", manual_text: "", prompt_snapshot: "保持沙发颜色不变" });
  });

  it("rejects the legacy response field and preserves the current review", async () => {
    const DB = new SceneReviewDb();
    await request("/api/jobs/job-1", {}, DB);
    const before = { ...DB.review! };
    const AI = { run: vi.fn().mockResolvedValue({ response: "不再接受的旧响应" }) };

    const response = await request("/api/jobs/job-1/scenes/scene-1/review/regenerate", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ stepId: "wide" }),
    }, DB, AI);

    expect(response.status).toBe(503);
    expect(DB.review).toEqual(before);
  });

  it("aborts deferred AI at twelve seconds and never writes a late result", async () => {
    vi.useFakeTimers();
    const DB = new SceneReviewDb();
    let capturedSignal: AbortSignal | undefined;
    let resolveAI!: (value: unknown) => void;
    const AI = { run: vi.fn((_model: string, _input: Record<string, unknown>, options?: { signal?: AbortSignal }) => {
      capturedSignal = options?.signal;
      return new Promise<unknown>((resolve) => { resolveAI = resolve; });
    }) };

    try {
      const responsePromise = request("/api/jobs/job-1/scenes/scene-1/review/regenerate", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ stepId: "wide" }),
      }, DB, AI);
      await vi.advanceTimersByTimeAsync(0);
      expect(AI.run).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(12_000);
      const response = await responsePromise;
      expect(response.status).toBe(503);
      expect(capturedSignal).toBeDefined();
      expect(capturedSignal?.aborted).toBe(true);
      expect(DB.aiUpsertRuns).toBe(0);
      expect(DB.review).toBeNull();

      resolveAI({ choices: [{ message: { content: "这条迟到结果不能写入数据库。" } }] });
      await Promise.resolve();
      await Promise.resolve();
      expect(DB.aiUpsertRuns).toBe(0);
      expect(DB.review).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not create a review when AI generation fails", async () => {
    const DB = new SceneReviewDb();
    const AI = { run: vi.fn().mockRejectedValue(new Error("offline")) };

    const response = await request("/api/jobs/job-1/scenes/scene-1/review/regenerate", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ stepId: "wide" }),
    }, DB, AI);

    expect(response.status).toBe(503);
    expect(DB.review).toBeNull();
  });

  it("keeps the previous database review when AI generation fails", async () => {
    const DB = new SceneReviewDb();
    await request("/api/jobs/job-1", {}, DB);
    await request("/api/jobs/job-1/scenes/scene-1/review", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ finalText: "我自己的买家秀评价" }),
    }, DB);
    const before = { ...DB.review! };
    const AI = { run: vi.fn().mockRejectedValue(new Error("offline")) };

    const response = await request("/api/jobs/job-1/scenes/scene-1/review/regenerate", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ stepId: "wide" }),
    }, DB, AI);

    expect(response.status).toBe(503);
    expect(DB.review).toEqual(before);
  });
});
