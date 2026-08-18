import { Hono } from "hono";
import { BATCH_OUTPUT_COUNT, buildScenePlan, safeGroupName } from "../shared/naming";
import type { CreateBatchJobInput, ImageJobInput, ImageJobOutput, ImageRatio, TaskKind } from "../shared/contracts";
import { SESSION_COOKIE, clearSessionCookie, createSession, passwordMatches, readSession, revokeSession, sessionCookie } from "./auth-session";
import { issueCanvasSSOTicket } from "./canvas-sso";
import { parseBridgeRuntime } from "./bridge-runtime";
import { bridgeRetryDecision } from "./retry-policy";
import { deleteOwnedTask } from "./task-deletion";
import { normalizeReviewText } from "../shared/scene-review";
import { buildBuyerReview, finalBuyerReview, parseBuyerReviewTemplate, REVIEW_TEMPLATE_TYPES, type ReviewTemplateType } from "../shared/buyer-review";

export type Env = {
  DB: D1Database;
  ASSETS_KV: KVNamespace;
  AI?: { run(model: string, input: Record<string, unknown>): Promise<unknown> };
  OWNER_KEY: string;
  CANVAS_SSO_SECRET: string;
  BRIDGE_KEY: string;
};

type SceneReviewRow = {
  id: string;
  position: number;
  source_name: string;
  group_name: string;
  automatic_text: string | null;
  automatic_source: "local" | "ai" | null;
  prompt_snapshot: string | null;
  manual_text: string | null;
  final_source: "manual" | "automatic" | null;
  updated_at: string | null;
};

function promptSnapshot(job: Record<string, unknown>): string {
  const value = typeof job.custom_instructions === "string" && job.custom_instructions.trim()
    ? job.custom_instructions
    : typeof job.prompt === "string" ? job.prompt : "";
  return value.trim().slice(0, 8000);
}

function normalizeTemplateType(value: unknown): ReviewTemplateType {
  return typeof value === "string" && REVIEW_TEMPLATE_TYPES.includes(value as ReviewTemplateType)
    ? value as ReviewTemplateType
    : "general";
}

function sceneReviewJson(
  row: SceneReviewRow,
  fallback: { automaticText: string; prompt: string; updatedAt: string; templateType: ReviewTemplateType },
) {
  const automaticText = row.automatic_text ?? fallback.automaticText;
  const manualText = row.manual_text ?? "";
  const preferManual = row.final_source !== "automatic" && Boolean(manualText.trim());
  const source = preferManual ? "manual" : (row.automatic_source === "ai" ? "ai" : "template");
  return {
    sceneId: String(row.id),
    position: Number(row.position),
    sourceName: String(row.source_name),
    groupName: String(row.group_name),
    templateType: fallback.templateType,
    finalText: finalBuyerReview({ automaticText, manualText: preferManual ? manualText : "" }),
    source,
    updatedAt: row.updated_at ?? fallback.updatedAt,
    automaticText,
    automaticSource: row.automatic_source ?? "local",
    promptSnapshot: row.prompt_snapshot ?? fallback.prompt,
    manualText,
  };
}

type Variables = { owner: string; actorKind: "admin" | "staff" | "customer"; accessCodeId: string | null; accessExpiresAt: string | null; isAdmin: boolean };

const unauthorized = () => new Response(JSON.stringify({ error: "unauthorized" }), {
  status: 401,
  headers: { "content-type": "application/json" },
});

type ContextMessage = { role: "user" | "assistant"; content: string };

