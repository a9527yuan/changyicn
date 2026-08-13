import { describe, expect, it } from "vitest";
import { deleteOwnedTask } from "./task-deletion";
import { createApp } from "./router";

type Row = Record<string, unknown>;

class Statement {
  args: unknown[] = [];
  constructor(readonly db: DeletionDb, readonly sql: string) {}
  bind(...args: unknown[]) { this.args = args; return this; }
  first<T>() { return this.db.first(this.sql, this.args) as Promise<T | null>; }
  async all<T>() { return { results: await this.db.all(this.sql, this.args) as T[] }; }
  run() { return this.db.run(this.sql, this.args); }
}

class DeletionDb {
  jobs = new Map<string, Row>([
    ["job-a", { id: "job-a", owner_id: "owner-a", status: "running", main_asset_key: "jobs/job-a/inputs/main" }],
  ]);
  scenes = [{ id: "scene-a", job_id: "job-a", source_asset_key: "jobs/job-a/inputs/scenes/scene-a" }];
  supports = [{ id: "ref-a", job_id: "job-a", asset_key: "jobs/job-a/inputs/support/ref-a" }];
  imageRefs = [{ id: "image-ref-a", job_id: "job-a", asset_key: "jobs/job-a/inputs/references/image-ref-a" }];
  steps: Array<Record<string, any>> = [{
    id: "step-a", job_id: "job-a", scene_id: "scene-a", output_name: "result.png",
    status: "claimed", claim_token: "old-token", lease_until: "later",
    terminal_token: null, terminal_outcome: null,
    result_asset_key: "jobs/job-a/results/scene-a/result.png",
  }];
  quota = [{ job_id: "job-a" }];
  prepare(sql: string) { return new Statement(this, sql); }
  async batch(statements: Statement[]) { for (const statement of statements) await statement.run(); return []; }

  async first(sql: string, args: unknown[]) {
    if (sql.startsWith("SELECT id,main_asset_key FROM jobs")) {
      const job = this.jobs.get(String(args[0]));
      return job?.owner_id === args[1] ? job : null;
    }
    if (sql.startsWith("SELECT job_id,scene_id,output_name,status,claim_token")) {
      return this.steps.find((step) => step.id === args[0]) ?? null;
    }
    if (sql.startsWith("SELECT job_id,terminal_token,terminal_outcome,result_asset_key")) {
      return this.steps.find((step) => step.id === args[0]) ?? null;
    }
    return null;
  }

  async all(sql: string, args: unknown[]) {
    const jobId = args[0];
    if (sql.includes("FROM scenes")) return this.scenes.filter((row) => row.job_id === jobId).map((row) => ({ asset_key: row.source_asset_key }));
    if (sql.includes("FROM job_support_references")) return this.supports.filter((row) => row.job_id === jobId);
    if (sql.includes("FROM image_references")) return this.imageRefs.filter((row) => row.job_id === jobId);
    if (sql.includes("FROM steps")) return this.steps.filter((row) => row.job_id === jobId).map((row) => ({ asset_key: row.result_asset_key }));
    return [];
  }

  async run(sql: string, args: unknown[]) {
    if (sql.startsWith("UPDATE jobs SET status='stopped'")) {
      const job = this.jobs.get(String(args[2]));
      if (!job || job.owner_id !== args[3]) return { meta: { changes: 0 } };
      job.status = "stopped";
      return { meta: { changes: 1 } };
    }
    if (sql.startsWith("UPDATE steps SET status='failed'")) {
      for (const step of this.steps) {
        if (step.job_id === args[1] && step.status === "claimed") {
          step.status = "failed"; step.claim_token = null; step.lease_until = null;
        }
      }
      return { meta: { changes: 1 } };
    }
    if (sql.startsWith("UPDATE steps SET status='succeeded'")) {
      const step = this.steps.find((candidate) => candidate.id === args[4]);
      if (!step || step.status !== "claimed" || step.claim_token !== args[5]) return { meta: { changes: 0 } };
      step.status = "succeeded";
      step.result_asset_key = String(args[0]);
      return { meta: { changes: 1 } };
    }
    const id = String(args[0]);
    if (sql.startsWith("DELETE FROM quota_ledger")) this.quota = this.quota.filter((row) => row.job_id !== id);
    else if (sql.startsWith("DELETE FROM job_support_references")) this.supports = this.supports.filter((row) => row.job_id !== id);
    else if (sql.startsWith("DELETE FROM image_references")) this.imageRefs = this.imageRefs.filter((row) => row.job_id !== id);
    else if (sql.startsWith("DELETE FROM steps")) this.steps = this.steps.filter((row) => row.job_id !== id);
    else if (sql.startsWith("DELETE FROM scenes")) this.scenes = this.scenes.filter((row) => row.job_id !== id);
    else if (sql.startsWith("DELETE FROM jobs")) this.jobs.delete(id);
    return { meta: { changes: 1 } };
  }
}

