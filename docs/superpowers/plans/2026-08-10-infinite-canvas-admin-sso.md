# Infinite Canvas Admin SSO Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Infinite Canvas available only to the authenticated administrator of app.changyicn.com, with automatic sign-in and no independent Canvas login UI.

**Architecture:** The outer Cloudflare Worker issues a one-time 60-second HS256 ticket after validating its HttpOnly administrator session. The parent sends that ticket to the iframe with origin-locked postMessage; the Go service exchanges it for a 15-minute JWT marked as a Canvas SSO session, while the Next.js gate rejects direct access and cached legacy tokens.

**Tech Stack:** Cloudflare Workers, Hono JWT, React/Vite/Vitest, Go/Gin/GORM/golang-jwt, Next.js, Zustand, Node test runner, PowerShell.

---

## File map

Main workbench, D:\桌面\出图\changyicn-download-fix:

- Create src/worker/canvas-sso.ts and src/worker/canvas-sso.test.ts for ticket signing.
- Modify src/worker/router.ts and src/worker/router.test.ts for an admin-cookie-only ticket endpoint.
- Modify src/web/workbench/types.ts and src/web/lib/workbench-api.ts for the typed ticket request.
- Modify src/web/workbench/InfiniteCanvasPage.tsx and its test for the parent/iframe handshake.
- Create src/web/workbench/auth-events.ts and modify AuthProvider.tsx plus tests for synchronized logout.
- Modify WorkbenchApp.tsx plus tests to hide and reject the Canvas route for non-admin sessions.

Infinite Canvas, D:\AI-Web\infinite-canvas:

- Modify config/config.go and service/auth.go; create service/canvas_sso.go and its test for SSO-only JWTs.
- Modify handler/auth.go and router/router.go; create router/router_sso_test.go for the HTTP contract.
- Create web/src/lib/canvas-sso-protocol.ts, web/src/services/api/canvas-sso.ts, web/src/components/layout/canvas-sso-gate.tsx, and web/test/canvas-sso-protocol.test.mjs.
- Modify app-providers.tsx, client-root-init.tsx, user-status-actions.tsx, and next.config.ts.
- Modify .env.example and docs/progress/pending-test.md.

---

### Task 1: Outer ticket signer

**Files:**
- Create: src/worker/canvas-sso.test.ts
- Create: src/worker/canvas-sso.ts

- [ ] **Step 1: Write the failing tests**

~~~ts
import { describe, expect, it } from "vitest";
import { verify } from "hono/jwt";
import { issueCanvasSSOTicket } from "./canvas-sso";

describe("issueCanvasSSOTicket", () => {
  const secret = "0123456789abcdef0123456789abcdef";

  it("issues an admin ticket for exactly 60 seconds", async () => {
    const now = new Date("2026-08-10T00:00:00.000Z");
    const result = await issueCanvasSSOTicket(secret, now);
    const claims = await verify(result.ticket, secret, "HS256");
    expect(claims).toMatchObject({
      iss: "changyicn-workbench",
      aud: "infinite-canvas",
      sub: "owner",
      role: "admin",
      iat: 1786320000,
      exp: 1786320060,
    });
    expect(typeof claims.jti).toBe("string");
    expect(result.expiresAt).toBe("2026-08-10T00:01:00.000Z");
  });

  it("rejects weak secrets", async () => {
    await expect(issueCanvasSSOTicket("", new Date())).rejects.toThrow("CANVAS_SSO_SECRET");
    await expect(issueCanvasSSOTicket("short", new Date())).rejects.toThrow("CANVAS_SSO_SECRET");
  });
});
~~~

- [ ] **Step 2: Verify the test fails**

Run from D:\桌面\出图\changyicn-download-fix:

~~~powershell
npm.cmd test -- src/worker/canvas-sso.test.ts
~~~

Expected: FAIL because ./canvas-sso does not exist.

- [ ] **Step 3: Implement the signer**

~~~ts
import { sign } from "hono/jwt";

export type CanvasSSOTicket = { ticket: string; expiresAt: string };

export async function issueCanvasSSOTicket(secret: string, now = new Date()): Promise<CanvasSSOTicket> {
  const value = secret.trim();
  if (value.length < 32) throw new Error("CANVAS_SSO_SECRET must contain at least 32 characters");
  const issuedAt = Math.floor(now.getTime() / 1000);
  const expiresAt = issuedAt + 60;
  const ticket = await sign({
    iss: "changyicn-workbench",
    aud: "infinite-canvas",
    sub: "owner",
    role: "admin",
    iat: issuedAt,
    exp: expiresAt,
    jti: crypto.randomUUID(),
  }, value, "HS256");
  return { ticket, expiresAt: new Date(expiresAt * 1000).toISOString() };
}
~~~

- [ ] **Step 4: Verify and commit**

~~~powershell
npm.cmd test -- src/worker/canvas-sso.test.ts
git add src/worker/canvas-sso.ts src/worker/canvas-sso.test.ts
git commit -m "feat: issue short-lived canvas sso tickets"
~~~

Expected: 2 tests pass.

---

### Task 2: Admin-cookie-only ticket endpoint

**Files:**
- Modify: src/worker/router.ts
- Modify: src/worker/router.test.ts

- [ ] **Step 1: Add failing endpoint tests**

Inside the unified web sessions suite, add:

~~~ts
it("issues a canvas ticket only for an administrator cookie", async () => {
  const context = setup();
  const loggedIn = await login(context);
  const cookie = (loggedIn.headers.get("set-cookie") ?? "").split(";")[0];
  const allowed = await context.app.request("/api/canvas/sso-ticket", {
    method: "POST",
    headers: { Cookie: cookie, Origin: "http://localhost", "Sec-Fetch-Site": "same-origin" },
  }, context.env);
  const denied = await context.app.request("/api/canvas/sso-ticket", {
    method: "POST",
    headers: { "X-Staff-Code": "STAFF1", "X-Device-Id": "staff-browser" },
  }, context.env);
  expect(allowed.status).toBe(200);
  expect(await allowed.json()).toMatchObject({ ticket: expect.any(String), expiresAt: expect.any(String) });
  expect(denied.status).toBe(403);
});

it("rejects cross-site canvas ticket requests", async () => {
  const context = setup();
  const loggedIn = await login(context);
  const cookie = (loggedIn.headers.get("set-cookie") ?? "").split(";")[0];
  const response = await context.app.request("/api/canvas/sso-ticket", {
    method: "POST",
    headers: { Cookie: cookie, Origin: "https://attacker.invalid", "Sec-Fetch-Site": "cross-site" },
  }, context.env);
  expect(response.status).toBe(403);
});
~~~

Add CANVAS_SSO_SECRET to the setup environment with value 0123456789abcdef0123456789abcdef.

- [ ] **Step 2: Verify failure**

~~~powershell
npm.cmd test -- src/worker/router.test.ts -t "canvas ticket"
~~~

Expected: FAIL because the route is not registered.

- [ ] **Step 3: Add the binding and route**

Add this binding to Env:

~~~ts
CANVAS_SSO_SECRET: string;
~~~

Import issueCanvasSSOTicket and register this route after /api/auth/logout:

~~~ts
app.post("/api/canvas/sso-ticket", async (c) => {
  const cookie = c.req.header("Cookie");
  if (!hasSessionCookie(cookie)) return c.json({ error: "admin-required" }, 403);
  const denied = rejectCrossSiteCookieMutation(c);
  if (denied) return denied;
  const session = await readSession(c.env.DB, cookie, new Date(), c.env.OWNER_KEY);
  if (!session) return c.json({ error: "admin-required" }, 403);
  try {
    return c.json(await issueCanvasSSOTicket(c.env.CANVAS_SSO_SECRET, new Date()));
  } catch {
    return c.json({ error: "canvas-sso-unavailable" }, 503);
  }
});
~~~

- [ ] **Step 4: Verify and commit**

~~~powershell
npm.cmd test -- src/worker/router.test.ts
git add src/worker/router.ts src/worker/router.test.ts
git commit -m "feat: protect canvas sso ticket endpoint"
~~~

Expected: the router suite passes and no response contains the secret.

---

### Task 3: Parent iframe handshake

**Files:**
- Modify: src/web/workbench/types.ts
- Modify: src/web/lib/workbench-api.ts
- Modify: src/web/workbench/InfiniteCanvasPage.tsx
- Modify: src/web/workbench/InfiniteCanvasPage.test.tsx
- Modify: src/web/workbench/WorkbenchApp.tsx

- [ ] **Step 1: Add failing handshake tests**

~~~tsx
it("sends a ticket only after a ready message from the configured canvas", async () => {
  const api = { canvasSSOTicket: vi.fn().mockResolvedValue({ ticket: "signed-ticket", expiresAt: "2026-08-10T00:01:00.000Z" }) } as unknown as WorkbenchApi;
  render(<InfiniteCanvasPage src="https://canvas.changyicn.com/" api={api} />);
  const frame = screen.getByTitle("无限画布") as HTMLIFrameElement;
  const postMessage = vi.spyOn(frame.contentWindow!, "postMessage");
  fireEvent(window, new MessageEvent("message", {
    origin: "https://canvas.changyicn.com",
    source: frame.contentWindow,
    data: { type: "canvas:sso-ready" },
  }));
  await waitFor(() => expect(api.canvasSSOTicket).toHaveBeenCalledTimes(1));
  expect(postMessage).toHaveBeenCalledWith(
    { type: "canvas:sso-ticket", ticket: "signed-ticket" },
    "https://canvas.changyicn.com",
  );
});

it("ignores ready messages from a foreign origin", async () => {
  const api = { canvasSSOTicket: vi.fn() } as unknown as WorkbenchApi;
  render(<InfiniteCanvasPage src="https://canvas.changyicn.com/" api={api} />);
  const frame = screen.getByTitle("无限画布") as HTMLIFrameElement;
  fireEvent(window, new MessageEvent("message", {
    origin: "https://attacker.invalid",
    source: frame.contentWindow,
    data: { type: "canvas:sso-ready" },
  }));
  await Promise.resolve();
  expect(api.canvasSSOTicket).not.toHaveBeenCalled();
});
~~~

- [ ] **Step 2: Verify failure**

~~~powershell
npm.cmd test -- src/web/workbench/InfiniteCanvasPage.test.tsx
~~~

Expected: FAIL because the api prop and handshake do not exist.

- [ ] **Step 3: Add the typed API**

In types.ts:

~~~ts
export type CanvasSSOTicket = { ticket: string; expiresAt: string };
~~~

In WorkbenchApi:

~~~ts
canvasSSOTicket(): Promise<CanvasSSOTicket> {
  return this.postJson<CanvasSSOTicket>("/canvas/sso-ticket");
}
~~~

