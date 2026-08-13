# Access Code Usability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the duplicate batch credential field and make temporary access-code creation work without a customer note.

**Architecture:** Keep authentication centralized in `App` and pass the authenticated `PipelineApi` into workspaces. Keep the secure server contract intact by generating a default display name in the access-code manager when the optional note is blank.

**Tech Stack:** React, TypeScript, Vitest, Testing Library, Hono, Cloudflare Workers

---

### Task 1: Remove the duplicate batch credential field

**Files:**
- Modify: `src/web/components/SofaStudio.tsx`
- Test: `src/web/components/SofaStudio.test.tsx`

- [ ] Add a test asserting the authenticated workbench has no `网站访问口令` textbox.
- [ ] Run `npm.cmd test -- src/web/components/SofaStudio.test.tsx` and confirm it fails.
- [ ] Remove the credential input while retaining the injected API client and bridge display.
- [ ] Run the focused test and confirm it passes.

### Task 2: Make temporary code creation explicit

**Files:**
- Modify: `src/web/components/AccessCodeManager.tsx`
- Create: `src/web/components/AccessCodeManager.test.tsx`

- [ ] Add a test that leaves the note blank, clicks `创建访问码`, expects a default name to be submitted, and sees the returned code.
- [ ] Run `npm.cmd test -- src/web/components/AccessCodeManager.test.tsx` and confirm it fails.
- [ ] Allow the create button with a blank note and submit a timestamped `临时用户` default name.
- [ ] Keep the one-time code card and list reload behavior.
- [ ] Run the focused test and confirm it passes.

### Task 3: Verify and publish

**Files:**
- Verify all modified sources and tests.

- [ ] Run `npm.cmd test` and expect all tests to pass.
- [ ] Run `npm.cmd run typecheck` and expect exit code 0.
- [ ] Run `npm.cmd run build` and expect exit code 0.
- [ ] Deploy with `npx.cmd wrangler deploy`.
- [ ] Verify `/api/health` returns HTTP 200 and the new asset is referenced by the public homepage.
