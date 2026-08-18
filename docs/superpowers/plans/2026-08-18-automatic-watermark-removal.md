# Automatic Watermark Removal Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an authenticated, 200-image automatic watermark-removal workflow to the existing Changyi workbench while removing the free-generation navigation entry and preserving historical tasks.

**Architecture:** Add `watermark_removal` as a first-class job type in the existing jobs/scenes/steps model. A focused React upload page creates a draft, uploads one private source per scene, and confirms the job; the existing bridge claims one step per image, calls the current image-edit route with a fixed watermark-removal prompt, restores the source dimensions/format, and posts the result into the existing task/result pipeline.

**Tech Stack:** React, TypeScript, Vite, Hono on Cloudflare Workers, D1, KV, Vitest/Testing Library, Python, Pillow, pytest, existing local image bridge.

---

## File map

- Create `migrations/0012_watermark_removal_jobs.sql`: expand the D1 task-type constraint without losing current columns or data.
- Modify `src/shared/contracts.ts`: add the discriminated bridge claim for watermark removal.
- Modify `src/web/workbench/types.ts`: add the route, task type, and create-job contracts.
- Modify `src/web/lib/workbench-api.ts`: add create/upload/confirm calls for watermark jobs.
- Create `src/web/workbench/WatermarkRemovalPage.tsx`: own selection, validation, upload and confirmation UI.
- Create `src/web/workbench/WatermarkRemovalPage.test.tsx`: cover 200-file boundary, validation and submission.
- Modify `src/web/workbench/WorkbenchApp.tsx` and its tests: add the route/nav and keep free generation absent.
- Modify `src/web/workbench/workbench.css`: style the focused upload page using existing tokens.
- Modify `src/worker/router.ts`: add authenticated watermark routes, claims, results, retry and task filters.
- Create `src/worker/watermark-routes.test.ts`: route, ownership, 200-file, idempotency and claim coverage.
- Modify `bridge/prompts.py`: provide a fixed, non-overridable watermark-removal prompt.
- Modify `bridge/runner.py`: validate and process `watermark_removal` claims.
- Modify `bridge/image_preprocessing.py`: inspect source metadata and restore output dimensions/format.
- Create `bridge/tests/test_watermark_removal.py`: prompt, validation, processing and format restoration coverage.
- Modify task/result tests where task-type unions or labels are exhaustive.

### Task 1: Expand contracts and D1 schema

**Files:**
- Create: `migrations/0012_watermark_removal_jobs.sql`
- Modify: `src/shared/contracts.ts`
- Modify: `src/web/workbench/types.ts`
- Test: `bridge/tests/test_database_migration.py`

- [ ] **Step 1: Write failing contract and migration tests**

Add a migration test that applies every migration to an empty SQLite database, inserts one job of each existing task type plus `watermark_removal`, and asserts all four rows remain. Add TypeScript compile fixtures that construct:

```ts
const claim: BridgeClaim = {
  id: "step-1", jobId: "job-1", claimToken: "token",
  taskType: "watermark_removal", sourceAssetKey: "jobs/job-1/inputs/scene-1",
  sourceName: "详情图01.jpg", sourceType: "image/jpeg",
  sourceWidth: 1200, sourceHeight: 1600, outputName: "详情图01.jpg",
};
```

- [ ] **Step 2: Run the tests and verify failure**

Run: `python -m pytest bridge/tests/test_database_migration.py -q && npm test -- --run src/worker/image-routes.test.ts`

Expected: migration rejects `watermark_removal` and TypeScript does not yet accept the new discriminant.

- [ ] **Step 3: Add the migration and shared types**

Create migration `0012_watermark_removal_jobs.sql` using the established `PRAGMA defer_foreign_keys = ON` + `*_fixed` table rebuild pattern from `0005_repair_multi_output_schema.sql`. Copy the complete current `jobs`, `scenes`, `steps`, and `image_references` schemas after migrations 0001–0011; change only the jobs constraint to:

```sql
task_type TEXT NOT NULL DEFAULT 'sofa_pipeline'
  CHECK (task_type IN ('sofa_pipeline','image_generation','image_reference_edit','watermark_removal'))
```

Copy all rows, recreate every current index, run `PRAGMA foreign_key_check`, and do not drop any current column. Extend unions exactly:

