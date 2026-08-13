# Infinite Canvas Embedded Workbench Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an authenticated `#/infinite-canvas` destination to `app.changyicn.com` that fills the current workbench with a separately hosted Infinite Canvas instance running on the local Windows machine.

**Architecture:** The existing React/Vite workbench owns navigation and authentication. A focused React host component embeds `https://canvas.changyicn.com/` in a full-size iframe, while Docker runs `tigerowo/infinite-canvas` locally and Cloudflare Tunnel publishes only that service. The Cloudflare Worker deployment remains independent, so a canvas outage cannot break upload or results pages.

**Tech Stack:** React 19, TypeScript, Vite, Vitest, Testing Library, Cloudflare Workers/Wrangler, Docker Desktop, Docker Compose, Cloudflare Tunnel.

---

## File map

- Modify `src/web/workbench/types.ts`: add the `infinite-canvas` navigation type.
- Modify `src/web/workbench/WorkbenchApp.tsx`: parse and serialize the new hash route, add navigation, and render the host page.
- Modify `src/web/workbench/WorkbenchApp.test.tsx`: cover route parsing, navigation, authentication shell behavior, and regressions.
- Create `src/web/workbench/InfiniteCanvasPage.tsx`: isolated iframe/loading/error UI.
- Create `src/web/workbench/InfiniteCanvasPage.test.tsx`: host-page behavior tests.
- Modify `src/web/workbench/workbench.css`: full-screen canvas layout and responsive behavior.
- Create `deploy/infinite-canvas/docker-compose.yml`: local service and persistent volumes.
- Create `deploy/infinite-canvas/.env.example`: non-secret deployment settings.
- Create `deploy/infinite-canvas/cloudflared/config.yml.example`: tunnel ingress for `canvas.changyicn.com`.
- Create `deploy/infinite-canvas/README.md`: install, start, recovery, and verification commands.

### Task 1: Add the canvas route contract

**Files:**
- Modify: `src/web/workbench/types.ts`
- Modify: `src/web/workbench/WorkbenchApp.tsx`
- Test: `src/web/workbench/WorkbenchApp.test.tsx`

- [ ] **Step 1: Write failing route tests**

Add these assertions to the existing route test:

```ts
expect(routeFromHash("#/infinite-canvas")).toEqual({ page: "infinite-canvas" });
expect(routeFromHash("#/infinite-canvas/ignored")).toEqual({ page: "infinite-canvas" });
```

Add a navigation test that clicks the `鏃犻檺鐢诲竷` button and expects `window.location.hash` to equal `#/infinite-canvas`.

- [ ] **Step 2: Run the focused test and verify failure**

Run:

```powershell
npx vitest run src/web/workbench/WorkbenchApp.test.tsx
```

Expected: failure because `NavPage` and `routeFromHash` do not support `infinite-canvas` and the navigation button does not exist.

- [ ] **Step 3: Implement the route type and canonical hash**

Change the navigation type to:

```ts
export type NavPage = "upload" | "results" | "infinite-canvas";
```

In `routeFromHash`, add before the fallback:

```ts
if (section === "infinite-canvas") return { page: "infinite-canvas" };
```

In `routeHash`, add before the upload return:

```ts
if (route.page === "infinite-canvas") return "#/infinite-canvas";
```

- [ ] **Step 4: Run the route tests**

Run:

```powershell
npx vitest run src/web/workbench/WorkbenchApp.test.tsx
```

Expected: route assertions pass; navigation test remains failing until Task 3.

### Task 2: Build the isolated iframe host

**Files:**
- Create: `src/web/workbench/InfiniteCanvasPage.tsx`
- Create: `src/web/workbench/InfiniteCanvasPage.test.tsx`

- [ ] **Step 1: Write failing component tests**

Create tests that render the page with an explicit URL and verify:

