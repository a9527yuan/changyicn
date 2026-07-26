export type TaskDeletionEnv = {
  DB: D1Database;
  ASSETS_KV: KVNamespace;
};

export type DeleteTaskResult =
  | { kind: "deleted"; id: string }
  | { kind: "not-found" }
  | { kind: "asset-cleanup-failed"; message: string };

type AssetRow = { asset_key: string | null };
type OwnedJob = { id: string; main_asset_key: string | null };

export async function deleteOwnedTask(env: TaskDeletionEnv, id: string, owner: string): Promise<DeleteTaskResult> {
  const job = await env.DB
    .prepare("SELECT id,main_asset_key FROM jobs WHERE id=? AND owner_id=?")
    .bind(id, owner)
    .first<OwnedJob>();
  if (!job) return { kind: "not-found" };

  const now = new Date().toISOString();
  const stopped = await env.DB
    .prepare("UPDATE jobs SET status='stopped',stopped_at=?,updated_at=? WHERE id=? AND owner_id=?")
    .bind(now, now, id, owner)
    .run();
  if ((stopped.meta?.changes ?? 0) !== 1) return { kind: "not-found" };

  await env.DB
    .prepare("UPDATE steps SET status='failed',error='task-deleted',finished_at=?,claim_token=NULL,lease_until=NULL WHERE job_id=? AND status='claimed'")
    .bind(now, id)
    .run();

  const [sceneAssets, supportAssets, imageAssets, resultAssets] = await Promise.all([
    env.DB.prepare("SELECT source_asset_key AS asset_key FROM scenes WHERE job_id=? AND source_asset_key IS NOT NULL").bind(id).all<AssetRow>(),
    env.DB.prepare("SELECT asset_key FROM job_support_references WHERE job_id=? AND asset_key IS NOT NULL").bind(id).all<AssetRow>(),
    env.DB.prepare("SELECT asset_key FROM image_references WHERE job_id=? AND asset_key IS NOT NULL").bind(id).all<AssetRow>(),
    env.DB.prepare("SELECT result_asset_key AS asset_key FROM steps WHERE job_id=? AND result_asset_key IS NOT NULL").bind(id).all<AssetRow>(),
  ]);
  const assetKeys = new Set<string>();
  if (job.main_asset_key) assetKeys.add(job.main_asset_key);
  for (const row of [...sceneAssets.results, ...supportAssets.results, ...imageAssets.results, ...resultAssets.results]) {
    if (row.asset_key) assetKeys.add(row.asset_key);
  }

  try {
    for (const key of assetKeys) await env.ASSETS_KV.delete(key);
  } catch {
    return { kind: "asset-cleanup-failed", message: "任务文件清理失败，请稍后重试" };
  }

  await env.DB.batch([
    env.DB.prepare("DELETE FROM quota_ledger WHERE job_id=?").bind(id),
    env.DB.prepare("DELETE FROM job_support_references WHERE job_id=?").bind(id),
    env.DB.prepare("DELETE FROM image_references WHERE job_id=?").bind(id),
    env.DB.prepare("DELETE FROM steps WHERE job_id=?").bind(id),
    env.DB.prepare("DELETE FROM scenes WHERE job_id=?").bind(id),
    env.DB.prepare("DELETE FROM jobs WHERE id=? AND owner_id=?").bind(id, owner),
  ]);
  return { kind: "deleted", id };
}
