# Remove Front Output Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make every newly created batch-wash scene produce only replacement, side, close, and wide outputs while preserving historical `front` steps and filenames.

**Architecture:** Keep `front` in shared contracts, database constraints, bridge prompts, result rendering, retry routes, and download code for backward compatibility. Change the shared new-scene plan to four outputs with stable numbers `00/02/03/04`, export its count, and make preflight, Worker quota/resume logic, and the WashStudio confirmation UI derive from that plan.

**Tech Stack:** TypeScript, React, Hono, Cloudflare D1, Vitest, Python bridge unittest.

---

### Task 1: Define the four-output new-scene plan

**Files:**
- Modify: `src/shared/naming.test.ts`
- Modify: `src/shared/naming.ts`
- Modify: `src/web/lib/preflight.test.ts`
- Modify: `src/web/lib/preflight.ts`
- Modify: `src/worker/state.test.ts`

- [ ] **Step 1: Write failing shared-plan and preflight tests**

Change the naming assertion to:

```ts
expect(plan.map((step) => step.kind)).toEqual(["replace", "side", "close", "wide"]);
expect(plan.map((step) => step.outputName)).toEqual([
  "001_00_替换基础图.png",
  "001_02_侧面.png",
  "001_03_近景.png",
  "001_04_远景.png",
]);
```

Change preflight expectations for two scenes to:

```ts
expect(result).toMatchObject({
  sceneCount: 2,
  replacementCalls: 2,
  angleCalls: 6,
  totalCalls: 8,
});
expect(result.files[0]).toHaveLength(3);
```

Update the in-memory state test so each scene expects `replace/side/close/wide` and no `front`.

- [ ] **Step 2: Run tests and verify RED**

Run:

```powershell
npm.cmd test -- src/shared/naming.test.ts src/web/lib/preflight.test.ts src/worker/state.test.ts
```

Expected: assertions fail because the current plan still creates `front` and reports five calls.

- [ ] **Step 3: Implement the four-output plan and exported count**

Replace the private angle array with:

```ts
export const BATCH_OUTPUTS: ReadonlyArray<Pick<PlannedStep, "kind" | "angleNumber" | "angleName">> = [
  { kind: "replace", angleNumber: "00", angleName: "替换基础图" },
  { kind: "side", angleNumber: "02", angleName: "侧面" },
  { kind: "close", angleNumber: "03", angleName: "近景" },
  { kind: "wide", angleNumber: "04", angleName: "远景" },
];

export const BATCH_OUTPUT_COUNT = BATCH_OUTPUTS.length;
```

Make `buildScenePlan` map `BATCH_OUTPUTS`. In `buildPreflight`, import `BATCH_OUTPUT_COUNT` and return:

```ts
angleCalls: sorted.length * (BATCH_OUTPUT_COUNT - 1),
totalCalls: sorted.length * BATCH_OUTPUT_COUNT,
```

- [ ] **Step 4: Run focused tests and verify GREEN**

Run the Step 2 command. Expected: all selected tests pass.

- [ ] **Step 5: Commit when Git identity is available**

```powershell
git add src/shared/naming.ts src/shared/naming.test.ts src/web/lib/preflight.ts src/web/lib/preflight.test.ts src/worker/state.test.ts
git commit -m "feat: remove front from new batch plans"
```

### Task 2: Make Worker creation, resume, and quota use four outputs

**Files:**
- Modify: `src/worker/router.test.ts`
- Modify: `src/worker/router.ts`

- [ ] **Step 1: Change Worker tests to require four steps per new scene**

Update the task-creation and recovery counts:

```ts
expect(DB.steps.size).toBe(DB.scenes.size * 4);
expect(new Set(kinds)).toEqual(new Set(["replace", "side", "close", "wide"]));
```

Update customer quota/refund assertions from `5` per new scene to `4`. Add an explicit compatibility assertion that a pre-existing stored `front` step can still be claimed and completed; do not remove existing historical-front fixtures.

- [ ] **Step 2: Run Worker tests and verify RED**

```powershell
npm.cmd test -- src/worker/router.test.ts src/worker/image-routes.test.ts
```

Expected: new step-count, kind-set, quota, and recovery assertions fail against five-output creation.

