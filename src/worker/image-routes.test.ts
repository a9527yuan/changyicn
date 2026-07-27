import { describe, expect, it, vi } from "vitest";
import { createApp } from "./router";

type Job = Record<string, unknown>;
type Step = Job & { next_attempt_at?: string | null };
type Ref = { id: string; job_id: string; position: number; source_name: string; asset_key: string | null };

class FakeStatement {
  private args: unknown[] = [];
  constructor(private db: FakeD1, private sql: string) {}
  bind(...args: unknown[]) { this.args = args; return this; }
  run() { return this.db.execute(this.sql, this.args); }
  first<T>() { return this.db.first(this.sql, this.args) as Promise<T | null>; }
  async all<T>() { return { results: await this.db.all(this.sql, this.args) as T[] }; }
}

class FakeD1 {
  jobs = new Map<string, Job>();
  refs = new Map<string, Ref>();
  scenes = new Map<string, Job>();
  steps = new Map<string, Step>();
  prepare(sql: string) { return new FakeStatement(this, sql); }
  async batch(statements: FakeStatement[]) { for (const statement of statements) await statement.run(); return []; }
  async execute(sql: string, a: unknown[]) {
    if (sql.startsWith("INSERT INTO jobs") && sql.includes("task_type")) {
      const [id, status, owner_id, task_type, prompt, model, image_ratio, messages_json, created_at, updated_at] = a;
      this.jobs.set(String(id), { id, status, owner_id, task_type, prompt, model, image_ratio, messages_json, created_at, updated_at });
    } else if (sql.startsWith("INSERT INTO scenes")) {
      const [id, job_id, position, source_name, group_name] = a;
      this.scenes.set(String(id), { id, job_id, position, source_name, group_name, source_asset_key: null });
    } else if (sql.startsWith("INSERT INTO image_references")) {
      const [id, job_id, position, source_name] = a;
      this.refs.set(String(id), { id: String(id), job_id: String(job_id), position: Number(position), source_name: String(source_name), asset_key: null });
    } else if (sql.startsWith("INSERT INTO steps")) {
      const [id, job_id, scene_id, step_index, kind, output_name] = a;
      this.steps.set(String(id), { id, job_id, scene_id, step_index, kind, output_name, status: "pending", retry_count: 0, next_attempt_at: null });
    } else if (sql.startsWith("UPDATE image_references SET asset_key")) {
      const [asset_key, referenceId, jobId] = a; const ref = this.refs.get(String(referenceId)); const job = this.jobs.get(String(jobId));
      if (!ref || ref.job_id !== jobId || job?.status !== "draft") return { success: true, meta: { changes: 0 } };
      ref.asset_key = String(asset_key);
      return { success: true, meta: { changes: 1 } };
    } else if (sql.startsWith("UPDATE jobs SET status='queued'")) {
      const id = String(a.length === 2 ? a[1] : a[2]); const job = this.jobs.get(id); if (a.length === 2 ? !["paused","stopped"].includes(String(job?.status)) : job?.status === "draft") job!.status = "queued";
    } else if (sql.startsWith("UPDATE steps SET status='pending'")) {
      const [stepId, jobId, ownedJobId, ownerId] = a;
      const step = this.steps.get(String(stepId)); const job = this.jobs.get(String(jobId));
      if (!step || step.job_id !== jobId || step.status !== "failed" || ownedJobId !== jobId || job?.owner_id !== ownerId || !["image_generation", "image_reference_edit"].includes(String(job?.task_type))) return { success: true, meta: { changes: 0 } };
      step.status = "pending"; step.error = null; step.finished_at = null; step.lease_until = null; step.claim_token = null; step.terminal_token = null; step.terminal_outcome = null; step.next_attempt_at = null;
      return { success: true, meta: { changes: 1 } };
    } else if (sql.startsWith("UPDATE steps SET status='claimed'")) {
      const step = this.steps.get(String(a[1])); if (step?.status === "pending") step.status = "claimed";
    } else if (sql.startsWith("UPDATE jobs SET status='completed'")) {
      const job = this.jobs.get(String(a[1])); if (job && !["paused", "stopped"].includes(String(job.status))) job.status = "completed";
    } else if (sql.startsWith("UPDATE jobs SET status='running'")) {
      const job = this.jobs.get(String(sql.includes("last_claimed_at") ? a[2] : a[1])); if (job) job.status = "running";
    }
    if (sql.startsWith("UPDATE steps SET status='succeeded'")) {
      const hasResultExpiry = sql.includes("result_expires_at");
      const step = this.steps.get(String(hasResultExpiry ? a[4] : a.length >= 5 ? a[3] : a[2]));
      if (step?.status !== "claimed") return { success: true, meta: { changes: 0 } };
      step.status = "succeeded"; step.result_asset_key = a[0]; step.result_expires_at = hasResultExpiry ? a[1] : null; step.terminal_token = hasResultExpiry ? a[3] : a[2]; step.terminal_outcome = "succeeded"; step.next_attempt_at = null;
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith("UPDATE steps SET status='skipped'")) {
      for (const step of this.steps.values()) if (step.scene_id === a[1] && step.status === "pending") { step.status = "skipped"; step.error = "prerequisite-replace-failed"; }
      return { success: true, meta: { changes: 1 } };
    }    if (sql.startsWith("UPDATE steps SET status=?")) {
      const step = this.steps.get(String(a[6]));
      if (step?.status !== "claimed" || step.claim_token !== a[7]) return { success: true, meta: { changes: 0 } };
      step.status = a[0];
      step.retry_count = Number(step.retry_count ?? 0) + 1;
      step.error = a[1];
      step.finished_at = a[2];
      step.terminal_token = a[3];
      step.terminal_outcome = a[4];
      step.next_attempt_at = a[5] as string | null;
      return { success: true, meta: { changes: 1 } };
    }
    return { success: true, meta: { changes: 1 } };
  }
  async first(sql: string, a: unknown[]) {
    if (sql.startsWith("SELECT COUNT(*) AS count FROM steps WHERE job_id=")) return { count: [...this.steps.values()].filter((step) => step.job_id === a[0] && ["pending","claimed"].includes(String(step.status))).length };
    if (sql.startsWith("SELECT job_id,scene_id,kind,status,claim_token")) return this.steps.get(String(a[0])) ?? null;
    if (sql.startsWith("SELECT job_id,scene_id,output_name,status,claim_token")) return this.steps.get(String(a[0])) ?? null;
    if (sql.startsWith("SELECT terminal_token,terminal_outcome,result_asset_key")) return this.steps.get(String(a[0])) ?? null;
    if (sql.includes("SELECT job_id,scene_id,output_name FROM steps") && sql.includes("status='claimed'")) {
      const step = this.steps.get(String(a[0])); return step?.status === "claimed" ? step : null;
    }
    if (sql.includes("COUNT(*) AS count") && sql.includes("image_references")) {
      return { count: [...this.refs.values()].filter((ref) => ref.job_id === a[0] && !ref.asset_key).length };
    }
    if (sql.startsWith("UPDATE steps SET status='claimed'") && sql.includes("RETURNING")) {
      const nowIso = String(a[5]);
      const candidate = [...this.steps.values()].find((step) => step.status === "pending" && (step.next_attempt_at == null || String(step.next_attempt_at) <= nowIso) && ["queued", "running"].includes(String(this.jobs.get(String(step.job_id))?.status)));
      if (!candidate) return null;
      candidate.status = "claimed"; candidate.claim_token = a[3]; candidate.lease_until = a[2]; candidate.next_attempt_at = null;
      return { id: candidate.id, job_id: candidate.job_id };
    }
    if (sql.includes("FROM image_references") && sql.includes("WHERE id=?") && sql.includes("job_id=?")) {
      const ref = this.refs.get(String(a[0])); return ref?.job_id === a[1] ? ref : null;
    }
    if (sql.includes("FROM jobs WHERE id=?") && sql.includes("owner_id=?")) {
      const job = this.jobs.get(String(a[0])); return job?.owner_id === a[1] ? job : null;
    }
    if (sql.includes("FROM steps") && sql.includes("task_type")) {
      if (sql.includes("WHERE steps.id=?")) {
        const selected = this.steps.get(String(a[0])); const selectedJob = selected ? this.jobs.get(String(selected.job_id)) : undefined;
        const selectedScene = selected ? this.scenes.get(String(selected.scene_id)) : undefined;
        return selected && selectedJob ? { ...selected, output_position: selectedScene?.position, task_type: selectedJob.task_type, prompt: selectedJob.prompt, model: selectedJob.model, image_ratio: selectedJob.image_ratio, messages_json: selectedJob.messages_json } : null;
      }
      const candidates = [...this.steps.values()].filter((step) => step.status === "pending")
        .map((step) => ({ step, job: this.jobs.get(String(step.job_id))! }))
        .filter(({ job }) => ["queued", "running"].includes(String(job.status)));
      const found = candidates[0];
      if (!found) return null;
      const scene = this.scenes.get(String(found.step.scene_id));
      return { ...found.step, ...found.job, output_position: scene?.position };
    }
    return null;
  }
  async all(sql: string, a: unknown[]) {
    if (sql.includes("FROM jobs WHERE owner_id=?") && sql.includes("ORDER BY created_at DESC")) {
      const ownerId = a[0]; const limit = Number(a[1]);
      return [...this.jobs.values()].filter((job) => job.owner_id === ownerId)
        .filter((job) => !sql.includes("image_generation") || ["image_generation", "image_reference_edit"].includes(String(job.task_type)))
        .filter((job) => !sql.includes("task_type='sofa_pipeline'") || job.task_type === "sofa_pipeline")
        .sort((x, y) => String(y.created_at).localeCompare(String(x.created_at))).slice(0, limit);
    }
    if (sql.includes("FROM image_references") && sql.includes("ORDER BY position"))
      return [...this.refs.values()].filter((ref) => ref.job_id === a[0]).sort((x, y) => x.position - y.position);
    if (sql.includes("FROM steps JOIN scenes") && sql.includes("WHERE steps.job_id=?"))
      return [...this.steps.values()].filter((step) => step.job_id === a[0]).map((step) => ({ ...step, position: this.scenes.get(String(step.scene_id))?.position })).sort((x, y) => Number(x.position) - Number(y.position));
    return [];
  }
}

