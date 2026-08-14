# Result Selection and Buyer Review Workbench Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a full-width result workbench where no image is selected by default, Space toggles the current image, Left/Right navigate, only checked images download, and every downloaded scene receives a clean buyer-review TXT generated from a selectable sofa template.

**Architecture:** Keep result selection as browser-session state owned by `TaskCenter`; pass the selected step IDs into `TaskResultGallery`, which builds a download queue only from those IDs and deduplicates review TXT files by scene. Keep buyer-review generation in a shared pure module so Worker routes and tests use the same deterministic fallback, while D1 stores the task template type, the user's reusable generic TXT template, and the existing per-scene generated/manual text.

**Tech Stack:** React, TypeScript, Vitest/Testing Library, Hono/Cloudflare Workers, D1, fflate, Wrangler.

---

## File Structure

- Create `src/shared/buyer-review.ts`: template types, TXT parsing, deterministic category-aware buyer-review generation, final-text selection.
- Create `src/shared/buyer-review.test.ts`: pure template and TXT-output contract tests.
- Modify `src/shared/scene-review.ts`: make `评价.txt` contain only final buyer-review text.
- Modify `src/shared/contracts.ts`: add `reviewTemplateType` to batch job creation.
- Create `migrations/0013_buyer_review_templates.sql`: task template column and reusable user template table.
- Modify `src/worker/router.ts`: validate/persist template type, manage the user's generic template, and generate/return final reviews.
- Modify `src/worker/scene-review-routes.test.ts` and `src/worker/router.test.ts`: D1 route contracts and legacy fallback.
- Modify `src/web/workbench/types.ts`: shared web review/template types.
- Modify `src/web/lib/workbench-api.ts` and its tests: template upload plus final review contract.
- Modify `src/web/workbench/draft-store.ts`: persist the selected template in an upload draft.
- Create `src/web/workbench/BuyerReviewTemplatePicker.tsx` and test: category selector and optional generic TXT import.
- Modify `src/web/workbench/WashStudio.tsx` and test: include the picker and send the task template.
- Create `src/web/workbench/result-selection.ts` and test: pure selection/filter operations.
- Modify `src/web/workbench/TaskCenter.tsx` and scene-review tests: selection state, filters, keyboard rules, right inspector tabs.
- Modify `src/web/workbench/TaskResultGallery.tsx` and download tests: checkboxes and selected-only archive inputs.
- Modify `src/web/workbench/SceneReviewDrawer.tsx` and test: directly edit the final buyer-review text.
- Modify `src/web/workbench/workbench.css`: full-width three-column result layout and responsive stacking.

### Task 1: Buyer-review domain contract

**Files:**
- Create: `src/shared/buyer-review.ts`
- Create: `src/shared/buyer-review.test.ts`
- Modify: `src/shared/scene-review.ts`
- Modify: `src/shared/scene-review.test.ts`

- [ ] **Step 1: Write failing pure-domain tests**

Add tests that require four template types, at least 30 unique outputs per type across positions `0..29`, no filename hash in generated text, parsing blank-line-separated UTF-8 candidates, and final TXT containing only the manual override or generated fallback:

```ts
expect(REVIEW_TEMPLATE_TYPES).toEqual(["general", "fabric", "functional", "leather"]);
expect(new Set(Array.from({ length: 30 }, (_, position) =>
  buildBuyerReview({ templateType: "fabric", position, sceneName: "e9ebdff1.png" }),
)).size).toBe(30);
expect(formatSceneReviewTxt({ automaticText: "生成正文", manualText: "我的正文" })).toBe("我的正文");
expect(formatSceneReviewTxt({ automaticText: "生成正文", manualText: "" })).toBe("生成正文");
expect(parseBuyerReviewTemplate("第一条买家秀\n\n第二条买家秀")).toEqual(["第一条买家秀", "第二条买家秀"]);
```

- [ ] **Step 2: Run tests and verify RED**

Run: `npm.cmd test -- src/shared/buyer-review.test.ts src/shared/scene-review.test.ts`

Expected: FAIL because `buyer-review.ts` does not exist and `formatSceneReviewTxt` still emits three internal sections.

- [ ] **Step 3: Implement the pure generator**

Define:

```ts
export const REVIEW_TEMPLATE_TYPES = ["general", "fabric", "functional", "leather"] as const;
export type ReviewTemplateType = typeof REVIEW_TEMPLATE_TYPES[number];
export function parseBuyerReviewTemplate(text: string): string[];
export function buildBuyerReview(input: {
  templateType: ReviewTemplateType;
  position: number;
  sceneName: string;
  customCandidates?: readonly string[];
}): string;
export function finalBuyerReview(input: { automaticText: string; manualText: string }): string;
```