- [ ] **Step 4: Implement the strict message bridge**

Update InfiniteCanvasPage to accept api: WorkbenchApi, keep a ref to the iframe, derive new URL(src).origin, and register these exact handlers:

~~~tsx
const postTicket = async () => {
  try {
    const result = await api.canvasSSOTicket();
    if (disposed) return;
    frameRef.current?.contentWindow?.postMessage(
      { type: "canvas:sso-ticket", ticket: result.ticket },
      canvasOrigin,
    );
    setError("");
    window.clearInterval(refreshTimer);
    refreshTimer = window.setInterval(() => void postTicket(), 10 * 60 * 1_000);
  } catch {
    if (!disposed) setError("管理员身份验证失败，请重新进入");
  }
};

const onMessage = (event: MessageEvent) => {
  if (event.origin !== canvasOrigin || event.source !== frameRef.current?.contentWindow) return;
  if (event.data?.type === "canvas:sso-ready" || event.data?.type === "canvas:sso-required") void postTicket();
};

const onLogout = () => {
  frameRef.current?.contentWindow?.postMessage({ type: "canvas:sso-logout" }, canvasOrigin);
  window.clearInterval(refreshTimer);
};
~~~

The effect must remove both listeners, clear the interval, and mark disposed on cleanup. Add a role=alert status for ticket errors. Pass api from WorkbenchApp:

~~~tsx
<InfiniteCanvasPage src={canvasUrl} api={api} />
~~~

- [ ] **Step 5: Verify and commit**

~~~powershell
npm.cmd test -- src/web/workbench/InfiniteCanvasPage.test.tsx src/web/lib/workbench-api.test.ts
git add src/web/workbench/types.ts src/web/lib/workbench-api.ts src/web/workbench/InfiniteCanvasPage.tsx src/web/workbench/InfiniteCanvasPage.test.tsx src/web/workbench/WorkbenchApp.tsx
git commit -m "feat: bridge workbench auth into canvas iframe"
~~~

Expected: the focused tests pass.

---

### Task 4: Admin-only navigation and synchronized logout

**Files:**
- Create: src/web/workbench/auth-events.ts
- Modify: src/web/workbench/AuthProvider.tsx
- Modify: src/web/workbench/AuthProvider.test.tsx
- Modify: src/web/workbench/WorkbenchApp.tsx
- Modify: src/web/workbench/WorkbenchApp.test.tsx
- Modify: src/web/workbench/InfiniteCanvasPage.tsx

- [ ] **Step 1: Add failing behavior tests**

~~~tsx
it("hides Infinite Canvas and returns to upload for a staff session", async () => {
  window.history.replaceState({}, "", "/#/infinite-canvas");
  vi.mocked(fetch).mockResolvedValue(json({ kind: "staff", permissions: ["batch", "free", "results"] }));
  render(<WorkbenchApp />);
  const nav = await screen.findByRole("navigation", { name: "主导航" });
  expect(within(nav).queryByRole("button", { name: "无限画布" })).not.toBeInTheDocument();
  await waitFor(() => expect(window.location.hash).toBe("#/upload"));
});

it("announces canvas logout before clearing the outer session", async () => {
  vi.mocked(fetch).mockResolvedValueOnce(json(session)).mockResolvedValueOnce(json({ ok: true }));
  const listener = vi.fn();
  window.addEventListener("changyi:canvas-logout", listener);
  render(<AuthProvider><SessionProbe /></AuthProvider>);
  await screen.findByText("会话：admin");
  fireEvent.click(screen.getByRole("button", { name: "退出登录" }));
  await waitFor(() => expect(listener).toHaveBeenCalledTimes(1));
  window.removeEventListener("changyi:canvas-logout", listener);
});
~~~

- [ ] **Step 2: Verify failure**

~~~powershell
npm.cmd test -- src/web/workbench/WorkbenchApp.test.tsx src/web/workbench/AuthProvider.test.tsx
~~~

Expected: FAIL because the route is still visible and no logout event exists.

- [ ] **Step 3: Add auth-events.ts**

~~~ts
export const WORKBENCH_AUTH_CHANNEL = "changyi-auth";
export const CANVAS_LOGOUT_EVENT = "changyi:canvas-logout";

export function announceCanvasLogout() {
  window.dispatchEvent(new Event(CANVAS_LOGOUT_EVENT));
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(WORKBENCH_AUTH_CHANNEL);
  channel.postMessage({ type: "logout" });
  channel.close();
}

export function subscribeToRemoteLogout(onLogout: () => void) {
  if (typeof BroadcastChannel === "undefined") return () => undefined;
  const channel = new BroadcastChannel(WORKBENCH_AUTH_CHANNEL);
  channel.onmessage = (event) => {
    if (event.data?.type === "logout") onLogout();
  };
  return () => channel.close();
}
~~~

- [ ] **Step 4: Wire logout and route gating**

AuthProvider must call announceCanvasLogout before explicit logout and when the API broadcasts 401. It must subscribe once to remote logout, dispatch CANVAS_LOGOUT_EVENT locally, and clear the session.

WorkbenchShell must use:

~~~tsx
const { session, logout } = useAuth();
const canOpenCanvas = session?.kind === "admin";

useEffect(() => {
  if (!canOpenCanvas && route.page === "infinite-canvas") commitRoute({ page: "upload" });
}, [canOpenCanvas, route.page]);
~~~

