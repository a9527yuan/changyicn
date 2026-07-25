# Admin, Staff, and Customer Access Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add distinct administrator, permanent per-employee staff, and quota-limited temporary customer identities with device binding and secure credential lifecycle management.

**Architecture:** Keep `OWNER_KEY` as the universal administrator credential. Store employee identities in `principals` and their hashed permanent codes in `staff_credentials`; continue storing temporary customer codes in `access_codes`. Authenticate all non-admin users through one role-aware middleware, set owner and permissions in request context, and enforce task ownership at every non-admin route.

**Tech Stack:** TypeScript, Hono, Cloudflare Workers/D1/KV, React, Vitest, Testing Library

---

### Task 1: Extend the database for permanent employee credentials

**Files:**
- Create: `migrations/0007_staff_identity_management.sql`
- Test: local Wrangler D1 migration chain

- [ ] **Step 1: Write migration expectations**

Record the required schema in a migration test command: `principals.kind` must continue accepting `staff` and `customer`; `staff_credentials` must gain `status`, `trusted_device_hash`, `created_at`, and `updated_at`; indexes must support token and status lookups.

- [ ] **Step 2: Run the schema query before migration**

Run `npx.cmd wrangler d1 execute changyicn-sofa-pipeline --local --command "PRAGMA table_info(staff_credentials);"` and confirm the new lifecycle columns are absent.

- [ ] **Step 3: Create the migration**

Use additive `ALTER TABLE` statements for `status`, `created_at`, and `updated_at`, retain the existing unique `token_hash`, and add an index on `(status, principal_id)`. Do not store plaintext credentials.

- [ ] **Step 4: Apply all migrations locally**

Run `npx.cmd wrangler d1 migrations apply changyicn-sofa-pipeline --local` and query `PRAGMA table_info(staff_credentials);`. Expect every required column and no pending migration.

### Task 2: Add role-aware authentication and employee management routes

**Files:**
- Modify: `src/worker/router.ts`
- Modify: `src/worker/router.test.ts`
- Modify: `src/worker/image-routes.test.ts`

- [ ] **Step 1: Write failing authentication tests**

Add tests proving: `OWNER_KEY` yields `kind: admin`; an active staff code yields `kind: staff` and binds the first device; a second device receives `staff-device-conflict`; disabled staff is rejected; customer behavior remains unchanged.

- [ ] **Step 2: Run focused tests and verify RED**

Run `npm.cmd test -- src/worker/router.test.ts`. Expect failures because staff-code authentication and the admin session kind do not exist.

- [ ] **Step 3: Implement unified authentication**

Recognize `Authorization: Bearer OWNER_KEY` as admin, `X-Staff-Code` plus `X-Device-Id` as staff, and `X-Access-Code` plus `X-Device-Id` as customer. Normalize and hash codes, atomically bind a missing device hash, set `owner`, `actorKind`, `isAdmin`, and permissions, and return precise error codes.

- [ ] **Step 4: Write failing employee lifecycle tests**

Cover `POST /api/admin/staff`, `POST /api/admin/staff/:id/reset-code`, `POST /api/admin/staff/:id/unbind-device`, and `POST /api/admin/staff/:id/disable`. Assert reset invalidates the old hash and only the new raw code is returned once.

- [ ] **Step 5: Implement employee lifecycle routes**

Generate eight-character unambiguous codes, persist only SHA-256 hashes, return raw codes only from create/reset responses, and stop active work owned by a disabled principal from claiming further steps.

- [ ] **Step 6: Add temporary-code reset and unbind routes**

Write failing tests first, then implement reset-code and unbind-device for `access_codes`. Reset must replace `code_hash`, clear device binding, reset activation to `ready`, and invalidate the old code.

- [ ] **Step 7: Verify route tests GREEN**

Run `npm.cmd test -- src/worker/router.test.ts src/worker/image-routes.test.ts` and expect all focused tests to pass.

### Task 3: Enforce permissions and task isolation

**Files:**
- Modify: `src/worker/router.ts`
- Modify: `src/worker/router.test.ts`
- Modify: `src/worker/image-routes.test.ts`

- [ ] **Step 1: Write failing permission tests**

Prove admin can access all management routes; staff and customer receive 401/403 for admin routes; staff and customer can use workbench routes; each non-admin identity receives 404 for another identity's job, result, retry, pause, resume, or stop request.

- [ ] **Step 2: Run focused tests and verify RED**

