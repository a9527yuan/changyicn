# Stable Buyer Review Library And AI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every scene a varied, deterministic review from the owner's 2034-file library, refresh the old repeated automatic reviews without touching manual edits, and make the per-image AI action analyze the currently selected result image with a safe fallback.

**Architecture:** Keep the full owner library in the existing private D1 `buyer_review_templates` row rather than committing review contents to the public repository. Parse and deduplicate up to 2500 candidates, derive an image-safe subset for automatic assignment, and rotate that subset by job seed plus scene position so a batch receives no repeats while different jobs start at different offsets. The existing review endpoint remains the single write path; AI regeneration receives the selected step id, reads that owned result from KV, sends the image to a Cloudflare vision model, and leaves the current review unchanged on every failure.

**Tech Stack:** TypeScript, Hono, Cloudflare Workers AI/D1/KV, React, Vitest, Wrangler.

---

### Task 1: Large Review Library, Safe Selection, And Legacy Refresh

**Files:**
- Modify: `src/shared/buyer-review.ts`
- Modify: `src/shared/buyer-review.test.ts`
- Modify: `src/worker/router.ts`
- Modify: `src/worker/scene-review-routes.test.ts`

- [ ] **Step 1: Write failing shared-library tests**

Add tests proving that `parseBuyerReviewTemplate()` deduplicates and returns all 2034 valid entries instead of truncating at 500; `selectImageSafeBuyerReviews()` removes candidates containing logistics, customer-service, installation, unverifiable material, price, or after-sales claims; and `buildBuyerReview({ selectionSeed })` returns 120 distinct entries while another seed rotates the starting point.

```ts
const candidates = Array.from({ length: 2034 }, (_, index) => `第${index}条客厅沙发展示评价，整体搭配自然耐看。`);
expect(parseBuyerReviewTemplate([...candidates, candidates[0]].join("\n\n"))).toHaveLength(2034);
expect(selectImageSafeBuyerReviews(["客厅搭配自然耐看。", "物流很快，客服很好。"])).toEqual(["客厅搭配自然耐看。"]) ;
const batch = Array.from({ length: 120 }, (_, position) => buildBuyerReview({
  templateType: "general", position, sceneName: `${position}.png`, selectionSeed: "job-a", customCandidates: candidates,
}));
expect(new Set(batch)).toHaveLength(120);
expect(buildBuyerReview({ templateType: "general", position: 0, sceneName: "0.png", selectionSeed: "job-b", customCandidates: candidates })).not.toBe(batch[0]);
```

- [ ] **Step 2: Run the shared test and verify RED**

Run: `npm.cmd test -- --run src/shared/buyer-review.test.ts`

Expected: FAIL because the parser is capped at 500 and the safe-selector/seeded allocation APIs do not exist.

- [ ] **Step 3: Implement minimal library behavior**

In `src/shared/buyer-review.ts`, deduplicate normalized candidates and cap at 2500, add an exported prohibited-claim filter, and add a deterministic string hash used only as a rotation offset.

```ts
export function selectImageSafeBuyerReviews(candidates: readonly string[]): string[] {
  const blocked = ["物流", "快递", "发货", "到货", "送货", "安装", "师傅", "客服", "售后", "商家", "店家", "包装", "赠品", "退款", "退货", "价格", "性价比", "便宜", "头层", "真皮", "牛皮", "材质", "海绵", "实木", "尺寸", "色差", "异味"];
  return candidates.filter((candidate) => !blocked.some((term) => candidate.includes(term)));
}

function stableOffset(seed: string, length: number): number {
  let hash = 2166136261;
  for (const character of seed) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  return length ? (hash >>> 0) % length : 0;
}
```

Use `(stableOffset(selectionSeed, candidates.length) + position) % candidates.length` for custom candidates. Keep existing built-in category generation unchanged when no usable custom general reviews exist.

- [ ] **Step 4: Run the shared test and verify GREEN**

Run: `npm.cmd test -- --run src/shared/buyer-review.test.ts`

Expected: PASS.

- [ ] **Step 5: Write failing route tests for assignment and migration**

Extend the fake D1 implementation, then test that a job detail request uses its job id as `selectionSeed`, automatically replaces an old hash-prefixed repeated local review, and does not alter any row with non-empty `manual_text`.

```ts
expect(new Set(body.sceneReviews.map((review) => review.finalText)).size).toBe(body.sceneReviews.length);
expect(DB.review?.automatic_text).not.toContain("这组画面整体自然协调");
expect(manualDb.review?.manual_text).toBe("我手动写的评价");
expect(manualDb.review?.automatic_text).toBe(legacyAutomaticText);
```

- [ ] **Step 6: Run the route tests and verify RED**

Run: `npm.cmd test -- --run src/worker/scene-review-routes.test.ts`

Expected: FAIL because current detail reads preserve every existing automatic text and do not seed review rotation by job.

- [ ] **Step 7: Implement the route refresh**

Parse the owner library once per request, select the image-safe subset, pass the job id to `buildBuyerReview`, and refresh only rows satisfying all of these conditions: `automatic_source === "local"`, no non-empty manual text, and automatic text is empty or matches the legacy repeated-review signature. Persist refreshed automatic text with a guarded D1 update and return the refreshed value immediately.

- [ ] **Step 8: Run route and shared tests and commit**

Run: `npm.cmd test -- --run src/shared/buyer-review.test.ts src/worker/scene-review-routes.test.ts`

Expected: PASS.

Commit: `feat: rotate buyer review library safely`

---

### Task 2: Image-Aware Per-Result AI Review