Render the Infinite Canvas button and route only when canOpenCanvas is true. InfiniteCanvasPage must import CANVAS_LOGOUT_EVENT from auth-events.ts.

- [ ] **Step 5: Run the full outer suite and commit**

~~~powershell
npm.cmd test
npm.cmd run build
git add src/web/workbench/auth-events.ts src/web/workbench/AuthProvider.tsx src/web/workbench/AuthProvider.test.tsx src/web/workbench/WorkbenchApp.tsx src/web/workbench/WorkbenchApp.test.tsx src/web/workbench/InfiniteCanvasPage.tsx
git commit -m "feat: restrict canvas entry to workbench admins"
~~~

Expected: all Vitest tests and the Vite build pass.

---

### Task 5: Canvas backend ticket verification and SSO-only JWTs

**Files:**
- Modify: D:\AI-Web\infinite-canvas\config\config.go
- Create: D:\AI-Web\infinite-canvas\service\canvas_sso.go
- Create: D:\AI-Web\infinite-canvas\service\canvas_sso_test.go
- Modify: D:\AI-Web\infinite-canvas\service\auth.go

- [ ] **Step 1: Write failing service tests**

~~~go
package service

import (
    "testing"
    "time"

    "github.com/golang-jwt/jwt/v5"
    "github.com/tigerowo/infinite-canvas/config"
    "github.com/tigerowo/infinite-canvas/model"
)

func signedCanvasTicket(t *testing.T, secret, role, issuer, audience, nonce string, now time.Time) string {
    t.Helper()
    claims := CanvasSSOTicketClaims{
        Role: role,
        RegisteredClaims: jwt.RegisteredClaims{
            Issuer: issuer,
            Audience: jwt.ClaimStrings{audience},
            Subject: "owner",
            ID: nonce,
            IssuedAt: jwt.NewNumericDate(now),
            ExpiresAt: jwt.NewNumericDate(now.Add(time.Minute)),
        },
    }
    token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString([]byte(secret))
    if err != nil { t.Fatal(err) }
    return token
}

func TestCanvasSSOTicketValidationAndReplay(t *testing.T) {
    secret := "0123456789abcdef0123456789abcdef"
    now := time.Date(2026, 8, 10, 0, 0, 0, 0, time.UTC)
    valid := signedCanvasTicket(t, secret, "admin", CanvasSSOIssuer, CanvasSSOAudience, "nonce-1", now)
    claims, err := parseCanvasSSOTicket(valid, secret, now.Add(10*time.Second))
    if err != nil || claims.ID != "nonce-1" { t.Fatalf("claims=%+v err=%v", claims, err) }
    resetCanvasSSONoncesForTest()
    if !consumeCanvasSSONonce(claims.ID, claims.ExpiresAt.Time, now.Add(10*time.Second)) { t.Fatal("first use failed") }
    if consumeCanvasSSONonce(claims.ID, claims.ExpiresAt.Time, now.Add(11*time.Second)) { t.Fatal("replay passed") }

    invalid := []string{
        signedCanvasTicket(t, secret, "user", CanvasSSOIssuer, CanvasSSOAudience, "role", now),
        signedCanvasTicket(t, secret, "admin", "foreign", CanvasSSOAudience, "issuer", now),
        signedCanvasTicket(t, secret, "admin", CanvasSSOIssuer, "foreign", "audience", now),
    }
    for _, token := range invalid {
        if _, err := parseCanvasSSOTicket(token, secret, now.Add(10*time.Second)); err == nil {
            t.Fatal("invalid ticket passed")
        }
    }
}

func TestAdminOnlyModeRejectsLegacyJWT(t *testing.T) {
    original := config.Cfg
    defer func() { config.Cfg = original }()
    config.Cfg.JWTSecret = "jwt-secret-for-tests"
    config.Cfg.CanvasSSOAdminOnly = true
    user := model.User{ID: "admin-1", Username: "admin", Role: model.UserRoleAdmin}
    token, err := newTokenWithSource(user, "password", time.Hour)
    if err != nil { t.Fatal(err) }
    if _, err := ParseToken(token); err == nil { t.Fatal("legacy token passed") }
}
~~~

- [ ] **Step 2: Verify failure**

~~~powershell
Set-Location 'D:\AI-Web\infinite-canvas'
go test ./service
~~~

Expected: FAIL because the SSO claims and helpers do not exist.

- [ ] **Step 3: Add configuration**

~~~go
CanvasSSOSecret    string `env:"CANVAS_SSO_SECRET"`
CanvasSSOAdminOnly bool   `env:"CANVAS_SSO_ADMIN_ONLY" envDefault:"false"`
~~~

- [ ] **Step 4: Implement service/canvas_sso.go**

~~~go
package service

import (
    "errors"
    "strings"
    "sync"
    "time"

    "github.com/golang-jwt/jwt/v5"
    "github.com/tigerowo/infinite-canvas/config"
    "github.com/tigerowo/infinite-canvas/model"
    "github.com/tigerowo/infinite-canvas/repository"
)

const CanvasSSOIssuer = "changyicn-workbench"
const CanvasSSOAudience = "infinite-canvas"
const CanvasSSOAuthSource = "canvas-sso"

type CanvasSSOTicketClaims struct {
    Role string `json:"role"`
    jwt.RegisteredClaims
}

var canvasSSONonces = struct {
    sync.Mutex
    values map[string]time.Time
}{values: map[string]time.Time{}}