Run the worker tests and confirm at least the staff workbench and cross-owner cases fail for the expected reason.

- [ ] **Step 3: Apply permission middleware**

Use authenticated context for workbench routes and `requireAdmin` for management routes. Preserve `owner_id` predicates on every non-admin task mutation and result read. Allow admin task overview to query across owners without weakening user routes.

- [ ] **Step 4: Verify focused tests GREEN**

Run the worker test files and expect all permission and isolation cases to pass.

### Task 4: Add three-way login and role-specific navigation

**Files:**
- Modify: `src/web/App.tsx`
- Modify: `src/web/App.test.tsx`
- Modify: `src/web/components/AppShell.tsx`
- Modify: `src/web/components/AppShell.test.tsx`
- Modify: `src/web/lib/api.ts`
- Modify: `src/web/lib/api.test.ts`

- [ ] **Step 1: Write failing UI and API tests**

Assert login offers `管理员`, `内部员工`, and `临时用户`; API headers are `Authorization`, `X-Staff-Code`, or `X-Access-Code` respectively; staff navigation excludes task overview and credential management; admin sees both.

- [ ] **Step 2: Run focused tests and verify RED**

Run `npm.cmd test -- src/web/App.test.tsx src/web/components/AppShell.test.tsx src/web/lib/api.test.ts` and confirm failures match the missing role split.

- [ ] **Step 3: Implement credential kinds and session routing**

Extend `PipelineApi` credential kind to `admin | staff | customer`, attach the correct headers, retain one persistent random device ID for non-admin users, and render navigation from server permissions instead of treating all staff as admin.

- [ ] **Step 4: Verify focused tests GREEN**

Run the three focused test files and expect all login, header, and navigation tests to pass.

### Task 5: Build employee and temporary-code management UI

**Files:**
- Modify: `src/web/components/AccessCodeManager.tsx`
- Modify: `src/web/components/AccessCodeManager.test.tsx`
- Modify: `src/web/lib/api.ts`
- Modify: `src/web/lib/api.test.ts`

- [ ] **Step 1: Write failing management tests**

Test separate employee and temporary-user sections; multiple newly created codes remain visible in creation order; each has name, type, code, and copy action; reset appends a new one-time code; unbind and disable refresh the corresponding table.

- [ ] **Step 2: Run focused tests and verify RED**

Run `npm.cmd test -- src/web/components/AccessCodeManager.test.tsx src/web/lib/api.test.ts` and confirm failures are due to missing lifecycle actions and single-value created-code state.

- [ ] **Step 3: Implement management API methods**

Add typed list/create/reset/unbind/disable methods for staff and customer identities. Surface server error messages without exposing stored hashes.

- [ ] **Step 4: Implement management UI**

Replace the single `created` string with an in-memory array of one-time credentials. Add role tabs or clearly separated sections, copy buttons, reset, unbind, and disable actions. Keep customer note optional and auto-generate a display name when blank.

- [ ] **Step 5: Verify focused tests GREEN**

Run the management and API tests and expect all cases to pass.

### Task 6: Full verification and production rollout

**Files:**
- Verify all modified source, migration, and test files.

- [ ] **Step 1: Run full verification**

Run `npm.cmd test`, `npm.cmd run typecheck`, and `npm.cmd run build`. Expect zero failures and exit code 0 for each command.

- [ ] **Step 2: Verify the migration against a fresh local database**

Apply migrations `0001` through `0007` locally and confirm there are no pending migrations.

- [ ] **Step 3: Back up production D1**

Run `$backup="C:\Users\Administrator\Documents\Codex\2026-07-18\changyicn-ui-implementation\work\d1-before-0007-$((Get-Date).ToString('yyyyMMdd-HHmmss')).sql"; npx.cmd wrangler d1 export changyicn-sofa-pipeline --remote --output $backup; if ((Get-Item -LiteralPath $backup).Length -le 0) { throw 'empty D1 backup' }`.

- [ ] **Step 4: Request explicit rollout approval**

Report verification evidence and request approval before mutating the production database or deploying.

- [ ] **Step 5: Apply migration and deploy**

After approval, run remote migrations and `npx.cmd wrangler deploy`.

- [ ] **Step 6: Smoke test production**

Verify `/api/health`, administrator login, one employee create/login/device-conflict/unbind flow, one temporary-code create flow, role-specific navigation, and public asset hash. Disable test identities after verification.