Use category-specific fragment matrices for opening, material/feature, sitting feel, room fit, and closing. Select different fragment indices from `position` so every type yields at least 30 stable combinations. Never include `sceneName` in the final text; it is only accepted for compatibility and diagnostic context. `parseBuyerReviewTemplate` must normalize CRLF, split on blank lines, require 10–500 characters per candidate, cap at 500 entries, and throw `invalid-review-template` for an empty valid set.

Change `formatSceneReviewTxt` to return `finalBuyerReview(review).trim()` with no headings, prompt snapshot, hash, or `无` placeholder.

- [ ] **Step 4: Run tests and verify GREEN**

Run: `npm.cmd test -- src/shared/buyer-review.test.ts src/shared/scene-review.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/shared/buyer-review.ts src/shared/buyer-review.test.ts src/shared/scene-review.ts src/shared/scene-review.test.ts
git commit -m "feat: generate clean buyer review text"
```

### Task 2: Persist task and user review templates

**Files:**
- Create: `migrations/0013_buyer_review_templates.sql`
- Modify: `src/shared/contracts.ts`
- Modify: `src/worker/router.ts`
- Modify: `src/worker/router.test.ts`
- Modify: `src/worker/scene-review-routes.test.ts`

- [ ] **Step 1: Write failing Worker tests**

Require batch creation to reject unknown template values, store `fabric`, include the template in the idempotency payload, accept a valid user generic template, and reject more than 256 KiB or invalid candidates without overwriting the previous template. Require legacy jobs with no value to return `general`.

```ts
expect(createdJob.review_template_type).toBe("fabric");
expect(await response.json()).toMatchObject({ templateType: "general", candidateCount: 2 });
expect(bad.status).toBe(413);
```

- [ ] **Step 2: Run tests and verify RED**

Run: `npm.cmd test -- src/worker/router.test.ts src/worker/scene-review-routes.test.ts`

Expected: FAIL because the column, routes, and request property do not exist.

- [ ] **Step 3: Add the D1 migration and request contract**

Create:

```sql
ALTER TABLE jobs ADD COLUMN review_template_type TEXT NOT NULL DEFAULT 'general'
  CHECK(review_template_type IN ('general','fabric','functional','leather'));

CREATE TABLE buyer_review_templates (
  owner_id TEXT PRIMARY KEY,
  body TEXT NOT NULL CHECK(length(body) <= 262144),
  updated_at TEXT NOT NULL
);
```

Add `reviewTemplateType: ReviewTemplateType` to both shared and web `CreateBatchJobInput` definitions. Validate it in `POST /api/jobs`, include it in `submitPayloadHash`, and bind it in both access-code and owner job insert variants.

- [ ] **Step 4: Add reusable-template routes**

Implement authenticated routes:

```ts
app.get("/api/review-templates/general", async (c) => {
  const row = await c.env.DB.prepare(
    "SELECT body,updated_at FROM buyer_review_templates WHERE owner_id=?",
  ).bind(c.get("owner")).first<{ body: string; updated_at: string }>();
  return c.json({
    text: row?.body ?? "",
    candidateCount: row ? parseBuyerReviewTemplate(row.body).length : 0,
    updatedAt: row?.updated_at ?? null,
  });
});

app.put("/api/review-templates/general", async (c) => {
  const raw = await c.req.json<unknown>();
  if (!raw || typeof raw !== "object" || typeof (raw as { text?: unknown }).text !== "string") {
    return c.json({ error: "bad-review-template" }, 400);
  }
  const text = (raw as { text: string }).text;
  if (new TextEncoder().encode(text).byteLength > 262144) {
    return c.json({ error: "review-template-too-large" }, 413);
  }
  const candidateCount = parseBuyerReviewTemplate(text).length;
  const updatedAt = new Date().toISOString();
  await c.env.DB.prepare(
    "INSERT INTO buyer_review_templates(owner_id,body,updated_at) VALUES(?,?,?) " +
    "ON CONFLICT(owner_id) DO UPDATE SET body=excluded.body,updated_at=excluded.updated_at",
  ).bind(c.get("owner"), text, updatedAt).run();
  return c.json({ candidateCount, updatedAt });
});
```

Use `parseBuyerReviewTemplate` before the UPSERT. Do not return or log authentication material.

- [ ] **Step 5: Run tests and verify GREEN**

