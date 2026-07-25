# UI Redesign and Image Studio Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Redesign the live site as an A-style clear furniture workstation with C-style editorial polish and add a one-result Image studio for prompt-only and reference-image generation.

**Architecture:** Keep the React/Vite frontend, Hono Worker, D1/KV storage and outbound Python bridge. Split the web UI into a shared shell plus two focused studios, extend job contracts and D1 with Image-task metadata, and route prompt-only jobs to `/v1/images/generations` and reference jobs to `/v1/images/edits` while retaining serial execution.

**Tech Stack:** React, TypeScript, Vite, Hono, Cloudflare Workers, D1, KV, Python 3.12, Vitest, Testing Library, unittest.

**Repository note:** This project is not currently a Git repository, so commit steps are replaced by full-test checkpoints and Cloudflare deploy version IDs.

---

## File map

- Create `src/web/components/AppShell.tsx`: navigation, bridge badge and responsive page frame.
- Create `src/web/components/StudioHome.tsx`: two feature-entry cards.
- Create `src/web/components/SofaStudio.tsx`: existing sofa workflow in the redesigned three-column layout.
- Create `src/web/components/ImageStudio.tsx`: prompt/reference form and one-image result canvas.
- Create `src/web/components/ResultGallery.tsx`: grouped furniture results and single Image results.
- Create `src/web/lib/image-task.ts`: pure validation, aspect ratio and API-mode selection.
- Modify `src/web/App.tsx`: route state and shared orchestration only.
- Replace `src/web/styles.css`: ivory, ink-green, wood and brass visual system.
- Modify `src/shared/contracts.ts`: Image task and unified queue contracts.
- Create `migrations/0002_image_jobs.sql`: Image task metadata and reference assets.
- Modify `src/worker/router.ts`: Image job API, KV assets, result and claim payloads.
- Modify `bridge/client.py` and `bridge/runner.py`: generations/edits routing.

---

### Task 1: Pure Image task rules

**Files:** Create `src/web/lib/image-task.test.ts`, `src/web/lib/image-task.ts`; modify `src/shared/contracts.ts`.

- [ ] Write failing tests:

```ts
expect(resolveImageMode([])).toBe("generation");
expect(resolveImageMode([new File(["x"], "ref.png")])).toBe("reference_edit");
expect(validateImageDraft({ prompt: "", references: [], ratio: "square", model: "gpt-image-2" }))
  .toEqual({ ok: false, message: "请输入生图提示词" });
expect(availableRatios([])).not.toContain("source");
```

- [ ] Run `npm.cmd test -- src/web/lib/image-task.test.ts`; expect failure because implementation is absent.
- [ ] Implement `ImageRatio`, `ImageMode`, `resolveImageMode`, `availableRatios` and `validateImageDraft`. Reject empty prompts, unsupported files, files over 25 MiB and `source` ratio without references.
- [ ] Run the focused test and require PASS.

### Task 2: Application shell and visual system

**Files:** Create `src/web/components/AppShell.tsx`, `StudioHome.tsx`, `AppShell.test.tsx`; modify `App.tsx`; replace `styles.css`.

- [ ] Write failing tests for visible navigation entries, active state and switching to each studio.
- [ ] Run `npm.cmd test -- src/web/components/AppShell.test.tsx`; expect failure.
- [ ] Implement route state:

```ts
export type Workspace = "home" | "sofa" | "image" | "results";
const [workspace, setWorkspace] = useState<Workspace>("home");
```

- [ ] Implement compact header and home cards. Use links with `aria-current`, visible keyboard focus and no full reload.
- [ ] Replace tokens:

```css
:root {
  --ivory:#f7f4ed; --paper:#fffdf8; --ink:#1d2923;
  --forest:#1f4d3a; --wood:#e9dfd1; --brass:#9a7446; --line:#d8d0c4;
}
```

- [ ] Remove the oversized operational hero. Use restrained serif headings, large image surfaces, fine borders, maximum 12px card radius and reduced-motion support.
- [ ] Run shell and existing App tests; require PASS.

### Task 3: Sofa studio redesign without behavior changes

**Files:** Create `SofaStudio.tsx`, `SofaStudio.test.tsx`, `ResultGallery.tsx`; modify `App.tsx`.

- [ ] Write failing tests for the three regions “唯一主产品 / 场景清单 / 任务与结果”, disabled confirmation before preflight and exactly five process steps.
- [ ] Run the focused test; expect failure.
- [ ] Extract existing product, scene, scan, selection, access-code and upload behavior into `SofaStudio`. Inject a typed API factory so tests prove scan does not call the cloud.
- [ ] Implement desktop columns `minmax(260px,.9fr) minmax(340px,1.2fr) minmax(300px,1fr)` and stack them below 900px.
- [ ] Implement editorial result groups keyed by original scene name, numbered `00—04`, with single/group download and 24-hour expiry text.
- [ ] Run SofaStudio, App and preflight tests; require PASS.

### Task 4: D1 schema and Worker Image API