```tsx
render(<InfiniteCanvasPage src="https://canvas.changyicn.com/" />);
const frame = screen.getByTitle("鏃犻檺鐢诲竷");
expect(frame).toHaveAttribute("src", "https://canvas.changyicn.com/");
expect(frame).toHaveAttribute("allow", expect.stringContaining("clipboard-write"));
expect(screen.getByText("姝ｅ湪杩炴帴鏃犻檺鐢诲竷鈥?)).toBeInTheDocument();
fireEvent.load(frame);
expect(screen.queryByText("姝ｅ湪杩炴帴鏃犻檺鐢诲竷鈥?)).not.toBeInTheDocument();
```

Add a timer-based failure test that advances 15 seconds and verifies a `閲嶆柊鍔犺浇` button appears.

- [ ] **Step 2: Run the new tests and verify failure**

Run:

```powershell
npx vitest run src/web/workbench/InfiniteCanvasPage.test.tsx
```

Expected: failure because the module does not exist.

- [ ] **Step 3: Implement the host component**

Create a component with:

```tsx
export function InfiniteCanvasPage({ src }: { src: string }) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    setLoaded(false);
    setFailed(false);
    const timer = window.setTimeout(() => setFailed(true), 15_000);
    return () => window.clearTimeout(timer);
  }, [src, reloadKey]);

  return <section className="infinite-canvas-host" aria-label="鏃犻檺鐢诲竷宸ヤ綔鍙?>
    {!loaded && !failed && <div className="canvas-host-status">姝ｅ湪杩炴帴鏃犻檺鐢诲竷鈥?/div>}
    {failed && <div className="canvas-host-status canvas-host-error">
      <strong>鏃犻檺鐢诲竷鏆傛椂鏃犳硶杩炴帴</strong>
      <button type="button" onClick={() => setReloadKey((value) => value + 1)}>閲嶆柊鍔犺浇</button>
    </div>}
    <iframe
      key={reloadKey}
      title="鏃犻檺鐢诲竷"
      src={src}
      allow="clipboard-read; clipboard-write; camera; microphone; fullscreen"
      referrerPolicy="same-origin"
      onLoad={() => { setLoaded(true); setFailed(false); }}
    />
  </section>;
}
```

- [ ] **Step 4: Run component tests**

Run:

```powershell
npx vitest run src/web/workbench/InfiniteCanvasPage.test.tsx
```

Expected: all host component tests pass.

### Task 3: Integrate navigation and full-screen layout

**Files:**
- Modify: `src/web/workbench/WorkbenchApp.tsx`
- Modify: `src/web/workbench/WorkbenchApp.test.tsx`
- Modify: `src/web/workbench/workbench.css`

- [ ] **Step 1: Extend the app test**

Update the top-level destination expectation from two to three buttons and verify that clicking `鏃犻檺鐢诲竷` renders `鏃犻檺鐢诲竷宸ヤ綔鍙癭 while upload and task content are absent.

- [ ] **Step 2: Run the app test and verify failure**

Run:

```powershell
npx vitest run src/web/workbench/WorkbenchApp.test.tsx
```

Expected: failure because navigation and page rendering are not integrated.

- [ ] **Step 3: Add navigation and rendering**

Import `InfiniteCanvasPage`, add the third navigation button, and render it using:

```tsx
const canvasUrl = import.meta.env.VITE_INFINITE_CANVAS_URL || "https://canvas.changyicn.com/";

{route.page === "upload" ? (
  <UploadWorkspace
    api={api}
    initialMode={route.uploadMode}
    permissions={session?.permissions}
    onOpenTask={openTask}
  />
) : route.page === "results" ? (
  <TaskCenter
    api={api}
    initialTaskId={route.taskId}
    onSelectTask={openTask}
    onViewResults={openTask}
  />
) : (
  <InfiniteCanvasPage src={canvasUrl} />
)}
```

Apply a `canvas-route` class to the shell/main element when the route is active.

- [ ] **Step 4: Add layout styles**

Add focused rules:

```css
.workbench-shell.canvas-route,
.workbench-shell.canvas-route .workbench-frame,
.workbench-shell.canvas-route .workbench-main {
  min-height: 100vh;
  height: 100vh;
  overflow: hidden;
}