func CanvasSSOAdminOnly() bool { return config.Cfg.CanvasSSOAdminOnly }

func parseCanvasSSOTicket(text, secret string, now time.Time) (CanvasSSOTicketClaims, error) {
    claims := CanvasSSOTicketClaims{}
    if len(strings.TrimSpace(secret)) < 32 { return claims, errors.New("canvas sso is not configured") }
    token, err := jwt.ParseWithClaims(text, &claims, func(token *jwt.Token) (any, error) {
        if token.Method.Alg() != jwt.SigningMethodHS256.Alg() { return nil, errors.New("invalid algorithm") }
        return []byte(secret), nil
    }, jwt.WithAudience(CanvasSSOAudience), jwt.WithIssuer(CanvasSSOIssuer), jwt.WithExpirationRequired(), jwt.WithTimeFunc(func() time.Time { return now }))
    if err != nil || !token.Valid || claims.Role != "admin" || claims.Subject != "owner" || claims.ID == "" || claims.ExpiresAt == nil {
        return CanvasSSOTicketClaims{}, errors.New("invalid canvas sso ticket")
    }
    return claims, nil
}

func consumeCanvasSSONonce(nonce string, expiresAt, now time.Time) bool {
    canvasSSONonces.Lock()
    defer canvasSSONonces.Unlock()
    for key, expiry := range canvasSSONonces.values {
        if !expiry.After(now) { delete(canvasSSONonces.values, key) }
    }
    if _, exists := canvasSSONonces.values[nonce]; exists { return false }
    canvasSSONonces.values[nonce] = expiresAt
    return true
}

func resetCanvasSSONoncesForTest() {
    canvasSSONonces.Lock()
    defer canvasSSONonces.Unlock()
    canvasSSONonces.values = map[string]time.Time{}
}

func ExchangeCanvasSSOTicket(ticket string) (model.AuthSession, error) {
    current := time.Now()
    claims, err := parseCanvasSSOTicket(strings.TrimSpace(ticket), config.Cfg.CanvasSSOSecret, current)
    if err != nil || !consumeCanvasSSONonce(claims.ID, claims.ExpiresAt.Time, current) {
        return model.AuthSession{}, safeMessageError{message: "管理员身份验证失败"}
    }
    user, ok, err := repository.GetUserByUsername(strings.TrimSpace(config.Cfg.AdminUsername))
    if err != nil { return model.AuthSession{}, err }
    if !ok || user.Role != model.UserRoleAdmin || user.Status == model.UserStatusBan {
        return model.AuthSession{}, safeMessageError{message: "画布管理员不可用"}
    }
    normalizeUserDefaults(&user)
    user.LastLoginAt = current.Format(time.RFC3339)
    user.UpdatedAt = user.LastLoginAt
    user, err = repository.SaveUser(user)
    if err != nil { return model.AuthSession{}, err }
    return newSessionWithSource(user, CanvasSSOAuthSource, 15*time.Minute)
}
~~~

- [ ] **Step 5: Add AuthSource and source-aware token helpers**

Add this field to TokenClaims:

~~~go
AuthSource string `json:"authSource,omitempty"`
~~~

After JWT parsing succeeds:

~~~go
if config.Cfg.CanvasSSOAdminOnly && claims.AuthSource != CanvasSSOAuthSource {
    return TokenClaims{}, errors.New("登录状态无效")
}
~~~

Replace the token creation internals with:

~~~go
func newSession(user model.User) (model.AuthSession, error) {
    hours := config.Cfg.JWTExpireHours
    if hours <= 0 { hours = 168 }
    return newSessionWithSource(user, "password", time.Duration(hours)*time.Hour)
}

func newSessionWithSource(user model.User, source string, ttl time.Duration) (model.AuthSession, error) {
    token, err := newTokenWithSource(user, source, ttl)
    if err != nil { return model.AuthSession{}, err }
    return model.AuthSession{Token: token, User: model.PublicUser(user)}, nil
}

func newTokenWithSource(user model.User, source string, ttl time.Duration) (string, error) {
    issuedAt := time.Now()
    claims := TokenClaims{
        UserID: user.ID,
        Username: user.Username,
        Role: user.Role,
        AuthSource: source,
        RegisteredClaims: jwt.RegisteredClaims{
            ExpiresAt: jwt.NewNumericDate(issuedAt.Add(ttl)),
            IssuedAt: jwt.NewNumericDate(issuedAt),
            Subject: user.ID,
        },
    }
    return jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString([]byte(config.Cfg.JWTSecret))
}
~~~

- [ ] **Step 6: Verify and commit**

~~~powershell
go test ./service
git add config/config.go service/auth.go service/canvas_sso.go service/canvas_sso_test.go
git commit -m "feat: exchange workbench tickets for canvas sessions"
~~~

Expected: all service tests pass.

---

### Task 6: Canvas HTTP endpoint and legacy-login shutdown

**Files:**
- Modify: D:\AI-Web\infinite-canvas\handler\auth.go
- Modify: D:\AI-Web\infinite-canvas\router\router.go
- Create: D:\AI-Web\infinite-canvas\router\router_sso_test.go

- [ ] **Step 1: Write failing router tests**

~~~go
package router

import (
    "net/http"
    "net/http/httptest"
    "strings"
    "testing"

    "github.com/tigerowo/infinite-canvas/config"
)

