# Replace, Front, Side, Wide Outputs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make every new sofa batch scene produce and deliver replacement, front, side, and wide images while removing the close image.

**Architecture:** Keep `src/shared/naming.ts` as the single source of truth for the four-step scene plan. The Worker already creates steps from that plan, and the Bridge already supports `front`, so the production change is intentionally limited to the shared plan plus contract-level regression tests. Existing task rows remain data-driven and compatible.

**Tech Stack:** TypeScript, Vitest, Hono/Cloudflare Worker, Python Bridge prompts.

---

### Task 1: Change the shared four-output scene plan

**Files:**
- Modify: `src/shared/naming.test.ts`
- Modify: `src/shared/naming.ts`

- [ ] **Step 1: Write the failing plan test**

Replace the current “without a front output” expectation with:

```ts
it("builds replacement, front, side, and wide outputs without a close output", () => {
  const plan = buildScenePlan("001.png", false);
  expect(plan.map((step) => step.kind)).toEqual(["replace", "front", "side", "wide"]);
  expect(plan.map((step) => step.outputName)).toEqual([
    "001_00_替换基础图.png",
    "001_01_正面.png",
    "001_02_侧面.png",
    "001_04_远景.png",
  ]);
  expect(plan[0].formalOutputName).toBeUndefined();
});
```

- [ ] **Step 2: Run the test and verify RED**

Run: `npm.cmd test -- src/shared/naming.test.ts`

Expected: FAIL because the current kinds are `replace, side, close, wide`.

- [ ] **Step 3: Implement the minimal shared-plan change**

Set `BATCH_OUTPUTS` to:

```ts
export const BATCH_OUTPUTS: ReadonlyArray<Pick<PlannedStep, "kind" | "angleNumber" | "angleName">> = [
  { kind: "replace", angleNumber: "00", angleName: "替换基础图" },
  { kind: "front", angleNumber: "01", angleName: "正面" },
  { kind: "side", angleNumber: "02", angleName: "侧面" },
  { kind: "wide", angleNumber: "04", angleName: "远景" },
];
```

- [ ] **Step 4: Run the test and verify GREEN**

Run: `npm.cmd test -- src/shared/naming.test.ts`

Expected: all tests in the file pass.

- [ ] **Step 5: Commit the shared plan when Git identity is available**

```powershell
git add src/shared/naming.ts src/shared/naming.test.ts
git commit -m "feat: restore front sofa output"
```

### Task 2: Lock the Worker creation contract

**Files:**
- Modify: `src/worker/router.test.ts`
- Verify: `src/worker/router.ts`

- [ ] **Step 1: Update the new-job contract assertion before changing production code**

For the batch creation test, assert the persisted kinds and names exactly:

```ts
expect([...context.DB.steps.values()].map((step) => step.kind)).toEqual([
  "replace", "front", "side", "wide",
]);
expect([...context.DB.steps.values()].map((step) => step.output_name)).toEqual([
  "001_00_替换基础图.png",
  "001_01_正面.png",
  "001_02_侧面.png",
  "001_04_远景.png",
]);
```

- [ ] **Step 2: Run the Worker test**

Run: `npm.cmd test -- src/worker/router.test.ts`

Expected after Task 1: PASS, proving the Worker consumes the shared plan and writes no `close` step. If it fails, change only the Worker’s plan consumption needed to make these exact assertions pass.

- [ ] **Step 3: Verify dependency behavior remains intact**

Run: `npm.cmd test -- src/worker/router.test.ts src/worker/state.test.ts`

Expected: replacement failure still blocks all dependent angle steps, and retrying replacement requeues skipped angle steps.

- [ ] **Step 4: Commit the Worker contract when Git identity is available**

```powershell
git add src/worker/router.test.ts src/worker/router.ts
git commit -m "test: lock sofa output step contract"
```

### Task 3: Update visible workflow expectations

**Files:**
- Modify if assertions require it: `src/web/components/SofaStudio.test.tsx`
- Modify if assertions require it: `src/web/workbench/WashStudio.test.tsx`
- Modify if assertions require it: `src/web/workbench/TaskCenter.test.tsx`

- [ ] **Step 1: Search for obsolete close-only plan expectations**

Run:

```powershell
rg -n "近景|without a front|replace.*side.*close.*wide|替换基础图.*侧面.*近景.*远景" src -g "*.test.ts" -g "*.test.tsx"
```

Expected: every assertion describing new task outputs is identified; historical compatibility fixtures may retain `close`.

- [ ] **Step 2: Update only new-task expectations**

New-task assertions must expect:

```ts
["替换基础图", "正面", "侧面", "远景"]
```

Do not delete historical `close` fixtures used to prove old results remain readable.

- [ ] **Step 3: Run focused UI tests**

Run:

```powershell
npm.cmd test -- src/web/components/SofaStudio.test.tsx src/web/workbench/WashStudio.test.tsx src/web/workbench/TaskCenter.test.tsx src/web/workbench/TaskResultGallery.test.tsx
```

Expected: all focused UI tests pass and batch download remains data-driven.

- [ ] **Step 4: Commit expectation changes when Git identity is available**

```powershell
git add src/web/components/SofaStudio.test.tsx src/web/workbench/WashStudio.test.tsx src/web/workbench/TaskCenter.test.tsx src/web/workbench/TaskResultGallery.test.tsx
git commit -m "test: update visible sofa output set"
```

### Task 4: Final verification

**Files:**
- Verify only; do not modify unrelated dirty files.

- [ ] **Step 1: Run all tests**

Run: `npm.cmd test`

Expected: all relevant tests pass. Report the existing `src/worker/no-quota.test.ts` conflict separately if it still blocks the project-wide command.

- [ ] **Step 2: Run type checking**

Run: `npm.cmd run typecheck`

Expected: zero errors, except the already identified Node-type failure in `src/worker/no-quota.test.ts` if still present.

- [ ] **Step 3: Run the production build**

Run: `npm.cmd run build`

If the unrelated test type issue blocks `tsc`, additionally run `npm.cmd exec vite build` to verify the frontend bundle and report both outcomes accurately.

- [ ] **Step 4: Inspect the scoped diff**

Run:

```powershell
git diff --check -- src/shared/naming.ts src/shared/naming.test.ts src/worker/router.test.ts src/worker/router.ts src/web/components/SofaStudio.test.tsx src/web/workbench/WashStudio.test.tsx
```

Expected: no whitespace errors and no unrelated source changes.

- [ ] **Step 5: Do not deploy without a new explicit deployment request**

Report the verified local result and wait for the user to authorize production deployment.