.infinite-canvas-host {
  position: relative;
  width: 100%;
  height: calc(100vh - 62px);
  overflow: hidden;
  background: #0b1018;
}

.infinite-canvas-host iframe {
  width: 100%;
  height: 100%;
  border: 0;
  display: block;
}
```

The existing `.compact-appbar.v2-appbar` has `min-height: 62px`, so the host uses the matching 62px subtraction.

- [ ] **Step 5: Run focused tests and typecheck**

Run:

```powershell
npx vitest run src/web/workbench/WorkbenchApp.test.tsx src/web/workbench/InfiniteCanvasPage.test.tsx
npm run typecheck
```

Expected: tests and TypeScript checks pass.

### Task 4: Add reproducible local deployment files

**Files:**
- Create: `deploy/infinite-canvas/docker-compose.yml`
- Create: `deploy/infinite-canvas/.env.example`
- Create: `deploy/infinite-canvas/cloudflared/config.yml.example`
- Create: `deploy/infinite-canvas/README.md`

- [ ] **Step 1: Add configuration validation test**

Create `scripts/validate-infinite-canvas-deploy.mjs` that parses the compose and tunnel files as text and exits nonzero unless all of these strings exist: `restart: unless-stopped`, `127.0.0.1:3000:3000`, `canvas.changyicn.com`, and `http://host.docker.internal:3000`.

- [ ] **Step 2: Run validation and verify failure**

Run:

```powershell
node scripts/validate-infinite-canvas-deploy.mjs
```

Expected: failure because deployment files do not exist.

- [ ] **Step 3: Create the compose deployment**

Define the Infinite Canvas service from a pinned local checkout/build context, bind only `127.0.0.1:3000`, mount `D:/AI-Web/infinite-canvas-data`, load `.env`, and set `restart: unless-stopped`. Keep secrets out of Git.

- [ ] **Step 4: Create the tunnel configuration**

Define one hostname ingress:

```yaml
ingress:
  - hostname: canvas.changyicn.com
    service: http://host.docker.internal:3000
  - service: http_status:404
```

Document the Cloudflare tunnel login, tunnel creation, DNS route, Windows startup, health check, backup, and recovery commands.

- [ ] **Step 5: Run deployment validation**

Run:

```powershell
node scripts/validate-infinite-canvas-deploy.mjs
```

Expected: `Infinite Canvas deployment configuration is valid.`

### Task 5: Build and local integration verification

**Files:**
- Verify only; no new production files.

- [ ] **Step 1: Run the complete test suite**

Run:

```powershell
npm test
```

Expected: all tests pass.

- [ ] **Step 2: Build the web application**

Run:

```powershell
npm run build
```

Expected: TypeScript and Vite build complete successfully and generate `dist/`.

- [ ] **Step 3: Start the local web preview and canvas stack**

Run the Vite preview and Docker Compose services, then verify `#/upload`, `#/results`, and `#/infinite-canvas` in a browser.

- [ ] **Step 4: Verify isolation behavior**

Stop only the Infinite Canvas service. Confirm that upload and results remain usable and that the canvas page shows its retry state. Restart the service and confirm recovery.

- [ ] **Step 5: Deploy only after local verification**

Run:

```powershell
npx wrangler deploy
```

Expected: deployment succeeds for the `app.changyicn.com` custom domain. Then verify the three routes on the production site.

## Execution safeguards

- The repository already contains unrelated modified and untracked files. Do not reset, clean, stash, or overwrite them.
- Do not commit generated Python bytecode, `dist/`, credentials, tunnel tokens, `.env`, or Docker data.
- Because the working tree is dirty, do not create commits unless the user separately requests commits after reviewing the exact diff.
- If Docker Desktop or Cloudflare authentication is missing, pause only at the authorization step; all code and local configuration work should continue first.