func TestAdminOnlyModeBlocksLegacyAuthRoutes(t *testing.T) {
    original := config.Cfg
    defer func() { config.Cfg = original }()
    config.Cfg.CanvasSSOAdminOnly = true
    engine := New()
    for _, path := range []string{"/api/auth/login", "/api/auth/register", "/api/admin/login"} {
        request := httptest.NewRequest(http.MethodPost, path, strings.NewReader("{}"))
        response := httptest.NewRecorder()
        engine.ServeHTTP(response, request)
        if response.Code != http.StatusForbidden { t.Fatalf("%s returned %d", path, response.Code) }
    }
}

func TestCanvasSSORejectsInvalidTicket(t *testing.T) {
    original := config.Cfg
    defer func() { config.Cfg = original }()
    config.Cfg.CanvasSSOAdminOnly = true
    config.Cfg.CanvasSSOSecret = "0123456789abcdef0123456789abcdef"
    engine := New()
    request := httptest.NewRequest(http.MethodPost, "/api/auth/sso", strings.NewReader("{\"ticket\":\"invalid\"}"))
    response := httptest.NewRecorder()
    engine.ServeHTTP(response, request)
    if response.Code != http.StatusUnauthorized { t.Fatalf("got %d", response.Code) }
}
~~~

- [ ] **Step 2: Verify failure**

~~~powershell
go test ./router
~~~

Expected: FAIL because the route and guards do not exist.

- [ ] **Step 3: Add the handler and guards**

~~~go
type canvasSSORequest struct {
    Ticket string `json:"ticket"`
}

func CanvasSSO(w http.ResponseWriter, r *http.Request) {
    var request canvasSSORequest
    _ = json.NewDecoder(r.Body).Decode(&request)
    session, err := service.ExchangeCanvasSSOTicket(request.Ticket)
    if err != nil {
        FailWithStatus(w, http.StatusUnauthorized, "管理员身份验证失败")
        return
    }
    OK(w, session)
}
~~~

At the start of Register, Login, LinuxDoAuthorize, LinuxDoCallback, and AdminLogin:

~~~go
if service.CanvasSSOAdminOnly() {
    FailWithStatus(w, http.StatusForbidden, "请从主工作台进入")
    return
}
~~~

Register:

~~~go
api.POST("/auth/sso", gin.WrapF(handler.CanvasSSO))
~~~

- [ ] **Step 4: Verify and commit**

~~~powershell
go test ./...
git add handler/auth.go router/router.go router/router_sso_test.go
git commit -m "feat: expose admin-only canvas sso endpoint"
~~~

Expected: all Go packages pass.

---

### Task 7: Canvas frontend SSO gate and no inner login

**Files:**
- Create: D:\AI-Web\infinite-canvas\web\src\lib\canvas-sso-protocol.ts
- Create: D:\AI-Web\infinite-canvas\web\src\services\api\canvas-sso.ts
- Create: D:\AI-Web\infinite-canvas\web\src\components\layout\canvas-sso-gate.tsx
- Create: D:\AI-Web\infinite-canvas\web\test\canvas-sso-protocol.test.mjs
- Modify: D:\AI-Web\infinite-canvas\web\src\components\layout\app-providers.tsx
- Modify: D:\AI-Web\infinite-canvas\web\src\components\layout\client-root-init.tsx
- Modify: D:\AI-Web\infinite-canvas\web\src\components\layout\user-status-actions.tsx

- [ ] **Step 1: Write failing protocol tests**

~~~js
import test from "node:test";
import assert from "node:assert/strict";
import { isCanvasLogoutMessage, isCanvasTicketMessage } from "../src/lib/canvas-sso-protocol.ts";

test("accepts only exact ticket messages", () => {
  assert.equal(isCanvasTicketMessage({ type: "canvas:sso-ticket", ticket: "abc" }), true);
  assert.equal(isCanvasTicketMessage({ type: "canvas:sso-ticket", ticket: "" }), false);
  assert.equal(isCanvasTicketMessage({ type: "canvas:sso-ticket" }), false);
  assert.equal(isCanvasTicketMessage({ type: "other", ticket: "abc" }), false);
});

test("accepts only the exact logout message", () => {
  assert.equal(isCanvasLogoutMessage({ type: "canvas:sso-logout" }), true);
  assert.equal(isCanvasLogoutMessage({ type: "logout" }), false);
  assert.equal(isCanvasLogoutMessage(null), false);
});
~~~

- [ ] **Step 2: Verify failure**

~~~powershell
Set-Location 'D:\AI-Web\infinite-canvas'
node --test web/test/canvas-sso-protocol.test.mjs
~~~

Expected: FAIL because the protocol module does not exist.

- [ ] **Step 3: Implement protocol and API modules**

~~~ts
export const canvasSSOAdminOnly = process.env.NEXT_PUBLIC_CANVAS_SSO_ADMIN_ONLY === "true";
export const workbenchOrigin = process.env.NEXT_PUBLIC_WORKBENCH_ORIGIN || "https://app.changyicn.com";

export function isCanvasTicketMessage(value: unknown): value is { type: "canvas:sso-ticket"; ticket: string } {
    if (!value || typeof value !== "object") return false;
    const message = value as { type?: unknown; ticket?: unknown };
    return message.type === "canvas:sso-ticket" && typeof message.ticket === "string" && message.ticket.length > 0;
}

export function isCanvasLogoutMessage(value: unknown): value is { type: "canvas:sso-logout" } {
    return !!value && typeof value === "object" && (value as { type?: unknown }).type === "canvas:sso-logout";
}
~~~