- [ ] **Step 3: Replace Worker magic five-counts with the shared count**

Import `BATCH_OUTPUT_COUNT` from `../shared/naming` and change:

```ts
if (!scene || !Number.isInteger(index) || index < 0 || index >= BATCH_OUTPUT_COUNT) return "conflict";
const complete = scenesByPosition.size === desired.scenes.length
  && storedSteps.results.length === desired.scenes.length * BATCH_OUTPUT_COUNT;
let generationCount = sceneInputs.length * BATCH_OUTPUT_COUNT;
```

For a deduplication race, use:

```ts
generationCount -= BATCH_OUTPUT_COUNT;
await c.env.DB.prepare(
  "UPDATE access_codes SET quota_used=MAX(0,quota_used-?),updated_at=? WHERE id=?",
).bind(BATCH_OUTPUT_COUNT, now, accessCodeId).run();
```

Keep all `front` claim, retry, skip, result, and display compatibility code unchanged.

- [ ] **Step 4: Run Worker tests and verify GREEN**

Run the Step 2 command. Expected: all selected Worker tests pass, including historical-front compatibility.

- [ ] **Step 5: Commit when Git identity is available**

```powershell
git add src/worker/router.ts src/worker/router.test.ts
git commit -m "feat: charge four outputs per batch scene"
```

### Task 3: Show only the four new outputs in WashStudio

**Files:**
- Modify: `src/web/workbench/WashStudio.test.tsx`
- Modify: `src/web/workbench/WashStudio.tsx`

- [ ] **Step 1: Write the failing confirmation UI test**

For two selected scenes, assert:

```ts
expect(within(confirmation).getByText("预计调用 8 次")).toBeInTheDocument();
expect(within(confirmation).queryByText("正面")).not.toBeInTheDocument();
for (const label of ["替换基础", "侧面", "近景", "远景"]) {
  expect(within(confirmation).getByText(label)).toBeInTheDocument();
}
expect(within(confirmation).getByText("001_02_侧面.png")).toBeInTheDocument();
```

- [ ] **Step 2: Run the UI test and verify RED**

```powershell
npm.cmd test -- src/web/workbench/WashStudio.test.tsx
```

Expected: current UI still shows `正面` and `预计调用 10 次`.

- [ ] **Step 3: Derive labels, numbers, and counts from the shared plan**

Import `BATCH_OUTPUTS` and `BATCH_OUTPUT_COUNT`. Define:

```ts
const OUTPUT_LABELS = BATCH_OUTPUTS.map((output) => ({
  number: output.angleNumber,
  label: output.kind === "replace" ? "替换基础" : output.angleName,
}));
```

Render `output.number` rather than the array index, render `output.label`, and change confirmation copy/count to:

```tsx
<p>已选 {selectedScenes.length} 个场景，每个场景固定生成 {BATCH_OUTPUT_COUNT} 张。</p>
<strong>预计调用 {selectedScenes.length * BATCH_OUTPUT_COUNT} 次</strong>
```

- [ ] **Step 4: Run the UI test and verify GREEN**

Run the Step 2 command. Expected: the WashStudio test passes with no new-task front output.

- [ ] **Step 5: Commit when Git identity is available**

```powershell
git add src/web/workbench/WashStudio.tsx src/web/workbench/WashStudio.test.tsx
git commit -m "feat: show four batch outputs"
```

### Task 4: Full compatibility and production verification

**Files:**
- Verify only: all modified files and existing bridge compatibility tests

- [ ] **Step 1: Run the complete TypeScript test suite**

```powershell
npm.cmd test
```

Expected: all tests pass with zero failures.

- [ ] **Step 2: Run bridge compatibility tests**

```powershell
python -m unittest discover -s bridge -p "test*.py"
```

Expected: all Python tests pass; historical `front` prompt/processing support remains intact.

- [ ] **Step 3: Run typecheck and production build**

```powershell
npm.cmd run typecheck
npm.cmd run build
git diff --check
```

Expected: all commands exit zero. Restore only the generated `tsconfig.tsbuildinfo` change after verification.

- [ ] **Step 4: Inspect the final diff**

Confirm the diff does not remove `front` from contracts, migrations, bridge prompts, result rendering, retry routes, or download handling. Confirm no deployment command was run.

