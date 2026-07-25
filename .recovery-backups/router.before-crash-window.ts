import { Hono } from "hono";
import { buildScenePlan, safeGroupName } from "../shared/naming";
import type { ImageJobInput, ImageRatio, TaskKind } from "../shared/contracts";

export type Env = {
  DB: D1Database;
  ASSETS_KV: KVNamespace;
  OWNER_KEY: string;
  BRIDGE_KEY: string;
};

type Variables = { owner: string };

const unauthorized = () => new Response(JSON.stringify({ error: "unauthorized" }), {
  status: 401,
  headers: { "content-type": "application/json" },
});

export function createApp() {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();

  app.get("/api/health", (c) => c.json({ ok: true, service: "changyicn-sofa-pipeline" }));

  const requireOwner = (c: { req: { header(name: string): string | undefined }; env: Env }) => c.req.header("Authorization") === `Bearer ${c.env.OWNER_KEY}`;
  const reconcileJob = async (env: Env, jobId: string, requeued = false) => {
    const active = await env.DB.prepare("SELECT COUNT(*) AS count FROM steps WHERE job_id=? AND status IN ('pending','claimed')").bind(jobId).first<{ count: number }>();
    const now = new Date().toISOString();
    if (!active || Number(active.count) === 0) await env.DB.prepare("UPDATE jobs SET status='completed',updated_at=? WHERE id=? AND status NOT IN ('paused','stopped')").bind(now,jobId).run();
    else if (requeued) await env.DB.prepare("UPDATE jobs SET status='queued',updated_at=? WHERE id=? AND status NOT IN ('paused','stopped')").bind(now,jobId).run();
  };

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
    if (value.claimToken !== null && value.claimToken !== undefined && (typeof value.claimToken !== "string" || value.claimToken.length > 128)) return c.json({ error: "invalid-claim-token" }, 400);
    const modelsJson = JSON.stringify(value.models);
    if (modelsJson.length > 65536) return c.json({ error: "payload-too-large" }, 413);
    const now = new Date().toISOString();
    await c.env.DB.prepare("INSERT INTO bridge_status(singleton,heartbeat_at,reported_at,models_json) VALUES(1,?,?,?) ON CONFLICT(singleton) DO UPDATE SET heartbeat_at=excluded.heartbeat_at,reported_at=excluded.reported_at,models_json=excluded.models_json").bind(now, new Date(Number(value.timestamp) * 1000).toISOString(), modelsJson).run();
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
    if (!requireOwner(c)) return unauthorized();
    const row = await c.env.DB.prepare("SELECT heartbeat_at,models_json FROM bridge_status WHERE singleton=1").first<{ heartbeat_at: string; models_json: string }>();
    const models = row ? JSON.parse(row.models_json) as string[] : [];
    const imageModels = models.filter((id) => id.toLowerCase().includes("image"));
    const online = !!row && Date.now() - Date.parse(row.heartbeat_at) < 20_000;
    return c.json({ online, lastHeartbeat: row?.heartbeat_at ?? null, models: imageModels });
  });

  app.get("/api/image-models", async (c) => {
    if (!requireOwner(c)) return unauthorized();
    const row = await c.env.DB.prepare("SELECT models_json FROM bridge_status WHERE singleton=1").first<{ models_json: string }>();
    const models = row ? (JSON.parse(row.models_json) as string[]).filter((id) => id.toLowerCase().includes("image")) : [];
    return c.json({ models });
  });

  app.use("/api/bridge/*", async (c, next) => {
    if (c.req.header("X-Bridge-Key") !== c.env.BRIDGE_KEY) return unauthorized();
    await next();
  });

  app.use("/api/jobs/*", async (c, next) => {
    if (c.req.header("Authorization") !== `Bearer ${c.env.OWNER_KEY}`) return unauthorized();
    c.set("owner", "owner");
    await next();
  });

  app.use("/api/image-jobs", async (c, next) => {
    if (c.req.header("Authorization") !== "Bearer " + c.env.OWNER_KEY) return unauthorized();
    c.set("owner", "owner");
    await next();
  });
  app.use("/api/image-jobs/*", async (c, next) => {
    if (c.req.header("Authorization") !== "Bearer " + c.env.OWNER_KEY) return unauthorized();
    c.set("owner", "owner");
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
    const ratios: ImageRatio[] = ["square", "landscape", "portrait", "source"];
    if (typeof input.prompt !== "string" || !input.prompt.trim()) return c.json({ error: "prompt-required" }, 400);
    if (input.prompt.trim().length > 8000) return c.json({ error: "prompt-too-large", limit: 8000 }, 413);
    if (typeof input.model !== "string" || !input.model.trim()) return c.json({ error: "model-required" }, 400);
    if (input.model.trim().length > 128) return c.json({ error: "model-too-long", limit: 128 }, 400);
    if (!ratios.includes(input.ratio)) return c.json({ error: "bad-ratio" }, 400);
    if (!Array.isArray(input.references) || input.references.some((name) => typeof name !== "string" || !name.trim())) return c.json({ error: "bad-references" }, 400);
    if (input.references.length > 10) return c.json({ error: "too-many-references", limit: 10 }, 400);
    if (input.references.some((name) => name.length > 255)) return c.json({ error: "source-name-too-long", limit: 255 }, 400);
    if (input.ratio === "source" && input.references.length === 0) return c.json({ error: "source-requires-references" }, 400);
    const id = crypto.randomUUID();
    const sceneId = crypto.randomUUID();
    const now = new Date().toISOString();
    const taskType: TaskKind = input.references.length ? "image_reference_edit" : "image_generation";
    const references: Array<{ id: string; sourceName: string; position: number }> = [];
    const statements: D1PreparedStatement[] = [
      c.env.DB.prepare("INSERT INTO jobs(id,status,owner_id,task_type,prompt,model,image_ratio,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)").bind(id, "draft", c.get("owner"), taskType, input.prompt.trim(), input.model.trim(), input.ratio, now, now),
      c.env.DB.prepare("INSERT INTO scenes(id,job_id,position,source_name,group_name) VALUES(?,?,?,?,?)").bind(sceneId, id, 0, "image-result.png", "image-result"),
      c.env.DB.prepare("INSERT INTO steps(id,job_id,scene_id,step_index,kind,output_name) VALUES(?,?,?,?,?,?)").bind(crypto.randomUUID(), id, sceneId, 0, "replace", "image-result.png"),
    ];
    input.references.forEach((sourceName, position) => {
      const referenceId = crypto.randomUUID();
      references.push({ id: referenceId, sourceName, position });
      statements.push(c.env.DB.prepare("INSERT INTO image_references(id,job_id,position,source_name) VALUES(?,?,?,?)").bind(referenceId, id, position, sourceName));
    });
    await c.env.DB.batch(statements);
    return c.json({ id, status: "draft", taskType, references }, 201);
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
    const job = await c.env.DB.prepare("SELECT id,status,task_type FROM jobs WHERE id=? AND owner_id=?").bind(id, c.get("owner")).first<{ status: string; task_type: TaskKind }>();
    if (!job) return c.json({ error: "not-found" }, 404);
    if (job.status !== "draft") return c.json({ error: "not-draft" }, 409);
    if (job.task_type === "image_reference_edit") {
      const missing = await c.env.DB.prepare("SELECT COUNT(*) AS count FROM image_references WHERE job_id=? AND asset_key IS NULL").bind(id).first<{ count: number }>();
      if (!missing || missing.count > 0) return c.json({ error: "assets-not-ready", missing: missing?.count }, 409);
    }
    const now = new Date().toISOString();
    await c.env.DB.prepare("UPDATE jobs SET status='queued',confirmed_at=?,updated_at=? WHERE id=? AND status='draft'").bind(now, now, id).run();
    return c.json({ id, status: "queued" });
  });
  app.post("/api/jobs", async (c) => {
    const input = await c.req.json<{ scenes: string[]; keepReplacement?: boolean; conflictStrategy?: string }>();
    if (!Array.isArray(input.scenes) || input.scenes.length === 0) return c.json({ error: "scenes-required" }, 400);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const createdScenes: Array<{ id: string; sourceName: string }> = [];
    const statements: D1PreparedStatement[] = [
      c.env.DB.prepare("INSERT INTO jobs(id,status,owner_id,keep_replacement,conflict_strategy,created_at,updated_at) VALUES(?,?,?,?,?,?,?)")
        .bind(id, "draft", c.get("owner"), input.keepReplacement ? 1 : 0, input.conflictStrategy ?? "resume", now, now),
    ];
    input.scenes.forEach((sourceName, position) => {
      const sceneId = crypto.randomUUID();
      createdScenes.push({ id: sceneId, sourceName });
      statements.push(c.env.DB.prepare("INSERT INTO scenes(id,job_id,position,source_name,group_name) VALUES(?,?,?,?,?)")
        .bind(sceneId, id, position, sourceName, safeGroupName(sourceName)));
      buildScenePlan(sourceName, !!input.keepReplacement).forEach((step, stepIndex) => {
        statements.push(c.env.DB.prepare("INSERT INTO steps(id,job_id,scene_id,step_index,kind,output_name) VALUES(?,?,?,?,?,?)")
          .bind(crypto.randomUUID(), id, sceneId, stepIndex, step.kind, step.outputName));
      });
    });
    await c.env.DB.batch(statements);
    return c.json({ id, status: "draft", sceneCount: input.scenes.length, scenes: createdScenes }, 201);
  });

  app.put("/api/jobs/:id/assets/:scope/:assetId", async (c) => {
    const { id, scope, assetId } = c.req.param();
    if (!['main', 'scene'].includes(scope)) return c.json({ error: "bad-scope" }, 400);
    const key = `jobs/${id}/inputs/${scope}/${assetId}`;
    const bytes = await c.req.arrayBuffer();
    if (bytes.byteLength > 25 * 1024 * 1024) return c.json({ error: "image-too-large", limit: "25 MiB" }, 413);
    await c.env.ASSETS_KV.put(key, bytes, { expirationTtl: 86400, metadata: { contentType: c.req.header("content-type") ?? "application/octet-stream" } });
    if (scope === "main") {
      await c.env.DB.prepare("UPDATE jobs SET main_asset_key=?,updated_at=? WHERE id=?").bind(key, new Date().toISOString(), id).run();
    } else {
      await c.env.DB.prepare("UPDATE scenes SET source_asset_key=? WHERE id=? AND job_id=?").bind(key, assetId, id).run();
    }
    return c.json({ key });
  });

  app.post("/api/jobs/:id/confirm", async (c) => {
    const id = c.req.param("id");
    const missing = await c.env.DB.prepare("SELECT (SELECT COUNT(*) FROM jobs WHERE id=? AND main_asset_key IS NULL) + (SELECT COUNT(*) FROM scenes WHERE job_id=? AND source_asset_key IS NULL) AS count").bind(id, id).first<{ count: number }>();
    if (!missing || missing.count > 0) return c.json({ error: "assets-not-ready", missing: missing?.count }, 409);
    await c.env.DB.prepare("UPDATE jobs SET status='queued',confirmed_at=?,updated_at=? WHERE id=? AND status='draft'").bind(new Date().toISOString(), new Date().toISOString(), id).run();
    return c.json({ id, status: "queued" });
  });

  app.post("/api/jobs/:id/:action", async (c) => {
    const action = c.req.param("action");
    const status = action === "pause" ? "paused" : action === "resume" ? "queued" : action === "stop" ? "stopped" : null;
    if (!status) return c.json({ error: "unknown-action" }, 404);
    await c.env.DB.prepare("UPDATE jobs SET status=?,updated_at=? WHERE id=?").bind(status, new Date().toISOString(), c.req.param("id")).run();
    return c.json({ status });
  });

  app.get("/api/jobs/:id", async (c) => {
    const job = await c.env.DB.prepare("SELECT * FROM jobs WHERE id=?").bind(c.req.param("id")).first();
    if (!job) return c.json({ error: "not-found" }, 404);
    const steps = await c.env.DB.prepare("SELECT steps.*,scenes.source_name,scenes.group_name FROM steps JOIN scenes ON scenes.id=steps.scene_id WHERE steps.job_id=? ORDER BY scenes.position,steps.step_index").bind(c.req.param("id")).all();
    return c.json({ job, steps: steps.results });
  });

  app.get("/api/jobs/:jobId/results/:stepId", async (c) => {
    const row = await c.env.DB.prepare("SELECT result_asset_key,output_name FROM steps WHERE id=? AND job_id=? AND status='succeeded'").bind(c.req.param("stepId"), c.req.param("jobId")).first<{ result_asset_key: string; output_name: string }>();
    if (!row) return c.json({ error: "not-found" }, 404);
    const object = await c.env.ASSETS_KV.getWithMetadata<{ contentType?: string }>(row.result_asset_key, "stream");
    if (!object.value) return c.json({ error: "not-found-or-expired" }, 404);
    return new Response(object.value, { headers: { "content-type": object.metadata?.contentType ?? "image/png", "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(row.output_name)}`, "cache-control": "private, max-age=300", "x-result-retention": "24-hours" } });
  });

  app.post("/api/bridge/claim", async (c) => {
    const now = new Date(); const nowIso = now.toISOString(); const leaseUntil = new Date(now.getTime() + 60_000).toISOString(); const claimToken = crypto.randomUUID();
    const claimed = await c.env.DB.prepare("UPDATE steps SET status='claimed',started_at=COALESCE(started_at,?),claimed_at=?,lease_until=?,claim_token=?,terminal_token=NULL,terminal_outcome=NULL WHERE id=(SELECT steps.id FROM steps JOIN scenes ON scenes.id=steps.scene_id JOIN jobs ON jobs.id=steps.job_id WHERE (steps.status='pending' OR (steps.status='claimed' AND steps.lease_until<?)) AND jobs.status IN ('queued','running') AND (jobs.task_type IN ('image_generation','image_reference_edit') OR steps.kind='replace' OR EXISTS(SELECT 1 FROM steps replacement WHERE replacement.scene_id=steps.scene_id AND replacement.kind='replace' AND replacement.status='succeeded')) ORDER BY jobs.created_at,scenes.position,steps.step_index LIMIT 1) AND (status='pending' OR (status='claimed' AND lease_until<?)) RETURNING id,job_id").bind(nowIso,nowIso,leaseUntil,claimToken,nowIso,nowIso).first<{ id: string; job_id: string }>();
    if (!claimed) return c.json({ step: null });
    const step = await c.env.DB.prepare("SELECT steps.*,scenes.source_asset_key,jobs.main_asset_key,jobs.task_type,jobs.prompt,jobs.model,jobs.image_ratio,(SELECT result_asset_key FROM steps replacement WHERE replacement.scene_id=steps.scene_id AND replacement.kind='replace' AND replacement.status='succeeded') AS replacement_asset_key FROM steps JOIN scenes ON scenes.id=steps.scene_id JOIN jobs ON jobs.id=steps.job_id WHERE steps.id=?").bind(claimed.id).first<Record<string, unknown>>();
    if (!step) return c.json({ step: null });
    await c.env.DB.prepare("UPDATE jobs SET status='running',updated_at=? WHERE id=?").bind(nowIso, claimed.job_id).run();
    if (step.task_type === "image_generation" || step.task_type === "image_reference_edit") {
      const payload: Record<string, unknown> = { id: step.id, jobId: step.job_id, claimToken: step.claim_token, leaseUntil: step.lease_until, taskType: step.task_type, prompt: step.prompt, model: step.model, ratio: step.image_ratio, outputName: step.output_name };
      if (step.task_type === "image_reference_edit") { const refs = await c.env.DB.prepare("SELECT asset_key FROM image_references WHERE job_id=? ORDER BY position").bind(step.job_id).all<{ asset_key: string }>(); payload.referenceAssetKeys = refs.results.map((reference) => reference.asset_key); }
      return c.json({ step: payload });
    }
    return c.json({ step: { ...step, claimToken: step.claim_token, leaseUntil: step.lease_until, taskType: "sofa_pipeline" } });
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
    await c.env.ASSETS_KV.put(key,bytes,{expirationTtl:86400,metadata:{contentType:"image/png"}});
    const update=await c.env.DB.prepare("UPDATE steps SET status='succeeded',result_asset_key=?,error=NULL,finished_at=?,terminal_token=?,terminal_outcome='succeeded',lease_until=NULL WHERE id=? AND status='claimed' AND claim_token=?").bind(key,new Date().toISOString(),token,id,token).run();
    if((update.meta?.changes??0)!==1){const stored=await c.env.DB.prepare("SELECT job_id,terminal_token,terminal_outcome,result_asset_key FROM steps WHERE id=?").bind(id).first<{job_id:string;terminal_token:string|null;terminal_outcome:string|null;result_asset_key:string|null}>();if(stored?.terminal_token===token&&stored.terminal_outcome==="succeeded"){await reconcileJob(c.env,stored.job_id);return c.json({key:stored.result_asset_key,duplicate:true})}if(stored?.result_asset_key!==key)await c.env.ASSETS_KV.delete(key);return c.json({error:"stale-or-conflicting-claim"},409)}
    await reconcileJob(c.env,step.job_id); return c.json({key});
  });  app.post("/api/bridge/steps/:id/fail", async (c) => {
    const id=c.req.param("id"),token=c.req.header("X-Claim-Token");
    let body:unknown;try{body=await c.req.json()}catch{return c.json({error:"invalid-json"},400)}
    if(!body||typeof body!=="object"||Array.isArray(body)||typeof (body as {error?:unknown}).error!=="string")return c.json({error:"invalid-error"},400);
    if(!token)return c.json({error:"claim-token-required"},409);if(token.length>128)return c.json({error:"invalid-claim-token"},400);
    const current=await c.env.DB.prepare("SELECT job_id,scene_id,kind,status,claim_token,terminal_token,terminal_outcome,retry_count FROM steps WHERE id=?").bind(id).first<{job_id:string;scene_id:string;kind:string;status:string;claim_token:string;terminal_token:string|null;terminal_outcome:string|null;retry_count:number}>();
    if(current?.terminal_token===token && (current.terminal_outcome==='failed'||current.terminal_outcome==='pending')){await reconcileJob(c.env,current.job_id,current.terminal_outcome==='pending');return c.json({accepted:true,duplicate:true})}
    if(!current||current.status!=='claimed'||current.claim_token!==token)return c.json({error:"stale-or-conflicting-claim"},409);
    const error=(body as {error:string}).error.slice(0,1000),now=new Date().toISOString();
    const update=await c.env.DB.prepare("UPDATE steps SET status=CASE WHEN retry_count<1 THEN 'pending' ELSE 'failed' END,retry_count=retry_count+1,error=?,finished_at=CASE WHEN retry_count>=1 THEN ? ELSE NULL END,terminal_token=?,terminal_outcome=CASE WHEN retry_count<1 THEN 'pending' ELSE 'failed' END,lease_until=NULL WHERE id=? AND status='claimed' AND claim_token=?").bind(error,now,token,id,token).run();
    if((update.meta?.changes??0)!==1)return c.json({error:"stale-or-conflicting-claim"},409);const retryable=Number(current.retry_count)<1;if(!retryable&&current.kind==="replace")await c.env.DB.prepare("UPDATE steps SET status='skipped',error='prerequisite-replace-failed',finished_at=? WHERE scene_id=? AND status='pending'").bind(now,current.scene_id).run();await reconcileJob(c.env,current.job_id,retryable);return c.json({accepted:true});
  });  return app;
}









