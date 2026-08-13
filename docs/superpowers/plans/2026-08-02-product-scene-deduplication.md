# Product and Scene Deduplication Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prevent duplicate sofa wash work by allowing exactly one scene record for each owner, byte-identical main product, and byte-identical scene image while still creating work for newly added scenes.

**Architecture:** The browser sends SHA-256 values it already computes. D1 reserves each owner/product/scene triple in a unique mapping table, the upload endpoints verify the declared hashes against actual bytes, and the UI uploads only newly reserved scenes while linking duplicates to their existing tasks.

**Tech Stack:** React 19, TypeScript, Hono Worker, Cloudflare D1/KV, Vitest, Python migration verification.

---

### Task 1: Add persistent product-scene uniqueness

**Files:**
- Create: `migrations/0011_product_scene_deduplication.sql`
- Modify: `bridge/tests/test_database_migration.py`

- [ ] **Step 1: Write a failing migration test**

Add a test that applies all migrations and asserts:

```python
self.assertIn("main_asset_hash", job_columns)
self.assertIn("source_asset_hash", scene_columns)
self.assertEqual(
    ["owner_id", "product_hash", "scene_hash"],
    unique_index_columns(connection, "wash_scene_uniques"),
)
```

Also insert one mapping, verify a duplicate triple raises `sqlite3.IntegrityError`, delete its job, and verify the same triple can then be inserted again.

- [ ] **Step 2: Run the migration test and verify RED**

```powershell
python -m unittest bridge.tests.test_database_migration
```

Expected: failure because migration `0011` and the new columns/table do not exist.

- [ ] **Step 3: Create the migration**

```sql
ALTER TABLE jobs ADD COLUMN main_asset_hash TEXT;
ALTER TABLE scenes ADD COLUMN source_asset_hash TEXT;

CREATE TABLE wash_scene_uniques (
  owner_id TEXT NOT NULL REFERENCES principals(id) ON DELETE CASCADE,
  product_hash TEXT NOT NULL CHECK(length(product_hash)=64),
  scene_hash TEXT NOT NULL CHECK(length(scene_hash)=64),
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY(owner_id, product_hash, scene_hash),
  UNIQUE(scene_id)
);

CREATE INDEX wash_scene_uniques_job_idx ON wash_scene_uniques(job_id);
```

- [ ] **Step 4: Run the migration test and verify GREEN**

```powershell
python -m unittest bridge.tests.test_database_migration
```

Expected: all migration tests pass.

- [ ] **Step 5: Commit**

```powershell
git add migrations/0011_product_scene_deduplication.sql bridge/tests/test_database_migration.py
git commit -m "feat: add product-scene uniqueness schema"
```

### Task 2: Extend the batch API contract with exact hashes

**Files:**
- Modify: `src/web/workbench/types.ts`
- Modify: `src/web/lib/workbench-api.test.ts`
- Modify: `src/worker/router.ts`
- Modify: `src/worker/router.test.ts`

- [ ] **Step 1: Write failing API validation tests**

Cover invalid product hashes, invalid scene hashes, duplicate hashes inside one request, and a valid request shaped as:

```ts
{
  productHash: "a".repeat(64),
  scenes: [
    { name: "20.png", hash: "b".repeat(64) },
    { name: "31.png", hash: "c".repeat(64) },
  ],
  keepReplacement: true,
  submitKey: "wash-1",
  displayName: "批量洗图",
  model: "gpt-image-2",
  supportReferences: [],
  conflictStrategy: "resume",
}
```

Expect malformed hashes to return `400 bad-image-hash` and same-request duplicate scene hashes to return `400 duplicate-scene-hash`.

- [ ] **Step 2: Run focused tests and verify RED**

```powershell
npm.cmd exec vitest run -- src/worker/router.test.ts src/web/lib/workbench-api.test.ts
```

Expected: the current string-only scene contract fails.

- [ ] **Step 3: Add explicit contract types**

```ts
export type HashedSceneInput = { name: string; hash: string };
export type CreateBatchJobInput = {
  productHash: string;
  scenes: HashedSceneInput[];
  keepReplacement: true;
  submitKey: string;
  displayName: string;
  model: string;
  customInstructions?: string;
  supportReferences: string[];
  conflictStrategy: "resume";
};

export type DuplicateBatchScene = {
  hash: string;
  sourceName: string;
  jobId: string;
  sceneId: string;
  jobStatus: string;
};
```

- [ ] **Step 4: Validate hashes in the Worker**

Use `const SHA256 = /^[0-9a-f]{64}$/;`, normalize names only, preserve hashes exactly, and keep the legacy string-array branch for old clients.

- [ ] **Step 5: Run focused tests and verify GREEN**

Run the command from Step 2. Expected: all focused tests pass.

- [ ] **Step 6: Commit**

```powershell
git add src/web/workbench/types.ts src/web/lib/workbench-api.test.ts src/worker/router.ts src/worker/router.test.ts
git commit -m "feat: accept exact product and scene hashes"
```

### Task 3: Reserve only new product-scene combinations

**Files:**
- Modify: `src/worker/router.ts`
- Modify: `src/worker/router.test.ts`

- [ ] **Step 1: Write failing overlap and concurrency tests**

Test these outcomes:

```ts
// Existing: product A + scenes 1..30
// Submitted: product A + scenes 20..40
expect(body.newScenes).toHaveLength(10);
expect(body.duplicateScenes).toHaveLength(11);
expect(createdStepCount).toBe(10 * 5);
```

Also verify reordered scene inputs dedupe, a different product hash creates all scenes, and two concurrent requests for the same triple produce one reservation.

- [ ] **Step 2: Run tests and verify RED**

```powershell
npm.cmd exec vitest run -- src/worker/router.test.ts
```

- [ ] **Step 3: Implement reservation inside job creation**

For each hashed scene, query `wash_scene_uniques` by owner/product/scene. Return existing rows as duplicates. Create one job only when at least one scene is new; insert its `jobs`, `scenes`, `steps`, and uniqueness rows in D1 batches. On a unique race, read the winning row and return it as a duplicate instead of creating steps.

The response must be:

```ts
{
  id: newJobId ?? null,
  status: newJobId ? "draft" : "duplicate",
  sceneCount: newScenes.length,
  newScenes,
  duplicateScenes,
  references,
}
```

Quota deduction must use `newScenes.length * 5`, never the submitted scene count.

- [ ] **Step 4: Run tests and verify GREEN**

Run the command from Step 2. Expected: overlap, reorder, different-product, concurrency, and quota tests pass.

- [ ] **Step 5: Commit**

```powershell
git add src/worker/router.ts src/worker/router.test.ts
git commit -m "feat: reserve only new wash scenes"
```

### Task 4: Verify uploaded bytes match declared hashes

**Files:**
- Modify: `src/worker/router.ts`
- Modify: `src/worker/router.test.ts`

- [ ] **Step 1: Write failing upload verification tests**

Upload bytes whose SHA-256 differs from the reserved product or scene hash and expect `409 image-hash-mismatch` with no KV object and no asset-key update. Upload matching bytes and expect success.

- [ ] **Step 2: Run focused tests and verify RED**

```powershell
npm.cmd exec vitest run -- src/worker/router.test.ts
```

- [ ] **Step 3: Verify before KV write**

Compute `await sha256(bytes)` after the existing 25 MiB check. For `main`, compare against `jobs.main_asset_hash`; for `scene`, compare against `scenes.source_asset_hash`. Reject mismatches before `ASSETS_KV.put`.

- [ ] **Step 4: Run focused tests and verify GREEN**

Run the command from Step 2. Expected: matching uploads pass and mismatches produce no writes.

- [ ] **Step 5: Commit**

```powershell
git add src/worker/router.ts src/worker/router.test.ts
git commit -m "fix: verify wash upload hashes"
```

### Task 5: Upload only new scenes and show duplicate counts

**Files:**
- Modify: `src/web/workbench/WashStudio.tsx`
- Modify: `src/web/workbench/WashStudio.test.tsx`
- Modify: `src/web/workbench/types.ts`

- [ ] **Step 1: Write failing UI tests**

Use a response containing 10 `newScenes` and 11 `duplicateScenes`. Assert:

```ts
expect(screen.getByText("重复 11 张，新增 10 张")).toBeInTheDocument();
expect(api.uploadBatchScene).toHaveBeenCalledTimes(10);
```

For an all-duplicate response, assert no upload or confirm call occurs and links to existing task IDs render. Keep the existing double-click test asserting one create call.

- [ ] **Step 2: Run tests and verify RED**

```powershell
npm.cmd exec vitest run -- src/web/workbench/WashStudio.test.tsx
```

- [ ] **Step 3: Send hashes and apply the mixed contract**

Change `createInput` to send:

```ts
productHash: current.product!.hash,
scenes: current.scenes
  .filter((asset) => asset.selected !== false)
  .map((asset) => ({ name: asset.name, hash: asset.hash })),
```

Map returned `newScenes` to local assets by hash, upload only those assets, show duplicate/new counts, and skip confirm when `id` is null.

- [ ] **Step 4: Run UI tests and verify GREEN**

Run the command from Step 2. Expected: all WashStudio tests pass.

- [ ] **Step 5: Commit**

```powershell
git add src/web/workbench/WashStudio.tsx src/web/workbench/WashStudio.test.tsx src/web/workbench/types.ts
git commit -m "feat: skip duplicate wash scenes in UI"
```

### Task 6: Full verification and production rollout

**Files:**
- Modify only if tests reveal a directly related regression.

- [ ] **Step 1: Run all verification**

```powershell
python -m unittest discover -s bridge/tests -p "test_*.py"
npm.cmd exec vitest run -- --exclude ".worktrees/**"
npm.cmd run build
```

Expected: all Python and frontend tests pass and the production build succeeds.

- [ ] **Step 2: Apply remote migration and deploy**

```powershell
npx.cmd wrangler d1 migrations apply changyicn-sofa-pipeline --remote
npx.cmd wrangler deploy
```

Expected: migration `0011` applies once and deployment completes for `app.changyicn.com`.

- [ ] **Step 3: Production smoke test**

Submit one product with two scenes, then resubmit the same product with one repeated and one new scene. Expected: the second submission reports one duplicate and one new scene, and only five new steps are inserted.

- [ ] **Step 4: Handle the two current duplicates**

After confirming the production dedupe behavior, pause the later duplicate `afaf9b2a-1295-4434-ab00-0592f9350a34`; keep `808d8744-e511-4fcc-a1cb-09155b6a5d4f` and preserve all generated results.

