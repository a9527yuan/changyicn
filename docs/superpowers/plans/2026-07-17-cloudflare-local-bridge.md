# Cloudflare Local Bridge Pipeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deploy a private `changyicn.com` web application that queues sofa replacement plus four-angle generation and lets a local bridge execute jobs through CLIProxy.

**Architecture:** A TypeScript Cloudflare Worker serves a React/Vite interface and stores job state in D1 and binary assets in private R2. A Python bridge polls authenticated Worker endpoints, calls the local image-edit API, and reports completed assets; the browser never receives service credentials.

**Tech Stack:** TypeScript, React, Vite, Cloudflare Workers, D1, R2, Vitest, Python 3.12, unittest, urllib.

---

### Task 1: Scaffold and contracts

**Files:** Create `package.json`, `tsconfig.json`, `vite.config.ts`, `wrangler.jsonc`, `src/shared/contracts.ts`, `src/shared/naming.ts`, `src/shared/naming.test.ts`.

- [ ] Write failing tests for natural ordering, safe group names, five-step job plans, output names and resume keys.
- [ ] Run `npm test -- src/shared/naming.test.ts` and verify failure because implementation is absent.
- [ ] Implement the typed contracts and pure naming/planning functions.
- [ ] Run the focused test and require PASS.

### Task 2: D1 schema and Worker task API

**Files:** Create `migrations/0001_init.sql`, `src/worker/db.ts`, `src/worker/router.ts`, `src/worker/index.ts`, `src/worker/router.test.ts`.

- [ ] Write failing tests for task creation, step claim, result completion, retry/failure, pause/resume/stop and owner-only reads.
- [ ] Implement D1 tables for jobs, scenes and steps with explicit state transitions.
- [ ] Implement owner API routes plus bridge routes authenticated by `X-Bridge-Key`.
- [ ] Require input upload before task activation and issue R2 object keys without public bucket URLs.
- [ ] Run Worker tests and require PASS.

### Task 3: Browser-side preflight and path handling

**Files:** Create `src/web/lib/scan.ts`, `src/web/lib/storage.ts`, `src/web/lib/preflight.ts` and corresponding tests.

- [ ] Write failing tests for supported formats, natural order, duplicate SHA-256 flags, corrupted image flags, selection/order mutations and conflict summaries.
- [ ] Implement IndexedDB-backed remembered handles/config without auto-start.
- [ ] Implement local-only preflight; confirm it does not call the Worker task API.
- [ ] Run focused tests and require PASS.

### Task 4: Web interface

**Files:** Create `index.html`, `src/web/main.tsx`, `src/web/App.tsx`, `src/web/styles.css`, and focused component tests.

- [ ] Build product picker with thumbnail, path/name/dimensions, replace and clear.
- [ ] Build scene folder scanner with thumbnails, status columns, selection, reorder and task-list removal.
- [ ] Build output/intermediate/log options, conflict strategy and remembered paths.
- [ ] Build preflight confirmation with exact replacement/four-angle/total call counts.
- [ ] Build running dashboard with per-group five-step state, pause/resume/stop, failure reason, retry and ZIP/folder save.
- [ ] Verify confirmation is the only action that uploads files and creates a cloud job.

### Task 5: Local Python bridge

**Files:** Create `bridge/bridge.py`, `bridge/prompts.py`, `bridge/state.py`, `bridge/tests/test_bridge.py`, `bridge/run_bridge.bat`, `bridge/README.md`.

- [ ] Write failing tests for authenticated polling, two-image upload order, base64/URL results, 30/60-second retry scheduling, auth-unavailable circuit break and completion upload.
- [ ] Implement one-step-at-a-time polling and CLIProxy calls with no inbound listener.
- [ ] Persist minimal local bridge state without credentials in logs.
- [ ] Run bridge tests and require PASS.

### Task 6: Integrated verification

**Files:** Create `scripts/mock-cliproxy.py`, `scripts/e2e-local.mjs`, update project documentation.

- [ ] Run TypeScript typecheck, all Vitest tests and all Python tests.
- [ ] Run a two-scene mocked end-to-end flow and verify ten completed steps with correct group order.
- [ ] Build production static assets.
- [ ] Run local Worker preview and verify the browser UI at desktop and mobile widths.

### Task 7: Cloudflare resources and preview deployment

**External resources:** Create Worker project, D1 database, private R2 bucket, bridge secret and preview custom domain.

- [ ] Verify Wrangler authentication for the logged-in account.
- [ ] Create D1 and R2 resources once, then write returned IDs into `wrangler.jsonc`.
- [ ] Apply D1 migrations and set `BRIDGE_KEY` as a Worker secret without printing it.
- [ ] Deploy the tested build to a preview Worker URL.
- [ ] Bind `app.changyicn.com` only after verifying the preview deployment.
- [ ] Do not replace the root domain without a separate user confirmation.

### Task 8: Production handoff

**Files:** Create `README.md`, `DEPLOYMENT.md`, and `bridge/install-startup.ps1`.

- [ ] Document starting CLIProxy, starting the bridge and checking health without exposing credentials.
- [ ] Verify an owner-only dry run uploads no files before confirmation.
- [ ] Verify one real test scene only after the user explicitly approves a real image call.
- [ ] Deliver the preview URL and leave root-domain routing unchanged.
