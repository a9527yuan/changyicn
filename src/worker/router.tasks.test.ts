import { describe, expect, it } from "vitest";
import { createApp } from "./router";
import migration0008 from "../../migrations/0008_unified_web_session_and_batch_metadata.sql?raw";

type JobFixture = {
  id: string;
  owner_id: string;
  task_type: "sofa_pipeline" | "image_generation" | "image_reference_edit";
  status: string;
  display_name?: string | null;
  prompt?: string | null;
  source_name?: string | null;
  created_at: string;
  updated_at: string;
  expires_at?: string | null;
  priority?: number;
  last_claimed_at?: string | null;
  steps: Array<string | {
    status: string;
    started_at?: string | null;
    finished_at?: string | null;
    output_name?: unknown;
    id?: string;
    position?: number;
  }>;
  fakeAverageSeconds?: unknown;
  fakeClaimedOutputNames?: unknown;
};

const stepStatus = (step: JobFixture["steps"][number]) => typeof step === "string" ? step : step.status;

class Task5Db {
  sessionOwner: string | null = null;
  queries: Array<{ sql: string; args: unknown[] }> = [];
  aggregatedJobIds: string[] = [];
  rowsReturned = 0;
  constructor(readonly jobs: JobFixture[]) {}

  prepare(sql: string) {
    const statement = {
      args: [] as unknown[],
      bind: (...args: unknown[]) => { statement.args = args; return statement; },
      first: async () => {
        if (sql.includes("FROM auth_sessions") && this.sessionOwner) {
          return { owner_id: this.sessionOwner, expires_at: "2099-01-01T00:00:00.000Z" };
        }
        return null;
      },
      all: async () => {
        this.queries.push({ sql, args: [...statement.args] });
        if (sql.includes("WITH owner_jobs AS") || sql.includes("WITH candidate_jobs AS")) {
          const hasBoundedCandidates = sql.includes("WITH candidate_jobs AS");
          const [owner, taskType] = statement.args;
          const status = String(statement.args[hasBoundedCandidates ? 4 : 3]);
          const rawLimit = Number(statement.args[hasBoundedCandidates ? 3 : 5]);
          const ownerJobs = this.jobs.filter((job) => job.owner_id === owner && (taskType === "all" || job.task_type === taskType));
          const safeCandidate = (job: JobFixture) => {
            const failed = job.steps.some((step) => stepStatus(step) === "failed");
            if (status === "all") return true;
            if (status === "failed") return job.status === "failed" || (job.status === "completed" && failed);
            if (status === "completed") return job.status === "completed" && !failed;
            return job.status === status;
          };
          const candidateJobs = (hasBoundedCandidates ? ownerJobs.filter(safeCandidate) : ownerJobs)
            .sort((a, b) => b.updated_at.localeCompare(a.updated_at) || b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id))
            .slice(0, hasBoundedCandidates ? rawLimit : undefined);
          this.aggregatedJobIds.push(...candidateJobs.map((job) => job.id));
          const queue = this.jobs.filter((job) => job.status === "queued")
            .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0)
              || String(a.last_claimed_at ?? a.created_at).localeCompare(String(b.last_claimed_at ?? b.created_at))
              || a.created_at.localeCompare(b.created_at)
              || a.id.localeCompare(b.id));
          const positions = new Map(queue.map((job, index) => [job.id, index + 1]));
          const results = candidateJobs
            .map((job) => {
              const failed = job.steps.filter((step) => stepStatus(step) === "failed").length;
              const validDurations = job.steps.flatMap((step) => {
                if (typeof step === "string" || step.status !== "succeeded" || !step.started_at || !step.finished_at) return [];
                return [(Date.parse(step.finished_at) - Date.parse(step.started_at)) / 1000].filter((duration) => Number.isFinite(duration) && duration >= 0);
              });
              const claimedOutputNames = job.steps
                .flatMap((step, index) => typeof step === "string" || step.status !== "claimed" || step.output_name == null
                  ? []
                  : [{ value: step.output_name, id: step.id ?? String(index) }])
                .sort((a, b) => String(a.value).localeCompare(String(b.value)) || a.id.localeCompare(b.id))
                .map(({ value }) => value)
                .slice(0, 2);
              return {
                ...job,
                display_name: job.display_name?.trim() || job.prompt?.trim() || job.source_name || job.id,
                summary_status: job.status === "completed" && failed > 0 ? "failed" : job.status,
                total_steps: job.steps.length,
                succeeded_steps: job.steps.filter((step) => stepStatus(step) === "succeeded").length,
                failed_steps: failed,
                pending_steps: job.steps.filter((step) => stepStatus(step) === "pending").length,
                claimed_steps: job.steps.filter((step) => stepStatus(step) === "claimed").length,
                average_seconds: job.fakeAverageSeconds ?? (validDurations.length === 0
                  ? null
                  : validDurations.reduce((sum, duration) => sum + duration, 0) / validDurations.length),
                claimed_output_names: job.fakeClaimedOutputNames ?? JSON.stringify(claimedOutputNames),
                queue_position: job.status === "queued" ? positions.get(job.id) ?? null : null,
              };
            }).filter((job) => status === "all" || job.summary_status === status)
            .sort((a, b) => b.updated_at.localeCompare(a.updated_at) || b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id))
            .slice(0, rawLimit);
          this.rowsReturned += results.length;
          return { results };
        }
        if (sql.includes("COUNT(steps.id) AS total_steps") && sql.includes("WHERE jobs.owner_id=?")) {
          const results = this.jobs.filter((job) => job.owner_id === statement.args[0]).map((job) => ({
            ...job,
            total_steps: job.steps.length,
            succeeded_steps: job.steps.filter((step) => stepStatus(step) === "succeeded").length,
            failed_steps: job.steps.filter((step) => stepStatus(step) === "failed").length,
            pending_steps: job.steps.filter((step) => stepStatus(step) === "pending").length,
            claimed_steps: job.steps.filter((step) => stepStatus(step) === "claimed").length,
          }));
          this.rowsReturned += results.length;
          return { results };
        }
        if (sql.includes("ROW_NUMBER() OVER") && sql.includes("WHERE status='queued'")) {
          const results = this.jobs.filter((job) => job.status === "queued")
            .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0)
              || String(a.last_claimed_at ?? a.created_at).localeCompare(String(b.last_claimed_at ?? b.created_at))
              || a.created_at.localeCompare(b.created_at))
            .map((job, index) => ({ id: job.id, queue_position: index + 1 }));
          this.rowsReturned += results.length;
          return { results };
        }
        return { results: [] };
      },
      run: async () => ({ meta: { changes: 1 } }),
    };
    return statement;
  }
}