class FakeKv {
  onPut?: () => void;
  deletes: string[] = [];
  puts: Array<{ key: string; value: ArrayBuffer; options: unknown }> = [];
  async put(key: string, value: ArrayBuffer, options: unknown) { this.puts.push({ key, value, options }); this.onPut?.(); }
  async delete(key: string) { this.deletes.push(key); }
}

function setup(ownerKey = "owner", _concurrentClaims = false) {
  const DB = new FakeD1(); const ASSETS_KV = new FakeKv();
  const env = { DB, ASSETS_KV, OWNER_KEY: ownerKey, BRIDGE_KEY: "bridge" } as never;
  const owner = { Authorization: `Bearer ${ownerKey}` };
  return { app: createApp(), DB, ASSETS_KV, env, owner };
}

async function createImageJob(context: ReturnType<typeof setup>, body: object) {
  return context.app.request("/api/image-jobs", { method: "POST", headers: { ...context.owner, "content-type": "application/json" }, body: JSON.stringify(body) }, context.env);
}

describe("image job routes", () => {
  it("creates four ordered outputs for a wide image job", async () => {
    const c = setup();
    const response = await createImageJob(c, {
      prompt: "modern living room",
      model: "gpt-image-2",
      ratio: "wide",
      count: 4,
      references: [],
    });

    expect(response.status).toBe(201);
    expect((await response.json() as { outputs: unknown[] }).outputs).toHaveLength(4);
  });

  it("requires owner auth and validates prompt, ratio, and source references", async () => {
    const c = setup();
    expect((await c.app.request("/api/image-jobs", { method: "POST" }, c.env)).status).toBe(401);
    expect((await createImageJob(c, { prompt: " ", model: "m", ratio: "square", references: [] })).status).toBe(400);
    expect((await createImageJob(c, { prompt: "draw", model: "m", ratio: "panorama", references: [] })).status).toBe(400);
    expect((await createImageJob(c, { prompt: "draw", model: "m", ratio: "source", references: [] })).status).toBe(400);
  });

  it.each([0, 9, 1.5])("rejects invalid output count %s", async (count) => {
    const c = setup();
    const response = await createImageJob(c, { prompt: "draw", model: "m", ratio: "square", count, references: [] });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "bad-count" });
  });

  it("creates generation and ordered reference-edit drafts with exactly one step", async () => {
    const generation = setup();
    const g = await createImageJob(generation, { prompt: "draw a chair", model: "flux", ratio: "square", references: [] });
    expect(g.status).toBe(201);
    expect(await g.json()).toMatchObject({ status: "draft", taskType: "image_generation", references: [] });
    expect(generation.DB.steps.size).toBe(1);

    const edit = setup();
    const response = await createImageJob(edit, { prompt: "change fabric", model: "gpt-image", ratio: "source", references: ["b.png", "a.png"] });
    const body = await response.json() as { taskType: string; references: Array<{ sourceName: string; position: number }> };
    expect(body.taskType).toBe("image_reference_edit");
    expect(body.references).toEqual([{ id: expect.any(String), sourceName: "b.png", position: 0 }, { id: expect.any(String), sourceName: "a.png", position: 1 }]);
    expect(edit.DB.steps.size).toBe(1);
  });

  it("returns grouped image outputs from job status", async () => {
    const c = setup();
    const created = await (await createImageJob(c, { prompt: "draw", model: "m", ratio: "square", count: 2, references: [] })).json() as any;
    const response = await c.app.request(`/api/jobs/${created.id}`, { headers: c.owner }, c.env);
    const body = await response.json() as any;
    expect(body.outputs).toEqual([
      expect.objectContaining({ id: expect.any(String), position: 0, status: "pending", expiresAt: null }),
      expect.objectContaining({ id: expect.any(String), position: 1, status: "pending", expiresAt: null }),
    ]);
  });

  it("retries only the requested failed image output", async () => {
    const c = setup();
    const created = await (await createImageJob(c, { prompt: "draw", model: "m", ratio: "square", count: 2, references: [] })).json() as any;
    const [failed, succeeded] = [...c.DB.steps.values()];
    failed.status = "failed";
    failed.error = "upstream";
    failed.next_attempt_at = "2999-01-01T00:00:00.000Z";
    succeeded.status = "succeeded";

    const retried = await c.app.request(`/api/image-jobs/${created.id}/steps/${failed.id}/retry`, { method: "POST", headers: c.owner }, c.env);
    expect(retried.status).toBe(200);
    expect(failed.status).toBe("pending");
    expect(failed.next_attempt_at).toBeNull();
    expect(succeeded.status).toBe("succeeded");

    const rejected = await c.app.request(`/api/image-jobs/${created.id}/steps/${succeeded.id}/retry`, { method: "POST", headers: c.owner }, c.env);
    expect(rejected.status).toBe(409);
  });

  it("lists newest image jobs as grouped results", async () => {
    const c = setup();
    const older = await (await createImageJob(c, { prompt: "old", model: "m", ratio: "square", count: 1, references: [] })).json() as any;
    const newer = await (await createImageJob(c, { prompt: "new", model: "m", ratio: "wide", count: 2, references: [] })).json() as any;
    c.DB.jobs.get(older.id)!.created_at = "2026-07-18T01:00:00.000Z";
    c.DB.jobs.get(newer.id)!.created_at = "2026-07-18T02:00:00.000Z";

    const response = await c.app.request("/api/results?type=image&limit=30", { headers: c.owner }, c.env);
    expect(response.status).toBe(200);
    const body = await response.json() as any;
    expect(body.groups.map((group: any) => group.id)).toEqual([newer.id, older.id]);
    expect(body.groups[0].outputs).toHaveLength(2);
  });

  it("uploads only a reference belonging to the owned job, with private 24-hour KV metadata", async () => {
    const c = setup(); const created = await (await createImageJob(c, { prompt: "edit", model: "m", ratio: "source", references: ["one.jpg"] })).json() as any;
    const referenceId = created.references[0].id;
    const ok = await c.app.request(`/api/image-jobs/${created.id}/references/${referenceId}`, { method: "PUT", headers: { ...c.owner, "content-type": "image/jpeg" }, body: new Uint8Array([1, 2]) }, c.env);
    expect(ok.status).toBe(200);
    expect(c.ASSETS_KV.puts[0].key).toMatch(new RegExp("^jobs/" + created.id + "/inputs/references/0-[0-9a-f-]+-one\\.jpg$"));
    expect(c.ASSETS_KV.puts[0].options).toEqual({ expirationTtl: 86400, metadata: { contentType: "image/jpeg" } });
    expect(await ok.json()).toEqual({ uploaded: true });
    const wrong = await c.app.request(`/api/image-jobs/${created.id}/references/missing`, { method: "PUT", headers: { ...c.owner, "content-type": "image/png" }, body: "x" }, c.env);
    expect(wrong.status).toBe(404);
  });

  it("rejects reference uploads over 25 MiB before writing KV", async () => {
    const c = setup(); const created = await (await createImageJob(c, { prompt: "edit", model: "m", ratio: "source", references: ["one.png"] })).json() as any;
    const response = await c.app.request(`/api/image-jobs/${created.id}/references/${created.references[0].id}`, { method: "PUT", headers: { ...c.owner, "content-type": "image/png" }, body: new Uint8Array(25 * 1024 * 1024 + 1) }, c.env);
    expect(response.status).toBe(413); expect(c.ASSETS_KV.puts).toHaveLength(0);
  });

  it("confirms generation immediately but gates reference edits on every upload", async () => {
    const generation = setup(); const g = await (await createImageJob(generation, { prompt: "draw", model: "m", ratio: "portrait", references: [] })).json() as any;
    expect((await generation.app.request(`/api/image-jobs/${g.id}/confirm`, { method: "POST", headers: generation.owner }, generation.env)).status).toBe(200);
    const edit = setup(); const e = await (await createImageJob(edit, { prompt: "edit", model: "m", ratio: "source", references: ["one.png"] })).json() as any;
    expect((await edit.app.request(`/api/image-jobs/${e.id}/confirm`, { method: "POST", headers: edit.owner }, edit.env)).status).toBe(409);
  });

  it("preserves output position across consecutive bridge claims", async () => {
    const c = setup();
    const created = await (await createImageJob(c, { prompt: "draw", model: "m", ratio: "wide", count: 3, references: [] })).json() as any;
    await c.app.request(`/api/image-jobs/${created.id}/confirm`, { method: "POST", headers: c.owner }, c.env);

    const claims = [];
    for (let index = 0; index < 3; index += 1) {
      const response = await c.app.request("/api/bridge/claim", { method: "POST", headers: { "X-Bridge-Key": "bridge" } }, c.env);
      claims.push((await response.json() as any).step);
    }

    expect(claims.map((claim) => claim.outputPosition)).toEqual([0, 1, 2]);
    expect(new Set(claims.map((claim) => claim.outputName)).size).toBe(3);
  });

  it("does not claim a retry before next_attempt_at", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-07-27T00:00:00.000Z"));
      const c = setup();
      c.DB.jobs.set("job-retry", { id: "job-retry", status: "running", task_type: "image_generation" });
      c.DB.scenes.set("scene-retry", { id: "scene-retry", job_id: "job-retry", position: 0 });
      c.DB.steps.set("step-retry", { id: "step-retry", job_id: "job-retry", scene_id: "scene-retry", kind: "replace", status: "pending", next_attempt_at: "2026-07-27T00:01:00.000Z" });

      const blocked = await c.app.request("/api/bridge/claim", { method: "POST", headers: { "X-Bridge-Key": "bridge" } }, c.env);
      expect((await blocked.json() as { step: unknown }).step).toBeNull();

      vi.advanceTimersByTime(60_000);
      const ready = await c.app.request("/api/bridge/claim", { method: "POST", headers: { "X-Bridge-Key": "bridge" } }, c.env);
      expect((await ready.json() as { step: { id: string } }).step.id).toBe("step-retry");
      expect(c.DB.steps.get("step-retry")?.next_attempt_at).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
  it("claims discriminated image payloads without public asset URLs", async () => {
    const c = setup(); const created = await (await createImageJob(c, { prompt: "edit", model: "m", ratio: "source", references: ["z.png", "a.png"] })).json() as any;
    for (const ref of created.references) await c.app.request(`/api/image-jobs/${created.id}/references/${ref.id}`, { method: "PUT", headers: { ...c.owner, "content-type": "image/png" }, body: "x" }, c.env);
    await c.app.request(`/api/image-jobs/${created.id}/confirm`, { method: "POST", headers: c.owner }, c.env);
    const response = await c.app.request("/api/bridge/claim", { method: "POST", headers: { "X-Bridge-Key": "bridge" } }, c.env);
    const body = await response.json() as any;
    expect(body.step).toMatchObject({ taskType: "image_reference_edit", prompt: "edit", model: "m", ratio: "source", referenceAssetKeys: created.references.map((ref: any) => c.DB.refs.get(ref.id)?.asset_key) });
    expect(JSON.stringify(body)).not.toContain("http");
  });
});




