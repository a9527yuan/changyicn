import { describe, expect, it } from "vitest";
import { createApp } from "./router";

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
  steps: string[];
};

class Task5Db {
  sessionOwner: string | null = null;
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
        if (sql.includes("COUNT(steps.id) AS total_steps") && sql.includes("WHERE jobs.owner_id=?")) {
          return { results: this.jobs.filter((job) => job.owner_id === statement.args[0]).map((job) => ({
            ...job,
            total_steps: job.steps.length,
            succeeded_steps: job.steps.filter((status) => status === "succeeded").length,
            failed_steps: job.steps.filter((status) => status === "failed").length,
            pending_steps: job.steps.filter((status) => status === "pending").length,
            claimed_steps: job.steps.filter((status) => status === "claimed").length,
          })) };
        }
        if (sql.includes("ROW_NUMBER() OVER") && sql.includes("WHERE status='queued'")) {
          return { results: this.jobs.filter((job) => job.status === "queued")
            .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0)
              || String(a.last_claimed_at ?? a.created_at).localeCompare(String(b.last_claimed_at ?? b.created_at))
              || a.created_at.localeCompare(b.created_at))
            .map((job, index) => ({ id: job.id, queue_position: index + 1 })) };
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
    steps: [...steps(340, "succeeded"), ...steps(5, "failed"), ...steps(7, "pending"), ...steps(3, "claimed")],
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
      createdAt: "2026-07-24T08:00:00.000Z", updatedAt: "2026-07-25T10:00:00.000Z", expiresAt: null,
    });
    expect(body.tasks.find((task) => task.id === "image-new")?.displayName).toBe("奶油色客厅产品图");
    expect(body.tasks.find((task) => task.id === "edit-queued")).toMatchObject({ displayName: "参考图改色.png", queuePosition: 2 });
    expect(JSON.stringify(body)).not.toContain("foreign");
    expect(JSON.stringify(body)).not.toContain("不得泄露");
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
    for (const query of ["status=unknown&type=all&limit=10", "status=all&type=unknown&limit=10", "status=all&type=all&limit=0", "status=all&type=all&limit=201", "status=all&type=all&limit=1.5", "status=all&type=all&limit=nope"]) {
      expect((await context.app.request(`/api/tasks?${query}`, { headers: { Authorization: "Bearer owner" } }, context.env)).status).toBe(400);
    }
    const response = await context.app.request("/api/tasks?status=completed&type=image_generation&limit=1", { headers: { Authorization: "Bearer owner" } }, context.env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ tasks: [{ id: "image-new", taskType: "image_generation", status: "completed" }] });
  });
});