```ts
export type TaskKind = "sofa_pipeline" | "image_generation" | "image_reference_edit" | "watermark_removal";

export type WatermarkRemovalClaim = {
  id: string; jobId: string; claimToken: string; taskType: "watermark_removal";
  sourceAssetKey: string; sourceName: string; sourceType: "image/jpeg" | "image/png" | "image/webp";
  sourceWidth: number; sourceHeight: number; outputName: string;
};
```

Add `"watermark"` to `NavPage`, add `"watermark_removal"` to `TaskType`, and define `CreateWatermarkJobInput`, `CreatedWatermarkJob`, and `WatermarkSource` with names, media types, widths, and heights.

- [ ] **Step 4: Run migration, type and existing database tests**

Run: `python -m pytest bridge/tests/test_database_migration.py -q && npm run typecheck`

Expected: PASS; all legacy job types and `watermark_removal` insert successfully.

- [ ] **Step 5: Commit**

```bash
git add migrations/0012_watermark_removal_jobs.sql src/shared/contracts.ts src/web/workbench/types.ts bridge/tests/test_database_migration.py
git commit -m "feat: add watermark removal task contracts"
```

### Task 2: Add authenticated Worker lifecycle routes

**Files:**
- Modify: `src/worker/router.ts`
- Create: `src/worker/watermark-routes.test.ts`
- Modify: `src/worker/router.tasks.test.ts`
- Modify: `src/worker/task-deletion.test.ts`

- [ ] **Step 1: Write failing lifecycle tests**

Test these exact behaviors through `createApp().request()`:

```ts
POST /api/watermark-jobs
{ "displayName":"商品图去水印", "sources":[
  {"name":"详情图01.jpg","type":"image/jpeg","width":1200,"height":1600}
]}
```

Expect `201`, a draft job, one scene, one pending `watermark` step, and a private upload identifier. Test all three logged-in actor kinds, unauthenticated `401`, 200 sources accepted, 201 rejected, invalid type rejected, cross-owner upload/confirm rejected, missing upload blocks confirm, and repeated confirm is idempotent.

- [ ] **Step 2: Run tests to verify failure**

Run: `npm test -- --run src/worker/watermark-routes.test.ts`

Expected: FAIL with missing `/api/watermark-jobs` routes.

- [ ] **Step 3: Implement focused route helpers and endpoints**

Add constants and strict validation:

```ts
const WATERMARK_MAX_FILES = 200;
const WATERMARK_MAX_BYTES = 25 * 1024 * 1024;
const WATERMARK_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
```

Implement:

- `POST /api/watermark-jobs` to create the draft and stable scene/step IDs.
- `PUT /api/watermark-jobs/:id/sources/:sceneId` to enforce ownership, draft state, media type, `content-length`/stream limit, and store at `jobs/{jobId}/inputs/watermark/{sceneId}`.
- `POST /api/watermark-jobs/:id/confirm` to verify every scene has its asset, then queue exactly once.
- Extend task filters, result filters, task detail, retry and deletion paths to include `watermark_removal`.
- Extend bridge claim selection and return:

```ts
{
  id, jobId, claimToken, leaseUntil, taskType: "watermark_removal",
  sourceAssetKey, sourceName, sourceType, sourceWidth, sourceHeight, outputName,
}
```

Add nullable `source_type TEXT`, `source_width INTEGER`, and `source_height INTEGER` columns to the rebuilt `scenes_fixed` schema in migration 0012, copy legacy rows with null values, and require non-null validated values for watermark-removal scenes. Update the migration test accordingly.

- [ ] **Step 4: Run focused and regression tests**

Run: `npm test -- --run src/worker/watermark-routes.test.ts src/worker/router.tasks.test.ts src/worker/task-deletion.test.ts src/worker/image-routes.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/worker/router.ts src/worker/watermark-routes.test.ts src/worker/router.tasks.test.ts src/worker/task-deletion.test.ts migrations/0012_watermark_removal_jobs.sql
git commit -m "feat: add watermark removal job routes"
```

### Task 3: Add the workbench API and upload page

**Files:**
- Modify: `src/web/lib/workbench-api.ts`
- Modify: `src/web/lib/workbench-api.test.ts`
- Create: `src/web/workbench/WatermarkRemovalPage.tsx`
- Create: `src/web/workbench/WatermarkRemovalPage.test.tsx`
- Modify: `src/web/workbench/workbench.css`

- [ ] **Step 1: Write failing API and UI tests**

Cover API paths and `X-Changyi-Request`; render the page with a fake API and verify:

- accepts JPG/PNG/WebP;
- rejects 201 files, unsupported types and files above 25 MiB;
- shows selected count and per-file errors;
- disables submission while bridge is offline;
- creates one draft, uploads with bounded concurrency, confirms once, and calls `onOpenTask(job.id)`;
- upload failure keeps failed files visible and allows retry without creating another draft.

- [ ] **Step 2: Run tests to verify failure**

Run: `npm test -- --run src/web/lib/workbench-api.test.ts src/web/workbench/WatermarkRemovalPage.test.tsx`

Expected: FAIL because the API methods and component do not exist.

- [ ] **Step 3: Implement API methods**

Add:

```ts
createWatermarkJob(input, signal)
uploadWatermarkSource(jobId, sceneId, file, signal)
confirmWatermarkJob(jobId, signal)
```

Use `/watermark-jobs`, `/watermark-jobs/:id/sources/:sceneId`, and `/watermark-jobs/:id/confirm`. Preserve the file `Content-Type` and reuse the existing request/auth/error behavior.

- [ ] **Step 4: Implement the focused page**

Create a single-purpose page with drag/drop, file picker, file list, clear/remove, bridge status, authorization notice and submit button. Read dimensions with `createImageBitmap` (fall back to an `Image` object), revoke every temporary URL, and upload at a maximum concurrency of three. Do not import or render `GenerateStudio` or `FreeStudioPanel`.

- [ ] **Step 5: Run focused tests**

Run: `npm test -- --run src/web/lib/workbench-api.test.ts src/web/workbench/WatermarkRemovalPage.test.tsx`

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/web/lib/workbench-api.ts src/web/lib/workbench-api.test.ts src/web/workbench/WatermarkRemovalPage.tsx src/web/workbench/WatermarkRemovalPage.test.tsx src/web/workbench/workbench.css
git commit -m "feat: add watermark removal upload page"
```

### Task 4: Wire navigation, tasks and downloads

**Files:**
- Modify: `src/web/workbench/WorkbenchApp.tsx`
- Modify: `src/web/workbench/WorkbenchApp.test.tsx`
- Modify: `src/web/workbench/TaskCenter.tsx`
- Modify: `src/web/workbench/TaskCenter.test.tsx`
- Modify: `src/web/workbench/ResultLibrary.tsx`
- Modify: `src/web/workbench/ResultLibrary.test.tsx`

- [ ] **Step 1: Write failing routing and labeling tests**

Assert `#/watermark` maps to the new page; navigation contains “批量替换”, “自动去水印”, and “任务结果”; it contains no “自由生图”; clicking the new item renders `WatermarkRemovalPage`. Assert watermark tasks display “自动去水印”, retain original `sourceName`, allow existing single/ZIP downloads, and retry through the image-style retry endpoint.

- [ ] **Step 2: Run tests to verify failure**

Run: `npm test -- --run src/web/workbench/WorkbenchApp.test.tsx src/web/workbench/TaskCenter.test.tsx src/web/workbench/ResultLibrary.test.tsx`

Expected: FAIL on the missing route and task label.

- [ ] **Step 3: Implement navigation and result integration**

Add `#/watermark`, render the page, and use the approved three-entry navigation. Keep existing infinite-canvas admin behavior only if it is still a separate current requirement; do not expose free generation. Extend exhaustive task-label maps with:

```ts
watermark_removal: "自动去水印"
```

Route watermark retry through `/image-jobs/:jobId/steps/:stepId/retry` or generalize the endpoint name without changing legacy behavior. Reuse `stream-download.ts`; do not build a second ZIP implementation.

- [ ] **Step 4: Run focused tests and accessibility assertions**

Run: `npm test -- --run src/web/workbench/WorkbenchApp.test.tsx src/web/workbench/TaskCenter.test.tsx src/web/workbench/ResultLibrary.test.tsx src/web/lib/stream-download.test.ts`

Expected: PASS; nav has one `aria-current="page"`, upload errors use an `aria-live` region, and ZIP tests preserve order/stable duplicate naming.

- [ ] **Step 5: Commit**

```bash
git add src/web/workbench/WorkbenchApp.tsx src/web/workbench/WorkbenchApp.test.tsx src/web/workbench/TaskCenter.tsx src/web/workbench/TaskCenter.test.tsx src/web/workbench/ResultLibrary.tsx src/web/workbench/ResultLibrary.test.tsx
git commit -m "feat: integrate watermark removal workbench flow"
```

### Task 5: Process watermark claims in the local bridge

**Files:**
- Modify: `bridge/prompts.py`
- Modify: `bridge/runner.py`
- Modify: `bridge/image_preprocessing.py`
- Create: `bridge/tests/test_watermark_removal.py`