Run: `npm.cmd test -- src/worker/router.test.ts src/worker/scene-review-routes.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add migrations/0013_buyer_review_templates.sql src/shared/contracts.ts src/worker/router.ts src/worker/router.test.ts src/worker/scene-review-routes.test.ts
git commit -m "feat: persist buyer review templates"
```

### Task 3: Return and edit final buyer reviews

**Files:**
- Modify: `src/worker/router.ts`
- Modify: `src/worker/scene-review-routes.test.ts`
- Modify: `src/web/workbench/types.ts`
- Modify: `src/web/lib/workbench-api.ts`
- Modify: `src/web/lib/workbench-api.scene-review.test.ts`

- [ ] **Step 1: Write failing route and API tests**

Require `GET /api/jobs/:id` to return `templateType` and `finalText`, with manual text winning. Require PATCH `{ finalText }` to trim and persist the override. Require regeneration failure to preserve the current final text.

```ts
expect(review).toMatchObject({ templateType: "fabric", finalText: "我的买家秀", source: "manual" });
await api.updateSceneReview("job-1", "scene-1", "我的买家秀");
```

- [ ] **Step 2: Run tests and verify RED**

Run: `npm.cmd test -- src/worker/scene-review-routes.test.ts src/web/lib/workbench-api.scene-review.test.ts`

Expected: FAIL because the response still exposes automatic/manual sections only.

- [ ] **Step 3: Implement the compatible response**

Keep existing D1 columns to avoid a destructive migration, but return:

```ts
type SceneReview = {
  sceneId: string;
  position: number;
  sourceName: string;
  groupName: string;
  templateType: ReviewTemplateType;
  finalText: string;
  source: "template" | "ai" | "manual";
  updatedAt: string;
};
```

For missing rows, load the job's template type and optional user generic candidates, then call `buildBuyerReview`. PATCH `{ finalText }` stores the value in `manual_text`; regeneration updates `automatic_text` only after valid AI output and clears no manual override. Preserve auth and ownership checks.

- [ ] **Step 4: Run tests and verify GREEN**

Run: `npm.cmd test -- src/worker/scene-review-routes.test.ts src/web/lib/workbench-api.scene-review.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/worker/router.ts src/worker/scene-review-routes.test.ts src/web/workbench/types.ts src/web/lib/workbench-api.ts src/web/lib/workbench-api.scene-review.test.ts
git commit -m "feat: expose final buyer review text"
```

### Task 4: Select or import a review template during upload

**Files:**
- Modify: `src/web/workbench/draft-store.ts`
- Create: `src/web/workbench/BuyerReviewTemplatePicker.tsx`
- Create: `src/web/workbench/BuyerReviewTemplatePicker.test.tsx`
- Modify: `src/web/workbench/WashStudio.tsx`
- Modify: `src/web/workbench/WashStudio.test.tsx`
- Modify: `src/web/lib/workbench-api.ts`

- [ ] **Step 1: Write failing picker and upload tests**

Require a new draft to default to `general`, restored old drafts to normalize to `general`, selection of fabric/function/leather to update the draft, and a valid `.txt` file to call `saveGeneralReviewTemplate(text)`. Require invalid extension, size, or empty candidates to show an error without changing the saved template.

- [ ] **Step 2: Run tests and verify RED**

Run: `npm.cmd test -- src/web/workbench/BuyerReviewTemplatePicker.test.tsx src/web/workbench/WashStudio.test.tsx`

Expected: FAIL because the picker and API method do not exist.

- [ ] **Step 3: Implement picker, draft field, and API method**

Add `reviewTemplateType: ReviewTemplateType` to `WashDraft`, initialize/normalize it to `general`, and include it in `createInput`. Render four native radio choices plus an optional `.txt` file input under “买家秀评价模板”. Read the file as UTF-8 text, reject files over 256 KiB before network transmission, and call:

```ts
saveGeneralReviewTemplate(text: string): Promise<{ candidateCount: number; updatedAt: string }>;
```

Show “已保存 N 条通用文案” only after the API succeeds.

- [ ] **Step 4: Run tests and verify GREEN**

Run: `npm.cmd test -- src/web/workbench/BuyerReviewTemplatePicker.test.tsx src/web/workbench/WashStudio.test.tsx src/web/lib/workbench-api.scene-review.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/web/workbench/draft-store.ts src/web/workbench/BuyerReviewTemplatePicker.tsx src/web/workbench/BuyerReviewTemplatePicker.test.tsx src/web/workbench/WashStudio.tsx src/web/workbench/WashStudio.test.tsx src/web/lib/workbench-api.ts
git commit -m "feat: choose buyer review templates on upload"
```