describe("image job quality boundaries", () => {
  it("allows only one winner when two bridge claims race", async () => {
    const c = setup("owner", true);
    const created = await (await createImageJob(c, { prompt: "draw", model: "m", ratio: "square", references: [] })).json() as any;
    await c.app.request("/api/image-jobs/" + created.id + "/confirm", { method: "POST", headers: c.owner }, c.env);
    const request = () => c.app.request("/api/bridge/claim", { method: "POST", headers: { "X-Bridge-Key": "bridge" } }, c.env);
    const [a, b] = await Promise.all([request(), request()]);
    const claimed = [await a.json(), await b.json()].filter((body: any) => body.step !== null);
    expect(claimed).toHaveLength(1);
  });

  it("rejects excessive and oversized image job fields", async () => {
    const c = setup();
    expect((await createImageJob(c, { prompt: "x".repeat(8001), model: "m", ratio: "square", references: [] })).status).toBe(413);
    expect((await createImageJob(c, { prompt: "x", model: "m".repeat(129), ratio: "square", references: [] })).status).toBe(400);
    expect((await createImageJob(c, { prompt: "x", model: "m", ratio: "square", references: Array.from({ length: 11 }, (_, i) => String(i) + ".png") })).status).toBe(400);
    expect((await createImageJob(c, { prompt: "x", model: "m", ratio: "square", references: ["x".repeat(256)] })).status).toBe(400);
  });

  it("rejects unsupported reference content types before KV storage", async () => {
    const c = setup(); const created = await (await createImageJob(c, { prompt: "edit", model: "m", ratio: "source", references: ["one.png"] })).json() as any;
    const response = await c.app.request("/api/image-jobs/" + created.id + "/references/" + created.references[0].id, { method: "PUT", headers: { ...c.owner, "content-type": "text/plain" }, body: "x" }, c.env);
    expect(response.status).toBe(415); expect(c.ASSETS_KV.puts).toHaveLength(0);
  });

  it("rejects result and failure callbacks unless the step is claimed", async () => {
    const c = setup(); const created = await (await createImageJob(c, { prompt: "draw", model: "m", ratio: "square", references: [] })).json() as any;
    await c.app.request("/api/image-jobs/" + created.id + "/confirm", { method: "POST", headers: c.owner }, c.env);
    const stepId = [...c.DB.steps.keys()][0];
    const result = await c.app.request("/api/bridge/steps/" + stepId + "/result", { method: "PUT", headers: { "X-Bridge-Key": "bridge", "content-type": "image/png" }, body: "png" }, c.env);
    expect(result.status).toBe(409); expect(c.ASSETS_KV.puts).toHaveLength(0);
    const fail = await c.app.request("/api/bridge/steps/" + stepId + "/fail", { method: "POST", headers: { "X-Bridge-Key": "bridge", "content-type": "application/json" }, body: JSON.stringify({ error: "late" }) }, c.env);
    expect(fail.status).toBe(409);
  });
});