- [ ] **Step 1: Write failing bridge tests**

Test that validation requires source key/name/type/dimensions; `process_step` downloads exactly one asset; the fixed prompt contains “只移除水印” and prohibits changing non-watermark text, subject, composition and color; completion preserves JPEG/PNG/WebP and exact dimensions; invalid output fails rather than completing.

- [ ] **Step 2: Run tests to verify failure**

Run: `python -m pytest bridge/tests/test_watermark_removal.py -q`

Expected: FAIL because the task type and restoration helper are absent.

- [ ] **Step 3: Add the fixed prompt and restoration helper**

Add `WATERMARK_REMOVAL_PROMPT` as a constant, not user-editable. Add:

```py
def restore_image_output(data: bytes, *, source_type: str, width: int, height: int) -> bytes:
    # decode, EXIF-transpose, resize with LANCZOS only when required,
    # encode JPEG RGB quality=95, PNG preserving alpha, or WEBP quality=95
```

Reject unsupported types, non-positive dimensions, undecodable output and empty bytes.

- [ ] **Step 4: Process the new claim**

Extend `validate_step()` and `process_step()`:

```py
elif task == 'watermark_removal':
    source = client.download_asset(step['sourceAssetKey'])
    edited = render_image(client, [source], WATERMARK_REMOVAL_PROMPT, 'source', sofa_model)
    result = restore_image_output(edited, source_type=step['sourceType'], width=step['sourceWidth'], height=step['sourceHeight'])
```

Use existing heartbeat, completion, failure classification and claim-token handling unchanged.

- [ ] **Step 5: Run bridge tests**

Run: `python -m pytest bridge/tests -q`

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add bridge/prompts.py bridge/runner.py bridge/image_preprocessing.py bridge/tests/test_watermark_removal.py
git commit -m "feat: process automatic watermark removal claims"
```

### Task 6: Full verification and production rollout

**Files:**
- Modify only if verification exposes a defect.

- [ ] **Step 1: Run the complete local suite**

Run: `npm test && npm run typecheck && npm run build && python -m pytest bridge/tests -q`

Expected: every command exits 0.

- [ ] **Step 2: Verify the local D1 migration on a copied database**

Run `npx.cmd wrangler d1 migrations apply changyicn-sofa-pipeline --local`, then query `PRAGMA foreign_key_check; SELECT task_type,COUNT(*) FROM jobs GROUP BY task_type;`.

Expected: no foreign-key rows and legacy task counts remain present.

- [ ] **Step 3: Back up production D1 before mutation**

Export the remote D1 database to a new timestamped file under `backups/` and verify its size is greater than zero. Do not overwrite a prior backup.

- [ ] **Step 4: Apply migration and deploy**

Run: `npx.cmd wrangler d1 migrations apply changyicn-sofa-pipeline --remote`, then `npx.cmd wrangler deploy`.

Expected: migration 0012 succeeds, deployment prints a new Worker version, and custom domain remains `app.changyicn.com`.

- [ ] **Step 5: Perform non-billable smoke checks**

Verify login, `GET /api/health`, navigation, creation of an unconfirmed watermark draft, upload validation, task listing and historical results. Do not confirm a real AI job yet.

- [ ] **Step 6: Perform one authorized real-image smoke test**

After the user supplies an owned/authorized sample, confirm one watermark job, verify exact output dimensions/format/name, download it, and confirm the original remains unchanged.

- [ ] **Step 7: Final commit if rollout fixes were required**

If verification required a fix, stage the explicit files shown by `git diff --name-only` one at a time, excluding backups, `.superpowers/`, credentials, and unrelated user files, then run `git commit -m "fix: harden watermark removal rollout"`. If no fix was required, skip this commit.

## Self-review record

- Spec coverage: navigation, all-user access, 200-file limit, formats, 25 MiB limit, automatic detection, private storage, per-file retry, stop, original preservation, original naming/dimensions/format, ZIP download, 24-hour expiry and regression testing are mapped above.
- Scope: one cohesive vertical feature using existing infrastructure; no independent subsystem split is required.
- Type consistency: the stable discriminant is `watermark_removal`; the page route is `watermark`; Worker endpoints use `/api/watermark-jobs`; claim metadata names match TypeScript and Python.
- Placeholder scan: implementation decisions and exact expected behaviors are specified; rollout fixes are explicitly conditional and limited to defects discovered by verification.