### Task 5: Result selection and keyboard behavior

**Files:**
- Create: `src/web/workbench/result-selection.ts`
- Create: `src/web/workbench/result-selection.test.ts`
- Modify: `src/web/workbench/TaskCenter.tsx`
- Modify: `src/web/workbench/TaskCenter.scene-review.test.tsx`
- Modify: `src/web/workbench/TaskCenter.test.tsx`

- [ ] **Step 1: Write failing selection and keyboard tests**

Require an empty set on task entry and task switch; Space to toggle the current downloadable result; only Left/Right to navigate; form controls and the review textarea to suppress the global handler; full angle filters; “全选当前筛选” to add visible downloadable IDs while keeping hidden selections; and “全部不选” to clear all IDs.

```ts
fireEvent.keyDown(document, { key: " " });
expect(screen.getByText("已选 1 张")).toBeInTheDocument();
fireEvent.keyDown(document, { key: "ArrowRight" });
expect(screen.getByRole("img", { name: "下一张.png" })).toBeInTheDocument();
```

- [ ] **Step 2: Run tests and verify RED**

Run: `npm.cmd test -- src/web/workbench/result-selection.test.ts src/web/workbench/TaskCenter.scene-review.test.tsx src/web/workbench/TaskCenter.test.tsx`

Expected: FAIL because download selection state and Space behavior are absent and Up/Down still navigate.

- [ ] **Step 3: Implement selection state**

Add pure helpers:

```ts
toggleResultSelection(current: ReadonlySet<string>, id: string): Set<string>;
selectVisibleResults(current: ReadonlySet<string>, visibleIds: readonly string[]): Set<string>;
clearResultSelection(): Set<string>;
```

Own `selectedDownloadIds` in `TaskCenter`, reset it whenever `selectedId` changes, and pass it to the gallery. Change the keyboard map to Left/Right only and handle `event.code === "Space"` as selection. Ignore global handling for editable/form/button targets; native focused checkbox Space behavior remains intact.

Expand the filter options to `replace`, `front`, `left45`, `right45`, `side`, `close`, and `wide`.

- [ ] **Step 4: Run tests and verify GREEN**