~~~ts
import { apiPost } from "@/services/api/request";
import type { AuthSession } from "@/services/api/auth";

export function exchangeCanvasSSOTicket(ticket: string) {
    return apiPost<AuthSession>("/api/auth/sso", { ticket });
}
~~~

- [ ] **Step 4: Implement CanvasSSOGate**

CanvasSSOGate must:

1. Clear the persisted Canvas session before any admin-only render.
2. Block when window.parent equals window.
3. Send canvas:sso-ready only to workbenchOrigin.
4. Accept messages only when event.origin equals workbenchOrigin and event.source equals window.parent.
5. Exchange only validated canvas:sso-ticket messages.
6. Require session.user.role to equal admin before calling setSession.
7. Clear the store and block on canvas:sso-logout.
8. Render Chinese states: 正在验证管理员身份…, 管理员身份验证失败，请重新进入, and 请从主工作台以管理员身份进入.

Use this exact exchange body:

~~~tsx
const onMessage = async (event: MessageEvent) => {
    if (event.origin !== workbenchOrigin || event.source !== window.parent) return;
    if (isCanvasLogoutMessage(event.data)) {
        clearSession();
        setState("blocked");
        return;
    }
    if (!isCanvasTicketMessage(event.data)) return;
    setState("checking");
    try {
        const session = await exchangeCanvasSSOTicket(event.data.ticket);
        if (!active || session.user.role !== "admin") throw new Error("admin required");
        setSession(session.token, session.user);
        setState("active");
        window.parent.postMessage({ type: "canvas:sso-authenticated" }, workbenchOrigin);
    } catch {
        if (active) {
            clearSession();
            setState("error");
        }
    }
};
~~~

- [ ] **Step 5: Wire the gate and remove legacy hydration/UI**

In AppProviders:

~~~tsx
<ClientRootInit>
    <CanvasSSOGate>{children}</CanvasSSOGate>
</ClientRootInit>
~~~

In ClientRootInit:

~~~tsx
useEffect(() => {
    if (!isLoginPage && !canvasSSOAdminOnly) void hydrateUser();
}, [hydrateUser, isLoginPage]);
~~~

In UserStatusActions, exclude the divider/logout item and the Login link whenever canvasSSOAdminOnly is true. Keep the administrator avatar, settings, and admin link.

- [ ] **Step 6: Verify and commit**

~~~powershell
Set-Location 'D:\AI-Web\infinite-canvas'
node --test web/test/canvas-sso-protocol.test.mjs web/test/model-channel-selection.test.mjs
Set-Location 'D:\AI-Web\infinite-canvas\web'
npm.cmd run build
Set-Location 'D:\AI-Web\infinite-canvas'
git add web/src/lib/canvas-sso-protocol.ts web/src/services/api/canvas-sso.ts web/src/components/layout/canvas-sso-gate.tsx web/test/canvas-sso-protocol.test.mjs web/src/components/layout/app-providers.tsx web/src/components/layout/client-root-init.tsx web/src/components/layout/user-status-actions.tsx
git commit -m "feat: require workbench sso for canvas ui"
~~~

Expected: 3 Node tests pass and Next build completes.

---

### Task 8: Frame policy and deployment documentation

**Files:**
- Modify: D:\AI-Web\infinite-canvas\web\next.config.ts
- Modify: D:\AI-Web\infinite-canvas\.env.example
- Modify: D:\AI-Web\infinite-canvas\docs\progress\pending-test.md

- [ ] **Step 1: Configure build flags and frame-ancestors**

Inside nextConfig:

~~~ts
const canvasSSOAdminOnly = process.env.NEXT_PUBLIC_CANVAS_SSO_ADMIN_ONLY === "true";
const workbenchOrigin = process.env.NEXT_PUBLIC_WORKBENCH_ORIGIN || "https://app.changyicn.com";
~~~

Add:

~~~ts
env: {
    NEXT_PUBLIC_APP_VERSION: localVersion,
    NEXT_PUBLIC_APP_RELEASES: JSON.stringify(releases),
    NEXT_PUBLIC_CANVAS_SSO_ADMIN_ONLY: String(canvasSSOAdminOnly),
    NEXT_PUBLIC_WORKBENCH_ORIGIN: workbenchOrigin,
},
async headers() {
    if (!canvasSSOAdminOnly) return [];
    return [{
        source: "/:path*",
        headers: [{ key: "Content-Security-Policy", value: "frame-ancestors " + workbenchOrigin }],
    }];
},
~~~

- [ ] **Step 2: Document environment variables**

~~~dotenv
# 仅允许主工作台管理员通过短期 SSO 票据进入画布。
CANVAS_SSO_ADMIN_ONLY=false
CANVAS_SSO_SECRET=
NEXT_PUBLIC_CANVAS_SSO_ADMIN_ONLY=false
NEXT_PUBLIC_WORKBENCH_ORIGIN=https://app.changyicn.com
~~~

- [ ] **Step 3: Record pending acceptance behavior**

~~~markdown
- 管理员从主工作台进入无限画布时自动授权；画布内不再显示登录、注册或退出入口。
- 员工、客户、未登录用户、直接访问画布域名以及仅持有旧画布 Token 的访问均被拒绝。
- 外层退出登录后，已打开的画布会话同步清除；创作 Agent 继续使用已配置的文本和图片模型。
~~~

- [ ] **Step 4: Verify and commit**