**Files:**
- Modify: `src/web/lib/workbench-api.ts`
- Modify: `src/web/lib/workbench-api.scene-review.test.ts`
- Modify: `src/web/workbench/TaskCenter.tsx`
- Modify: `src/web/workbench/TaskCenter.scene-review.test.tsx`
- Modify: `src/web/workbench/SceneReviewDrawer.tsx`
- Modify: `src/web/workbench/SceneReviewDrawer.test.tsx`
- Modify: `src/worker/router.ts`
- Modify: `src/worker/scene-review-routes.test.ts`

- [ ] **Step 1: Write failing client and UI tests**

Require `regenerateSceneReview(jobId, sceneId, stepId)` to POST `{ stepId }`, require TaskCenter to pass the currently selected successful result id, and require the button label/status copy to say `AI重新生成`/`AI正在看图生成…`.

```ts
await api.regenerateSceneReview("job 1", "scene/1", "step/9");
expect(fetch).toHaveBeenCalledWith(expect.stringContaining("/regenerate"), expect.objectContaining({
  body: JSON.stringify({ stepId: "step/9" }),
}));
```

- [ ] **Step 2: Run client/UI tests and verify RED**

Run: `npm.cmd test -- --run src/web/lib/workbench-api.scene-review.test.ts src/web/workbench/TaskCenter.scene-review.test.tsx src/web/workbench/SceneReviewDrawer.test.tsx`

Expected: FAIL because the current action has no step id and generic button copy.

- [ ] **Step 3: Implement the minimal client/UI wiring**

Change the API and TaskCenter callback signatures to accept the selected result id. Disable AI regeneration when no successful selected result is available. Preserve the existing serialized autosave/regenerate queue and failure message so an AI timeout cannot erase text.

- [ ] **Step 4: Run client/UI tests and verify GREEN**

Run the command from Step 2.

Expected: PASS.

- [ ] **Step 5: Write failing Worker vision tests**

Extend the fake database/KV to return an owned succeeded step and image bytes. Assert that regeneration rejects a step from another scene, and that the successful Workers AI call uses a vision model, an `image` data URL, the selected category, and explicit prohibitions against inventing logistics, installation, after-sales, authenticity, dimensions, or other invisible facts.

```ts
expect(AI.run).toHaveBeenCalledWith("@cf/meta/llama-3.2-11b-vision-instruct", expect.objectContaining({
  image: "data:image/png;base64,aW1hZ2UtYnl0ZXM=",
  messages: expect.arrayContaining([expect.objectContaining({ content: expect.stringContaining("布艺") })]),
}));
```

- [ ] **Step 6: Run Worker route tests and verify RED**

Run: `npm.cmd test -- --run src/worker/scene-review-routes.test.ts`

Expected: FAIL because the current text-only model receives no selected image.

- [ ] **Step 7: Implement owned-result image loading and vision generation**

Parse `{ stepId }`, query a succeeded/unexpired step that belongs to the same job, owner, and scene, read its KV bytes and metadata, convert them to a base64 data URL, and call `@cf/meta/llama-3.2-11b-vision-instruct`. Keep the 12-second timeout. Update `automatic_text` and `final_source` only after a non-empty valid response; every lookup/model/timeout error returns 503/404 and leaves stored/manual text untouched.

- [ ] **Step 8: Run focused tests and commit**

Run: `npm.cmd test -- --run src/worker/scene-review-routes.test.ts src/web/lib/workbench-api.scene-review.test.ts src/web/workbench/TaskCenter.scene-review.test.tsx src/web/workbench/SceneReviewDrawer.test.tsx`

Expected: PASS.

Commit: `feat: generate buyer reviews from selected image`

---

### Task 3: Import Owner Library, Verify, Deploy, And Refresh Live Reviews

**Files:**
- Do not commit the owner's review text or generated SQL.
- Verify source changes from Tasks 1-2 only.

- [ ] **Step 1: Run complete local verification**

Run: `npm.cmd test -- --run`

Expected: all Vitest tests pass.

Run: `npm.cmd run typecheck`

Expected: exit 0.

Run: `npm.cmd run build`

Expected: exit 0.

- [ ] **Step 2: Produce a private temporary import from the ZIP**

Read every `.txt` from `文字通用评价2034.zip`, decode UTF-8, trim blank text, deduplicate exact matches while preserving order, and join with blank lines. Verify the resulting candidate count is 1978 and its UTF-8 size stays below the existing 262144-byte D1 constraint. Generate an escaped temporary SQL file under a verified task-local temporary directory; do not add it to Git.

- [ ] **Step 3: Back up and identify the production owner**

Run a read-only remote D1 query grouping `jobs.owner_id`, then export the existing `buyer_review_templates` row and the matching legacy `scene_reviews` rows before mutation. Use the owner with the site's existing sofa jobs; never print secrets or session tokens.

- [ ] **Step 4: Import the library and verify production data**

Use `wrangler d1 execute changyicn-sofa-pipeline --remote --file <temporary-sql>` to upsert only that owner's general template. Query it back to verify non-empty body, expected byte/character range, and no changes to manual scene-review text. Remove the temporary SQL after the verification.

- [ ] **Step 5: Deploy and verify live behavior**

Deploy the tested Worker/assets with Wrangler, load one legacy completed task so the guarded refresh runs, and verify: different scenes show different reviews; hashes are absent; a manual review remains unchanged; `AI重新生成` calls the selected image; and an induced/observed AI failure leaves the prior review visible.

- [ ] **Step 6: Push the reviewed commits**

Push the feature branch to `github/main` only after local and live verification, and report the exact commit SHA, Cloudflare version id, imported candidate count, refreshed legacy count, and tests/build results.