Run: `npm.cmd test -- src/web/workbench/result-selection.test.ts src/web/workbench/TaskCenter.scene-review.test.tsx src/web/workbench/TaskCenter.test.tsx`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/web/workbench/result-selection.ts src/web/workbench/result-selection.test.ts src/web/workbench/TaskCenter.tsx src/web/workbench/TaskCenter.scene-review.test.tsx src/web/workbench/TaskCenter.test.tsx
git commit -m "feat: select results with keyboard shortcuts"
```

### Task 6: Download only checked images and their reviews

**Files:**
- Modify: `src/web/workbench/TaskResultGallery.tsx`
- Modify: `src/web/workbench/TaskResultGallery.test.tsx`
- Modify: `src/web/workbench/TaskResultGallery.scene-download.test.tsx`
- Modify: `src/web/lib/stream-download.scene-review.test.ts`

- [ ] **Step 1: Write failing selected-download tests**

Render three outputs from two scenes, select one output, and assert only that image and its scene's one `评价.txt` enter the ZIP. Assert no result requests occur for unselected steps, no direct single-download link bypasses selection, and the button is disabled at zero selections.

- [ ] **Step 2: Run tests and verify RED**

Run: `npm.cmd test -- src/web/workbench/TaskResultGallery.test.tsx src/web/workbench/TaskResultGallery.scene-download.test.tsx src/web/lib/stream-download.scene-review.test.ts`

Expected: FAIL because the gallery always downloads every result and every scene review.

- [ ] **Step 3: Implement checkboxes and selected queue construction**

Add props:

```ts
selectedDownloadIds: ReadonlySet<string>;
onToggleDownload(id: string): void;
```

Render a native checkbox on every thumbnail and a synchronized “勾选下载此图” checkbox over the current preview. Build image inputs from `downloadSteps.filter(step => selectedDownloadIds.has(step.id))`. Build text inputs only for the unique `sceneId` values of selected images. Keep folder naming and download status reporting; remove the direct `<a download>` action.

- [ ] **Step 4: Run tests and verify GREEN**

Run: `npm.cmd test -- src/web/workbench/TaskResultGallery.test.tsx src/web/workbench/TaskResultGallery.scene-download.test.tsx src/web/lib/stream-download.scene-review.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/web/workbench/TaskResultGallery.tsx src/web/workbench/TaskResultGallery.test.tsx src/web/workbench/TaskResultGallery.scene-download.test.tsx src/web/lib/stream-download.scene-review.test.ts
git commit -m "feat: download checked result images"
```

### Task 7: Full-width workbench and final-review inspector

**Files:**
- Modify: `src/web/workbench/TaskCenter.tsx`
- Modify: `src/web/workbench/SceneReviewDrawer.tsx`
- Modify: `src/web/workbench/SceneReviewDrawer.test.tsx`
- Modify: `src/web/workbench/workbench.css`
- Modify: `src/web/workbench/TaskCenter.scene-review.test.tsx`

- [ ] **Step 1: Write failing inspector/layout contract tests**

Require visible inspector tabs named “处理明细” and “买家秀评价”, the review editor label “当前图片的买家秀评价”, template type display, save/regenerate actions, and absence of task-prompt/manual-section text. Require result actions above the preview in DOM order.

- [ ] **Step 2: Run tests and verify RED**

Run: `npm.cmd test -- src/web/workbench/SceneReviewDrawer.test.tsx src/web/workbench/TaskCenter.scene-review.test.tsx`

Expected: FAIL because the drawer still shows automatic/prompt/manual sections and opens beside the image.

- [ ] **Step 3: Implement the workbench structure and styles**

Use a full-width task shell with columns `minmax(250px, 290px) minmax(0, 1fr) minmax(300px, 340px)`. Keep task list left, preview center, and a right inspector whose tabs swap activity/review content without changing center width. Keep filters, selection controls, count, and the “下载已选 N 张” action in the toolbar above the image. At `max-width: 1000px`, stack the inspector below the center and keep all controls wrapping without horizontal scrolling.

Change `SceneReviewDrawer` to one controlled textarea initialized from `review.finalText`; autosave PATCH `{ finalText }`, preserve text on error, and show template/source metadata without prompt snapshots or internal headings.

- [ ] **Step 4: Run tests and verify GREEN**

Run: `npm.cmd test -- src/web/workbench/SceneReviewDrawer.test.tsx src/web/workbench/TaskCenter.scene-review.test.tsx`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/web/workbench/TaskCenter.tsx src/web/workbench/SceneReviewDrawer.tsx src/web/workbench/SceneReviewDrawer.test.tsx src/web/workbench/workbench.css src/web/workbench/TaskCenter.scene-review.test.tsx
git commit -m "feat: redesign result review workbench"
```

### Task 8: Full regression, migration, deployment, and source sync

**Files:**
- Modify only if verification exposes a defect in files already listed above.

- [ ] **Step 1: Run focused and full web verification**

```bash
npm.cmd test -- src/shared/buyer-review.test.ts src/shared/scene-review.test.ts src/worker/scene-review-routes.test.ts src/web/workbench/BuyerReviewTemplatePicker.test.tsx src/web/workbench/TaskCenter.scene-review.test.tsx src/web/workbench/TaskResultGallery.scene-download.test.tsx
npm.cmd test
npm.cmd run typecheck
npm.cmd run build
```

Expected: all Vitest files pass, typecheck exits 0, and Vite produces `dist`.

- [ ] **Step 2: Run bridge regression**

Run: `python -m pytest bridge -q`

Expected: all bridge tests pass; three-account adaptive concurrency remains unchanged.

- [ ] **Step 3: Apply and verify the remote migration**

```bash
npx.cmd wrangler d1 migrations apply changyicn-sofa-pipeline --remote
npx.cmd wrangler d1 migrations list changyicn-sofa-pipeline --remote
```

Expected: `0013_buyer_review_templates.sql` applies once, then no pending migrations remain.

- [ ] **Step 4: Deploy the verified build**

Run: `npx.cmd wrangler deploy`

Expected: deployment succeeds for `https://app.changyicn.com` and prints a new Worker version.

- [ ] **Step 5: Smoke-test the active deployment**

Verify HTTP 200, the live HTML references the newly built hashed JS/CSS, `/api/auth/me` still rejects an unauthenticated request, and a read-only D1 query confirms `jobs.review_template_type` plus `buyer_review_templates` exist. Do not expose credentials in output.

- [ ] **Step 6: Push the complete feature branch to the public repository**

```bash
git status --short
git log -1 --oneline
git push origin feature/stable-result-download:main
```

Expected: only pre-existing generated cache artifacts remain dirty; GitHub `main` points to the verified implementation commit.