describe("bridge callback idempotency", () => {
  it("accepts one claimed result then rejects duplicate result and fail callbacks", async () => {
    const c = setup(); const created = await (await createImageJob(c, { prompt: "draw", model: "m", ratio: "square", references: [] })).json() as any;
    await c.app.request("/api/image-jobs/" + created.id + "/confirm", { method: "POST", headers: c.owner }, c.env);
    const claim = await (await c.app.request("/api/bridge/claim", { method: "POST", headers: { "X-Bridge-Key": "bridge" } }, c.env)).json() as any;
    expect(c.DB.steps.get(claim.step.id)?.status).toBe("claimed");
    c.DB.steps.get(claim.step.id)!.next_attempt_at = "2999-01-01T00:00:00.000Z";
    const path = "/api/bridge/steps/" + claim.step.id + "/result";
    const first = await c.app.request(path, { method: "PUT", headers: { "X-Bridge-Key": "bridge", "X-Claim-Token": claim.step.claimToken, "content-type": "image/png" }, body: "png" }, c.env);
    const duplicate = await c.app.request(path, { method: "PUT", headers: { "X-Bridge-Key": "bridge", "X-Claim-Token": claim.step.claimToken, "content-type": "image/png" }, body: "png" }, c.env);
    const lateFail = await c.app.request("/api/bridge/steps/" + claim.step.id + "/fail", { method: "POST", headers: { "X-Bridge-Key": "bridge", "X-Claim-Token": claim.step.claimToken, "content-type": "application/json" }, body: JSON.stringify({ error: "late" }) }, c.env);
    expect(first.status).toBe(200);
    expect(duplicate.status).toBe(200);
    expect(lateFail.status).toBe(409);
    expect(new Set(c.ASSETS_KV.puts.map((put) => put.key)).size).toBe(1);
    expect(c.DB.steps.get(claim.step.id)?.status).toBe("succeeded");
    expect(c.DB.steps.get(claim.step.id)?.next_attempt_at).toBeNull();
    expect(c.DB.jobs.get(created.id)?.status).toBe("completed");
  });
});