~~~powershell
Set-Location 'D:\AI-Web\infinite-canvas'
go test ./...
node --test web/test/canvas-sso-protocol.test.mjs web/test/model-channel-selection.test.mjs
Set-Location 'D:\AI-Web\infinite-canvas\web'
npm.cmd run build
Set-Location 'D:\AI-Web\infinite-canvas'
git add web/next.config.ts .env.example docs/progress/pending-test.md
git commit -m "docs: configure admin-only canvas deployment"
~~~

Expected: Go tests, Node tests, and Next build pass.

---

### Task 9: Install the shared secret, deploy, and verify

**State:**
- Cloudflare Worker secret CANVAS_SSO_SECRET
- Windows user environment CANVAS_SSO_SECRET
- Local listeners on 127.0.0.1:3000 and 127.0.0.1:8080
- app.changyicn.com and canvas.changyicn.com

- [ ] **Step 1: Generate one secret without printing it**

~~~powershell
$bytes = New-Object byte[] 32
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$rng.GetBytes($bytes)
$rng.Dispose()
$canvasSecret = [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+','-').Replace('/','_')
[Environment]::SetEnvironmentVariable('CANVAS_SSO_SECRET', $canvasSecret, 'User')
$env:CANVAS_SSO_SECRET = $canvasSecret
Set-Location 'D:\桌面\出图\changyicn-download-fix'
$canvasSecret | npx.cmd wrangler secret put CANVAS_SSO_SECRET
if ($LASTEXITCODE -ne 0) { throw 'Cloudflare secret installation failed' }
Write-Output ('Canvas SSO secret installed; length=' + $canvasSecret.Length)
~~~

Expected: Wrangler confirms only the secret name; console prints only its length.

- [ ] **Step 2: Set non-secret flags**

~~~powershell
[Environment]::SetEnvironmentVariable('CANVAS_SSO_ADMIN_ONLY', 'true', 'User')
[Environment]::SetEnvironmentVariable('NEXT_PUBLIC_CANVAS_SSO_ADMIN_ONLY', 'true', 'User')
[Environment]::SetEnvironmentVariable('NEXT_PUBLIC_WORKBENCH_ORIGIN', 'https://app.changyicn.com', 'User')
$env:CANVAS_SSO_ADMIN_ONLY = 'true'
$env:NEXT_PUBLIC_CANVAS_SSO_ADMIN_ONLY = 'true'
$env:NEXT_PUBLIC_WORKBENCH_ORIGIN = 'https://app.changyicn.com'
~~~

- [ ] **Step 3: Build local binaries and standalone assets**

~~~powershell
Set-Location 'D:\AI-Web\infinite-canvas'
go build -o bin\server.exe .
Set-Location 'D:\AI-Web\infinite-canvas\web'
npm.cmd run build
Copy-Item -Recurse -Force '.next\static' '.next\standalone\.next\static'
Copy-Item -Recurse -Force 'public' '.next\standalone\public'
~~~

Expected: server.exe is replaced and standalone contains static and public assets.

- [ ] **Step 4: Restart only ports 3000 and 8080**

~~~powershell
foreach ($port in 3000, 8080) {
    Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty OwningProcess -Unique |
        ForEach-Object { Stop-Process -Id $_ -Force }
}
Start-Process -FilePath 'powershell.exe' -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File "D:\AI-Web\infinite-canvas\start-infinite-canvas.ps1"' -WindowStyle Hidden
~~~

Expected: fresh listeners appear on both ports.

- [ ] **Step 5: Test, build, and deploy the outer workbench**

~~~powershell
Set-Location 'D:\桌面\出图\changyicn-download-fix'
npm.cmd test
npm.cmd run build
npx.cmd wrangler deploy
~~~

Expected: automated checks pass and Wrangler reports deployment success.

- [ ] **Step 6: Verify public boundaries**

~~~powershell
Invoke-WebRequest 'http://127.0.0.1:8080/api/health' -UseBasicParsing | Select-Object StatusCode
Invoke-WebRequest 'http://127.0.0.1:3000/' -UseBasicParsing | Select-Object StatusCode
try { Invoke-WebRequest 'https://app.changyicn.com/api/canvas/sso-ticket' -Method Post -UseBasicParsing } catch { $_.Exception.Response.StatusCode.value__ }
Invoke-WebRequest 'https://canvas.changyicn.com/' -UseBasicParsing | Select-Object StatusCode
~~~

Expected: health and public Canvas return 200; unauthenticated ticket request returns 403.

- [ ] **Step 7: Browser acceptance**

1. Open https://app.changyicn.com/#/infinite-canvas with the current administrator session.
2. Confirm the inner Canvas has no 登录, 注册, or 退出登录 entry.
3. Confirm the Agent no longer reports 全局文本模型尚未配置完成.
4. Send 生成一张沙发图片 and verify a text-model call and a gpt-image-2 result.
5. Open https://canvas.changyicn.com directly and verify 请从主工作台以管理员身份进入.
6. Log out of the outer workbench and verify the original Canvas tab becomes blocked immediately.

- [ ] **Step 8: Final regression**

~~~powershell
Set-Location 'D:\桌面\出图\changyicn-download-fix'
npm.cmd test
npm.cmd run build
Set-Location 'D:\AI-Web\infinite-canvas'
go test ./...
node --test web/test/canvas-sso-protocol.test.mjs web/test/model-channel-selection.test.mjs
~~~

Expected: every automated check passes after deployment.