class DeletionKv {
  deletedKeys: string[] = [];
  putKeys: string[] = [];
  failOn: string | null = null;
  onPut: null | (() => Promise<void>) = null;
  async put(key: string) {
    this.putKeys.push(key);
    await this.onPut?.();
  }
  async delete(key: string) {
    this.deletedKeys.push(key);
    if (key === this.failOn) throw new Error("simulated cleanup failure");
  }
}

const setup = () => {
  const DB = new DeletionDb();
  const ASSETS_KV = new DeletionKv();
  return { DB, ASSETS_KV, env: { DB, ASSETS_KV } as never };
};

describe("deleteOwnedTask", () => {
  it("never exposes or deletes another owner's task", async () => {
    const context = setup();
    expect(await deleteOwnedTask(context.env, "job-a", "owner-b")).toEqual({ kind: "not-found" });
    expect(context.DB.jobs.has("job-a")).toBe(true);
    expect(context.ASSETS_KV.deletedKeys).toEqual([]);
  });

  it("invalidates claims, deletes all task assets, and permanently removes task rows", async () => {
    const context = setup();
    expect(await deleteOwnedTask(context.env, "job-a", "owner-a")).toEqual({ kind: "deleted", id: "job-a" });
    expect(context.ASSETS_KV.deletedKeys).toEqual(expect.arrayContaining([
      "jobs/job-a/inputs/main",
      "jobs/job-a/inputs/scenes/scene-a",
      "jobs/job-a/inputs/support/ref-a",
      "jobs/job-a/inputs/references/image-ref-a",
      "jobs/job-a/results/scene-a/result.png",
    ]));
    expect(context.DB.jobs.has("job-a")).toBe(false);
    expect(context.DB.steps).toEqual([]);
    expect(context.DB.quota).toEqual([]);
  });

  it("keeps the database task when KV cleanup fails so deletion can be retried", async () => {
    const context = setup();
    context.ASSETS_KV.failOn = "jobs/job-a/inputs/support/ref-a";
    expect(await deleteOwnedTask(context.env, "job-a", "owner-a")).toEqual({
      kind: "asset-cleanup-failed",
      message: "任务文件清理失败，请稍后重试",
    });
    expect(context.DB.jobs.has("job-a")).toBe(true);
    expect(context.DB.steps).toHaveLength(1);
  });

  it("rejects an old claim result and removes the newly written object when deletion wins the race", async () => {
    const context = setup();
    const env = { DB: context.DB, ASSETS_KV: context.ASSETS_KV, OWNER_KEY: "owner", BRIDGE_KEY: "bridge" } as never;
    context.ASSETS_KV.onPut = async () => {
      expect(await deleteOwnedTask(env, "job-a", "owner-a")).toEqual({ kind: "deleted", id: "job-a" });
    };
    const response = await createApp().request("/api/bridge/steps/step-a/result", {
      method: "PUT",
      headers: { "X-Bridge-Key": "bridge", "X-Claim-Token": "old-token", "content-type": "image/png" },
      body: "png",
    }, env);
    expect(response.status).toBe(409);
    expect(context.ASSETS_KV.putKeys).toHaveLength(1);
    expect(context.ASSETS_KV.deletedKeys).toContain(context.ASSETS_KV.putKeys[0]);
    expect(context.DB.jobs.has("job-a")).toBe(false);
  });
});