function safeContextMessages(raw: unknown): ContextMessage[] {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try { parsed = JSON.parse(raw); } catch { return []; }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.slice(0, 8).filter((item): item is ContextMessage => {
    if (!item || typeof item !== "object") return false;
    const value = item as { role?: unknown; content?: unknown };
    return (value.role === "user" || value.role === "assistant") && typeof value.content === "string" && !!value.content.trim() && value.content.length <= 4000;
  }).map((item) => ({ role: item.role, content: item.content.trim() }));
}

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((value) => value.toString(16).padStart(2, "0")).join("");
const sha256 = async (value: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
const sha256Bytes = async (value: ArrayBuffer) => hex(await crypto.subtle.digest("SHA-256", value));
const normalizeCode = (value: string) => value.trim().replace(/[\s-]/g, "").toUpperCase();
const WATERMARK_MAX_FILES = 200;
const WATERMARK_MAX_BYTES = 25 * 1024 * 1024;
const WATERMARK_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

export function createApp() {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();

  app.get("/api/health", (c) => c.json({ ok: true, service: "changyicn-sofa-pipeline" }));

  const requireOwner = (c: { req: { header(name: string): string | undefined }; env: Env }) => c.req.header("Authorization") === `Bearer ${c.env.OWNER_KEY}`;
  const hasExplicitLegacyCredentials = (c: any) => ["Authorization", "X-Staff-Code", "X-Access-Code"]
    .some((name) => c.req.raw.headers.has(name));
  const hasSessionCookie = (cookieHeader?: string) => !!cookieHeader?.split(";").some((part) => {
    const separator = part.indexOf("=");
    return separator >= 0 && part.slice(0, separator).trim() === SESSION_COOKIE;
  });
  const rejectCrossSiteCookieMutation = (c: any) => {
    if (["GET", "HEAD", "OPTIONS"].includes(c.req.method)) return null;
    const origin = c.req.header("Origin");
    if (origin && origin !== new URL(c.req.url).origin) {
      return new Response(JSON.stringify({ error: "cross-site-request" }), { status: 403, headers: { "content-type": "application/json" } });
    }
    const fetchSite = c.req.header("Sec-Fetch-Site");
    if (fetchSite && fetchSite.toLowerCase() !== "same-origin") {
      return new Response(JSON.stringify({ error: "cross-site-request" }), { status: 403, headers: { "content-type": "application/json" } });
    }
    return null;
  };
  const authenticate = async (c: any) => {
    if (!hasExplicitLegacyCredentials(c)) {
      try {
        const session = await readSession(c.env.DB, c.req.header("Cookie"), new Date(), c.env.OWNER_KEY);
        if (session) {
          const denied = rejectCrossSiteCookieMutation(c); if (denied) return denied;
          c.set("owner", session.ownerId); c.set("actorKind", "admin"); c.set("accessCodeId", null); c.set("accessExpiresAt", null); c.set("isAdmin", true);
          return null;
        }
      } catch {
        // Session storage failures must not disable the legacy header authentication paths.
      }
    }
    if (requireOwner(c)) {
      c.set("owner", "owner"); c.set("actorKind", "admin"); c.set("accessCodeId", null); c.set("accessExpiresAt", null); c.set("isAdmin", true);
      return null;
    }
    const rawStaffCode = c.req.header("X-Staff-Code"), rawDevice = c.req.header("X-Device-Id");
    if (rawStaffCode) {
      if (!rawDevice || rawStaffCode.length > 128 || rawDevice.length > 256) return unauthorized();
      const tokenHash = await sha256(normalizeCode(rawStaffCode)), deviceHash = await sha256(rawDevice.trim()), nowIso = new Date().toISOString();
      const staff = await c.env.DB.prepare("SELECT staff_credentials.principal_id,staff_credentials.status AS credential_status,staff_credentials.trusted_device_hash,principals.status AS principal_status FROM staff_credentials JOIN principals ON principals.id=staff_credentials.principal_id WHERE staff_credentials.token_hash=?").bind(tokenHash).first() as Record<string, unknown> | null;
      if (!staff || staff.principal_status !== "active" || staff.credential_status !== "active") return unauthorized();
      if (!staff.trusted_device_hash) {
        const bound = await c.env.DB.prepare("UPDATE staff_credentials SET trusted_device_hash=?,last_seen_at=?,updated_at=? WHERE principal_id=? AND status='active' AND trusted_device_hash IS NULL").bind(deviceHash, nowIso, nowIso, staff.principal_id).run();
        if ((bound.meta?.changes ?? 0) !== 1) return unauthorized();
        staff.trusted_device_hash = deviceHash;
      }
      if (staff.trusted_device_hash !== deviceHash) return new Response(JSON.stringify({ error: "staff-device-conflict" }), { status: 409, headers: { "content-type": "application/json" } });
      await c.env.DB.prepare("UPDATE staff_credentials SET last_seen_at=?,updated_at=? WHERE principal_id=?").bind(nowIso, nowIso, staff.principal_id).run();
      c.set("owner", String(staff.principal_id)); c.set("actorKind", "staff"); c.set("accessCodeId", null); c.set("accessExpiresAt", null); c.set("isAdmin", false);
      return null;
    }
    const rawCode = c.req.header("X-Access-Code");
    if (!rawCode || !rawDevice || rawCode.length > 128 || rawDevice.length > 256) return unauthorized();
    const codeHash = await sha256(normalizeCode(rawCode)), deviceHash = await sha256(rawDevice.trim());
    const row = await c.env.DB.prepare("SELECT access_codes.*,principals.status AS principal_status FROM access_codes JOIN principals ON principals.id=access_codes.principal_id WHERE access_codes.code_hash=?").bind(codeHash).first() as Record<string, unknown> | null;
    if (!row || row.principal_status !== "active" || row.status === "disabled") return unauthorized();
    const now = new Date(), nowIso = now.toISOString();
    if (row.status === "ready") {
      const expiresAt = new Date(now.getTime() + 86_400_000).toISOString();
      const activated = await c.env.DB.prepare("UPDATE access_codes SET status='active',activated_at=?,expires_at=?,active_device_hash=?,updated_at=? WHERE id=? AND status='ready'").bind(nowIso, expiresAt, deviceHash, nowIso, row.id).run();
      if ((activated.meta?.changes ?? 0) !== 1) return unauthorized();
      row.status = "active"; row.expires_at = expiresAt; row.active_device_hash = deviceHash;
    }
    if (row.status !== "active" || !row.expires_at || Date.parse(String(row.expires_at)) <= now.getTime()) {
      await c.env.DB.prepare("UPDATE access_codes SET status='expired',updated_at=? WHERE id=? AND status='active'").bind(nowIso, row.id).run();
      await c.env.DB.prepare("UPDATE jobs SET status='stopped',stopped_at=?,updated_at=? WHERE access_code_id=? AND status IN ('draft','queued','running','paused')").bind(nowIso, nowIso, row.id).run();
      await c.env.DB.prepare("UPDATE steps SET status='skipped',error='access-code-expired',finished_at=?,lease_until=NULL,claim_token=NULL WHERE job_id IN (SELECT id FROM jobs WHERE access_code_id=?) AND status IN ('pending','claimed')").bind(nowIso, row.id).run();
      return new Response(JSON.stringify({ error: "access-code-expired" }), { status: 401, headers: { "content-type": "application/json" } });
    }
    if (!row.active_device_hash) {
      const bound = await c.env.DB.prepare("UPDATE access_codes SET active_device_hash=?,updated_at=? WHERE id=? AND status='active' AND active_device_hash IS NULL").bind(deviceHash, nowIso, row.id).run();
      if ((bound.meta?.changes ?? 0) !== 1) return unauthorized();
      row.active_device_hash = deviceHash;
    }
    if (row.active_device_hash !== deviceHash) return new Response(JSON.stringify({ error: "access-code-device-conflict" }), { status: 409, headers: { "content-type": "application/json" } });
    c.set("owner", String(row.principal_id)); c.set("actorKind", "customer"); c.set("accessCodeId", String(row.id)); c.set("accessExpiresAt", String(row.expires_at)); c.set("isAdmin", false);
    return null;
  };
  const reconcileJob = async (env: Env, jobId: string, requeued = false) => {
    const active = await env.DB.prepare("SELECT COUNT(*) AS count FROM steps WHERE job_id=? AND status IN ('pending','claimed')").bind(jobId).first<{ count: number }>();
    const now = new Date().toISOString();
    if (!active || Number(active.count) === 0) await env.DB.prepare("UPDATE jobs SET status='completed',updated_at=? WHERE id=? AND status NOT IN ('paused','stopped')").bind(now,jobId).run();
    else if (requeued) await env.DB.prepare("UPDATE jobs SET status='queued',updated_at=? WHERE id=? AND status NOT IN ('paused','stopped')").bind(now,jobId).run();
  };
  const skipBlockedSceneSteps = async (env: Env, sceneId: string, now: string) => {
    await env.DB.prepare("UPDATE steps SET status='skipped',error='prerequisite-replace-failed',finished_at=? WHERE scene_id=? AND status='pending'").bind(now,sceneId).run();
  };

  app.get("/api/admin/staff", async (c) => {
    if (!requireOwner(c)) return unauthorized();
    const rows = await c.env.DB.prepare("SELECT principals.id,principals.display_name,principals.status,staff_credentials.trusted_device_hash,staff_credentials.last_seen_at,staff_credentials.created_at FROM principals JOIN staff_credentials ON staff_credentials.principal_id=principals.id WHERE principals.kind='staff' ORDER BY staff_credentials.created_at DESC").all<Record<string, unknown>>();
    return c.json({ staff: rows.results });
  });

  app.post("/api/admin/staff", async (c) => {
    if (!requireOwner(c)) return unauthorized();
    let body: unknown; try { body = await c.req.json(); } catch { return c.json({ error: "invalid-json" }, 400); }
    const displayName = (body as { displayName?: unknown })?.displayName;
    if (typeof displayName !== "string" || !displayName.trim() || displayName.length > 100) return c.json({ error: "display-name-required" }, 400);
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", random = crypto.getRandomValues(new Uint8Array(8));
    const code = [...random].map((byte) => alphabet[byte % alphabet.length]).join("");
    const id = crypto.randomUUID(), now = new Date().toISOString();
    await c.env.DB.batch([
      c.env.DB.prepare("INSERT INTO principals(id,kind,display_name,status,created_at,updated_at) VALUES(?,'staff',?,'active',?,?)").bind(id, displayName.trim(), now, now),
      c.env.DB.prepare("INSERT INTO staff_credentials(principal_id,token_hash,status,created_at,updated_at) VALUES(?,?,'active',?,?)").bind(id, await sha256(code), now, now),
    ]);
    return c.json({ id, displayName: displayName.trim(), code, status: "active" }, 201);
  });

  app.post("/api/admin/staff/:id/:action", async (c) => {
    if (!requireOwner(c)) return unauthorized();
    const { id, action } = c.req.param(), now = new Date().toISOString();
    if (action === "reset-code") {
      const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", random = crypto.getRandomValues(new Uint8Array(8));
      const code = [...random].map((byte) => alphabet[byte % alphabet.length]).join("");
      const update = await c.env.DB.prepare("UPDATE staff_credentials SET token_hash=?,trusted_device_hash=NULL,status='active',updated_at=? WHERE principal_id=?").bind(await sha256(code), now, id).run();
      return (update.meta?.changes ?? 0) === 1 ? c.json({ id, code }) : c.json({ error: "not-found" }, 404);
    }
    if (action === "unbind-device") {
      const update = await c.env.DB.prepare("UPDATE staff_credentials SET trusted_device_hash=NULL,updated_at=? WHERE principal_id=?").bind(now, id).run();
      return (update.meta?.changes ?? 0) === 1 ? c.json({ id, unbound: true }) : c.json({ error: "not-found" }, 404);
    }
    if (action === "disable") {
      const update = await c.env.DB.prepare("UPDATE principals SET status='disabled',updated_at=? WHERE id=? AND kind='staff'").bind(now, id).run();
      if ((update.meta?.changes ?? 0) !== 1) return c.json({ error: "not-found" }, 404);
      await c.env.DB.prepare("UPDATE staff_credentials SET status='disabled',updated_at=? WHERE principal_id=?").bind(now, id).run();
      await c.env.DB.prepare("UPDATE jobs SET status='stopped',stopped_at=?,updated_at=? WHERE owner_id=? AND status IN ('draft','queued','running','paused')").bind(now, now, id).run();
      await c.env.DB.prepare("UPDATE steps SET status='skipped',error='staff-disabled',finished_at=?,lease_until=NULL,claim_token=NULL WHERE job_id IN (SELECT id FROM jobs WHERE owner_id=?) AND status IN ('pending','claimed')").bind(now, id).run();
      return c.json({ id, status: "disabled" });
    }
    return c.json({ error: "unknown-action" }, 404);
  });
  app.get("/api/admin/access-codes", async (c) => {
    if (!requireOwner(c)) return unauthorized();
    const rows = await c.env.DB.prepare("SELECT access_codes.id,principals.display_name,access_codes.status,access_codes.activated_at,access_codes.expires_at,access_codes.cycle_number,access_codes.created_at FROM access_codes JOIN principals ON principals.id=access_codes.principal_id ORDER BY access_codes.created_at DESC").all<Record<string, unknown>>();
    return c.json({ accessCodes: rows.results });
  });

  app.get("/api/admin/tasks", async (c) => {
    if (!requireOwner(c)) return unauthorized();
    const status = c.req.query("status") ?? "all", taskType = c.req.query("type") ?? "all";
    const allowedStatuses = ["all", "draft", "queued", "running", "paused", "stopped", "completed"];
    const allowedTypes = ["all", "sofa_pipeline", "image_generation", "image_reference_edit", "watermark_removal"];
    if (!allowedStatuses.includes(status) || !allowedTypes.includes(taskType)) return c.json({ error: "bad-filter" }, 400);
    const limit = Math.min(200, Math.max(1, Number(c.req.query("limit") ?? 100) || 100));
    const clauses: string[] = [], args: unknown[] = [];
    if (status !== "all") { clauses.push("jobs.status=?"); args.push(status); }
    if (taskType !== "all") { clauses.push(taskType === "watermark_removal" ? "jobs.workflow_type=?" : "jobs.task_type=?"); args.push(taskType); }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = await c.env.DB.prepare(`SELECT jobs.id,jobs.owner_id,jobs.access_code_id,jobs.task_type,jobs.workflow_type,jobs.status,jobs.priority,jobs.created_at,jobs.updated_at,jobs.expires_at,principals.display_name,COUNT(steps.id) AS total_steps,SUM(CASE WHEN steps.status='succeeded' THEN 1 ELSE 0 END) AS succeeded_steps,SUM(CASE WHEN steps.status='failed' THEN 1 ELSE 0 END) AS failed_steps FROM jobs LEFT JOIN principals ON principals.id=jobs.owner_id LEFT JOIN steps ON steps.job_id=jobs.id ${where} GROUP BY jobs.id ORDER BY CASE WHEN jobs.status='running' THEN 0 WHEN jobs.status='queued' THEN 1 ELSE 2 END,jobs.priority DESC,jobs.created_at DESC LIMIT ?`).bind(...args, limit).all<Record<string, unknown>>();
    const queue = await c.env.DB.prepare("SELECT id,ROW_NUMBER() OVER (ORDER BY priority DESC,COALESCE(last_claimed_at,created_at),created_at) AS queue_position FROM jobs WHERE status='queued'").all<{ id: string; queue_position: number }>();
    const positions = new Map(queue.results.map((item) => [item.id, Number(item.queue_position)]));
    const bridge = await c.env.DB.prepare("SELECT heartbeat_at FROM bridge_status WHERE singleton=1").first<{ heartbeat_at: string }>();
    return c.json({ bridgeOnline: !!bridge && Date.now() - Date.parse(bridge.heartbeat_at) < 20_000, tasks: rows.results.map((row) => ({ ...row, queuePosition: positions.get(String(row.id)) ?? null })) });
  });

  app.post("/api/admin/tasks/:id/expedite", async (c) => {
    if (!requireOwner(c)) return unauthorized();
    const now = new Date().toISOString();
    const update = await c.env.DB.prepare("UPDATE jobs SET priority=priority+100,updated_at=? WHERE id=? AND status IN ('queued','paused')").bind(now, c.req.param("id")).run();
    return (update.meta?.changes ?? 0) === 1 ? c.json({ id: c.req.param("id"), expedited: true }) : c.json({ error: "not-expeditable" }, 409);
  });

  app.post("/api/admin/tasks/:jobId/steps/:stepId/review", async (c) => {
    if (!requireOwner(c)) return unauthorized();
    let body: unknown; try { body=await c.req.json(); } catch { return c.json({error:"invalid-json"},400); }
    const decision=(body as {decision?:unknown})?.decision;
    if (decision!=="approved"&&decision!=="rejected") return c.json({error:"bad-decision"},400);
    const now=new Date().toISOString();
    const update=await c.env.DB.prepare("UPDATE steps SET review_status=?,reviewed_at=?,reviewed_by='owner' WHERE id=? AND job_id=? AND status='succeeded'").bind(decision,now,c.req.param("stepId"),c.req.param("jobId")).run();
    return (update.meta?.changes??0)===1?c.json({status:decision}):c.json({error:"not-reviewable"},409);
  });

  app.post("/api/admin/access-codes", async (c) => {
    if (!requireOwner(c)) return unauthorized();
    let body: unknown; try { body = await c.req.json(); } catch { return c.json({ error: "invalid-json" }, 400); }
    const value = body as { displayName?: unknown };
    if (!value || typeof value.displayName !== "string" || !value.displayName.trim() || value.displayName.length > 100) return c.json({ error: "display-name-required" }, 400);
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const random = crypto.getRandomValues(new Uint8Array(8));
    const code = [...random].map((byte) => alphabet[byte % alphabet.length]).join("");
    const principalId = crypto.randomUUID(), accessCodeId = crypto.randomUUID(), now = new Date().toISOString();
    await c.env.DB.batch([
      c.env.DB.prepare("INSERT INTO principals(id,kind,display_name,status,created_at,updated_at) VALUES(?, 'customer', ?, 'active', ?, ?)").bind(principalId, value.displayName.trim(), now, now),
      c.env.DB.prepare("INSERT INTO access_codes(id,principal_id,code_hash,quota_total,quota_used,status,cycle_number,created_at,updated_at) VALUES(?,?,?,0,0,'ready',1,?,?)").bind(accessCodeId, principalId, await sha256(code), now, now),
    ]);
    return c.json({ id: accessCodeId, code, displayName: value.displayName.trim(), status: "ready", expiresAt: null }, 201);
  });

  app.post("/api/admin/access-codes/:id/:action", async (c) => {
    if (!requireOwner(c)) return unauthorized();
    const { id, action } = c.req.param(), now = new Date(), nowIso = now.toISOString();
    if (action === "reset-code") {
      const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", random = crypto.getRandomValues(new Uint8Array(8));
      const code = [...random].map((byte) => alphabet[byte % alphabet.length]).join("");
      const update = await c.env.DB.prepare("UPDATE access_codes SET code_hash=?,status='ready',activated_at=NULL,expires_at=NULL,active_device_hash=NULL,quota_total=0,quota_used=0,updated_at=? WHERE id=?").bind(await sha256(code), nowIso, id).run();
      return (update.meta?.changes ?? 0) === 1 ? c.json({ id, code, status: "ready" }) : c.json({ error: "not-found" }, 404);
    }
    if (action === "unbind-device") {
      const update = await c.env.DB.prepare("UPDATE access_codes SET active_device_hash=NULL,updated_at=? WHERE id=?").bind(nowIso, id).run();
      return (update.meta?.changes ?? 0) === 1 ? c.json({ id, unbound: true }) : c.json({ error: "not-found" }, 404);
    }    if (action === "disable") {
      const update = await c.env.DB.prepare("UPDATE access_codes SET status='disabled',active_device_hash=NULL,updated_at=? WHERE id=? AND status!='disabled'").bind(nowIso, id).run();
      if ((update.meta?.changes ?? 0) !== 1) return c.json({ error: "not-found-or-disabled" }, 404);
      await c.env.DB.prepare("UPDATE jobs SET status='stopped',stopped_at=?,updated_at=? WHERE access_code_id=? AND status IN ('draft','queued','running','paused')").bind(nowIso, nowIso, id).run();
      await c.env.DB.prepare("UPDATE steps SET status='skipped',error='access-code-disabled',finished_at=?,lease_until=NULL,claim_token=NULL WHERE job_id IN (SELECT id FROM jobs WHERE access_code_id=?) AND status IN ('pending','claimed')").bind(nowIso, id).run();
      return c.json({ id, status: "disabled" });
    }
    if (action === "reactivate") {
      const expiresAt = new Date(now.getTime() + 86_400_000).toISOString();
      const update = await c.env.DB.prepare("UPDATE access_codes SET status='active',quota_total=0,quota_used=0,activated_at=?,expires_at=?,active_device_hash=NULL,cycle_number=cycle_number+1,updated_at=? WHERE id=?").bind(nowIso, expiresAt, nowIso, id).run();
      if ((update.meta?.changes ?? 0) !== 1) return c.json({ error: "not-found" }, 404);
      return c.json({ id, status: "active", expiresAt });
    }
    return c.json({ error: "unknown-action" }, 404);
  });

  app.post("/api/auth/login", async (c) => {
    let body: unknown = null;
    try { body = await c.req.json(); } catch { /* Invalid input is handled as an authentication failure. */ }
    const candidate = body && typeof body === "object" && !Array.isArray(body) && typeof (body as { password?: unknown }).password === "string"
      ? (body as { password: string }).password
      : "";
    const expected = typeof c.env.OWNER_KEY === "string" ? c.env.OWNER_KEY : "";
    if (!expected || !(await passwordMatches(candidate, expected))) return unauthorized();
    const session = await createSession(c.env.DB, "owner", new Date(), expected);
    c.header("Set-Cookie", sessionCookie(session.token));
    return c.json({ kind: "admin", permissions: ["batch", "free", "results"] });
  });

  app.get("/api/auth/me", async (c) => {
    const denied = await authenticate(c); if (denied) return denied;
    return c.json({ kind: c.get("actorKind"), permissions: ["batch", "free", "results"] });
  });

  app.post("/api/auth/logout", async (c) => {
    const cookieHeader = c.req.header("Cookie");
    if (hasSessionCookie(cookieHeader) && !hasExplicitLegacyCredentials(c)) {
      const denied = rejectCrossSiteCookieMutation(c); if (denied) return denied;
    }
    let revokeFailed = false;
    try {
      await revokeSession(c.env.DB, cookieHeader, new Date(), c.env.OWNER_KEY);
    } catch {
      revokeFailed = true;
    } finally {
      c.header("Set-Cookie", clearSessionCookie());
    }
    return revokeFailed ? c.json({ error: "session-storage-unavailable" }, 503) : c.json({ ok: true });
  });

  app.post("/api/canvas/sso-ticket", async (c) => {
    const cookieHeader = c.req.header("Cookie");
    if (!hasSessionCookie(cookieHeader)) return c.json({ error: "admin-required" }, 403);
    const denied = rejectCrossSiteCookieMutation(c); if (denied) return denied;
    if (hasExplicitLegacyCredentials(c)) return c.json({ error: "admin-required" }, 403);
    try {
      const session = await readSession(c.env.DB, cookieHeader, new Date(), c.env.OWNER_KEY);
      if (!session) return c.json({ error: "admin-required" }, 403);
      return c.json(await issueCanvasSSOTicket(c.env.CANVAS_SSO_SECRET, new Date()));
    } catch {
      return c.json({ error: "canvas-sso-unavailable" }, 503);
    }
  });

  app.get("/api/session", async (c) => {
    const denied = await authenticate(c); if (denied) return denied;
    if (c.get("actorKind") === "admin") return c.json({ kind: "admin", ownerId: c.get("owner"), permissions: ["batch", "free", "results", "admin"] });
    if (c.get("actorKind") === "staff") return c.json({ kind: "staff", ownerId: c.get("owner"), permissions: ["batch", "free", "results"] });
    const row = await c.env.DB.prepare("SELECT expires_at FROM access_codes WHERE id=?").bind(c.get("accessCodeId")).first<Record<string, unknown>>();
    return c.json({ kind: "customer", ownerId: c.get("owner"), accessCodeId: c.get("accessCodeId"), expiresAt: row?.expires_at, permissions: ["batch", "free", "results"] });
  });

  app.post("/api/bridge/heartbeat", async (c) => {
    if (c.req.header("X-Bridge-Key") !== c.env.BRIDGE_KEY) return unauthorized();
    const declared = Number(c.req.header("content-length") ?? 0);
    if (declared > 65536) return c.json({ error: "payload-too-large" }, 413);
    let body: unknown;
    try { body = await c.req.json(); } catch { return c.json({ error: "invalid-json" }, 400); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error: "invalid-payload" }, 400);
    const value = body as { models?: unknown; timestamp?: unknown; claimToken?: unknown };
    if (!Array.isArray(value.models) || value.models.length > 500 || value.models.some((id) => typeof id !== "string" || !id || id.length > 128)) return c.json({ error: "invalid-models" }, 400);
    if (!Number.isFinite(value.timestamp) || !Number.isInteger(value.timestamp) || Math.abs(Number(value.timestamp) * 1000 - Date.now()) > 86_400_000) return c.json({ error: "invalid-timestamp" }, 400);
    const runtime = parseBridgeRuntime(value as Record<string, unknown>);
    if (!runtime) return c.json({ error: "invalid-runtime" }, 400);
    if (value.claimToken !== null && value.claimToken !== undefined && (typeof value.claimToken !== "string" || value.claimToken.length > 128)) return c.json({ error: "invalid-claim-token" }, 400);
    const modelsJson = JSON.stringify(value.models);
    if (modelsJson.length > 65536) return c.json({ error: "payload-too-large" }, 413);
    const now = new Date().toISOString();
    await c.env.DB.prepare("INSERT INTO bridge_status(singleton,heartbeat_at,reported_at,models_json,mode,max_workers,active_workers,degraded_until,degrade_reason,auth_blocked) VALUES(1,?,?,?,?,?,?,?,?,?) ON CONFLICT(singleton) DO UPDATE SET heartbeat_at=excluded.heartbeat_at,reported_at=excluded.reported_at,models_json=excluded.models_json,mode=excluded.mode,max_workers=excluded.max_workers,active_workers=excluded.active_workers,degraded_until=excluded.degraded_until,degrade_reason=excluded.degrade_reason,auth_blocked=excluded.auth_blocked").bind(now, new Date(Number(value.timestamp) * 1000).toISOString(), modelsJson, runtime.mode, runtime.maxWorkers, runtime.activeWorkers, runtime.degradedUntil, runtime.degradeReason, runtime.authBlocked ? 1 : 0).run();
    if (value.claimToken) await c.env.DB.prepare("UPDATE steps SET lease_until=? WHERE claim_token=? AND status='claimed'").bind(new Date(Date.now() + 60_000).toISOString(), value.claimToken).run();
    return c.json({ ok: true });
  });


  app.post("/api/bridge/renew", async (c) => {
    if (c.req.header("X-Bridge-Key") !== c.env.BRIDGE_KEY) return unauthorized();
    let body: unknown; try { body = await c.req.json(); } catch { return c.json({ error: "invalid-json" }, 400); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error: "invalid-payload" }, 400);
    const { stepId, claimToken } = body as { stepId?: unknown; claimToken?: unknown };
    if (typeof stepId !== "string" || !stepId || stepId.length > 128 || typeof claimToken !== "string" || !claimToken || claimToken.length > 128) return c.json({ error: "invalid-payload" }, 400);
    const update = await c.env.DB.prepare("UPDATE steps SET lease_until=? WHERE id=? AND claim_token=? AND status='claimed'").bind(new Date(Date.now()+60_000).toISOString(),stepId,claimToken).run();
    if ((update.meta?.changes ?? 0) !== 1) return c.json({ error: "stale-or-conflicting-claim" }, 409);
    return c.json({ ok: true });
  });  app.get("/api/bridge/status", async (c) => {
    const bridgeAuthorized = c.req.header("X-Bridge-Key") === c.env.BRIDGE_KEY;
    if (!bridgeAuthorized) { const denied = await authenticate(c); if (denied) return denied; }
    const row = await c.env.DB.prepare("SELECT heartbeat_at,models_json,mode,max_workers,active_workers,degraded_until,degrade_reason,auth_blocked FROM bridge_status WHERE singleton=1").first<{ heartbeat_at: string; models_json: string; mode: string; max_workers: 1 | 2 | 3; active_workers: number; degraded_until: string | null; degrade_reason: string | null; auth_blocked: number }>();
    const models = row ? JSON.parse(row.models_json) as string[] : [];
    const imageModels = models.filter((id) => id.toLowerCase().includes("image"));
    const online = !!row && Date.now() - Date.parse(row.heartbeat_at) < 20_000;
    const runtime = row ? {
      mode: row.mode,
      maxWorkers: row.max_workers,
      activeWorkers: row.active_workers,
      degradedUntil: row.degraded_until,
      degradeReason: row.degrade_reason,
      authBlocked: !!row.auth_blocked,
    } : parseBridgeRuntime({})!;
    return c.json({ online, lastHeartbeat: row?.heartbeat_at ?? null, models: imageModels, ...runtime });
  });

  app.get("/api/image-models", async (c) => {
    const denied = await authenticate(c); if (denied) return denied;
    const row = await c.env.DB.prepare("SELECT models_json FROM bridge_status WHERE singleton=1").first<{ models_json: string }>();
    const models = row ? (JSON.parse(row.models_json) as string[]).filter((id) => id.toLowerCase().includes("image")) : [];
    return c.json({ models });
  });

  app.use("/api/bridge/*", async (c, next) => {
    if (c.req.header("X-Bridge-Key") !== c.env.BRIDGE_KEY) return unauthorized();
    await next();
  });

  app.use("/api/jobs", async (c, next) => {
    const denied = await authenticate(c); if (denied) return denied;
    await next();
  });
  app.use("/api/jobs/*", async (c, next) => {
    const denied = await authenticate(c); if (denied) return denied;
    await next();
  });

  app.use("/api/review-templates/*", async (c, next) => {
    const denied = await authenticate(c); if (denied) return denied;
    await next();
  });

  app.get("/api/review-templates/general", async (c) => {
    const row = await c.env.DB.prepare(
      "SELECT body,updated_at FROM buyer_review_templates WHERE owner_id=?",
    ).bind(c.get("owner")).first<{ body: string; updated_at: string }>();
    let candidateCount = 0;
    if (row?.body) {
      try { candidateCount = parseBuyerReviewTemplate(row.body).length; } catch { candidateCount = 0; }
    }
    return c.json({
      templateType: "general",
      text: row?.body ?? "",
      candidateCount,
      updatedAt: row?.updated_at ?? null,
    });
  });

  app.put("/api/review-templates/general", async (c) => {
    let raw: unknown;
    try { raw = await c.req.json(); } catch { return c.json({ error: "invalid-json" }, 400); }
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || typeof (raw as { text?: unknown }).text !== "string") {
      return c.json({ error: "bad-review-template" }, 400);
    }
    const text = (raw as { text: string }).text;
    if (new TextEncoder().encode(text).byteLength > 262144) {
      return c.json({ error: "review-template-too-large" }, 413);
    }
    let candidateCount: number;
    try { candidateCount = parseBuyerReviewTemplate(text).length; }
    catch { return c.json({ error: "invalid-review-template" }, 400); }
    const updatedAt = new Date().toISOString();
    await c.env.DB.prepare(
      "INSERT INTO buyer_review_templates(owner_id,body,updated_at) VALUES(?,?,?) ON CONFLICT(owner_id) DO UPDATE SET body=excluded.body,updated_at=excluded.updated_at",
    ).bind(c.get("owner"), text, updatedAt).run();
    return c.json({ templateType: "general", candidateCount, updatedAt });
  });

  app.use("/api/results", async (c, next) => {
    const denied = await authenticate(c); if (denied) return denied;
    await next();
  });

  app.use("/api/tasks", async (c, next) => {
    const denied = await authenticate(c); if (denied) return denied;
    await next();
  });
  app.use("/api/tasks/*", async (c, next) => {
    const denied = await authenticate(c); if (denied) return denied;
    await next();
  });

  app.delete("/api/tasks/:id", async (c) => {
    const result = await deleteOwnedTask(c.env, c.req.param("id"), c.get("owner"));
    if (result.kind === "not-found") return c.json({ error: "not-found" }, 404);
    if (result.kind === "asset-cleanup-failed") return c.json({ error: "asset-cleanup-failed" }, 503);
    return c.json(result);
  });

  app.get("/api/tasks", async (c) => {
    const status = c.req.query("status") ?? "all";
    const taskType = c.req.query("type") ?? "all";
    const rawLimit = c.req.query("limit") ?? "200";
    const allowedStatuses = ["all", "draft", "queued", "running", "paused", "stopped", "completed", "failed"];
    const allowedTypes = ["all", "sofa_pipeline", "image_generation", "image_reference_edit", "watermark_removal"];
    if (!allowedStatuses.includes(status) || !allowedTypes.includes(taskType)) return c.json({ error: "bad-filter" }, 400);
    if (!/^\d+$/.test(rawLimit)) return c.json({ error: "bad-limit" }, 400);
    const limit = Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) return c.json({ error: "bad-limit" }, 400);

    const candidateStatusPredicates: Record<string, string> = {
      all: "",
      draft: " AND j.status='draft'",
      queued: " AND j.status='queued'",
      running: " AND j.status='running'",
      paused: " AND j.status='paused'",
      stopped: " AND j.status='stopped'",
      failed: " AND (j.status='failed' OR (j.status='completed' AND EXISTS (SELECT 1 FROM steps AS failed_candidate_steps WHERE failed_candidate_steps.job_id=j.id AND failed_candidate_steps.status='failed')))",
      completed: " AND j.status='completed' AND NOT EXISTS (SELECT 1 FROM steps AS failed_candidate_steps WHERE failed_candidate_steps.job_id=j.id AND failed_candidate_steps.status='failed')",
    };
    const candidateStatusPredicate = candidateStatusPredicates[status];
    const rows = await c.env.DB.prepare(`WITH candidate_jobs AS (
      SELECT j.id,j.task_type,j.workflow_type,j.status,j.created_at,j.updated_at,j.expires_at,j.priority,j.last_claimed_at,
        COALESCE(NULLIF(TRIM(j.display_name),''),NULLIF(TRIM(j.prompt),''),(SELECT scenes.source_name FROM scenes WHERE scenes.job_id=j.id ORDER BY scenes.position LIMIT 1),j.id) AS display_name
      FROM jobs AS j
      WHERE j.owner_id=? AND (?='all' OR COALESCE(j.workflow_type,j.task_type)=?)${candidateStatusPredicate}
      ORDER BY j.updated_at DESC,j.created_at DESC,j.id DESC
      LIMIT ?
    ), step_counts AS (
      SELECT steps.job_id,COUNT(steps.id) AS total_steps,
        SUM(CASE WHEN steps.status='succeeded' THEN 1 ELSE 0 END) AS succeeded_steps,
        SUM(CASE WHEN steps.status='failed' THEN 1 ELSE 0 END) AS failed_steps,
        SUM(CASE WHEN steps.status='pending' THEN 1 ELSE 0 END) AS pending_steps,
        SUM(CASE WHEN steps.status='claimed' THEN 1 ELSE 0 END) AS claimed_steps,
        AVG(CASE
          WHEN steps.status='succeeded' AND steps.started_at IS NOT NULL AND steps.finished_at IS NOT NULL
            AND julianday(steps.finished_at)>=julianday(steps.started_at)
          THEN (julianday(steps.finished_at)-julianday(steps.started_at))*86400
        END) AS average_seconds
      FROM steps JOIN candidate_jobs ON candidate_jobs.id=steps.job_id
      GROUP BY steps.job_id
    ), summaries AS (
      SELECT candidate_jobs.*,
        CASE WHEN candidate_jobs.status='completed' AND COALESCE(step_counts.failed_steps,0)>0 THEN 'failed' ELSE candidate_jobs.status END AS summary_status,
        COALESCE(step_counts.total_steps,0) AS total_steps,
        COALESCE(step_counts.succeeded_steps,0) AS succeeded_steps,
        COALESCE(step_counts.failed_steps,0) AS failed_steps,
        COALESCE(step_counts.pending_steps,0) AS pending_steps,
        COALESCE(step_counts.claimed_steps,0) AS claimed_steps,
        step_counts.average_seconds
      FROM candidate_jobs LEFT JOIN step_counts ON step_counts.job_id=candidate_jobs.id
    ), filtered AS (
      SELECT * FROM summaries WHERE (?='all' OR summary_status=?)
    )
    SELECT filtered.id,filtered.display_name,filtered.task_type,filtered.workflow_type,filtered.status,filtered.summary_status,
      filtered.total_steps,filtered.succeeded_steps,filtered.failed_steps,filtered.pending_steps,filtered.claimed_steps,
      filtered.created_at,filtered.updated_at,filtered.expires_at,
      (SELECT json_group_array(claimed.output_name)
       FROM (
         SELECT current_claim.output_name
         FROM steps AS current_claim
         WHERE current_claim.job_id=filtered.id AND current_claim.status='claimed' AND current_claim.output_name IS NOT NULL
         ORDER BY current_claim.output_name ASC,current_claim.id ASC
         LIMIT 2
       ) AS claimed) AS claimed_output_names,
      CASE WHEN filtered.status='queued' THEN (
        SELECT COUNT(*) + 1 FROM jobs AS queue_peer
        WHERE queue_peer.status='queued' AND (
          queue_peer.priority > filtered.priority OR
          (queue_peer.priority=filtered.priority AND (
            COALESCE(queue_peer.last_claimed_at,queue_peer.created_at) < COALESCE(filtered.last_claimed_at,filtered.created_at) OR
            (COALESCE(queue_peer.last_claimed_at,queue_peer.created_at)=COALESCE(filtered.last_claimed_at,filtered.created_at) AND (
              queue_peer.created_at < filtered.created_at OR
              (queue_peer.created_at=filtered.created_at AND queue_peer.id < filtered.id)
            ))
          ))
        )
      ) ELSE NULL END AS queue_position
    FROM filtered
    ORDER BY filtered.updated_at DESC,filtered.created_at DESC,filtered.id DESC`).bind(c.get("owner"), taskType, taskType, limit, status, status).all<Record<string, unknown>>();
    const tasks = rows.results.map((row) => {
      const rawAverageSeconds = row.average_seconds;
      const averageSeconds = typeof rawAverageSeconds === "number" && Number.isFinite(rawAverageSeconds) && rawAverageSeconds >= 0
        ? Number(rawAverageSeconds.toFixed(1))
        : null;
      let claimedOutputNames: string[] = [];
      if (typeof row.claimed_output_names === "string") {
        try {
          const parsed = JSON.parse(row.claimed_output_names) as unknown;
          if (Array.isArray(parsed)) claimedOutputNames = parsed.filter((name): name is string => typeof name === "string").slice(0, 2);
        } catch {
          claimedOutputNames = [];
        }
      }
      return {
        id: String(row.id),
        displayName: String(row.display_name),
        taskType: row.workflow_type ?? row.task_type,
        status: row.summary_status,
        total: Number(row.total_steps ?? 0),
        succeeded: Number(row.succeeded_steps ?? 0),
        failed: Number(row.failed_steps ?? 0),
        pending: Number(row.pending_steps ?? 0),
        claimed: Number(row.claimed_steps ?? 0),
        averageSeconds,
        claimedOutputNames,
        queuePosition: row.queue_position == null ? null : Number(row.queue_position),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        expiresAt: row.expires_at ?? null,
      };
    });
    return c.json({ tasks });
  });

  app.use("/api/watermark-jobs", async (c, next) => {
    const denied = await authenticate(c); if (denied) return denied;
    await next();
  });
  app.use("/api/watermark-jobs/*", async (c, next) => {
    const denied = await authenticate(c); if (denied) return denied;
    await next();
  });

  app.post("/api/watermark-jobs", async (c) => {
    let raw: unknown;
    try { raw = await c.req.json(); } catch { return c.json({ error: "invalid-json" }, 400); }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return c.json({ error: "invalid-json-object" }, 400);
    const input = raw as { displayName?: unknown; sources?: unknown };
    if (!Array.isArray(input.sources) || input.sources.length < 1) return c.json({ error: "sources-required" }, 400);
    if (input.sources.length > WATERMARK_MAX_FILES) return c.json({ error: "too-many-sources", limit: WATERMARK_MAX_FILES }, 400);
    const sources = input.sources as Array<{ name?: unknown; type?: unknown; width?: unknown; height?: unknown }>;
    if (sources.some((source) => !source || typeof source.name !== "string" || !source.name.trim() || source.name.length > 255 || typeof source.type !== "string" || !WATERMARK_TYPES.has(source.type) || !Number.isInteger(source.width) || Number(source.width) < 1 || !Number.isInteger(source.height) || Number(source.height) < 1)) {
      return c.json({ error: "invalid-source" }, 400);
    }
    const id = crypto.randomUUID(), now = new Date().toISOString();
    const accessCodeId = c.get("accessCodeId"), accessExpiresAt = c.get("accessExpiresAt");
    if (c.get("actorKind") === "customer" && (!accessExpiresAt || Date.parse(accessExpiresAt) <= Date.now())) return c.json({ error: "access-code-expired" }, 401);
    const displayName = typeof input.displayName === "string" && input.displayName.trim() ? input.displayName.trim().slice(0, 255) : "自动去水印";
    const statements: D1PreparedStatement[] = [accessCodeId
      ? c.env.DB.prepare("INSERT INTO jobs(id,status,owner_id,task_type,workflow_type,prompt,model,image_ratio,messages_json,display_name,access_code_id,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(id,"draft",c.get("owner"),"image_reference_edit","watermark_removal","automatic-watermark-removal","gpt-image-2","source","[]",displayName,accessCodeId,accessExpiresAt,now,now)
      : c.env.DB.prepare("INSERT INTO jobs(id,status,owner_id,task_type,workflow_type,prompt,model,image_ratio,messages_json,display_name,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").bind(id,"draft",c.get("owner"),"image_reference_edit","watermark_removal","automatic-watermark-removal","gpt-image-2","source","[]",displayName,now,now)];
    const created: Array<{ id: string; position: number; sourceName: string; outputName: string }> = [];
    const used = new Map<string, number>();
    sources.forEach((source, position) => {
      const sceneId = crypto.randomUUID(), stepId = crypto.randomUUID();
      const clean = String(source.name).replace(/[\\/]/g, "_");
      const seen = used.get(clean) ?? 0; used.set(clean, seen + 1);
      const dot = clean.lastIndexOf(".");
      const outputName = seen === 0 ? clean : `${dot > 0 ? clean.slice(0,dot) : clean}_${seen + 1}${dot > 0 ? clean.slice(dot) : ""}`;
      statements.push(c.env.DB.prepare("INSERT INTO scenes(id,job_id,position,source_name,group_name,source_type,source_width,source_height) VALUES(?,?,?,?,?,?,?,?)").bind(sceneId,id,position,clean,"watermark-results",source.type,source.width,source.height));
      statements.push(c.env.DB.prepare("INSERT INTO steps(id,job_id,scene_id,step_index,kind,output_name) VALUES(?,?,?,?,?,?)").bind(stepId,id,sceneId,0,"replace",outputName));
      created.push({ id: sceneId, position, sourceName: clean, outputName });
    });
    await c.env.DB.batch(statements);
    return c.json({ id, status: "draft", taskType: "watermark_removal", sources: created, expiresAt: new Date(Date.parse(now)+86_400_000).toISOString() }, 201);
  });

  app.put("/api/watermark-jobs/:id/sources/:sceneId", async (c) => {
    const { id, sceneId } = c.req.param();
    const scene = await c.env.DB.prepare("SELECT scenes.id,scenes.position,scenes.source_name FROM scenes JOIN jobs ON jobs.id=scenes.job_id WHERE scenes.id=? AND scenes.job_id=? AND jobs.owner_id=? AND jobs.status='draft' AND jobs.workflow_type='watermark_removal'").bind(sceneId,id,c.get("owner")).first<{ position:number; source_name:string }>();
    if (!scene) return c.json({ error: "not-found-or-not-draft" }, 404);
    const contentType = c.req.header("content-type")?.split(";")[0].trim().toLowerCase();
    if (!contentType || !WATERMARK_TYPES.has(contentType)) return c.json({ error: "unsupported-image-type" }, 415);
    const declared = Number(c.req.header("content-length") ?? 0);
    if (declared > WATERMARK_MAX_BYTES) return c.json({ error: "image-too-large", limit: "25 MiB" }, 413);
    const bytes = await c.req.arrayBuffer();
    if (bytes.byteLength > WATERMARK_MAX_BYTES) return c.json({ error: "image-too-large", limit: "25 MiB" }, 413);
    const key = `jobs/${id}/inputs/watermark/${sceneId}`;
    await c.env.ASSETS_KV.put(key,bytes,{expirationTtl:86400,metadata:{contentType}});
    const updated = await c.env.DB.prepare("UPDATE scenes SET source_asset_key=? WHERE id=? AND job_id=? AND EXISTS(SELECT 1 FROM jobs WHERE id=? AND owner_id=? AND status='draft' AND workflow_type='watermark_removal')").bind(key,sceneId,id,id,c.get("owner")).run();
    if ((updated.meta?.changes ?? 0) !== 1) { await c.env.ASSETS_KV.delete(key); return c.json({ error: "job-not-draft" }, 409); }
    return c.json({ uploaded: true });
  });

  app.post("/api/watermark-jobs/:id/confirm", async (c) => {
    const id = c.req.param("id");
    const job = await c.env.DB.prepare("SELECT id,status,expires_at FROM jobs WHERE id=? AND owner_id=? AND workflow_type='watermark_removal'").bind(id,c.get("owner")).first<{status:string;expires_at:string|null}>();
    if (!job) return c.json({ error: "not-found" }, 404);
    if (job.status !== "draft") return c.json({ id, status: job.status });
    if (job.expires_at && Date.parse(job.expires_at) <= Date.now()) return c.json({ error: "access-code-expired" }, 410);
    const missing = await c.env.DB.prepare("SELECT COUNT(*) AS count FROM scenes WHERE job_id=? AND source_asset_key IS NULL").bind(id).first<{count:number}>();
    if (!missing || Number(missing.count) > 0) return c.json({ error: "assets-not-ready", missing: Number(missing?.count ?? 0) }, 409);
    const now = new Date().toISOString();
    await c.env.DB.prepare("UPDATE jobs SET status='queued',confirmed_at=?,updated_at=? WHERE id=? AND owner_id=? AND status='draft'").bind(now,now,id,c.get("owner")).run();
    return c.json({ id, status: "queued" });
  });
  app.use("/api/image-jobs", async (c, next) => {
    const denied = await authenticate(c); if (denied) return denied;
    await next();
  });
  app.use("/api/image-jobs/*", async (c, next) => {
    const denied = await authenticate(c); if (denied) return denied;
    await next();
  });

  app.post("/api/image-jobs", async (c) => {
    let rawInput: unknown;
    try {
      rawInput = await c.req.json();
    } catch {
      return c.json({ error: "invalid-json" }, 400);
    }
    if (rawInput === null || typeof rawInput !== "object" || Array.isArray(rawInput)) return c.json({ error: "invalid-json-object" }, 400);
    const input = rawInput as ImageJobInput;
    const ratios: ImageRatio[] = ["auto", "square", "landscape", "portrait", "wide", "source"];
    if (typeof input.prompt !== "string" || !input.prompt.trim()) return c.json({ error: "prompt-required" }, 400);
    if (input.prompt.trim().length > 8000) return c.json({ error: "prompt-too-large", limit: 8000 }, 413);
    if (typeof input.model !== "string" || !input.model.trim()) return c.json({ error: "model-required" }, 400);
    if (input.model.trim().length > 128) return c.json({ error: "model-too-long", limit: 128 }, 400);
    if (!ratios.includes(input.ratio)) return c.json({ error: "bad-ratio" }, 400);
    const count = input.count ?? 1;
    if (!Number.isInteger(count) || count < 1 || count > 8) return c.json({ error: "bad-count", min: 1, max: 8 }, 400);
    if (!Array.isArray(input.references) || input.references.some((name) => typeof name !== "string" || !name.trim())) return c.json({ error: "bad-references" }, 400);
    if (input.references.length > 10) return c.json({ error: "too-many-references", limit: 10 }, 400);
    if (input.references.some((name) => name.length > 255)) return c.json({ error: "source-name-too-long", limit: 255 }, 400);
    if (input.ratio === "source" && input.references.length === 0) return c.json({ error: "source-requires-references" }, 400);
    const messages = input.messages ?? [];
    if (!Array.isArray(messages) || messages.length > 8 || messages.some((message) => !message || typeof message !== "object" || !["user", "assistant"].includes(message.role) || typeof message.content !== "string" || !message.content.trim())) return c.json({ error: "bad-messages" }, 400);
    if (messages.some((message) => message.content.length > 4000) || messages.reduce((total, message) => total + message.content.length, 0) > 16000) return c.json({ error: "messages-too-large" }, 413);
    const messagesJson = JSON.stringify(messages.map((message) => ({ role: message.role, content: message.content.trim() })));
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const taskType: TaskKind = input.references.length ? "image_reference_edit" : "image_generation";
    const accessCodeId = c.get("accessCodeId");
    let accessExpiresAt: string | null = null;
    if (c.get("actorKind") === "customer") {
      accessExpiresAt = c.get("accessExpiresAt");
      if (!accessExpiresAt || Date.parse(accessExpiresAt) <= Date.now()) return c.json({ error: "access-code-expired" }, 401);
    }
    const references: Array<{ id: string; sourceName: string; position: number }> = [];
    const statements: D1PreparedStatement[] = [
      accessCodeId
        ? c.env.DB.prepare("INSERT INTO jobs(id,status,owner_id,task_type,prompt,model,image_ratio,messages_json,access_code_id,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").bind(id, "draft", c.get("owner"), taskType, input.prompt.trim(), input.model.trim(), input.ratio, messagesJson, accessCodeId, accessExpiresAt, now, now)
        : c.env.DB.prepare("INSERT INTO jobs(id,status,owner_id,task_type,prompt,model,image_ratio,messages_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)").bind(id, "draft", c.get("owner"), taskType, input.prompt.trim(), input.model.trim(), input.ratio, messagesJson, now, now),
    ];
    const outputs: ImageJobOutput[] = [];
    for (let position = 0; position < count; position += 1) {
      const sceneId = crypto.randomUUID();
      const stepId = crypto.randomUUID();
      const outputName = `image-result-${String(position + 1).padStart(2, "0")}.png`;
      statements.push(c.env.DB.prepare("INSERT INTO scenes(id,job_id,position,source_name,group_name) VALUES(?,?,?,?,?)").bind(sceneId, id, position, outputName, "image-results"));
      statements.push(c.env.DB.prepare("INSERT INTO steps(id,job_id,scene_id,step_index,kind,output_name) VALUES(?,?,?,?,?,?)").bind(stepId, id, sceneId, 0, "replace", outputName));
      outputs.push({ id: stepId, position, outputName, status: "pending" });
    }
    input.references.forEach((sourceName, position) => {
      const referenceId = crypto.randomUUID();
      references.push({ id: referenceId, sourceName, position });
      statements.push(c.env.DB.prepare("INSERT INTO image_references(id,job_id,position,source_name) VALUES(?,?,?,?)").bind(referenceId, id, position, sourceName));
    });
    await c.env.DB.batch(statements);
    return c.json({ id, status: "draft", taskType, references, outputs, expiresAt: new Date(Date.parse(now) + 86_400_000).toISOString() }, 201);
  });

  app.get("/api/results", async (c) => {
    const type = c.req.query("type") ?? "all";
    if (!["all", "image", "sofa"].includes(type)) return c.json({ error: "bad-type" }, 400);
    const requestedLimit = Number(c.req.query("limit") ?? 60);
    if (!Number.isInteger(requestedLimit)) return c.json({ error: "bad-limit" }, 400);
    const limit = Math.min(100, Math.max(1, requestedLimit));
    const taskFilter = type === "image" ? " AND task_type IN ('image_generation','image_reference_edit')" : type === "sofa" ? " AND task_type='sofa_pipeline'" : "";
    const jobs = await c.env.DB.prepare(`SELECT id,task_type,workflow_type,status,created_at FROM jobs WHERE owner_id=?${taskFilter} ORDER BY created_at DESC LIMIT ?`).bind(c.get("owner"), limit).all<Record<string, unknown>>();
    const groups = [];
    for (const job of jobs.results) {
      const steps = await c.env.DB.prepare("SELECT steps.*,scenes.position FROM steps JOIN scenes ON scenes.id=steps.scene_id WHERE steps.job_id=? ORDER BY scenes.position,steps.step_index").bind(job.id).all<Record<string, unknown>>();
      const expiries = steps.results.map((step) => step.result_expires_at ? String(step.result_expires_at) : null).filter((value): value is string => !!value);
      const expiresAt = expiries.sort()[0] ?? null;
      const expired = !!expiresAt && Date.now() >= Date.parse(expiresAt);
      groups.push({
        id: String(job.id), taskType: job.workflow_type ?? job.task_type, createdAt: job.created_at, expiresAt, expired, status: job.status,
        outputs: steps.results.map((step) => { const outputExpiresAt = step.result_expires_at ? String(step.result_expires_at) : null; const outputExpired = !!outputExpiresAt && Date.now() >= Date.parse(outputExpiresAt); return { id: String(step.id), position: Number(step.position), outputName: String(step.output_name), status: step.status, reviewStatus: step.review_status ?? "unreviewed", expiresAt: outputExpiresAt, expired: outputExpired, downloadable: !outputExpired && step.status === "succeeded" && !!step.result_asset_key }; }),
      });
    }
    return c.json({ groups });
  });

  app.put("/api/image-jobs/:id/references/:referenceId", async (c) => {
    const { id, referenceId } = c.req.param();
    const job = await c.env.DB.prepare("SELECT id,status,task_type FROM jobs WHERE id=? AND owner_id=?").bind(id, c.get("owner")).first<{ status: string }>();
    if (!job) return c.json({ error: "not-found" }, 404);
    if (job.status !== "draft") return c.json({ error: "job-not-draft" }, 409);
    const reference = await c.env.DB.prepare("SELECT id,position,source_name FROM image_references WHERE id=? AND job_id=?").bind(referenceId, id).first<{ position: number; source_name: string }>();
    if (!reference) return c.json({ error: "not-found" }, 404);
    const contentType = c.req.header("content-type")?.split(";")[0].trim().toLowerCase();
    if (!contentType || !["image/png", "image/jpeg", "image/webp"].includes(contentType)) return c.json({ error: "unsupported-image-type" }, 415);
    const declaredLength = Number(c.req.header("content-length") ?? 0);
    if (declaredLength > 25 * 1024 * 1024) return c.json({ error: "image-too-large", limit: "25 MiB" }, 413);
    const bytes = await c.req.arrayBuffer();
    if (bytes.byteLength > 25 * 1024 * 1024) return c.json({ error: "image-too-large", limit: "25 MiB" }, 413);
    const safeName = reference.source_name.replace(/[\\/]/g, "_");
    const key = "jobs/" + id + "/inputs/references/" + reference.position + "-" + crypto.randomUUID() + "-" + safeName;
    await c.env.ASSETS_KV.put(key, bytes, { expirationTtl: 86400, metadata: { contentType: c.req.header("content-type") ?? "application/octet-stream" } });
    const update = await c.env.DB.prepare("UPDATE image_references SET asset_key=? WHERE id=? AND job_id=? AND EXISTS (SELECT 1 FROM jobs WHERE id=? AND owner_id=? AND status='draft')").bind(key, referenceId, id, id, c.get("owner")).run();
    if ((update.meta?.changes ?? 0) !== 1) {
      await c.env.ASSETS_KV.delete(key);
      return c.json({ error: "job-not-draft" }, 409);
    }
    return c.json({ uploaded: true });
  });

  app.post("/api/image-jobs/:id/confirm", async (c) => {
    const id = c.req.param("id");
    const job = await c.env.DB.prepare("SELECT id,status,task_type,expires_at FROM jobs WHERE id=? AND owner_id=?").bind(id, c.get("owner")).first<{ status: string; task_type: TaskKind; expires_at: string | null }>();
    if (!job) return c.json({ error: "not-found" }, 404);
    if (job.status !== "draft") return c.json({ error: "not-draft" }, 409);
    if (job.expires_at && Date.parse(job.expires_at) <= Date.now()) return c.json({ error: "access-code-expired" }, 410);
    if (job.task_type === "image_reference_edit") {
      const missing = await c.env.DB.prepare("SELECT COUNT(*) AS count FROM image_references WHERE job_id=? AND asset_key IS NULL").bind(id).first<{ count: number }>();
      if (!missing || missing.count > 0) return c.json({ error: "assets-not-ready", missing: missing?.count }, 409);
    }
    const now = new Date().toISOString();
    await c.env.DB.prepare("UPDATE jobs SET status='queued',confirmed_at=?,updated_at=? WHERE id=? AND status='draft'").bind(now, now, id).run();
    return c.json({ id, status: "queued" });
  });
  app.post("/api/jobs", async (c) => {
    const SHA256 = /^[0-9a-f]{64}$/;
    let rawInput: unknown;
    try { rawInput = await c.req.json(); } catch { return c.json({ error: "invalid-json" }, 400); }
    if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) return c.json({ error: "invalid-json-object" }, 400);
    const raw = rawInput as Record<string, unknown>;
    const rawScenes = raw.scenes;
    if (!Array.isArray(rawScenes) || rawScenes.length < 1) return c.json({ error: "scenes-required" }, 400);
    if (rawScenes.length > 100) return c.json({ error: "too-many-scenes", limit: 100 }, 400);
    const usesHashedScenes = rawScenes.some((scene) => typeof scene !== "string") || Object.prototype.hasOwnProperty.call(raw, "productHash");
    let scenes: string[];
    let sceneHashes: string[] | null = null;
    if (usesHashedScenes) {
      if (typeof raw.productHash !== "string" || !SHA256.test(raw.productHash)) return c.json({ error: "bad-image-hash" }, 400);
      if (rawScenes.some((scene) => !scene || typeof scene !== "object" || Array.isArray(scene))) return c.json({ error: "bad-scenes" }, 400);
      const hashedScenes = rawScenes as Array<Record<string, unknown>>;
      if (hashedScenes.some((scene) => typeof scene.name !== "string" || !scene.name.trim() || scene.name.length > 255)) return c.json({ error: "bad-scenes" }, 400);
      if (hashedScenes.some((scene) => typeof scene.hash !== "string" || !SHA256.test(scene.hash))) return c.json({ error: "bad-image-hash" }, 400);
      sceneHashes = hashedScenes.map((scene) => scene.hash as string);
      if (new Set(sceneHashes).size !== sceneHashes.length) return c.json({ error: "duplicate-scene-hash" }, 400);
      scenes = hashedScenes.map((scene) => (scene.name as string).trim());
    } else {
      if (rawScenes.some((name) => typeof name !== "string" || !name.trim() || name.length > 255)) return c.json({ error: "bad-scenes" }, 400);
      scenes = (rawScenes as string[]).map((name) => name.trim());
    }

    const isWorkbench = ["submitKey", "displayName", "model", "reviewTemplateType", "customInstructions", "supportReferences"].some((key) => Object.prototype.hasOwnProperty.call(raw, key));
    let input: CreateBatchJobInput | null = null;
    if (isWorkbench) {
      if (raw.keepReplacement !== true) return c.json({ error: "keep-replacement-required" }, 400);
      if (typeof raw.submitKey !== "string" || !raw.submitKey.trim() || raw.submitKey.trim().length > 128) return c.json({ error: "bad-submit-key" }, 400);
      if (typeof raw.displayName !== "string" || !raw.displayName.trim() || raw.displayName.trim().length > 120) return c.json({ error: "bad-display-name" }, 400);
      if (typeof raw.model !== "string" || !raw.model.trim()) return c.json({ error: "model-required" }, 400);
      if (raw.model.trim().length > 128) return c.json({ error: "model-too-long", limit: 128 }, 400);
      if (raw.reviewTemplateType !== undefined && (typeof raw.reviewTemplateType !== "string" || !REVIEW_TEMPLATE_TYPES.includes(raw.reviewTemplateType as ReviewTemplateType))) return c.json({ error: "bad-review-template-type" }, 400);
      if (raw.customInstructions !== undefined && (typeof raw.customInstructions !== "string" || raw.customInstructions.length > 1200)) return c.json({ error: "bad-custom-instructions" }, 400);
      if (!Array.isArray(raw.supportReferences) || raw.supportReferences.length > 4 || raw.supportReferences.some((name) => typeof name !== "string" || !name.trim() || name.length > 255)) return c.json({ error: "bad-support-references" }, 400);
      if (raw.conflictStrategy !== "resume") return c.json({ error: "bad-conflict-strategy" }, 400);
      input = {
        scenes, keepReplacement: true, submitKey: raw.submitKey.trim(), displayName: raw.displayName.trim(), model: raw.model.trim(),
        reviewTemplateType: normalizeTemplateType(raw.reviewTemplateType),
        customInstructions: typeof raw.customInstructions === "string" ? raw.customInstructions.trim() : undefined,
        supportReferences: (raw.supportReferences as string[]).map((name) => name.trim()), conflictStrategy: "resume",
      };
    }

    const submitPayloadHash = input ? await sha256(JSON.stringify({
      displayName: input.displayName,
      model: input.model,
      reviewTemplateType: input.reviewTemplateType,
      customInstructions: input.customInstructions ?? "",
      keepReplacement: true,
      conflictStrategy: "resume",
      ...(usesHashedScenes ? { productHash: raw.productHash, sceneHashes } : {}),
      scenes: input.scenes,
      supportReferences: input.supportReferences,
    })) : null;
    const legacySubmitPayloadHash = input?.reviewTemplateType === "general" ? await sha256(JSON.stringify({
      displayName: input.displayName,
      model: input.model,
      customInstructions: input.customInstructions ?? "",
      keepReplacement: true,
      conflictStrategy: "resume",
      ...(usesHashedScenes ? { productHash: raw.productHash, sceneHashes } : {}),
      scenes: input.scenes,
      supportReferences: input.supportReferences,
    })) : null;
    const matchesSubmitPayloadHash = (stored: string) => stored === submitPayloadHash || stored === legacySubmitPayloadHash;
    const owner = c.get("owner");
    const submitKey = input?.submitKey ?? null;
    type ExistingBatchJob = { id: string; status: string; keep_replacement: number; submit_payload_hash: string | null; conflict_strategy: string; display_name: string | null; model: string | null; review_template_type: string | null; custom_instructions: string | null };
    type ExistingScene = { id: string; position: number; source_name: string; source_asset_hash?: string | null };
    type ExistingStep = { scene_id: string; step_index: number; kind: string };
    const findExistingJob = () => submitKey
      ? c.env.DB.prepare("SELECT id,status,keep_replacement,submit_payload_hash,conflict_strategy,display_name,model,review_template_type,custom_instructions FROM jobs WHERE owner_id=? AND submit_key=?").bind(owner, submitKey).first<ExistingBatchJob>()
      : Promise.resolve(null);
    const existingJob = await findExistingJob();
    const existingResponse = async (job: { id: string; status: string }) => {
      const [refs, existingScenes] = await Promise.all([
        c.env.DB.prepare("SELECT id,position,original_name FROM job_support_references WHERE job_id=? ORDER BY position").bind(job.id).all<{ id: string; position: number; original_name: string }>(),
        c.env.DB.prepare("SELECT id,position,source_name,source_asset_hash FROM scenes WHERE job_id=? ORDER BY position").bind(job.id).all<ExistingScene>(),
      ]);
      const responseScenes = existingScenes.results.map((scene) => ({ id: scene.id, position: Number(scene.position), sourceName: scene.source_name }));
      return c.json(usesHashedScenes ? {
        id: job.id, status: job.status, sceneCount: responseScenes.length,
        newScenes: responseScenes.map((scene, position) => ({ ...scene, hash: existingScenes.results[position].source_asset_hash })), duplicateScenes: [],
        references: refs.results.map((ref) => ({ id: ref.id, position: Number(ref.position), originalName: ref.original_name })),
      } : {
        id: job.id,
        status: job.status,
        sceneCount: existingScenes.results.length,
        scenes: responseScenes,
        references: refs.results.map((ref) => ({ id: ref.id, position: Number(ref.position), originalName: ref.original_name })),
      });
    };
    const ensureExistingJob = async (job: ExistingBatchJob, desired: CreateBatchJobInput): Promise<"complete" | "conflict"> => {
      const desiredCustom = desired.customInstructions ?? "";
      if (job.submit_payload_hash && !matchesSubmitPayloadHash(job.submit_payload_hash)) return "conflict";
      if (Number(job.keep_replacement) !== 1 || job.conflict_strategy !== "resume" || (job.display_name ?? "") !== desired.displayName || (job.model ?? "") !== desired.model || normalizeTemplateType(job.review_template_type) !== desired.reviewTemplateType || (job.custom_instructions ?? "") !== desiredCustom) return "conflict";
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const [storedReferences, storedScenes, storedSteps] = await Promise.all([
          c.env.DB.prepare("SELECT id,position,original_name FROM job_support_references WHERE job_id=? ORDER BY position").bind(job.id).all<{ id: string; position: number; original_name: string }>(),
          c.env.DB.prepare("SELECT id,position,source_name FROM scenes WHERE job_id=? ORDER BY position").bind(job.id).all<ExistingScene>(),
          c.env.DB.prepare("SELECT steps.scene_id,steps.step_index,steps.kind FROM steps JOIN scenes ON scenes.id=steps.scene_id WHERE scenes.job_id=? ORDER BY scenes.position,steps.step_index").bind(job.id).all<ExistingStep>(),
        ]);
        if (storedReferences.results.length !== desired.supportReferences.length || storedReferences.results.some((reference, position) => Number(reference.position) !== position || reference.original_name !== desired.supportReferences[position])) return "conflict";
        const scenesByPosition = new Map<number, ExistingScene>();
        for (const scene of storedScenes.results) {
          const position = Number(scene.position);
          if (!Number.isInteger(position) || position < 0 || position >= desired.scenes.length || scenesByPosition.has(position) || scene.source_name !== desired.scenes[position]) return "conflict";
          scenesByPosition.set(position, scene);
        }
        const stepsByScene = new Map<string, Map<number, ExistingStep>>();
        for (const step of storedSteps.results) {
          const scene = storedScenes.results.find((candidate) => candidate.id === step.scene_id);
          const index = Number(step.step_index);
          if (!scene || !Number.isInteger(index) || index < 0 || index >= BATCH_OUTPUT_COUNT) return "conflict";
          const expected = buildScenePlan(scene.source_name, true)[index];
          if (!expected || expected.kind !== step.kind) return "conflict";
          const byIndex = stepsByScene.get(step.scene_id) ?? new Map<number, ExistingStep>();
          if (byIndex.has(index)) return "conflict";
          byIndex.set(index, step); stepsByScene.set(step.scene_id, byIndex);
        }
        const complete = scenesByPosition.size === desired.scenes.length && storedSteps.results.length === desired.scenes.length * BATCH_OUTPUT_COUNT;
        if (!job.submit_payload_hash) return complete ? "complete" : "conflict";
        if (complete) return "complete";
        if (job.status !== "draft") return "conflict";
        try {
          let wrote = false;
          for (let offset = 0; offset < desired.scenes.length; offset += 20) {
            const statements: D1PreparedStatement[] = [];
            desired.scenes.slice(offset, offset + 20).forEach((sourceName, chunkIndex) => {
              const position = offset + chunkIndex;
              const storedScene = scenesByPosition.get(position);
              const sceneId = storedScene?.id ?? crypto.randomUUID();
              if (!storedScene) statements.push(c.env.DB.prepare("INSERT INTO scenes(id,job_id,position,source_name,group_name) VALUES(?,?,?,?,?)").bind(sceneId, job.id, position, sourceName, safeGroupName(sourceName)));
              const existingSteps = storedScene ? stepsByScene.get(storedScene.id) : undefined;
              buildScenePlan(sourceName, true).forEach((step, stepIndex) => {
                if (!existingSteps?.has(stepIndex)) statements.push(c.env.DB.prepare("INSERT INTO steps(id,job_id,scene_id,step_index,kind,output_name) VALUES(?,?,?,?,?,?)").bind(crypto.randomUUID(), job.id, sceneId, stepIndex, step.kind, step.outputName));
              });
            });
            if (statements.length) { wrote = true; await c.env.DB.batch(statements); }
          }
          if (!wrote) return "conflict";
        } catch (error) {
          if (!(error instanceof Error) || !/unique/i.test(error.message) || attempt === 7) throw error;
        }
      }
      return "conflict";
    };
    if (existingJob && input && !usesHashedScenes) {
      const outcome = await ensureExistingJob(existingJob, input);
      return outcome === "conflict" ? c.json({ error: "idempotency-conflict" }, 409) : existingResponse(existingJob);
    }

    type DuplicateScene = { hash: string; sourceName: string; jobId: string; sceneId: string; jobStatus: string; producerPosition: number };
    type Reservation = { job_id: string; scene_id: string; position: number; source_name: string; job_status: string; ready: number };
    const duplicateScenes: DuplicateScene[] = [];
    let sceneInputs = scenes.map((sourceName, position) => ({ sourceName, position, hash: sceneHashes?.[position] ?? null }));
    const submittedSceneInputs = sceneInputs.map((scene) => ({ ...scene }));
    const findResolvedReservation = async (productHash: string, sceneHash: string | null) => {
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const row = await c.env.DB.prepare("SELECT wash_scene_uniques.job_id,wash_scene_uniques.scene_id,wash_scene_uniques.ready,scenes.position,scenes.source_name,jobs.status AS job_status FROM wash_scene_uniques JOIN jobs ON jobs.id=wash_scene_uniques.job_id JOIN scenes ON scenes.id=wash_scene_uniques.scene_id WHERE wash_scene_uniques.owner_id=? AND wash_scene_uniques.product_hash=? AND wash_scene_uniques.scene_hash=?")
          .bind(owner, productHash, sceneHash).first<Reservation>();
        if (!row || Number(row.ready) === 1) return row;
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      return c.env.DB.prepare("SELECT wash_scene_uniques.job_id,wash_scene_uniques.scene_id,wash_scene_uniques.ready,scenes.position,scenes.source_name,jobs.status AS job_status FROM wash_scene_uniques JOIN jobs ON jobs.id=wash_scene_uniques.job_id JOIN scenes ON scenes.id=wash_scene_uniques.scene_id WHERE wash_scene_uniques.owner_id=? AND wash_scene_uniques.product_hash=? AND wash_scene_uniques.scene_hash=?")
        .bind(owner, productHash, sceneHash).first<Reservation>();
    };
    if (existingJob && input && usesHashedScenes) {
      if (!existingJob.submit_payload_hash || !matchesSubmitPayloadHash(existingJob.submit_payload_hash)) return c.json({ error: "idempotency-conflict" }, 409);
      type SubmissionScene = { position: number; source_name: string; scene_hash: string; classification: "new" | "duplicate"; producer_job_id: string; producer_scene_id: string; producer_position: number; producer_job_status: string };
      let manifest: SubmissionScene[] | null = null;
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const candidate = await c.env.DB.prepare("SELECT position,source_name,scene_hash,classification,producer_job_id,producer_scene_id,producer_position,producer_job_status FROM wash_submission_scenes WHERE submission_job_id=? ORDER BY position").bind(existingJob.id).all<SubmissionScene>();
        if (candidate.results.length === submittedSceneInputs.length) { manifest = candidate.results; break; }
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      if (!manifest) return c.json({ error: "reservation-in-progress" }, 409);
      const refs = await c.env.DB.prepare("SELECT id,position,original_name FROM job_support_references WHERE job_id=? ORDER BY position").bind(existingJob.id).all<{ id: string; position: number; original_name: string }>();
      const newScenes = manifest.flatMap((row) => row.classification === "new" ? [{ id: row.producer_scene_id, position: Number(row.producer_position), sourceName: row.source_name, hash: row.scene_hash }] : []);
      const duplicateManifest = manifest.flatMap((row) => row.classification === "duplicate" ? [{ hash: row.scene_hash, sourceName: row.source_name, jobId: row.producer_job_id, sceneId: row.producer_scene_id, jobStatus: row.producer_job_status }] : []);
      return c.json({ id: existingJob.id, status: existingJob.status, sceneCount: newScenes.length, newScenes, duplicateScenes: duplicateManifest, references: refs.results.map((ref) => ({ id: ref.id, position: Number(ref.position), originalName: ref.original_name })) });
    }
    if (usesHashedScenes) {
      const productHash = raw.productHash as string;
      const inspected = await Promise.all(sceneInputs.map(async (scene) => ({
        scene,
        existing: await findResolvedReservation(productHash, scene.hash),
      })));
      if (inspected.some(({ existing }) => existing && Number(existing.ready) !== 1)) return c.json({ error: "reservation-in-progress" }, 409);
      sceneInputs = inspected.filter(({ existing }) => !existing).map(({ scene }, position) => ({ ...scene, position }));
      inspected.filter(({ existing }) => existing).forEach(({ scene, existing }) => duplicateScenes.push({
        hash: scene.hash!, sourceName: scene.sourceName, jobId: existing!.job_id, sceneId: existing!.scene_id, jobStatus: existing!.job_status, producerPosition: Number(existing!.position),
      }));
      if (!sceneInputs.length) return c.json({ id: null, status: "duplicate", sceneCount: 0, newScenes: [], duplicateScenes, references: [] });
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const accessCodeId = c.get("accessCodeId");
    let accessExpiresAt: string | null = null;
    if (c.get("actorKind") === "customer") {
      accessExpiresAt = c.get("accessExpiresAt");
      if (!accessExpiresAt || Date.parse(accessExpiresAt) <= Date.now()) return c.json({ error: "access-code-expired" }, 401);
    }

    const keepReplacementValue = input ? 1 : raw.keepReplacement === true ? 1 : 0;
    const createdScenes: Array<{ id: string; position: number; sourceName: string; hash: string | null }> = [];
    const references = (input?.supportReferences ?? []).map((originalName, position) => ({ id: crypto.randomUUID(), position, originalName }));
    const metadata: D1PreparedStatement[] = [
      accessCodeId
        ? c.env.DB.prepare("INSERT INTO jobs(id,status,owner_id,keep_replacement,conflict_strategy,submit_key,submit_payload_hash,display_name,model,custom_instructions,review_template_type,access_code_id,expires_at,main_asset_hash,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
          .bind(id, "draft", owner, keepReplacementValue, "resume", submitKey, submitPayloadHash, input?.displayName ?? null, input?.model ?? null, input?.customInstructions ?? null, input?.reviewTemplateType ?? "general", accessCodeId, accessExpiresAt, usesHashedScenes ? raw.productHash : null, now, now)
        : c.env.DB.prepare("INSERT INTO jobs(id,status,owner_id,keep_replacement,conflict_strategy,submit_key,submit_payload_hash,display_name,model,custom_instructions,review_template_type,main_asset_hash,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
          .bind(id, "draft", owner, keepReplacementValue, "resume", submitKey, submitPayloadHash, input?.displayName ?? null, input?.model ?? null, input?.customInstructions ?? null, input?.reviewTemplateType ?? "general", usesHashedScenes ? raw.productHash : null, now, now),
      ...references.map((reference) => c.env.DB.prepare("INSERT INTO job_support_references(id,job_id,position,original_name,asset_key) VALUES(?,?,?,?,NULL)").bind(reference.id, id, reference.position, reference.originalName)),
    ];

    try {
      await c.env.DB.batch(metadata);
      const chunkSize = usesHashedScenes ? 1 : 20;
      for (let offset = 0; offset < sceneInputs.length; offset += chunkSize) {
        const statements: D1PreparedStatement[] = [];
        const chunkScenes: Array<{ id: string; position: number; sourceName: string; hash: string | null }> = [];
        sceneInputs.slice(offset, offset + chunkSize).forEach((scene) => {
          const { sourceName, position } = scene;
          const sceneId = crypto.randomUUID();
          chunkScenes.push({ id: sceneId, ...scene });
          statements.push(c.env.DB.prepare("INSERT INTO scenes(id,job_id,position,source_name,group_name,source_asset_hash) VALUES(?,?,?,?,?,?)").bind(sceneId, id, position, sourceName, safeGroupName(sourceName), scene.hash));
          buildScenePlan(sourceName, true).forEach((step, stepIndex) => statements.push(c.env.DB.prepare("INSERT INTO steps(id,job_id,scene_id,step_index,kind,output_name) VALUES(?,?,?,?,?,?)").bind(crypto.randomUUID(), id, sceneId, stepIndex, step.kind, step.outputName)));
          if (usesHashedScenes) statements.push(c.env.DB.prepare("INSERT INTO wash_scene_uniques(owner_id,product_hash,scene_hash,job_id,scene_id,created_at) VALUES(?,?,?,?,?,?)").bind(owner, raw.productHash, scene.hash, id, sceneId, now));
        });
        let sceneResolved = false;
        for (let attempt = 0; attempt < 8; attempt += 1) {
          try {
            await c.env.DB.batch(statements);
            createdScenes.push(...chunkScenes.map(({ id: sceneId, position, sourceName, hash }) => ({ id: sceneId, position, sourceName, hash })));
            sceneResolved = true;
            break;
          } catch (error) {
            if (!usesHashedScenes || !(error instanceof Error) || !/unique/i.test(error.message)) throw error;
            const scene = sceneInputs[offset];
            const winner = await findResolvedReservation(raw.productHash as string, scene.hash);
            if (!winner) continue;
            if (Number(winner.ready) !== 1) throw new Error("reservation-in-progress");
            duplicateScenes.push({ hash: scene.hash!, sourceName: scene.sourceName, jobId: winner.job_id, sceneId: winner.scene_id, jobStatus: winner.job_status, producerPosition: Number(winner.position) });
            sceneResolved = true;
            break;
          }
        }
        if (!sceneResolved) throw new Error("reservation-in-progress");
      }
      if (usesHashedScenes && !createdScenes.length) {
        await c.env.DB.prepare("UPDATE jobs SET status='stopped',stopped_at=?,updated_at=? WHERE id=? AND status='draft'").bind(now, now, id).run();
        try { await c.env.DB.prepare("DELETE FROM jobs WHERE id=?").bind(id).run(); } catch { /* stopped jobs are never exposed as usable producers */ }
        return c.json({ id: null, status: "duplicate", sceneCount: 0, newScenes: [], duplicateScenes, references: [] });
      }
      if (usesHashedScenes) {
        const finalize = submittedSceneInputs.map((submitted, position) => {
          const created = createdScenes.find((scene) => scene.hash === submitted.hash);
          const duplicate = duplicateScenes.find((scene) => scene.hash === submitted.hash);
          const producer = created
            ? { classification: "new", jobId: id, sceneId: created.id, position: created.position, status: "draft" }
            : { classification: "duplicate", jobId: duplicate!.jobId, sceneId: duplicate!.sceneId, position: duplicate!.producerPosition, status: duplicate!.jobStatus };
          return c.env.DB.prepare("INSERT INTO wash_submission_scenes(submission_job_id,position,source_name,scene_hash,classification,producer_job_id,producer_scene_id,producer_position,producer_job_status) VALUES(?,?,?,?,?,?,?,?,?)")
            .bind(id, position, submitted.sourceName, submitted.hash, producer.classification, producer.jobId, producer.sceneId, producer.position, producer.status);
        });
        finalize.push(c.env.DB.prepare("UPDATE wash_scene_uniques SET ready=1 WHERE job_id=? AND ready=0").bind(id));
        await c.env.DB.batch(finalize);
      }
    } catch (error) {
      const uniqueConflict = error instanceof Error && /unique/i.test(error.message);
      if (submitKey && uniqueConflict) {
        const concurrent = await findExistingJob();
        if (concurrent && input) {
          const outcome = await ensureExistingJob(concurrent, input);
          return outcome === "conflict" ? c.json({ error: "idempotency-conflict" }, 409) : existingResponse(concurrent);
        }
      }
      if (usesHashedScenes) {
        try { await c.env.DB.prepare("UPDATE jobs SET status='stopped',stopped_at=?,updated_at=? WHERE id=? AND status='draft'").bind(now, now, id).run(); } catch { /* retain the original error */ }
        try { await c.env.DB.prepare("DELETE FROM jobs WHERE id=?").bind(id).run(); } catch { /* stopped is safe if cleanup is unavailable */ }
        if (error instanceof Error && error.message === "reservation-in-progress") return c.json({ error: "reservation-in-progress" }, 409);
      }
      throw error;
    }
    const responseScenes = createdScenes.map(({ hash, ...scene }) => ({ ...scene, ...(usesHashedScenes ? { hash } : {}) }));
    return c.json(usesHashedScenes
      ? { id, status: "draft", sceneCount: responseScenes.length, newScenes: responseScenes, duplicateScenes: duplicateScenes.map(({ producerPosition: _position, ...scene }) => scene), references }
      : { id, status: "draft", sceneCount: scenes.length, scenes: createdScenes, references }, 201);
  });
  app.put("/api/jobs/:id/assets/:scope/:assetId", async (c) => {
    const { id, scope, assetId } = c.req.param();
    if (scope === "support") {
      const isAdmin = c.get("isAdmin") ? 1 : 0;
      const job = await c.env.DB.prepare("SELECT status,owner_id FROM jobs WHERE id=? AND (?=1 OR owner_id=?)").bind(id, isAdmin, c.get("owner")).first<{ status: string; owner_id: string }>();
      if (!job) return c.json({ error: "not-found" }, 404);
      if (job.status !== "draft") return c.json({ error: "job-not-draft" }, 409);
      const reference = await c.env.DB.prepare("SELECT id,asset_key FROM job_support_references WHERE id=? AND job_id=?").bind(assetId, id).first<{ id: string; asset_key: string | null }>();
      if (!reference) return c.json({ error: "not-found" }, 404);
      if (reference.asset_key) return c.json({ error: "already-uploaded" }, 409);
      const contentType = c.req.header("content-type")?.split(";")[0].trim().toLowerCase();
      if (!contentType || !["image/png", "image/jpeg", "image/jpg", "image/webp"].includes(contentType)) return c.json({ error: "unsupported-image-type" }, 415);
      const declaredLength = Number(c.req.header("content-length") ?? 0);
      if (declaredLength > 25 * 1024 * 1024) return c.json({ error: "image-too-large", limit: "25 MiB" }, 413);
      const bytes = await c.req.arrayBuffer();
      if (bytes.byteLength > 25 * 1024 * 1024) return c.json({ error: "image-too-large", limit: "25 MiB" }, 413);
      const key = `jobs/${id}/inputs/support/${assetId}`;
      const reservation = `__uploading__:${crypto.randomUUID()}`;
      const reserved = await c.env.DB.prepare("UPDATE job_support_references SET asset_key=? WHERE id=? AND job_id=? AND asset_key IS NULL AND EXISTS (SELECT 1 FROM jobs WHERE id=? AND status='draft' AND (?=1 OR owner_id=?))").bind(reservation, assetId, id, id, isAdmin, c.get("owner")).run();
      if ((reserved.meta?.changes ?? 0) !== 1) return c.json({ error: "already-uploaded-or-job-not-draft" }, 409);
      try {
        await c.env.ASSETS_KV.put(key, bytes, { expirationTtl: 86400, metadata: { contentType: c.req.header("content-type") ?? "application/octet-stream" } });
      } catch {
        await c.env.DB.prepare("UPDATE job_support_references SET asset_key=NULL WHERE id=? AND job_id=? AND asset_key=?").bind(assetId, id, reservation).run();
        return c.json({ error: "asset-store-unavailable" }, 503);
      }
      let finalized: D1Result;
      try {
        finalized = await c.env.DB.prepare("UPDATE job_support_references SET asset_key=? WHERE id=? AND job_id=? AND asset_key=? AND EXISTS (SELECT 1 FROM jobs WHERE id=? AND status='draft' AND (?=1 OR owner_id=?))").bind(key, assetId, id, reservation, id, isAdmin, c.get("owner")).run();
      } catch (error) {
        await Promise.allSettled([
          c.env.DB.prepare("UPDATE job_support_references SET asset_key=NULL WHERE id=? AND job_id=? AND asset_key=?").bind(assetId, id, reservation).run(),
          c.env.ASSETS_KV.delete(key),
        ]);
        throw error;
      }
      if ((finalized.meta?.changes ?? 0) !== 1) {
        await c.env.ASSETS_KV.delete(key);
        return c.json({ error: "already-uploaded-or-job-not-draft" }, 409);
      }
      return c.json({ uploaded: true, key });
    }
    if (!["main", "scene"].includes(scope)) return c.json({ error: "bad-scope" }, 400);
    const ownedJob = await c.env.DB.prepare("SELECT status,main_asset_hash FROM jobs WHERE id=? AND owner_id=?").bind(id, c.get("owner")).first<{ status: string; main_asset_hash: string | null }>();
    if (!ownedJob) return c.json({ error: "not-found" }, 404);
    if (ownedJob.status !== "draft") return c.json({ error: "job-not-draft" }, 409);
    const scene = scope === "scene"
      ? await c.env.DB.prepare("SELECT source_asset_hash FROM scenes WHERE id=? AND job_id=?").bind(assetId, id).first<{ source_asset_hash: string | null }>()
      : null;
    if (scope === "scene" && !scene) return c.json({ error: "not-found" }, 404);
    const key = `jobs/${id}/inputs/${scope}/${assetId}`;
    const bytes = await c.req.arrayBuffer();
    if (bytes.byteLength > 25 * 1024 * 1024) return c.json({ error: "image-too-large", limit: "25 MiB" }, 413);
    const expectedHash = scope === "main" ? ownedJob.main_asset_hash : scene?.source_asset_hash;
    const actualHash = await sha256Bytes(bytes);
    if (expectedHash && actualHash !== expectedHash) return c.json({ error: "image-hash-mismatch" }, 409);
    await c.env.ASSETS_KV.put(key, bytes, { expirationTtl: 86400, metadata: { contentType: c.req.header("content-type") ?? "application/octet-stream" } });
    if (scope === "main") {
      const update = await c.env.DB.prepare("UPDATE jobs SET main_asset_key=?,updated_at=? WHERE id=? AND owner_id=? AND status='draft'").bind(key, new Date().toISOString(), id, c.get("owner")).run();
      if ((update.meta?.changes ?? 0) !== 1) { await c.env.ASSETS_KV.delete(key); return c.json({ error: "job-not-draft" }, 409); }
    } else {
      const update = await c.env.DB.prepare("UPDATE scenes SET source_asset_key=? WHERE id=? AND job_id=? AND EXISTS (SELECT 1 FROM jobs WHERE id=? AND owner_id=? AND status='draft')").bind(key, assetId, id, id, c.get("owner")).run();
      if ((update.meta?.changes ?? 0) !== 1) { await c.env.ASSETS_KV.delete(key); return c.json({ error: "not-found" }, 404); }
    }
    return c.json({ key });
  });

  app.post("/api/jobs/:id/confirm", async (c) => {
    const id = c.req.param("id");
    const job = await c.env.DB.prepare("SELECT status FROM jobs WHERE id=? AND owner_id=?").bind(id, c.get("owner")).first<{ status: string }>();
    if (!job) return c.json({ error: "not-found" }, 404);
    if (job.status !== "draft") return c.json({ error: "not-draft" }, 409);
    const missing = await c.env.DB.prepare("SELECT (SELECT COUNT(*) FROM jobs WHERE id=? AND owner_id=? AND main_asset_key IS NULL) + (SELECT COUNT(*) FROM scenes WHERE job_id=? AND source_asset_key IS NULL) AS count").bind(id, c.get("owner"), id).first<{ count: number }>();
    if (!missing || missing.count > 0) return c.json({ error: "assets-not-ready", missing: missing?.count }, 409);
    const supportReferences = await c.env.DB.prepare("SELECT id,asset_key FROM job_support_references WHERE job_id=? ORDER BY position").bind(id).all<{ id: string; asset_key: string | null }>();
    const supportKeys: string[] = [];
    for (const reference of supportReferences.results) {
      const expected = `jobs/${id}/inputs/support/${reference.id}`;
      if (reference.asset_key !== expected) return c.json({ error: "assets-not-ready" }, 409);
      supportKeys.push(expected);
    }
    for (const key of supportKeys) {
      if (await c.env.ASSETS_KV.get(key, "arrayBuffer") === null) return c.json({ error: "assets-not-ready" }, 409);
    }
    await c.env.DB.prepare("UPDATE jobs SET status='queued',confirmed_at=?,updated_at=? WHERE id=? AND owner_id=? AND status='draft'").bind(new Date().toISOString(), new Date().toISOString(), id, c.get("owner")).run();
    return c.json({ id, status: "queued" });
  });

  app.post("/api/jobs/:jobId/steps/:stepId/retry", async (c) => {
    const { jobId, stepId } = c.req.param();
    const isAdmin = c.get("isAdmin") ? 1 : 0;
    const job = await c.env.DB.prepare("SELECT id,status,expires_at FROM jobs WHERE id=? AND (?=1 OR owner_id=?)").bind(jobId, isAdmin, c.get("owner")).first<{ id: string; status: string; expires_at: string | null }>();
    if (!job) return c.json({ error: "not-found" }, 404);
    if (["stopped", "cancelled"].includes(job.status)) return c.json({ error: "job-not-retryable", status: job.status }, 409);
    if (job.expires_at && Date.parse(job.expires_at) <= Date.now()) return c.json({ error: "access-code-expired" }, 410);
    const step = await c.env.DB.prepare("SELECT id,job_id,scene_id,kind,status,error FROM steps WHERE id=? AND job_id=?").bind(stepId, jobId).first<{ id: string; job_id: string; scene_id: string; kind: string; status: string; error: string | null }>();
    if (!step) return c.json({ error: "not-found" }, 404);
    if (!["failed", "skipped"].includes(step.status)) return c.json({ error: "not-retryable", status: step.status }, 409);
    if (step.status === "skipped" && step.kind !== "replace" && step.error === "prerequisite-replace-failed") return c.json({ error: "retry-replace-first" }, 409);
    if (step.status === "skipped" && ["job-stopped", "job-cancelled", "access-code-expired", "access-code-disabled", "staff-disabled"].includes(step.error ?? "")) return c.json({ error: "job-not-retryable", status: step.error }, 409);
    const now = new Date().toISOString();
    const update = await c.env.DB.prepare("UPDATE steps SET status='pending',retry_count=0,error=NULL,started_at=NULL,claimed_at=NULL,finished_at=NULL,lease_until=NULL,claim_token=NULL,terminal_token=NULL,terminal_outcome=NULL,result_asset_key=NULL,result_expires_at=NULL,next_attempt_at=NULL WHERE id=? AND job_id=? AND status IN ('failed','skipped') AND EXISTS (SELECT 1 FROM jobs WHERE id=? AND status NOT IN ('stopped','cancelled') AND (?=1 OR owner_id=?))").bind(stepId, jobId, jobId, isAdmin, c.get("owner")).run();
    if ((update.meta?.changes ?? 0) !== 1) return c.json({ error: "not-retryable" }, 409);
    if (step.kind === "replace") {
      await c.env.DB.prepare("UPDATE steps SET status='pending',retry_count=0,error=NULL,started_at=NULL,claimed_at=NULL,finished_at=NULL,lease_until=NULL,claim_token=NULL,terminal_token=NULL,terminal_outcome=NULL,result_asset_key=NULL,result_expires_at=NULL,next_attempt_at=NULL WHERE scene_id=? AND kind IN ('front','left45','right45','side','close','wide') AND status='skipped' AND error='prerequisite-replace-failed'").bind(step.scene_id).run();
    }
    await c.env.DB.prepare("UPDATE jobs SET status='queued',stopped_at=NULL,updated_at=? WHERE id=? AND status NOT IN ('stopped','cancelled')").bind(now, jobId).run();
    return c.json({ id: stepId, status: "pending" });
  });
  app.post("/api/jobs/:id/:action", async (c) => {
    const action = c.req.param("action");
    const transitions = { pause: { from: ["queued", "running"], to: "paused" }, resume: { from: ["paused"], to: "queued" }, stop: { from: ["queued", "running", "paused"], to: "stopped" } } as const;
    const transition = transitions[action as keyof typeof transitions];
    if (!transition) return c.json({ error: "unknown-action" }, 404);
    const id = c.req.param("id"), now = new Date().toISOString();
    const placeholders = transition.from.map(() => "?").join(",");
    const update = await c.env.DB.prepare(`UPDATE jobs SET status=?,updated_at=?,stopped_at=CASE WHEN ?='stopped' THEN ? ELSE stopped_at END WHERE id=? AND owner_id=? AND status IN (${placeholders})`).bind(transition.to, now, transition.to, now, id, c.get("owner"), ...transition.from).run();
    if ((update.meta?.changes ?? 0) !== 1) {
      const existing = await c.env.DB.prepare("SELECT status FROM jobs WHERE id=? AND owner_id=?").bind(id, c.get("owner")).first<{ status: string }>();
      return existing ? c.json({ error: "invalid-transition", status: existing.status }, 409) : c.json({ error: "not-found" }, 404);
    }
    if (transition.to === "stopped") await c.env.DB.prepare("UPDATE steps SET status='skipped',error='job-stopped',finished_at=?,lease_until=NULL,claim_token=NULL WHERE job_id=? AND status IN ('pending','claimed')").bind(now, id).run();
    return c.json({ status: transition.to });
  });

  const ownedSceneReview = (c: any) => c.env.DB.prepare(
    "SELECT scenes.id,scenes.position,scenes.source_name,scenes.group_name,scene_reviews.automatic_text,scene_reviews.automatic_source,scene_reviews.prompt_snapshot,scene_reviews.manual_text,scene_reviews.final_source,scene_reviews.updated_at FROM scenes JOIN jobs ON jobs.id=scenes.job_id LEFT JOIN scene_reviews ON scene_reviews.job_id=jobs.id AND scene_reviews.scene_id=scenes.id WHERE scenes.id=? AND jobs.id=? AND jobs.owner_id=?",
  ).bind(c.req.param("sceneId"), c.req.param("jobId"), c.get("owner")).first() as Promise<SceneReviewRow | null>;

  const reviewFallback = async (c: any, job: Record<string, unknown>, row: SceneReviewRow) => {
    const templateType = normalizeTemplateType(job.review_template_type);
    let customCandidates: string[] | undefined;
    if (templateType === "general") {
      const template = (await c.env.DB.prepare("SELECT body,updated_at FROM buyer_review_templates WHERE owner_id=?")
        .bind(c.get("owner")).first()) as { body: string; updated_at: string } | null;
      if (template?.body) {
        try { customCandidates = parseBuyerReviewTemplate(template.body); } catch { customCandidates = undefined; }
      }
    }
    return {
      templateType,
      automaticText: buildBuyerReview({
        templateType,
        position: Number(row.position),
        sceneName: row.group_name || row.source_name,
        customCandidates,
      }),
    };
  };

  app.patch("/api/jobs/:jobId/scenes/:sceneId/review", async (c) => {
    let body: unknown;
    try { body = await c.req.json(); } catch { return c.json({ error: "invalid-json" }, 400); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error: "final-text-required" }, 400);
    const rawText = typeof (body as { finalText?: unknown }).finalText === "string"
      ? (body as { finalText: string }).finalText
      : typeof (body as { manualText?: unknown }).manualText === "string"
        ? (body as { manualText: string }).manualText
        : null;
    if (rawText === null) return c.json({ error: "final-text-required" }, 400);
    let manualText: string;
    try { manualText = normalizeReviewText(rawText, 4000); }
    catch { return c.json({ error: "final-text-too-large", limit: 4000 }, 413); }
    const row = await ownedSceneReview(c);
    if (!row) return c.json({ error: "not-found" }, 404);
    const job = await c.env.DB.prepare("SELECT * FROM jobs WHERE id=? AND owner_id=?").bind(c.req.param("jobId"), c.get("owner")).first<Record<string, unknown>>();
    if (!job) return c.json({ error: "not-found" }, 404);
    const now = new Date().toISOString();
    const prompt = promptSnapshot(job);
    const fallback = await reviewFallback(c, job, row);
    await c.env.DB.prepare("INSERT INTO scene_reviews(job_id,scene_id,automatic_text,automatic_source,prompt_snapshot,manual_text,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(job_id,scene_id) DO UPDATE SET manual_text=excluded.manual_text,final_source='manual',updated_at=excluded.updated_at")
      .bind(c.req.param("jobId"), c.req.param("sceneId"), fallback.automaticText, "local", prompt, manualText, now).run();
    return c.json(sceneReviewJson(
      { ...row, manual_text: manualText, final_source: "manual", updated_at: now },
      { ...fallback, prompt, updatedAt: now },
    ));
  });

  app.post("/api/jobs/:jobId/scenes/:sceneId/review/regenerate", async (c) => {
    const row = await ownedSceneReview(c);
    if (!row) return c.json({ error: "not-found" }, 404);
    const job = await c.env.DB.prepare("SELECT * FROM jobs WHERE id=? AND owner_id=?").bind(c.req.param("jobId"), c.get("owner")).first<Record<string, unknown>>();
    if (!job) return c.json({ error: "not-found" }, 404);
    const now = new Date().toISOString();
    const prompt = promptSnapshot(job);
    const fallback = await reviewFallback(c, job, row);
    await c.env.DB.prepare("INSERT INTO scene_reviews(job_id,scene_id,automatic_text,automatic_source,prompt_snapshot,manual_text,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(job_id,scene_id) DO NOTHING")
      .bind(c.req.param("jobId"), c.req.param("sceneId"), fallback.automaticText, "local", prompt, "", now).run();
    if (!c.env.AI) return c.json({ error: "review-generation-unavailable" }, 503);
    try {
      const generation = c.env.AI.run("@cf/zai-org/glm-4.7-flash", {
        messages: [
          { role: "system", content: "只输出一段80字以内的中文家居买家秀评价。只描述画面、沙发、空间搭配和真实使用观感；不得编造物流、安装、售后、材质参数或商品事实。" },
          { role: "user", content: `场景：${row.group_name || row.source_name}\n任务说明：${prompt || "无"}\n请润色评价。` },
        ],
        max_tokens: 160,
      });
      const result = await Promise.race([generation, new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error("review-generation-timeout")), 12_000))]) as Record<string, unknown>;
      const candidate = typeof result.response === "string" ? result.response : "";
      const automaticText = normalizeReviewText(candidate, 2000);
      if (!automaticText) throw new Error("review-generation-empty");
      const updatedAt = new Date().toISOString();
      const update = await c.env.DB.prepare("UPDATE scene_reviews SET automatic_text=?,automatic_source='ai',final_source='automatic',updated_at=? WHERE job_id=? AND scene_id=?")
        .bind(automaticText, updatedAt, c.req.param("jobId"), c.req.param("sceneId")).run();
      if ((update.meta?.changes ?? 0) !== 1) throw new Error("review-update-failed");
      return c.json(sceneReviewJson(
        { ...row, automatic_text: automaticText, automatic_source: "ai", final_source: "automatic", updated_at: updatedAt },
        { ...fallback, prompt, updatedAt },
      ));
    } catch {
      return c.json({ error: "review-generation-unavailable" }, 503);
    }
  });

  app.get("/api/jobs/:id", async (c) => {
    const job = await c.env.DB.prepare("SELECT * FROM jobs WHERE id=? AND owner_id=?").bind(c.req.param("id"), c.get("owner")).first<Record<string, unknown>>();
    if (!job) return c.json({ error: "not-found" }, 404);
    const steps = await c.env.DB.prepare("SELECT steps.*,scenes.position,scenes.source_name,scenes.group_name FROM steps JOIN scenes ON scenes.id=steps.scene_id WHERE steps.job_id=? ORDER BY scenes.position,steps.step_index").bind(c.req.param("id")).all<Record<string, unknown>>();
    const scenes = await c.env.DB.prepare("SELECT scenes.id,scenes.position,scenes.source_name,scenes.group_name,scene_reviews.automatic_text,scene_reviews.automatic_source,scene_reviews.prompt_snapshot,scene_reviews.manual_text,scene_reviews.final_source,scene_reviews.updated_at FROM scenes LEFT JOIN scene_reviews ON scene_reviews.job_id=scenes.job_id AND scene_reviews.scene_id=scenes.id WHERE scenes.job_id=? ORDER BY scenes.position").bind(c.req.param("id")).all<SceneReviewRow>();
    const reviewPrompt = promptSnapshot(job);
    const reviewUpdatedAt = String(job.updated_at ?? job.created_at ?? new Date().toISOString());
    const templateType = normalizeTemplateType(job.review_template_type);
    let customCandidates: string[] | undefined;
    if (templateType === "general") {
      const template = (await c.env.DB.prepare("SELECT body,updated_at FROM buyer_review_templates WHERE owner_id=?")
        .bind(c.get("owner")).first()) as { body: string; updated_at: string } | null;
      if (template?.body) {
        try { customCandidates = parseBuyerReviewTemplate(template.body); } catch { customCandidates = undefined; }
      }
    }
    const localReview = (scene: SceneReviewRow) => buildBuyerReview({
      templateType,
      position: Number(scene.position),
      sceneName: scene.group_name || scene.source_name,
      customCandidates,
    });
    const missingReviews = scenes.results.filter((scene) => !scene.automatic_text);
    if (missingReviews.length) await c.env.DB.batch(missingReviews.map((scene) => c.env.DB.prepare("INSERT INTO scene_reviews(job_id,scene_id,automatic_text,automatic_source,prompt_snapshot,manual_text,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(job_id,scene_id) DO NOTHING")
      .bind(c.req.param("id"), scene.id, localReview(scene), "local", reviewPrompt, "", reviewUpdatedAt)));
    const sceneReviews = scenes.results.map((scene) => sceneReviewJson(scene, {
      templateType,
      automaticText: localReview(scene),
      prompt: reviewPrompt,
      updatedAt: reviewUpdatedAt,
    }));
    const queue = job.status === "queued" ? await c.env.DB.prepare("SELECT queue_position FROM (SELECT id,ROW_NUMBER() OVER (ORDER BY priority DESC,COALESCE(last_claimed_at,created_at),created_at) AS queue_position FROM jobs WHERE status='queued') WHERE id=?").bind(c.req.param("id")).first<{ queue_position: number }>() : null;
    const queueInfo = { position: queue?.queue_position ?? null, outputsAhead: queue ? Math.max(0, Number(queue.queue_position)-1) : 0, estimatedWaitSeconds: queue ? Math.max(0, Number(queue.queue_position)-1)*75 : 0 };
    if (job.task_type === "image_generation" || job.task_type === "image_reference_edit") {
      const outputs = steps.results.map((step) => ({
        id: String(step.id), position: Number(step.position), outputName: String(step.output_name),
        status: step.status, error: step.error ?? null,
        resultAvailable: (!step.result_expires_at || Date.now() < Date.parse(String(step.result_expires_at))) && step.status === "succeeded" && !!step.result_asset_key,
        expiresAt: step.result_expires_at ?? null, expired: !!step.result_expires_at && Date.now() >= Date.parse(String(step.result_expires_at)), reviewStatus: step.review_status ?? "unreviewed",
      }));
      return c.json({ job, steps: steps.results, outputs, queue: queueInfo, sceneReviews });
    }
    return c.json({ job, steps: steps.results, queue: queueInfo, sceneReviews });
  });

  app.post("/api/image-jobs/:jobId/steps/:stepId/retry", async (c) => {
    const { jobId, stepId } = c.req.param();
    const now = new Date().toISOString();
    const update = await c.env.DB.prepare("UPDATE steps SET status='pending',error=NULL,finished_at=NULL,lease_until=NULL,claim_token=NULL,terminal_token=NULL,terminal_outcome=NULL,next_attempt_at=NULL WHERE id=? AND job_id=? AND status='failed' AND EXISTS (SELECT 1 FROM jobs WHERE id=? AND owner_id=? AND task_type IN ('image_generation','image_reference_edit'))").bind(stepId, jobId, jobId, c.get("owner")).run();
    if ((update.meta?.changes ?? 0) !== 1) {
      return c.json({ error: "not-retryable" }, 409);
    }
    await c.env.DB.prepare("UPDATE jobs SET status='queued',updated_at=? WHERE id=?").bind(now, jobId).run();
    return c.json({ id: stepId, status: "pending" });
  });

  app.get("/api/jobs/:jobId/results/:stepId", async (c) => {
    const row = await c.env.DB.prepare("SELECT steps.result_asset_key,steps.output_name,steps.result_expires_at FROM steps JOIN jobs ON jobs.id=steps.job_id WHERE steps.id=? AND steps.job_id=? AND steps.status='succeeded' AND jobs.owner_id=?").bind(c.req.param("stepId"), c.req.param("jobId"), c.get("owner")).first<{ result_asset_key: string; output_name: string; result_expires_at: string | null }>();
    if (!row) return c.json({ error: "not-found" }, 404);
    if (row.result_expires_at && Date.now() >= Date.parse(row.result_expires_at)) return c.json({ error: "result-expired" }, 410);
    const object = await c.env.ASSETS_KV.getWithMetadata<{ contentType?: string }>(row.result_asset_key, "stream");
    if (!object.value) return c.json({ error: "not-found-or-expired" }, 404);
    return new Response(object.value, { headers: { "content-type": object.metadata?.contentType ?? "image/png", "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(row.output_name)}`, "cache-control": "private, max-age=300", "x-result-retention": "24-hours" } });
  });

  app.post("/api/bridge/claim", async (c) => {
    const now = new Date(); const nowIso = now.toISOString(); const leaseUntil = new Date(now.getTime() + 60_000).toISOString(); const claimToken = crypto.randomUUID();
    const claimed = await c.env.DB.prepare("UPDATE steps SET status='claimed',started_at=COALESCE(started_at,?),claimed_at=?,lease_until=?,claim_token=?,terminal_token=NULL,terminal_outcome=NULL,next_attempt_at=NULL WHERE id=(SELECT steps.id FROM steps JOIN scenes ON scenes.id=steps.scene_id JOIN jobs ON jobs.id=steps.job_id WHERE (steps.status='pending' OR (steps.status='claimed' AND steps.lease_until<?)) AND (steps.next_attempt_at IS NULL OR steps.next_attempt_at<=?) AND jobs.status IN ('queued','running') AND (jobs.expires_at IS NULL OR jobs.expires_at>?) AND (jobs.task_type IN ('image_generation','image_reference_edit') OR steps.kind='replace' OR EXISTS(SELECT 1 FROM steps replacement WHERE replacement.scene_id=steps.scene_id AND replacement.kind='replace' AND replacement.status='succeeded')) ORDER BY jobs.priority DESC,COALESCE(jobs.last_claimed_at,jobs.created_at),jobs.created_at,scenes.position,steps.step_index LIMIT 1) AND (status='pending' OR (status='claimed' AND lease_until<?)) RETURNING id,job_id").bind(nowIso,nowIso,leaseUntil,claimToken,nowIso,nowIso,nowIso,nowIso).first<{ id: string; job_id: string }>();
    if (!claimed) return c.json({ step: null });
    const step = await c.env.DB.prepare("SELECT steps.*,scenes.position AS output_position,scenes.source_asset_key,scenes.source_name,scenes.source_type,scenes.source_width,scenes.source_height,jobs.main_asset_key,jobs.task_type,jobs.workflow_type,jobs.prompt,jobs.model,jobs.image_ratio,jobs.messages_json,jobs.custom_instructions,(SELECT result_asset_key FROM steps replacement WHERE replacement.scene_id=steps.scene_id AND replacement.kind='replace' AND replacement.status='succeeded') AS replacement_asset_key FROM steps JOIN scenes ON scenes.id=steps.scene_id JOIN jobs ON jobs.id=steps.job_id WHERE steps.id=?").bind(claimed.id).first<Record<string, unknown>>();
    if (!step) return c.json({ step: null });
    await c.env.DB.prepare("UPDATE jobs SET status='running',last_claimed_at=?,updated_at=? WHERE id=? AND status IN ('queued','running')").bind(nowIso, nowIso, claimed.job_id).run();
    if (step.workflow_type === "watermark_removal") {
      return c.json({ step: {
        id: step.id, jobId: step.job_id, claimToken: step.claim_token, leaseUntil: step.lease_until,
        taskType: "watermark_removal", sourceAssetKey: step.source_asset_key,
        sourceName: step.source_name, sourceType: step.source_type,
        sourceWidth: Number(step.source_width), sourceHeight: Number(step.source_height),
        outputName: step.output_name,
      } });
    }    if (step.task_type === "image_generation" || step.task_type === "image_reference_edit") {
      const payload: Record<string, unknown> = { id: step.id, jobId: step.job_id, claimToken: step.claim_token, leaseUntil: step.lease_until, taskType: step.task_type, prompt: step.prompt, model: step.model, ratio: step.image_ratio ?? "auto", messages: safeContextMessages(step.messages_json), outputPosition: Number(step.output_position), outputName: step.output_name };
      if (step.task_type === "image_reference_edit") { const refs = await c.env.DB.prepare("SELECT asset_key FROM image_references WHERE job_id=? ORDER BY position").bind(step.job_id).all<{ asset_key: string }>(); payload.referenceAssetKeys = refs.results.map((reference) => reference.asset_key); }
      return c.json({ step: payload });
    }
    const supportReferences = await c.env.DB.prepare("SELECT id,asset_key FROM job_support_references WHERE job_id=? AND asset_key IS NOT NULL ORDER BY position").bind(step.job_id).all<{ id: string; asset_key: string }>();
    return c.json({ step: {
      ...step, claimToken: step.claim_token, leaseUntil: step.lease_until, taskType: "sofa_pipeline",
      customInstructions: typeof step.custom_instructions === "string" ? step.custom_instructions : "",
      supportReferenceAssetKeys: supportReferences.results.filter((reference) => reference.asset_key === `jobs/${step.job_id}/inputs/support/${reference.id}`).map((reference) => reference.asset_key),
    } });
  });  app.get("/api/bridge/assets/*", async (c) => {
    const key = c.req.path.slice("/api/bridge/assets/".length);
    const object = await c.env.ASSETS_KV.getWithMetadata<{ contentType?: string }>(key, "stream");
    if (!object.value) return c.json({ error: "not-found-or-expired" }, 404);
    return new Response(object.value, { headers: { "content-type": object.metadata?.contentType ?? "application/octet-stream" } });
  });

  app.put("/api/bridge/steps/:id/result", async (c) => {
    const id=c.req.param("id"), token=c.req.header("X-Claim-Token"); if (!token) return c.json({error:"claim-token-required"},409); if (token.length>128) return c.json({error:"invalid-claim-token"},400);
    const step=await c.env.DB.prepare("SELECT job_id,scene_id,output_name,status,claim_token,terminal_token,terminal_outcome,result_asset_key FROM steps WHERE id=?").bind(id).first<{job_id:string;scene_id:string;output_name:string;status:string;claim_token:string;terminal_token:string|null;terminal_outcome:string|null;result_asset_key:string|null}>();
    if (step?.status==='succeeded' && step.terminal_token===token && step.terminal_outcome==='succeeded') { await reconcileJob(c.env,step.job_id); return c.json({key:step.result_asset_key,duplicate:true}); }
    if (!step || step.status!=='claimed' || step.claim_token!==token) return c.json({error:"stale-or-conflicting-claim"},409);
    const bytes=await c.req.arrayBuffer(); if(bytes.byteLength>25*1024*1024)return c.json({error:"image-too-large",limit:"25 MiB"},413);
    const key=`jobs/${step.job_id}/results/${step.scene_id}/${token}-${step.output_name}`;
    await c.env.ASSETS_KV.put(key,bytes,{expirationTtl:86400,metadata:{contentType:c.req.header("content-type")?.split(";")[0] || "image/png"}});
    const finishedAt=new Date().toISOString(),resultExpiresAt=new Date(Date.now()+86_400_000).toISOString();
    const update=await c.env.DB.prepare("UPDATE steps SET status='succeeded',result_asset_key=?,result_expires_at=?,error=NULL,finished_at=?,terminal_token=?,terminal_outcome='succeeded',lease_until=NULL,next_attempt_at=NULL WHERE id=? AND status='claimed' AND claim_token=?").bind(key,resultExpiresAt,finishedAt,token,id,token).run();
    if((update.meta?.changes??0)!==1){const stored=await c.env.DB.prepare("SELECT job_id,terminal_token,terminal_outcome,result_asset_key FROM steps WHERE id=?").bind(id).first<{job_id:string;terminal_token:string|null;terminal_outcome:string|null;result_asset_key:string|null}>();if(stored?.terminal_token===token&&stored.terminal_outcome==="succeeded"){await reconcileJob(c.env,stored.job_id);return c.json({key:stored.result_asset_key,duplicate:true})}if(stored?.result_asset_key!==key)await c.env.ASSETS_KV.delete(key);return c.json({error:"stale-or-conflicting-claim"},409)}
    await reconcileJob(c.env,step.job_id); return c.json({key});
  });  app.post("/api/bridge/steps/:id/fail", async (c) => {
    const id=c.req.param("id"),token=c.req.header("X-Claim-Token");
    let body:unknown;try{body=await c.req.json()}catch{return c.json({error:"invalid-json"},400)}
    if(!body||typeof body!=="object"||Array.isArray(body)||typeof (body as {error?:unknown}).error!=="string")return c.json({error:"invalid-error"},400);
    const failure=body as {error:string;status?:unknown;errorKind?:unknown};
    if(failure.status!==undefined&&(!Number.isInteger(failure.status)||Number(failure.status)<100||Number(failure.status)>599))return c.json({error:"invalid-status"},400);
    if(failure.errorKind!==undefined&&(typeof failure.errorKind!=="string"||failure.errorKind.length>64))return c.json({error:"invalid-error-kind"},400);
    if(!token)return c.json({error:"claim-token-required"},409);if(token.length>128)return c.json({error:"invalid-claim-token"},400);
    const current=await c.env.DB.prepare("SELECT job_id,scene_id,kind,status,claim_token,terminal_token,terminal_outcome,retry_count FROM steps WHERE id=?").bind(id).first<{job_id:string;scene_id:string;kind:string;status:string;claim_token:string;terminal_token:string|null;terminal_outcome:string|null;retry_count:number}>();
    if(current?.terminal_token===token && (current.terminal_outcome==='failed'||current.terminal_outcome==='pending')){if(current.terminal_outcome==='failed'&&current.kind==='replace')await skipBlockedSceneSteps(c.env,current.scene_id,new Date().toISOString());await reconcileJob(c.env,current.job_id,current.terminal_outcome==='pending');return c.json({accepted:true,duplicate:true})}
    if(!current||current.status!=='claimed'||current.claim_token!==token)return c.json({error:"stale-or-conflicting-claim"},409);
    const error=failure.error.slice(0,1000),now=new Date().toISOString();
    const decision=bridgeRetryDecision({status:failure.status===undefined?undefined:Number(failure.status),errorKind:typeof failure.errorKind==="string"?failure.errorKind:undefined,retryCount:Number(current.retry_count)});
    const {retryable,delayMs}=decision;
    const nextStatus=retryable?"pending":"failed";
    const nextAttemptAt=retryable&&delayMs!==null?new Date(Date.now()+delayMs).toISOString():null;
    const update=await c.env.DB.prepare("UPDATE steps SET status=?,retry_count=retry_count+1,error=?,finished_at=?,terminal_token=?,terminal_outcome=?,lease_until=NULL,next_attempt_at=? WHERE id=? AND status='claimed' AND claim_token=?").bind(nextStatus,error,retryable?null:now,token,nextStatus,nextAttemptAt,id,token).run();
    if((update.meta?.changes??0)!==1)return c.json({error:"stale-or-conflicting-claim"},409);if(!retryable&&current.kind==="replace")await skipBlockedSceneSteps(c.env,current.scene_id,now);await reconcileJob(c.env,current.job_id,retryable);return c.json({accepted:true,retryable});
  });  return app;
}