const steps = (count: number, status: string) => Array.from({ length: count }, () => status);
const fixtures = (): JobFixture[] => [
  {
    id: "sofa-355", owner_id: "owner", task_type: "sofa_pipeline", status: "running",
    display_name: "355组沙发批次", created_at: "2026-07-24T08:00:00.000Z", updated_at: "2026-07-25T10:00:00.000Z",
    steps: [
      { status: "succeeded", started_at: "2026-07-25T09:00:00.000Z", finished_at: "2026-07-25T09:05:00.000Z" },
      { status: "succeeded", started_at: "2026-07-25T09:10:00.000Z", finished_at: "2026-07-25T09:19:00.000Z" },
      { status: "succeeded", started_at: "2026-07-25T09:20:00.000Z", finished_at: "2026-07-25T09:27:00.000Z" },
      { status: "succeeded", started_at: "2026-07-25T09:35:00.000Z", finished_at: "2026-07-25T09:30:00.000Z" },
      ...steps(336, "succeeded"), ...steps(5, "failed"), ...steps(7, "pending"),
      { status: "claimed", id: "claim-b", output_name: "客厅B_00_替换基础图.png", position: 1 },
      { status: "claimed", id: "claim-a", output_name: "客厅A_01_正面.png", position: 2 },
      { status: "claimed", id: "claim-c", output_name: "客厅C_02_侧面.png", position: 0 },
    ],
  },
  {
    id: "image-new", owner_id: "owner", task_type: "image_generation", status: "completed",
    prompt: "奶油色客厅产品图", created_at: "2026-07-25T09:00:00.000Z", updated_at: "2026-07-25T11:00:00.000Z",
    expires_at: "2026-07-26T09:00:00.000Z", steps: steps(4, "succeeded"),
  },
  {
    id: "edit-queued", owner_id: "owner", task_type: "image_reference_edit", status: "queued",
    source_name: "参考图改色.png", created_at: "2026-07-25T08:30:00.000Z", updated_at: "2026-07-25T09:00:00.000Z", steps: steps(2, "pending"),
  },
  {
    id: "foreign", owner_id: "other-owner", task_type: "image_generation", status: "queued",
    prompt: "不得泄露", priority: 100, created_at: "2026-07-25T07:00:00.000Z", updated_at: "2026-07-25T12:00:00.000Z", steps: steps(1, "pending"),
  },
];