describe("reference upload draft boundary", () => {
  it("rejects upload after confirmation without writing KV", async () => {
    const c = setup(); const created = await (await createImageJob(c, { prompt: "edit", model: "m", ratio: "source", references: ["one.png"] })).json() as any;
    await c.app.request("/api/image-jobs/" + created.id + "/references/" + created.references[0].id, { method: "PUT", headers: { ...c.owner, "content-type": "image/png" }, body: "first" }, c.env);
    await c.app.request("/api/image-jobs/" + created.id + "/confirm", { method: "POST", headers: c.owner }, c.env);
    const before = c.ASSETS_KV.puts.length;
    const response = await c.app.request("/api/image-jobs/" + created.id + "/references/" + created.references[0].id, { method: "PUT", headers: { ...c.owner, "content-type": "image/png" }, body: "late" }, c.env);
    expect(response.status).toBe(409);
    expect(c.ASSETS_KV.puts).toHaveLength(before);
  });

  it("cleans up its unique object when confirmation wins during upload", async () => {
    const c = setup(); const created = await (await createImageJob(c, { prompt: "edit", model: "m", ratio: "source", references: ["one.png"] })).json() as any;
    c.ASSETS_KV.onPut = () => { c.DB.jobs.get(created.id)!.status = "queued"; };
    const response = await c.app.request("/api/image-jobs/" + created.id + "/references/" + created.references[0].id, { method: "PUT", headers: { ...c.owner, "content-type": "image/png" }, body: "racing" }, c.env);
    expect(response.status).toBe(409);
    expect(c.ASSETS_KV.puts).toHaveLength(1);
    expect(c.ASSETS_KV.deletes).toEqual([c.ASSETS_KV.puts[0].key]);
    expect(c.DB.refs.get(created.references[0].id)?.asset_key).toBeNull();
  });
});