**Files:** Create `migrations/0002_image_jobs.sql`, `src/worker/image-routes.test.ts`; modify `router.ts` and contracts.

- [ ] Write failing tests for prompt validation, supported ratio, fixed result count one, reference upload requirement, ordered reference keys and unauthorized 401.
- [ ] Run the focused test; expect failure.
- [ ] Add migration:

```sql
ALTER TABLE jobs ADD COLUMN task_type TEXT NOT NULL DEFAULT 'sofa_pipeline';
ALTER TABLE jobs ADD COLUMN prompt TEXT;
ALTER TABLE jobs ADD COLUMN model TEXT;
ALTER TABLE jobs ADD COLUMN image_ratio TEXT;
CREATE TABLE image_references (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  source_name TEXT NOT NULL,
  asset_key TEXT,
  UNIQUE(job_id, position)
);
```

- [ ] Implement `POST /api/image-jobs`. Create `image_generation` without references or `image_reference_edit` with references. Always create exactly one pending result step.
- [ ] Implement `PUT /api/image-jobs/:id/references/:referenceId`, 25 MiB validation, 24-hour KV expiry and confirmation requiring all declared references.
- [ ] Extend bridge claims with discriminated task types, prompt, model, ratio and ordered reference keys.
- [ ] Run Worker tests; require PASS.

### Task 5: Image Studio frontend

**Files:** Create `ImageStudio.tsx`, `ImageStudio.test.tsx`; modify `src/web/lib/api.ts`.

- [ ] Write failing tests for prompt-only mode, multiple reference previews, reorder/remove/clear, ratio availability, default model, fixed quantity one, pre-confirmation no upload and result canvas.
- [ ] Run the focused test; expect failure.
- [ ] Add typed methods:

```ts
createImageJob(input: { prompt:string; model:string; ratio:ImageRatio; references:string[] }): Promise<ImageJob>;
uploadImageReference(jobId:string, referenceId:string, file:Blob): Promise<void>;
confirmImageJob(jobId:string): Promise<void>;
```

- [ ] Implement the two-column studio. Left: prompt, references, ratio, model, confirmation and Generate. Right: empty canvas, progress, one result, Download and Generate again.
- [ ] Load models through the authenticated Worker endpoint, keep IDs containing `image`, prefer `gpt-image-2`, and show a clear no-model state.
- [ ] Run component and API tests; require PASS and no fetch before Generate.

### Task 6: Bridge generations/edits routing

**Files:** Modify `bridge/client.py`, `bridge/runner.py`, `bridge/tests/test_bridge.py`.

- [ ] Write failing tests: prompt-only uses JSON generations; references use multipart edits in stored order; exactly one result uploads; the current sofa group completes before another job claim.
- [ ] Run `python -m unittest bridge.tests.test_bridge -v`; expect failure on missing routing.
- [ ] Implement:

```py
def generate(self, prompt: str, model: str, size: str) -> bytes:
    payload = json.dumps({
        "prompt": prompt, "model": model, "size": size,
        "n": 1, "response_format": "b64_json",
    }).encode("utf-8")
```

- [ ] POST prompt-only tasks to `/images/generations`. Route reference tasks to `/images/edits` without adding the sofa product image. Reuse base64/URL parsing.
- [ ] Preserve one retry, 30/60-second backoff and the three-failure circuit breaker.
- [ ] Run all Python tests; require PASS.

### Task 7: Polling, results and bridge status

**Files:** Create `src/web/lib/job-polling.ts`, its test; modify both studios and Worker router.

- [ ] Write failing tests for queued/running/completed/failed, expired KV output and offline bridge.
- [ ] Add authenticated bridge heartbeat and owner health. Consider the bridge online only when heartbeat is newer than 20 seconds.
- [ ] Poll active jobs every two seconds, pause when the document is hidden and stop on terminal states.
- [ ] Download authenticated result bytes using the server output name. Display “结果已过期” for missing expired KV objects.
- [ ] Run polling and component tests; require PASS.

### Task 8: Migration, visual QA and deployment

**Files:** Update `README.md`, `bridge/README.md`, and this plan’s checkboxes during execution.

- [ ] Apply `0002_image_jobs.sql` remotely with `npx.cmd wrangler d1 migrations apply changyicn-sofa-pipeline --remote`.
- [ ] Run `npm.cmd test`, `npm.cmd run typecheck`, `npm.cmd run build`, and `python -m unittest discover -s bridge/tests -v`; require all exit 0.
- [ ] Inspect production preview at 1440×900, 900×1000 and 390×844. Verify no horizontal overflow, visible focus, large previews and reachable final actions.
- [ ] Deploy with `npx.cmd wrangler deploy`; require `app.changyicn.com` and a new Worker version ID.
- [ ] Restart exactly one hidden `python -u -m bridge.runner` process and require zero startup errors.
- [ ] Verify `/`, `/api/health`, unauthorized 401, bridge status and both navigation entries.
- [ ] Do not make a real image call until the user explicitly approves. Then submit one prompt-only `gpt-image-2` task and verify exactly one downloadable result.