const setup = () => {
  const DB = new Task5Db(fixtures());
  return { app: createApp(), DB, env: { OWNER_KEY: "owner", BRIDGE_KEY: "bridge", DB } as never };
};

describe("owner task summaries", () => {
  it("merges sofa and image jobs, summarizes a 355-step batch, sorts stably, and never leaks another owner", async () => {
    const context = setup();
    const response = await context.app.request("/api/tasks?status=all&type=all&limit=200", { headers: { Authorization: "Bearer owner" } }, context.env);

    expect(response.status).toBe(200);
    const body = await response.json() as { tasks: Array<Record<string, unknown>> };
    expect(body.tasks.map((task) => task.id)).toEqual(["image-new", "sofa-355", "edit-queued"]);
    expect(body.tasks.find((task) => task.id === "sofa-355")).toEqual({
      id: "sofa-355", displayName: "355组沙发批次", taskType: "sofa_pipeline", status: "running",
      total: 355, succeeded: 340, failed: 5, pending: 7, claimed: 3, queuePosition: null,
      averageSeconds: 420, claimedOutputNames: ["客厅A_01_正面.png", "客厅B_00_替换基础图.png"],
      createdAt: "2026-07-24T08:00:00.000Z", updatedAt: "2026-07-25T10:00:00.000Z", expiresAt: null,
    });
    expect(body.tasks.find((task) => task.id === "image-new")?.displayName).toBe("奶油色客厅产品图");
    expect(body.tasks.find((task) => task.id === "edit-queued")).toMatchObject({ displayName: "参考图改色.png", queuePosition: 2 });
    expect(JSON.stringify(body)).not.toContain("foreign");
    expect(JSON.stringify(body)).not.toContain("不得泄露");
    expect(context.DB.queries[0].sql).toMatch(/AVG\s*\(\s*CASE[\s\S]*steps\.status='succeeded'[\s\S]*julianday\(steps\.finished_at\)[\s\S]*julianday\(steps\.started_at\)[\s\S]*86400/i);
    expect(context.DB.queries[0].sql).toMatch(/julianday\(steps\.finished_at\)\s*>=\s*julianday\(steps\.started_at\)/i);
    expect(context.DB.queries[0].sql).toMatch(/json_group_array\(claimed\.output_name\)[\s\S]*status='claimed'/i);
    expect(context.DB.queries[0].sql).toMatch(/ORDER BY[\s\S]*LIMIT 2[\s\S]*AS claimed\) AS claimed_output_names/i);
    expect(context.DB.queries[0].sql).not.toContain("current_claim.position");
    expect(context.DB.queries[0].sql).toMatch(/ORDER BY\s+current_claim\.output_name\s+ASC\s*,\s*current_claim\.id\s+ASC/i);
  });

  it("normalizes invalid timing and claimed-output aggregates defensively", async () => {
    const context = setup();
    const sofa = context.DB.jobs.find((job) => job.id === "sofa-355")!;
    const image = context.DB.jobs.find((job) => job.id === "image-new")!;
    const queued = context.DB.jobs.find((job) => job.id === "edit-queued")!;
    sofa.fakeAverageSeconds = -1;
    sofa.fakeClaimedOutputNames = JSON.stringify(["first.png", 17, null, "second.png", "third.png"]);
    image.fakeAverageSeconds = Number.POSITIVE_INFINITY;
    image.fakeClaimedOutputNames = "{bad json";
    queued.fakeClaimedOutputNames = "";

    const response = await context.app.request("/api/tasks?status=all&type=all&limit=200", { headers: { Authorization: "Bearer owner" } }, context.env);
    const body = await response.json() as { tasks: Array<Record<string, unknown>> };

    expect(body.tasks.find((task) => task.id === "sofa-355")).toMatchObject({
      averageSeconds: null,
      claimedOutputNames: ["first.png", "second.png"],
    });
    expect(body.tasks.find((task) => task.id === "image-new")).toMatchObject({
      averageSeconds: null,
      claimedOutputNames: [],
    });
    expect(body.tasks.find((task) => task.id === "edit-queued")).toMatchObject({
      averageSeconds: null,
      claimedOutputNames: [],
    });
  });
  it("authenticates task deletion routes and hides missing tasks", async () => {
    const context = setup();
    const anonymous = await context.app.request("/api/tasks/missing", { method: "DELETE" }, context.env);
    const owned = await context.app.request("/api/tasks/missing", { method: "DELETE", headers: { Authorization: "Bearer owner" } }, context.env);
    expect(anonymous.status).toBe(401);
    expect(owned.status).toBe(404);
  });

  it("accepts unified cookies and legacy owner auth with the same owner semantics", async () => {
    const context = setup();
    context.DB.sessionOwner = "owner";
    const cookie = await context.app.request("/api/tasks?status=all&type=all&limit=200", { headers: { Cookie: `changyi_session=${"s".repeat(43)}` } }, context.env);
    const legacy = await context.app.request("/api/tasks?status=all&type=all&limit=200", { headers: { Authorization: "Bearer owner" } }, context.env);

    expect(cookie.status).toBe(200);
    expect(legacy.status).toBe(200);
    expect(await cookie.json()).toEqual(await legacy.json());
  });

  it("strictly validates filters and limit, then applies type, status, and limit after stable sorting", async () => {
    const context = setup();
    for (const query of ["status=unknown&type=all&limit=10", "status=all&type=unknown&limit=10", "status=all&type=all&limit=0", "status=all&type=all&limit=501", "status=all&type=all&limit=1.5", "status=all&type=all&limit=nope"]) {
      expect((await context.app.request(`/api/tasks?${query}`, { headers: { Authorization: "Bearer owner" } }, context.env)).status).toBe(400);
    }
    const response = await context.app.request("/api/tasks?status=completed&type=image_generation&limit=1", { headers: { Authorization: "Bearer owner" } }, context.env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ tasks: [{ id: "image-new", taskType: "image_generation", status: "completed" }] });
  });
  it("limits candidate jobs before step aggregation and uses a correlated global queue rank", async () => {
    const context = setup();
    for (let index = 0; index < 300; index += 1) context.DB.jobs.push({
      id: `history-${String(index).padStart(3, "0")}`, owner_id: "owner", task_type: "image_reference_edit", status: "completed",
      created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z", steps: steps(355, "succeeded"),
    });

    const response = await context.app.request("/api/tasks?status=all&type=image_reference_edit&limit=200", { headers: { Authorization: "Bearer owner" } }, context.env);
    expect(response.status).toBe(200);
    expect((await response.json() as { tasks: unknown[] }).tasks).toHaveLength(200);
    expect(context.DB.queries).toHaveLength(1);
    expect(new Set(context.DB.aggregatedJobIds).size).toBeLessThanOrEqual(200);

    const query = context.DB.queries[0];
    const candidateStart = query.sql.search(/candidate_jobs\s+AS/i);
    const candidateLimit = query.sql.indexOf("LIMIT ?", candidateStart);
    const stepCountsStart = query.sql.search(/step_counts\s+AS/i);
    expect(candidateStart).toBeGreaterThanOrEqual(0);
    expect(candidateLimit).toBeGreaterThan(candidateStart);
    expect(candidateLimit).toBeLessThan(stepCountsStart);
    expect(query.sql).toMatch(/FROM\s+steps\s+JOIN\s+candidate_jobs\s+ON/i);
    expect(query.sql).not.toMatch(/ROW_NUMBER\s*\(/i);
    expect(query.sql).toMatch(/SELECT\s+COUNT\(\*\)\s*\+\s*1[\s\S]*FROM\s+jobs\s+AS\s+queue_peer/i);
    expect(query.sql).toMatch(/ORDER BY\s+j\.updated_at\s+DESC\s*,\s*j\.created_at\s+DESC\s*,\s*j\.id\s+DESC\s+LIMIT\s+\?/i);
    expect(query.args).toEqual(["owner", "image_reference_edit", "image_reference_edit", 200, "all", "all"]);
  });

  it("pre-filters raw and derived statuses without dropping valid older jobs", async () => {
    const context = setup();
    context.DB.jobs.push(
      { id: "running-failed-step", owner_id: "owner", task_type: "image_generation", status: "running", created_at: "2026-07-25T12:00:00.000Z", updated_at: "2026-07-25T12:00:00.000Z", steps: ["failed"] },
      { id: "derived-failed", owner_id: "owner", task_type: "image_generation", status: "completed", created_at: "2026-07-25T08:00:00.000Z", updated_at: "2026-07-25T08:00:00.000Z", steps: ["failed"] },
    );

    const failed = await context.app.request("/api/tasks?status=failed&type=image_generation&limit=1", { headers: { Authorization: "Bearer owner" } }, context.env);
    expect(await failed.json()).toMatchObject({ tasks: [{ id: "derived-failed", status: "failed" }] });
    const failedSql = context.DB.queries.at(-1)?.sql ?? "";
    expect(failedSql).toMatch(/j\.status='failed'\s+OR\s+\(j\.status='completed'\s+AND\s+EXISTS\s*\([\s\S]*steps[\s\S]*status='failed'/i);

    const completed = await context.app.request("/api/tasks?status=completed&type=image_generation&limit=1", { headers: { Authorization: "Bearer owner" } }, context.env);
    expect(await completed.json()).toMatchObject({ tasks: [{ id: "image-new", status: "completed" }] });
    expect(context.DB.queries.at(-1)?.sql).toMatch(/j\.status='completed'\s+AND\s+NOT\s+EXISTS\s*\([\s\S]*steps[\s\S]*status='failed'/i);

    const queued = await context.app.request("/api/tasks?status=queued&type=image_reference_edit&limit=1", { headers: { Authorization: "Bearer owner" } }, context.env);
    expect(await queued.json()).toMatchObject({ tasks: [{ id: "edit-queued", status: "queued" }] });
    expect(context.DB.queries.at(-1)?.sql).toMatch(/AND\s+j\.status='queued'/i);
  });

  it("computes exact global queue rank by priority, claim time, created time, and id", async () => {
    const context = setup();
    context.DB.jobs.push(
      { id: "tie-b", owner_id: "other-owner", task_type: "sofa_pipeline", status: "queued", priority: 0, last_claimed_at: "2026-07-25T08:00:00.000Z", created_at: "2026-07-25T08:00:00.000Z", updated_at: "2026-07-25T08:00:00.000Z", steps: [] },
      { id: "tie-a", owner_id: "other-owner", task_type: "sofa_pipeline", status: "queued", priority: 0, last_claimed_at: "2026-07-25T08:00:00.000Z", created_at: "2026-07-25T08:00:00.000Z", updated_at: "2026-07-25T08:00:00.000Z", steps: [] },
      { id: "older-claim", owner_id: "other-owner", task_type: "sofa_pipeline", status: "queued", priority: 0, last_claimed_at: "2026-07-25T07:30:00.000Z", created_at: "2026-07-25T09:00:00.000Z", updated_at: "2026-07-25T09:00:00.000Z", steps: [] },
    );

    const response = await context.app.request("/api/tasks?status=queued&type=image_reference_edit&limit=1", { headers: { Authorization: "Bearer owner" } }, context.env);
    expect(await response.json()).toMatchObject({ tasks: [{ id: "edit-queued", queuePosition: 5 }] });
    const sql = context.DB.queries[0].sql;
    expect(sql).toMatch(/queue_peer\.priority\s*>\s*filtered\.priority/i);
    expect(sql).toMatch(/COALESCE\(queue_peer\.last_claimed_at,queue_peer\.created_at\)\s*<\s*COALESCE\(filtered\.last_claimed_at,filtered\.created_at\)/i);
    expect(sql).toMatch(/queue_peer\.created_at\s*<\s*filtered\.created_at/i);
    expect(sql).toMatch(/queue_peer\.id\s*<\s*filtered\.id/i);
  });

  it("adds idempotent candidate, step-status, and expression queue indexes", () => {
    expect(migration0008).toMatch(/CREATE INDEX IF NOT EXISTS jobs_owner_type_updated_idx ON jobs\(owner_id, task_type, updated_at DESC, created_at DESC, id DESC\)/);
    expect(migration0008).toMatch(/CREATE INDEX IF NOT EXISTS steps_job_status_idx ON steps\(job_id, status\)/);
    expect(migration0008).toMatch(/CREATE INDEX IF NOT EXISTS jobs_queue_rank_idx ON jobs\(status, priority DESC, COALESCE\(last_claimed_at, created_at\) ASC, created_at ASC, id ASC\)/);
    expect(migration0008).not.toContain("jobs_status_priority_created_idx");
  });
});