describe("worker JSON guards", () => {
  it.each(["null", "[]", "not-json", JSON.stringify({ prompt: 42, model: "m", ratio: "square", references: [] })])("rejects invalid image-job JSON %s", async (body) => {
    const c = setup();
    const response = await c.app.request("/api/image-jobs", { method: "POST", headers: { ...c.owner, "content-type": "application/json" }, body }, c.env);
    expect(response.status).toBe(400);
  });

  it.each(["null", "[]", "not-json", JSON.stringify({ error: 42 })])("rejects invalid fail callback JSON %s", async (body) => {
    const c = setup();
    const response = await c.app.request("/api/bridge/steps/missing/fail", { method: "POST", headers: { "X-Bridge-Key": "bridge", "content-type": "application/json" }, body }, c.env);
    expect(response.status).toBe(400);
  });
});



describe("terminal replace crash-window repair", () => {
  it("duplicate same-token failure repairs pending dependent steps and completes the job", async () => {
    const c = setup();
    c.DB.jobs.set("job", { id: "job", status: "running", owner_id: "owner" });
    c.DB.steps.set("replace", { id: "replace", job_id: "job", scene_id: "scene", kind: "replace", status: "failed", claim_token: "token", terminal_token: "token", terminal_outcome: "failed", retry_count: 2 });
    for (const kind of ["front", "left45", "right45", "wide"]) c.DB.steps.set(kind, { id: kind, job_id: "job", scene_id: "scene", kind, status: "pending" });
    const response = await c.app.request("/api/bridge/steps/replace/fail", { method: "POST", headers: { "X-Bridge-Key": "bridge", "X-Claim-Token": "token", "content-type": "application/json" }, body: JSON.stringify({ error: "duplicate" }) }, c.env);
    expect(response.status).toBe(200);
    expect(["front", "left45", "right45", "wide"].map((id) => c.DB.steps.get(id)?.status)).toEqual(["skipped", "skipped", "skipped", "skipped"]);
    expect(c.DB.jobs.get("job")?.status).toBe("completed");
  });
});

describe("structured bridge failure retry classification", () => {
  const claimedStep = () => ({ id: "step", job_id: "job", scene_id: "scene", kind: "front", status: "claimed", claim_token: "token", retry_count: 0, next_attempt_at: "2999-01-01T00:00:00.000Z" });

  it.each([401, 403])("does not retry authentication HTTP %s", async (status) => {
    const c = setup(); c.DB.jobs.set("job", { id: "job", status: "running" }); c.DB.steps.set("step", claimedStep());
    const response = await c.app.request("/api/bridge/steps/step/fail", { method: "POST", headers: { "X-Bridge-Key": "bridge", "X-Claim-Token": "token", "content-type": "application/json" }, body: JSON.stringify({ error: "auth", status, errorKind: "authentication" }) }, c.env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ accepted: true, retryable: false });
    expect(c.DB.steps.get("step")?.status).toBe("failed");
    expect(c.DB.steps.get("step")?.next_attempt_at).toBeNull();
  });

  it.each([429, 500, 503])("retries recoverable HTTP %s once", async (status) => {
    const c = setup(); c.DB.jobs.set("job", { id: "job", status: "running" }); c.DB.steps.set("step", claimedStep());
    const response = await c.app.request("/api/bridge/steps/step/fail", { method: "POST", headers: { "X-Bridge-Key": "bridge", "X-Claim-Token": "token", "content-type": "application/json" }, body: JSON.stringify({ error: "temporary", status, errorKind: status === 429 ? "rate_limit" : "upstream" }) }, c.env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ accepted: true, retryable: true });
    expect(c.DB.steps.get("step")?.status).toBe("pending");
  });

  it("delays a retryable failure without blocking later claim eligibility", async () => {
    vi.useFakeTimers();
    try {
      const callbackTime = new Date("2026-07-27T00:00:00.000Z");
      vi.setSystemTime(callbackTime);
      const c = setup();
      const created = await (await createImageJob(c, { prompt: "draw", model: "m", ratio: "square", references: [] })).json() as any;
      await c.app.request(`/api/image-jobs/${created.id}/confirm`, { method: "POST", headers: c.owner }, c.env);
      const claim = await (await c.app.request("/api/bridge/claim", { method: "POST", headers: { "X-Bridge-Key": "bridge" } }, c.env)).json() as any;

      const failed = await c.app.request(`/api/bridge/steps/${claim.step.id}/fail`, {
        method: "POST",
        headers: { "X-Bridge-Key": "bridge", "X-Claim-Token": claim.step.claimToken, "content-type": "application/json" },
        body: JSON.stringify({ error: "temporary", status: 500, errorKind: "upstream" }),
      }, c.env);
      expect(failed.status).toBe(200);
      const scheduledAt = Date.parse(String(c.DB.steps.get(claim.step.id)?.next_attempt_at));
      expect(scheduledAt - callbackTime.getTime()).toBeGreaterThanOrEqual(24_000);
      expect(scheduledAt - callbackTime.getTime()).toBeLessThanOrEqual(36_000);

      const blocked = await c.app.request("/api/bridge/claim", { method: "POST", headers: { "X-Bridge-Key": "bridge" } }, c.env);
      expect((await blocked.json() as { step: unknown }).step).toBeNull();

      vi.setSystemTime(scheduledAt);
      const ready = await c.app.request("/api/bridge/claim", { method: "POST", headers: { "X-Bridge-Key": "bridge" } }, c.env);
      expect((await ready.json() as { step: { id: string } }).step.id).toBe(claim.step.id);
      expect(c.DB.steps.get(claim.step.id)?.next_attempt_at).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
  it("keeps upstream EOF and recoverable HTTP failures retryable through the third retry", async () => {
    const c = setup();
    c.DB.jobs.set("job", { id: "job", status: "running" });
    c.DB.steps.set("step", { ...claimedStep(), retry_count: 2 });
    const response = await c.app.request("/api/bridge/steps/step/fail", {
      method: "POST",
      headers: { "X-Bridge-Key": "bridge", "X-Claim-Token": "token", "content-type": "application/json" },
      body: JSON.stringify({ error: "unexpected EOF", status: 500, errorKind: "upstream" }),
    }, c.env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ accepted: true, retryable: true });
    expect(c.DB.steps.get("step")?.status).toBe("pending");
  });

  it("stops upstream retries after four total attempts", async () => {
    const c = setup();
    c.DB.jobs.set("job", { id: "job", status: "running" });
    c.DB.steps.set("step", { ...claimedStep(), retry_count: 3 });
    const response = await c.app.request("/api/bridge/steps/step/fail", {
      method: "POST",
      headers: { "X-Bridge-Key": "bridge", "X-Claim-Token": "token", "content-type": "application/json" },
      body: JSON.stringify({ error: "unexpected EOF", status: 500, errorKind: "upstream" }),
    }, c.env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ accepted: true, retryable: false });
    expect(c.DB.steps.get("step")?.status).toBe("failed");
    expect(c.DB.steps.get("step")?.next_attempt_at).toBeNull();
  });

  it("keeps legacy error-only callbacks retryable", async () => {
    const c = setup(); c.DB.jobs.set("job", { id: "job", status: "running" }); c.DB.steps.set("step", claimedStep());
    const response = await c.app.request("/api/bridge/steps/step/fail", { method: "POST", headers: { "X-Bridge-Key": "bridge", "X-Claim-Token": "token", "content-type": "application/json" }, body: JSON.stringify({ error: "legacy" }) }, c.env);
    expect(response.status).toBe(200);
    expect(c.DB.steps.get("step")?.status).toBe("pending");
  });

  it("persists validated context messages and returns them on claim while old jobs default empty", async () => {
    const c = setup();
    const created = await (await createImageJob(c, { prompt: "current", model: "m", ratio: "auto", references: [], messages: [{ role: "user", content: "earlier" }, { role: "assistant", content: "done" }] })).json() as any;
    await c.app.request(`/api/image-jobs/${created.id}/confirm`, { method: "POST", headers: c.owner }, c.env);
    const claim = await c.app.request("/api/bridge/claim", { method: "POST", headers: { "X-Bridge-Key": "bridge" } }, c.env);
    expect((await claim.json() as any).step).toMatchObject({ ratio: "auto", messages: [{ role: "user", content: "earlier" }, { role: "assistant", content: "done" }] });
  });

  it("rejects invalid or unbounded context messages", async () => {
    const c = setup();
    expect((await createImageJob(c, { prompt: "x", model: "m", ratio: "auto", references: [], messages: [{ role: "system", content: "bad" }] })).status).toBe(400);
    expect((await createImageJob(c, { prompt: "x", model: "m", ratio: "auto", references: [], messages: Array.from({ length: 9 }, () => ({ role: "user", content: "x" })) })).status).toBe(400);
    expect((await createImageJob(c, { prompt: "x", model: "m", ratio: "auto", references: [], messages: [{ role: "user", content: "x".repeat(4001) }] })).status).toBe(413);
  });
  it.each(["{broken", "{}", JSON.stringify([{ role: "system", content: "bad" }, { role: "user", content: "" }])])("claims legacy malformed messages_json safely: %s", async (messagesJson) => {
    const c = setup();
    const created = await (await createImageJob(c, { prompt: "current", model: "m", ratio: "auto", references: [] })).json() as any;
    c.DB.jobs.get(created.id)!.messages_json = messagesJson;
    await c.app.request(`/api/image-jobs/${created.id}/confirm`, { method: "POST", headers: c.owner }, c.env);
    const response = await c.app.request("/api/bridge/claim", { method: "POST", headers: { "X-Bridge-Key": "bridge" } }, c.env);
    expect(response.status).toBe(200);
    expect((await response.json() as any).step.messages).toEqual([]);
  });});















