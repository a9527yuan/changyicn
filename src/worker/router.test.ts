import { verify } from "hono/jwt";
import { describe, expect, it } from "vitest";
import { createApp } from "./router";

const env = { OWNER_KEY: "owner", BRIDGE_KEY: "bridge" } as never;

describe("worker access boundaries", () => {
  it("exposes health without credentials", async () => {
    const response = await createApp().request("/api/health", {}, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true });
  });

  it("rejects owner routes without owner credentials", async () => {
    const response = await createApp().request("/api/jobs/missing", {}, env);
    expect(response.status).toBe(401);
  });

  it("rejects bridge routes with the owner credential", async () => {
    const response = await createApp().request("/api/bridge/claim", {
      method: "POST",
      headers: { "X-Bridge-Key": "owner" },
    }, env);
    expect(response.status).toBe(401);
  });

  it("rejects heartbeat before parsing or touching storage", async () => {
    const response = await createApp().request("/api/bridge/heartbeat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ models: ["gpt-image-2"], timestamp: 1 }),
    }, env);
    expect(response.status).toBe(401);
  });

  it("allows an active customer access code to create an isolated batch job", async () => {
    const statements: Array<{ sql: string; args: unknown[] }> = [];
    const DB = {
      prepare(sql: string) {
        const statement = {
          sql, args: [] as unknown[],
          bind(...args: unknown[]) { this.args = args; return this; },
          async first() {
            if (sql.includes("FROM access_codes JOIN principals")) return {
              id: "code-1", principal_id: "customer-1", principal_status: "active",
              status: "active", expires_at: "2099-01-01T00:00:00.000Z", active_device_hash: null,
            };
            return null;
          },
          async run() { statements.push({ sql, args: this.args }); return { meta: { changes: 1 } }; },
        };
        return statement;
      },
      async batch(batch: Array<{ run(): Promise<unknown> }>) { for (const item of batch) await item.run(); return []; },
    };
    const response = await createApp().request("/api/jobs", {
      method: "POST",
      headers: { "content-type": "application/json", "X-Access-Code": "ABCD1234", "X-Device-Id": "browser-1" },
      body: JSON.stringify({ scenes: ["001.png"], keepReplacement: false }),
    }, { OWNER_KEY: "owner", BRIDGE_KEY: "bridge", DB } as never);
    expect(response.status).toBe(201);
    expect(statements.some(({ sql, args }) => sql.startsWith("INSERT INTO jobs") && args.includes("customer-1"))).toBe(true);
    expect(statements.some(({ sql }) => sql.includes("quota_used") || sql.startsWith("INSERT INTO quota_ledger"))).toBe(false);
  });
  it("reports the owner credential as an administrator session", async () => {
    const response = await createApp().request("/api/session", {
      headers: { Authorization: "Bearer owner" },
    }, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ kind: "admin", permissions: expect.arrayContaining(["admin"]) });
  });

  it("authenticates a permanent staff code and binds its first device", async () => {
    const writes: string[] = [];
    const DB = {
      prepare(sql: string) {
        return {
          args: [] as unknown[],
          bind(...args: unknown[]) { this.args = args; return this; },
          async first() {
            if (sql.includes("FROM staff_credentials") && sql.includes("JOIN principals")) return {
              principal_id: "staff-1", principal_status: "active", credential_status: "active", trusted_device_hash: null,
            };
            return null;
          },
          async run() { writes.push(sql); return { meta: { changes: 1 } }; },
        };
      },
    };
    const response = await createApp().request("/api/session", {
      headers: { "X-Staff-Code": "EMPLOYEE1", "X-Device-Id": "staff-browser" },
    }, { OWNER_KEY: "owner", BRIDGE_KEY: "bridge", DB } as never);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ kind: "staff", ownerId: "staff-1", permissions: ["batch", "free", "results"] });
    expect(writes.some((sql) => sql.includes("trusted_device_hash"))).toBe(true);
  });
  it("creates a permanent staff identity without storing the raw code", async () => {
    const statements: Array<{ sql: string; args: unknown[] }> = [];
    const DB = {
      prepare(sql: string) {
        return {
          args: [] as unknown[], bind(...args: unknown[]) { this.args = args; return this; },
          async run() { statements.push({ sql, args: this.args }); return { meta: { changes: 1 } }; },
        };
      },
      async batch(batch: Array<{ run(): Promise<unknown> }>) { for (const item of batch) await item.run(); return []; },
    };
    const response = await createApp().request("/api/admin/staff", {
      method: "POST", headers: { Authorization: "Bearer owner", "content-type": "application/json" },
      body: JSON.stringify({ displayName: "员工甲" }),
    }, { OWNER_KEY: "owner", BRIDGE_KEY: "bridge", DB } as never);
    expect(response.status).toBe(201);
    const body = await response.json() as { code: string; id: string };
    expect(body.code).toMatch(/^[A-Z2-9]{8}$/);
    const credentialInsert = statements.find(({ sql }) => sql.startsWith("INSERT INTO staff_credentials"));
    expect(credentialInsert?.args).not.toContain(body.code);
    expect(String(credentialInsert?.args[1])).toMatch(/^[a-f0-9]{64}$/);
  });
});

type StoredAuthSession = {
  id: string;
  token_hash: string;
  owner_id: string;
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
  last_seen_at: string;
};

const digest = async (value: string) => [...new Uint8Array(
  await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

class AuthSessionDb {
  sessions = new Map<string, StoredAuthSession>();
  bridgeStatus: Record<string, unknown> | null = null;
  legacyActor: "staff" | "customer" | null = null;
  failRevoke = false;
  failRead = false;

  prepare(sql: string) {
    const statement = {
      args: [] as unknown[],
      bind(...args: unknown[]) {
        this.args = args;
        return this;
      },
      first: async () => {
        if (sql.includes("FROM bridge_status")) return this.bridgeStatus;
        if (sql.includes("FROM auth_sessions")) {
          if (this.failRead) throw new Error("simulated session read failure");
          const [tokenHash, now] = statement.args.map(String);
          const session = this.sessions.get(tokenHash);
          if (!session || session.revoked_at || session.expires_at <= now) return null;
          return { owner_id: session.owner_id, expires_at: session.expires_at };
        }
        if (this.legacyActor === "staff" && sql.includes("FROM staff_credentials")) {
          return {
            principal_id: "staff-1",
            principal_status: "active",
            credential_status: "active",
            trusted_device_hash: null,
          };
        }
        if (this.legacyActor === "customer" && sql.includes("FROM access_codes JOIN principals")) {
          return {
            id: "code-1",
            principal_id: "customer-1",
            principal_status: "active",
            status: "active",
            expires_at: "2099-01-01T00:00:00.000Z",
            active_device_hash: null,
          };
        }
        if (this.legacyActor === "customer" && sql.startsWith("SELECT quota_total")) {
          return { quota_total: 20, quota_used: 3, expires_at: "2099-01-01T00:00:00.000Z" };
        }
        return null;
      },
      run: async () => {
        if (sql.startsWith("INSERT INTO bridge_status")) {
          const [heartbeat_at, _reported_at, models_json, mode, max_workers, active_workers, degraded_until, degrade_reason, auth_blocked] = statement.args;
          this.bridgeStatus = { heartbeat_at, models_json, mode, max_workers, active_workers, degraded_until, degrade_reason, auth_blocked };
          return { meta: { changes: 1 } };
        }
        if (sql.startsWith("INSERT INTO auth_sessions")) {
          const [id, tokenHash, ownerId, expiresAt, createdAt, lastSeenAt] = statement.args.map(String);
          this.sessions.set(tokenHash, {
            id,
            token_hash: tokenHash,
            owner_id: ownerId,
            expires_at: expiresAt,
            revoked_at: null,
            created_at: createdAt,
            last_seen_at: lastSeenAt,
          });
          return { meta: { changes: 1 } };
        }
        if (sql.startsWith("UPDATE auth_sessions SET revoked_at")) {
          if (this.failRevoke) throw new Error("simulated revoke failure");
          const [revokedAt, tokenHash] = statement.args.map(String);
          const session = this.sessions.get(tokenHash);
          if (session) session.revoked_at = revokedAt;
          return { meta: { changes: session ? 1 : 0 } };
        }
        if (sql.startsWith("UPDATE auth_sessions SET last_seen_at")) {
          const [lastSeenAt, tokenHash] = statement.args.map(String);
          const session = this.sessions.get(tokenHash);
          if (session) session.last_seen_at = lastSeenAt;
          return { meta: { changes: session ? 1 : 0 } };
        }
        if (sql.startsWith("UPDATE staff_credentials") || sql.startsWith("UPDATE access_codes SET active_device_hash")) {
          return { meta: { changes: 1 } };
        }
        if (sql.startsWith("UPDATE jobs SET status")) return { meta: { changes: 1 } };
        return { meta: { changes: 0 } };
      },
    };
    return statement;
  }

  async seed(token: string, values: Partial<StoredAuthSession> = {}) {
    const tokenHash = await digest(token);
    this.sessions.set(tokenHash, {
      id: crypto.randomUUID(),
      token_hash: tokenHash,
      owner_id: "owner",
      expires_at: "2099-01-01T00:00:00.000Z",
      revoked_at: null,
      created_at: "2026-01-01T00:00:00.000Z",
      last_seen_at: "2026-01-01T00:00:00.000Z",
      ...values,
    });
  }
}

describe("unified web sessions", () => {
  const configuredSecret = ["fixture", "owner", "secret"].join(":");
  const canvasSecret = "canvas-sso-secret-that-is-at-least-32-characters";
  const setup = () => {
    const DB = new AuthSessionDb();
    const sessionEnv = { OWNER_KEY: configuredSecret, BRIDGE_KEY: "bridge", CANVAS_SSO_SECRET: canvasSecret, DB } as never;
    return { app: createApp(), DB, env: sessionEnv };
  };
  const login = (context: ReturnType<typeof setup>) => context.app.request("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: configuredSecret }),
  }, context.env);

  it("sets a secure HttpOnly cookie without returning the password or token", async () => {
    const context = setup();
    const response = await login(context);

    expect(response.status).toBe(200);
    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("changyi_session=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("SameSite=Lax");
    const text = await response.text();
    expect(text).not.toContain(configuredSecret);
    expect(text.toLowerCase()).not.toContain("token");
    expect(context.DB.sessions.size).toBe(1);
  });

  it("reports the authenticated administrator through the session cookie", async () => {
    const context = setup();
    const loggedIn = await login(context);
    const cookie = (loggedIn.headers.get("set-cookie") ?? "").split(";")[0];

    const response = await context.app.request("/api/auth/me", { headers: { Cookie: cookie } }, context.env);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      kind: "admin",
      permissions: ["batch", "free", "results"],
    });
  });

  it("rejects incorrect or missing passwords without creating sessions", async () => {
    const context = setup();
    const incorrect = await context.app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: `${configuredSecret}:incorrect` }),
    }, context.env);
    const missing = await context.app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    }, context.env);

    expect(incorrect.status).toBe(401);
    expect(missing.status).toBe(401);
    expect(incorrect.headers.get("set-cookie")).toBeNull();
    expect(missing.headers.get("set-cookie")).toBeNull();
    expect(context.DB.sessions.size).toBe(0);
  });

  it("revokes the database session and clears the cookie on logout", async () => {
    const context = setup();
    const loggedIn = await login(context);
    const cookie = (loggedIn.headers.get("set-cookie") ?? "").split(";")[0];

    const loggedOut = await context.app.request("/api/auth/logout", {
      method: "POST",
      headers: { Cookie: cookie },
    }, context.env);
    const afterLogout = await context.app.request("/api/auth/me", {
      headers: { Cookie: cookie },
    }, context.env);

    expect(loggedOut.status).toBe(200);
    expect(loggedOut.headers.get("set-cookie")).toContain("Max-Age=0");
    expect([...context.DB.sessions.values()][0]?.revoked_at).not.toBeNull();
    expect(afterLogout.status).toBe(401);
  });

  it("rejects expired and revoked session cookies", async () => {
    const context = setup();
    const expiredToken = "e".repeat(43);
    const revokedToken = "r".repeat(43);
    await context.DB.seed(expiredToken, { expires_at: "2000-01-01T00:00:00.000Z" });
    await context.DB.seed(revokedToken, { revoked_at: "2026-01-01T00:00:00.000Z" });

    const expired = await context.app.request("/api/auth/me", {
      headers: { Cookie: `changyi_session=${expiredToken}` },
    }, context.env);
    const revoked = await context.app.request("/api/auth/me", {
      headers: { Cookie: `changyi_session=${revokedToken}` },
    }, context.env);

    expect(expired.status).toBe(401);
    expect(revoked.status).toBe(401);
  });

  it("uses the cookie on an existing protected endpoint", async () => {
    const context = setup();
    const loggedIn = await login(context);
    const cookie = (loggedIn.headers.get("set-cookie") ?? "").split(";")[0];

    const response = await context.app.request("/api/session", { headers: { Cookie: cookie } }, context.env);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ kind: "admin", ownerId: "owner" });
  });

  it("issues an infinite canvas ticket for an administrator session cookie", async () => {
    const context = setup();
    const loggedIn = await login(context);
    const cookie = (loggedIn.headers.get("set-cookie") ?? "").split(";")[0];

    const response = await context.app.request("/api/canvas/sso-ticket", {
      method: "POST",
      headers: { Cookie: cookie },
    }, context.env);

    expect(response.status).toBe(200);
    const body = await response.json() as { ticket: string; expiresAt: string };
    expect(body.expiresAt).toEqual(expect.any(String));
    await expect(verify(body.ticket, canvasSecret, "HS256")).resolves.toMatchObject({
      aud: "infinite-canvas",
      role: "admin",
    });
  });

  it.each([
    ["missing credentials", {}],
    ["owner bearer credentials", { Authorization: `Bearer ${configuredSecret}` }],
    ["staff credentials", { "X-Staff-Code": "STAFF1", "X-Device-Id": "staff-browser" }],
    ["customer credentials", { "X-Access-Code": "CUSTOMER1", "X-Device-Id": "customer-browser" }],
  ])("rejects %s when issuing an infinite canvas ticket", async (_label, headers) => {
    const context = setup();

    const response = await context.app.request("/api/canvas/sso-ticket", {
      method: "POST",
      headers,
    }, context.env);

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "admin-required" });
  });

  it("rejects invalid and expired administrator session cookies for canvas tickets", async () => {
    const invalidContext = setup();
    const invalid = await invalidContext.app.request("/api/canvas/sso-ticket", {
      method: "POST",
      headers: { Cookie: `changyi_session=${"i".repeat(43)}` },
    }, invalidContext.env);

    const expiredContext = setup();
    const loggedIn = await login(expiredContext);
    const cookie = (loggedIn.headers.get("set-cookie") ?? "").split(";")[0];
    const stored = [...expiredContext.DB.sessions.values()][0];
    if (stored) stored.expires_at = "2000-01-01T00:00:00.000Z";
    const expired = await expiredContext.app.request("/api/canvas/sso-ticket", {
      method: "POST",
      headers: { Cookie: cookie },
    }, expiredContext.env);

    expect(invalid.status).toBe(403);
    expect(await invalid.json()).toEqual({ error: "admin-required" });
    expect(expired.status).toBe(403);
    expect(await expired.json()).toEqual({ error: "admin-required" });
  });

  it.each([
    { Authorization: `Bearer ${configuredSecret}` },
    { "X-Staff-Code": "STAFF1", "X-Device-Id": "staff-browser" },
    { "X-Access-Code": "CUSTOMER1", "X-Device-Id": "customer-browser" },
  ])("rejects explicit legacy credentials even alongside an administrator cookie", async (legacyHeaders) => {
    const context = setup();
    const loggedIn = await login(context);
    const cookie = (loggedIn.headers.get("set-cookie") ?? "").split(";")[0];

    const response = await context.app.request("/api/canvas/sso-ticket", {
      method: "POST",
      headers: { Cookie: cookie, ...legacyHeaders } as unknown as Record<string, string>,
    }, context.env);

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "admin-required" });
  });

  it.each([
    { Origin: "https://attacker.invalid" },
    { "Sec-Fetch-Site": "cross-site" },
  ])("rejects cross-site administrator cookie requests for canvas tickets", async (crossSiteHeaders) => {
    const context = setup();
    const loggedIn = await login(context);
    const cookie = (loggedIn.headers.get("set-cookie") ?? "").split(";")[0];

    const response = await context.app.request("/api/canvas/sso-ticket", {
      method: "POST",
      headers: { Cookie: cookie, ...crossSiteHeaders } as unknown as Record<string, string>,
    }, context.env);

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "cross-site-request" });
  });

  it.each([
    ["missing secret", undefined],
    ["short secret", "short-secret"],
  ])("returns canvas SSO unavailable for a %s without exposing it", async (_label, invalidSecret) => {
    const context = setup();
    const loggedIn = await login(context);
    const cookie = (loggedIn.headers.get("set-cookie") ?? "").split(";")[0];
    (context.env as { CANVAS_SSO_SECRET?: string }).CANVAS_SSO_SECRET = invalidSecret;

    const response = await context.app.request("/api/canvas/sso-ticket", {
      method: "POST",
      headers: { Cookie: cookie },
    }, context.env);
    const text = await response.text();

    expect(response.status).toBe(503);
    expect(JSON.parse(text)).toEqual({ error: "canvas-sso-unavailable" });
    if (invalidSecret) expect(text).not.toContain(invalidSecret);
  });

  it("returns canvas SSO unavailable when session storage fails", async () => {
    const context = setup();
    const loggedIn = await login(context);
    const cookie = (loggedIn.headers.get("set-cookie") ?? "").split(";")[0];
    context.DB.failRead = true;

    const response = await context.app.request("/api/canvas/sso-ticket", {
      method: "POST",
      headers: { Cookie: cookie },
    }, context.env);

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "canvas-sso-unavailable" });
  });

  it("allows cookie sessions to read bridge status and image models", async () => {
    const context = setup();
    const loggedIn = await login(context);
    const cookie = (loggedIn.headers.get("set-cookie") ?? "").split(";")[0];

    const heartbeat = await context.app.request("/api/bridge/heartbeat", {
      method: "POST",
      headers: { "content-type": "application/json", "X-Bridge-Key": "bridge" },
      body: JSON.stringify({
        models: ["gpt-image-2"],
        timestamp: Math.floor(Date.now() / 1000),
        mode: "triple",
        maxWorkers: 3,
        activeWorkers: 3,
        degradedUntil: null,
        degradeReason: null,
        authBlocked: false,
      }),
    }, context.env);

    const bridge = await context.app.request("/api/bridge/status", { headers: { Cookie: cookie } }, context.env);
    const models = await context.app.request("/api/image-models", { headers: { Cookie: cookie } }, context.env);

    expect(heartbeat.status).toBe(200);
    expect(bridge.status).toBe(200);
    expect(await bridge.json()).toMatchObject({
      online: true,
      mode: "triple",
      maxWorkers: 3,
      activeWorkers: 3,
      degradedUntil: null,
      degradeReason: null,
      authBlocked: false,
    });
    expect(models.status).toBe(200);
  });

  it("allows the bridge key to read only bridge status for watchdog health checks", async () => {
    const context = setup();

    const status = await context.app.request("/api/bridge/status", {
      headers: { "X-Bridge-Key": "bridge" },
    }, context.env);
    const models = await context.app.request("/api/image-models", {
      headers: { "X-Bridge-Key": "bridge" },
    }, context.env);

    expect(status.status).toBe(200);
    expect(models.status).toBe(401);
  });

  it("invalidates cookie sessions when the configured password rotates", async () => {
    const context = setup();
    const loggedIn = await login(context);
    const cookie = (loggedIn.headers.get("set-cookie") ?? "").split(";")[0];
    (context.env as { OWNER_KEY: string }).OWNER_KEY = `${configuredSecret}:rotated`;

    const response = await context.app.request("/api/auth/me", { headers: { Cookie: cookie } }, context.env);

    expect(response.status).toBe(401);
  });
  it("prefers explicit customer credentials over an administrator cookie", async () => {
    const context = setup();
    context.DB.legacyActor = "customer";
    const loggedIn = await login(context);
    const cookie = (loggedIn.headers.get("set-cookie") ?? "").split(";")[0];

    const response = await context.app.request("/api/session", {
      headers: {
        Cookie: cookie,
        "X-Access-Code": "CUSTOMER1",
        "X-Device-Id": "customer-browser",
      },
    }, context.env);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      kind: "customer",
      ownerId: "customer-1",
      accessCodeId: "code-1",
    });
  });

  it("prefers explicit staff credentials over an administrator cookie", async () => {
    const context = setup();
    context.DB.legacyActor = "staff";
    const loggedIn = await login(context);
    const cookie = (loggedIn.headers.get("set-cookie") ?? "").split(";")[0];

    const response = await context.app.request("/api/session", {
      headers: {
        Cookie: cookie,
        "X-Staff-Code": "STAFF1",
        "X-Device-Id": "staff-browser",
      },
    }, context.env);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ kind: "staff", ownerId: "staff-1" });
  });

  it("prefers an explicit administrator credential over an administrator cookie", async () => {
    const context = setup();
    const loggedIn = await login(context);
    const cookie = (loggedIn.headers.get("set-cookie") ?? "").split(";")[0];
    const stored = [...context.DB.sessions.values()][0];
    if (stored) stored.owner_id = "cookie-owner";

    const response = await context.app.request("/api/session", {
      headers: { Cookie: cookie, Authorization: `Bearer ${configuredSecret}` },
    }, context.env);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ kind: "admin", ownerId: "owner" });
  });

  it("rejects foreign origins and allows same-origin cookie mutations", async () => {
    const context = setup();
    const loggedIn = await login(context);
    const cookie = (loggedIn.headers.get("set-cookie") ?? "").split(";")[0];

    const foreign = await context.app.request("/api/jobs/job-1/pause", {
      method: "POST",
      headers: { Cookie: cookie, Origin: "https://attacker.invalid" },
    }, context.env);
    const sameOrigin = await context.app.request("/api/jobs/job-1/pause", {
      method: "POST",
      headers: { Cookie: cookie, Origin: "http://localhost", "Sec-Fetch-Site": "same-origin" },
    }, context.env);

    expect(foreign.status).toBe(403);
    expect(sameOrigin.status).toBe(200);
  });

  it("rejects cross-site fetch metadata on cookie mutations", async () => {
    const context = setup();
    const loggedIn = await login(context);
    const cookie = (loggedIn.headers.get("set-cookie") ?? "").split(";")[0];

    const response = await context.app.request("/api/jobs/job-1/pause", {
      method: "POST",
      headers: { Cookie: cookie, "Sec-Fetch-Site": "cross-site" },
    }, context.env);

    expect(response.status).toBe(403);
  });

  it("keeps explicit legacy authentication exempt from cookie CSRF checks", async () => {
    const context = setup();
    const loggedIn = await login(context);
    const cookie = (loggedIn.headers.get("set-cookie") ?? "").split(";")[0];

    const response = await context.app.request("/api/jobs/job-1/pause", {
      method: "POST",
      headers: {
        Cookie: cookie,
        Authorization: `Bearer ${configuredSecret}`,
        Origin: "https://attacker.invalid",
        "Sec-Fetch-Site": "cross-site",
      },
    }, context.env);

    expect(response.status).toBe(200);
  });

  it("applies the cookie CSRF check to logout", async () => {
    const context = setup();
    const loggedIn = await login(context);
    const cookie = (loggedIn.headers.get("set-cookie") ?? "").split(";")[0];

    const response = await context.app.request("/api/auth/logout", {
      method: "POST",
      headers: { Cookie: cookie, Origin: "https://attacker.invalid" },
    }, context.env);

    expect(response.status).toBe(403);
    expect([...context.DB.sessions.values()][0]?.revoked_at).toBeNull();
  });

  it("clears the cookie when database revocation fails", async () => {
    const context = setup();
    const loggedIn = await login(context);
    const cookie = (loggedIn.headers.get("set-cookie") ?? "").split(";")[0];
    context.DB.failRevoke = true;

    const response = await context.app.request("/api/auth/logout", {
      method: "POST",
      headers: { Cookie: cookie },
    }, context.env);

    expect(response.status).toBe(503);
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
  });
});

type TraceRow = Record<string, unknown>;
class Task3Statement {
  args: unknown[] = [];
  constructor(readonly db: Task3Db, readonly sql: string) {}
  bind(...args: unknown[]) { this.args = args; return this; }
  run() { return this.db.run(this.sql, this.args); }
  first<T>() { return this.db.first(this.sql, this.args) as Promise<T | null>; }
  async all<T>() { return { results: await this.db.all(this.sql, this.args) as T[] }; }
}
class Task3Db {
  jobs = new Map<string, TraceRow>();
  references = new Map<string, TraceRow>();
  scenes = new Map<string, TraceRow>();
  steps = new Map<string, TraceRow>();
  uniques = new Map<string, TraceRow>();
  manifests: TraceRow[] = [];
  batches: Task3Statement[][] = [];
  statements: Array<{ sql: string; args: unknown[] }> = [];
  retryStep: TraceRow | null = null;
  retryJob: TraceRow | null = null;
  claimStep: TraceRow | null = null;
  staffPrincipal: string | null = null;
  customerAccess = false;
  raceOnInsert = false;
  concurrentWinner: TraceRow | null = null;
  failSceneBatchNumber: number | null = null;
  failSupportFinalize = false;
  failSupportRollback = false;
  failQuotaLedger = false;
  failJobDelete = false;
  rejectMainAssetUpdate = false;
  removeUnreadyProducerOnRead = false;
  holdNextSceneBatch = false;
  private sceneBatchStartedResolve: (() => void) | null = null;
  private sceneBatchReleaseResolve: (() => void) | null = null;
  private sceneBatchStarted = new Promise<void>((resolve) => { this.sceneBatchStartedResolve = resolve; });
  private sceneBatchRelease = new Promise<void>((resolve) => { this.sceneBatchReleaseResolve = resolve; });
  waitForHeldSceneBatch() { return this.sceneBatchStarted; }
  releaseHeldSceneBatch() { this.sceneBatchReleaseResolve?.(); }
  sceneBatchCount = 0;
  prepare(sql: string) { return new Task3Statement(this, sql); }
  async batch(batch: Task3Statement[]) {
    this.batches.push(batch);
    const isSceneBatch = batch.some(({ sql }) => sql.startsWith('INSERT INTO scenes') || sql.startsWith('INSERT INTO steps'));
    if (isSceneBatch) {
      this.sceneBatchCount += 1;
      if (this.holdNextSceneBatch) {
        this.holdNextSceneBatch = false;
        this.sceneBatchStartedResolve?.();
        await this.sceneBatchRelease;
      }
      if (this.failSceneBatchNumber === this.sceneBatchCount) {
        this.failSceneBatchNumber = null;
        throw new Error('simulated scene batch failure');
      }
    }
    const snapshots = {
      jobs: new Map([...this.jobs].map(([key, value]) => [key, { ...value }])),
      references: new Map([...this.references].map(([key, value]) => [key, { ...value }])),
      scenes: new Map([...this.scenes].map(([key, value]) => [key, { ...value }])),
      steps: new Map([...this.steps].map(([key, value]) => [key, { ...value }])),
      uniques: new Map([...this.uniques].map(([key, value]) => [key, { ...value }])),
      manifests: this.manifests.map((row) => ({ ...row })),
    };
    try { for (const statement of batch) await statement.run(); }
    catch (error) {
      this.jobs = snapshots.jobs; this.references = snapshots.references; this.scenes = snapshots.scenes; this.steps = snapshots.steps; this.uniques = snapshots.uniques; this.manifests = snapshots.manifests;
      if (this.concurrentWinner) {
        const winner = this.concurrentWinner; this.concurrentWinner = null;
        this.jobs.set(`${winner.owner_id}|${winner.submit_key}`, winner); this.jobs.set(String(winner.id), winner);
      }
      throw error;
    }
    return [];
  }
  async first(sql: string, args: unknown[]) {
    if (sql.includes('FROM access_codes JOIN principals') && this.customerAccess) return { id: 'code-1', principal_id: 'customer-1', principal_status: 'active', status: 'active', expires_at: '2099-01-01T00:00:00.000Z', active_device_hash: null };
    if (sql.startsWith('UPDATE access_codes SET quota_used=quota_used+') && this.customerAccess) { this.statements.push({ sql, args }); return { cycle_number: 1, expires_at: '2099-01-01T00:00:00.000Z' }; }
    if (sql.includes('FROM wash_scene_uniques')) {
      const key = `${args[0]}|${args[1]}|${args[2]}`; const row = this.uniques.get(key);
      if (!row) return null;
      const job = this.jobs.get(String(row.job_id)); const result = { ...row, position: this.scenes.get(String(row.scene_id))?.position, job_status: job?.status ?? row.job_status };
      if (Number(row.ready) === 0 && this.removeUnreadyProducerOnRead) {
        this.removeUnreadyProducerOnRead = false; this.jobs.delete(String(row.job_id)); this.uniques.delete(key);
      }
      return result;
    }
    if (sql.includes('FROM staff_credentials') && this.staffPrincipal) return { principal_id: this.staffPrincipal, principal_status: 'active', credential_status: 'active', trusted_device_hash: null };
    if (sql.includes('FROM jobs') && sql.includes('submit_key')) return [...this.jobs.values()].find((job) => job.owner_id === args[0] && job.submit_key === args[1]) ?? null;
    if (sql.startsWith("UPDATE steps SET status='claimed'") && sql.includes('RETURNING')) return this.claimStep ? { id: this.claimStep.id, job_id: this.claimStep.job_id } : null;
    if (sql.includes('FROM steps JOIN scenes') && sql.includes('WHERE steps.id=?')) return this.claimStep;
    if (sql.includes('FROM job_support_references') && sql.includes('WHERE id=?')) return this.references.get(String(args[0])) ?? null;
    if (sql.includes('FROM scenes WHERE id=?') && sql.includes('source_asset_hash')) {
      const scene = this.scenes.get(String(args[0]));
      return scene?.job_id === args[1] ? scene : null;
    }
    if (sql.includes('FROM jobs WHERE id=?')) {
      const job = this.retryJob ?? this.jobs.get(String(args[0]));
      if (!job) return null;
      if (sql.includes('(?=1 OR owner_id=?)')) return Number(args[1]) === 1 || job.owner_id === args[2] ? job : null;
      return job.owner_id === args[1] ? job : null;
    }
    if (sql.includes(' FROM steps WHERE id=?')) return this.retryStep;
    if (sql.startsWith('SELECT COUNT(*) AS count FROM steps')) return { count: 1 };
    if (sql.startsWith('SELECT (SELECT COUNT(*) FROM jobs')) return { count: 0 };
    return null;
  }
  async all(sql: string, args: unknown[]) {
    if (sql.includes('FROM wash_submission_scenes')) return this.manifests.filter((row) => row.submission_job_id === args[0]).sort((a, b) => Number(a.position) - Number(b.position));
    if (sql.includes('FROM job_support_references')) return [...this.references.values()].filter((ref) => ref.job_id === args[0]).sort((a, b) => Number(a.position) - Number(b.position));
    if (sql.includes('FROM steps JOIN scenes') && sql.includes('scenes.job_id=?')) {
      return [...this.steps.values()].filter((step) => this.scenes.get(String(step.scene_id))?.job_id === args[0]).sort((a, b) => Number(a.step_index) - Number(b.step_index));
    }
    if (sql.includes('FROM scenes') && sql.includes('job_id=?')) return [...this.scenes.values()].filter((scene) => scene.job_id === args[0]).sort((a, b) => Number(a.position) - Number(b.position));
    return [];
  }
  async run(sql: string, args: unknown[]) {
    this.statements.push({ sql, args });
    if (sql.startsWith('INSERT INTO jobs') && !sql.includes('task_type')) {
      const [id, status, owner_id, keep_replacement, conflict_strategy, submit_key] = args;
      if (!['draft', 'queued', 'running', 'paused', 'stopped', 'completed'].includes(String(status))) throw new Error('CHECK constraint failed: jobs.status');
      const hasPayloadHash = sql.includes('submit_payload_hash');
      const submit_payload_hash = hasPayloadHash ? args[6] : null;
      const display_name = hasPayloadHash ? args[7] : args[6];
      const model = hasPayloadHash ? args[8] : args[7];
      const custom_instructions = hasPayloadHash ? args[9] : args[8];
      const review_template_type = hasPayloadHash ? args[10] : args[9];
      const key = `${owner_id}|${submit_key}`;
      if (this.raceOnInsert) {
        this.raceOnInsert = false;
        this.concurrentWinner = { id: 'concurrent-winner', status: 'draft', owner_id, keep_replacement, conflict_strategy, submit_key, submit_payload_hash, display_name, model, custom_instructions, review_template_type };
        throw new Error('UNIQUE constraint failed: jobs.owner_id, jobs.submit_key');
      }
      if (this.jobs.has(key) && submit_key) throw new Error('UNIQUE constraint failed: jobs.owner_id, jobs.submit_key');
      const main_asset_hash = sql.includes('main_asset_hash') ? args[sql.includes('access_code_id') ? 13 : 11] : null;
      const job = { id, status, owner_id, keep_replacement, conflict_strategy, submit_key, submit_payload_hash, display_name, model, custom_instructions, review_template_type, main_asset_hash, main_asset_key: null };
      this.jobs.set(key, job); this.jobs.set(String(id), job);
    } else if (sql.startsWith('INSERT INTO job_support_references')) {
      const [id, job_id, position, original_name] = args;
      if ([...this.references.values()].some((ref) => ref.job_id === job_id && ref.position === position)) throw new Error('UNIQUE constraint failed: job_support_references.job_id, position');
      this.references.set(String(id), { id, job_id, position, original_name, asset_key: null });
    } else if (sql.startsWith('INSERT INTO scenes')) {
      const [id, job_id, position, source_name, group_name] = args;
      if ([...this.scenes.values()].some((scene) => scene.job_id === job_id && scene.position === position)) throw new Error('UNIQUE constraint failed: scenes.job_id, position');
      this.scenes.set(String(id), { id, job_id, position, source_name, group_name, source_asset_hash: args[5] ?? null, source_asset_key: null });
    } else if (sql.startsWith('INSERT INTO steps')) {
      const [id, job_id, scene_id, step_index, kind, output_name] = args;
      if ([...this.steps.values()].some((step) => step.scene_id === scene_id && step.step_index === step_index)) throw new Error('UNIQUE constraint failed: steps.scene_id, step_index');
      this.steps.set(String(id), { id, job_id, scene_id, step_index, kind, output_name, status: 'pending' });
    } else if (sql.startsWith('INSERT INTO wash_scene_uniques')) {
      const [owner_id, product_hash, scene_hash, job_id, scene_id] = args;
      const key = `${owner_id}|${product_hash}|${scene_hash}`;
      if (this.uniques.has(key)) throw new Error('UNIQUE constraint failed: wash_scene_uniques.owner_id, wash_scene_uniques.product_hash, wash_scene_uniques.scene_hash');
      this.uniques.set(key, { owner_id, product_hash, scene_hash, job_id, scene_id, source_name: this.scenes.get(String(scene_id))?.source_name, job_status: this.jobs.get(String(job_id))?.status, ready: 0 });
    } else if (sql.startsWith('INSERT INTO wash_submission_scenes')) {
      const [submission_job_id, position, source_name, scene_hash, classification, producer_job_id, producer_scene_id, producer_position, producer_job_status] = args;
      if (this.manifests.some((row) => row.submission_job_id === submission_job_id && (row.position === position || row.scene_hash === scene_hash))) throw new Error('UNIQUE constraint failed: wash_submission_scenes');
      this.manifests.push({ submission_job_id, position, source_name, scene_hash, classification, producer_job_id, producer_scene_id, producer_position, producer_job_status });
    } else if (sql.startsWith('INSERT INTO quota_ledger') && this.failQuotaLedger) {
      throw new Error('quota-ledger-failed');
    } else if (sql.startsWith("UPDATE jobs SET status='stopped'") && sql.includes("status='draft'")) {
      for (const job of this.jobs.values()) if (job.id === args[2] && job.status === 'draft') job.status = 'stopped';
    } else if (sql.startsWith('UPDATE wash_scene_uniques SET ready=1')) {
      for (const row of this.uniques.values()) if (row.job_id === args[0]) row.ready = 1;
    } else if (sql.startsWith('DELETE FROM jobs WHERE id=')) {
      if (this.failJobDelete) throw new Error('job-delete-failed');
      const jobId = String(args[0]); const job = this.jobs.get(jobId); this.jobs.delete(jobId);
      if (job) this.jobs.delete(`${job.owner_id}|${job.submit_key}`);
      for (const [key, row] of this.uniques) if (row.job_id === jobId) this.uniques.delete(key);
      for (const [key, row] of this.scenes) if (row.job_id === jobId) this.scenes.delete(key);
      for (const [key, row] of this.steps) if (row.job_id === jobId) this.steps.delete(key);
      this.manifests = this.manifests.filter((row) => row.submission_job_id !== jobId);
    } else if (sql.startsWith('UPDATE staff_credentials')) return { meta: { changes: 1 } };
    else if (sql.startsWith('UPDATE job_support_references SET asset_key=NULL')) {
      const [referenceId, jobId, expected] = args; const ref = this.references.get(String(referenceId));
      if (this.failSupportRollback) throw new Error('support-rollback-failed-sensitive');
      if (!ref || ref.job_id !== jobId || ref.asset_key !== expected) return { meta: { changes: 0 } };
      ref.asset_key = null; return { meta: { changes: 1 } };
    } else if (sql.startsWith('UPDATE job_support_references SET asset_key')) {
      const [assetKey, referenceId, jobId] = args; const ref = this.references.get(String(referenceId));
      const reserving = sql.includes('asset_key IS NULL');
      const expected = reserving ? null : args[3];
      if (!reserving && this.failSupportFinalize) throw new Error('support-finalize-failed-sensitive');
      if (!ref || ref.job_id !== jobId || ref.asset_key !== expected) return { meta: { changes: 0 } };
      ref.asset_key = assetKey; return { meta: { changes: 1 } };
    } else if (sql.startsWith('UPDATE jobs SET main_asset_key') && this.rejectMainAssetUpdate) {
      return { meta: { changes: 0 } };
    } else if (sql.startsWith("UPDATE steps SET status='pending'") && sql.includes("error='prerequisite-replace-failed'")) {
      for (const step of this.steps.values()) {
        if (step.scene_id === args[0] && step.status === 'skipped' && step.error === 'prerequisite-replace-failed') {
          step.status = 'pending';
          if (sql.includes('next_attempt_at=NULL')) step.next_attempt_at = null;
        }
      }
      return { meta: { changes: 1 } };
    } else if (sql.startsWith("UPDATE steps SET status='pending'") && this.retryStep && args.includes(this.retryStep.id)) {
      if (!['failed', 'skipped'].includes(String(this.retryStep.status))) return { meta: { changes: 0 } };
      this.retryStep.status = 'pending';
      if (sql.includes('next_attempt_at=NULL')) this.retryStep.next_attempt_at = null;
      return { meta: { changes: 1 } };
    }
    return { meta: { changes: 1 } };
  }
}
class Task3Kv {
  puts: string[] = [];
  deletes: string[] = [];
  objects = new Set<string>();
  failPut = false;
  failDelete = false;
  async put(key: string) { this.puts.push(key); if (this.failPut) throw new Error('kv-put-failed'); this.objects.add(key); }
  async get(key: string) { return this.objects.has(key) ? new ArrayBuffer(1) : null; }
  async delete(key: string) { this.deletes.push(key); if (this.failDelete) throw new Error('kv-delete-failed-sensitive'); this.objects.delete(key); }
}
const task3Input = (overrides: Record<string, unknown> = {}) => ({
  scenes: ['001.png'], keepReplacement: true, submitKey: 'submit-1', displayName: ' 客厅批次 ',
  model: 'gpt-image-2', reviewTemplateType: 'general', customInstructions: '保持窗帘颜色', supportReferences: ['structure-b.png', 'structure-a.png'], conflictStrategy: 'resume', ...overrides,
});
const task3Request = (body: object, headers: Record<string, string> = { Authorization: 'Bearer owner' }) => ({ method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('full workbench batch extensions', () => {
  it('validates and persists the buyer-review category in idempotent batch jobs', async () => {
    const invalidDb = new Task3Db();
    const invalid = await createApp().request('/api/jobs', task3Request(task3Input({ reviewTemplateType: 'unknown' })), {
      OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB: invalidDb, ASSETS_KV: new Task3Kv(),
    } as never);
    expect(invalid.status).toBe(400);

    const DB = new Task3Db();
    const env = { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: new Task3Kv() } as never;
    const first = await createApp().request('/api/jobs', task3Request(task3Input({ reviewTemplateType: 'fabric' })), env);
    expect(first.status).toBe(201);
    expect([...DB.jobs.values()].some((job) => job.review_template_type === 'fabric')).toBe(true);

    const same = await createApp().request('/api/jobs', task3Request(task3Input({ reviewTemplateType: 'fabric' })), env);
    expect(same.status).toBe(200);
    const changed = await createApp().request('/api/jobs', task3Request(task3Input({ reviewTemplateType: 'leather' })), env);
    expect(changed.status).toBe(409);
  });

  it('resumes pre-template jobs whose non-empty payload hash omitted reviewTemplateType', async () => {
    const DB = new Task3Db();
    const env = { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: new Task3Kv() } as never;
    const legacyHash = async (raw: any) => digest(JSON.stringify({
      displayName: raw.displayName.trim(),
      model: raw.model.trim(),
      customInstructions: raw.customInstructions.trim(),
      keepReplacement: true,
      conflictStrategy: 'resume',
      ...(raw.productHash ? { productHash: raw.productHash, sceneHashes: raw.scenes.map((scene: any) => scene.hash) } : {}),
      scenes: raw.scenes.map((scene: any) => typeof scene === 'string' ? scene.trim() : scene.name.trim()),
      supportReferences: raw.supportReferences,
    }));

    const plain = task3Input({ submitKey: 'legacy-plain' });
    expect((await createApp().request('/api/jobs', task3Request(plain), env)).status).toBe(201);
    DB.jobs.get('owner|legacy-plain')!.submit_payload_hash = await legacyHash(plain);
    expect((await createApp().request('/api/jobs', task3Request(plain), env)).status).toBe(200);

    const hashed = task3Input({ submitKey: 'legacy-hashed', productHash: 'a'.repeat(64), scenes: [{ name: 'one.png', hash: '1'.repeat(64) }], supportReferences: [] });
    expect((await createApp().request('/api/jobs', task3Request(hashed), env)).status).toBe(201);
    DB.jobs.get('owner|legacy-hashed')!.submit_payload_hash = await legacyHash(hashed);
    expect((await createApp().request('/api/jobs', task3Request(hashed), env)).status).toBe(200);
    expect((await createApp().request('/api/jobs', task3Request({ ...hashed, reviewTemplateType: 'fabric' }), env)).status).toBe(409);
  });

  it.each([
    ['invalid product hash', { productHash: 'A'.repeat(64), scenes: [{ name: '20.png', hash: 'b'.repeat(64) }] }, 'bad-image-hash'],
    ['invalid scene hash', { productHash: 'a'.repeat(64), scenes: [{ name: '20.png', hash: 'not-a-hash' }] }, 'bad-image-hash'],
    ['duplicate scene hash', { productHash: 'a'.repeat(64), scenes: [{ name: '20.png', hash: 'b'.repeat(64) }, { name: '31.png', hash: 'b'.repeat(64) }] }, 'duplicate-scene-hash'],
  ])('rejects %s in the hashed batch contract', async (_name, hashed, error) => {
    const DB = new Task3Db();
    const response = await createApp().request('/api/jobs', task3Request(task3Input(hashed)), { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: new Task3Kv() } as never);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error });
  });

  it('accepts valid exact product and scene hashes while normalizing names', async () => {
    const DB = new Task3Db();
    const response = await createApp().request('/api/jobs', task3Request(task3Input({
      productHash: 'a'.repeat(64),
      scenes: [{ name: ' 20.png ', hash: 'b'.repeat(64) }, { name: '31.png', hash: 'c'.repeat(64) }],
    })), { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: new Task3Kv() } as never);
    expect(response.status).toBe(201);
    expect((await response.json() as any).newScenes.map((scene: any) => scene.sourceName)).toEqual(['20.png', '31.png']);
    expect(DB.steps.size).toBe(8);
  });

  it('reserves only the ten new scenes from a 20..40 overlap and creates forty steps', async () => {
    const DB = new Task3Db(); DB.customerAccess = true; const env = { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: new Task3Kv() } as never;
    const hash = (value: number) => value.toString(16).padStart(64, '0');
    const customerHeaders = { 'X-Access-Code': 'CUSTOMER', 'X-Device-Id': 'browser' };
    const customerSubmit = (key: string, from: number, to: number) => createApp().request('/api/jobs', task3Request(task3Input({
      submitKey: key, productHash: 'a'.repeat(64), supportReferences: [],
      scenes: Array.from({ length: to - from + 1 }, (_, index) => ({ name: `${from + index}.png`, hash: hash(from + index) })),
    }), customerHeaders), env);
    expect((await customerSubmit('original', 1, 30)).status).toBe(201);
    const before = DB.steps.size;
    const response = await customerSubmit('overlap', 20, 40); const body = await response.json() as any;
    expect(response.status).toBe(201);
    expect(body.newScenes).toHaveLength(10);
    expect(body.duplicateScenes).toHaveLength(11);
    expect(DB.steps.size - before).toBe(40);
    const afterCreate = DB.steps.size;
    const retry = await customerSubmit('overlap', 20, 40); const retryBody = await retry.json() as any;
    expect(retry.status).toBe(200);
    expect(retryBody.newScenes.map((scene: any) => scene.hash)).toEqual(body.newScenes.map((scene: any) => scene.hash));
    expect(retryBody.duplicateScenes.map((scene: any) => scene.hash)).toEqual(body.duplicateScenes.map((scene: any) => scene.hash));
    expect(DB.steps.size).toBe(afterCreate);
    const externalJobId = body.duplicateScenes[0].jobId as string;
    await DB.run('DELETE FROM jobs WHERE id=?', [externalJobId]);
    const stableRetry = await customerSubmit('overlap', 20, 40);
    expect(stableRetry.status).toBe(200);
    expect(await stableRetry.json()).toEqual(body);
    expect(DB.statements.some(({ sql }) => sql.includes('quota_used') || sql.startsWith('INSERT INTO quota_ledger'))).toBe(false);
  });

  it('dedupes reordered scenes, treats another product as new, and reserves a concurrent triple once', async () => {
    const DB = new Task3Db(); const env = { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: new Task3Kv() } as never;
    const scenes = [{ name: 'one.png', hash: '1'.repeat(64) }, { name: 'two.png', hash: '2'.repeat(64) }];
    const submit = (submitKey: string, productHash: string, values = scenes) => createApp().request('/api/jobs', task3Request(task3Input({ submitKey, productHash, scenes: values, supportReferences: [] })), env);
    expect((await submit('first', 'a'.repeat(64))).status).toBe(201);
    const reordered = await submit('reordered', 'a'.repeat(64), [...scenes].reverse());
    expect(await reordered.json()).toMatchObject({ id: null, status: 'duplicate', newScenes: [], duplicateScenes: [{ hash: '2'.repeat(64) }, { hash: '1'.repeat(64) }] });
    const other = await submit('other-product', 'b'.repeat(64));
    expect((await other.json() as any).newScenes).toHaveLength(2);
    const triple = [{ name: 'three.png', hash: '3'.repeat(64) }];
    const [left, right] = await Promise.all([submit('race-left', 'a'.repeat(64), triple), submit('race-right', 'a'.repeat(64), triple)]);
    const bodies = await Promise.all([left.json(), right.json()]) as any[];
    expect(bodies.flatMap((body) => body.newScenes)).toHaveLength(1);
    expect(bodies.flatMap((body) => body.duplicateScenes)).toHaveLength(1);
  });

  it('creates a customer task without touching the legacy quota ledger', async () => {
    const DB = new Task3Db(); DB.customerAccess = true; DB.failQuotaLedger = true;
    const env = { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: new Task3Kv() } as never;
    const response = await createApp().request('/api/jobs', task3Request(task3Input({
      productHash: 'a'.repeat(64), scenes: [{ name: 'one.png', hash: '1'.repeat(64) }], supportReferences: [],
    }), { 'X-Access-Code': 'CUSTOMER', 'X-Device-Id': 'browser' }), env);
    expect(response.status).toBe(201);
    expect(DB.statements.some(({ sql }) => sql.includes('quota_used') || sql.startsWith('INSERT INTO quota_ledger'))).toBe(false);
    expect(DB.uniques.size).toBe(1);
    expect([...DB.jobs.values()].some((job) => job.status === 'draft')).toBe(true);
  });

  it('does not accept an unfinished producer and reserves after that producer fails', async () => {
    const DB = new Task3Db(); const hash = '1'.repeat(64); const product = 'a'.repeat(64);
    const producer = { id: 'failed-producer', status: 'draft', owner_id: 'owner', submit_key: 'winner' };
    DB.jobs.set('failed-producer', producer); DB.jobs.set('owner|winner', producer);
    DB.scenes.set('failed-scene', { id: 'failed-scene', job_id: 'failed-producer', source_name: 'one.png' });
    DB.uniques.set(`owner|${product}|${hash}`, { owner_id: 'owner', product_hash: product, scene_hash: hash, job_id: 'failed-producer', scene_id: 'failed-scene', source_name: 'one.png', job_status: 'draft', ready: 0 });
    DB.removeUnreadyProducerOnRead = true;
    const response = await createApp().request('/api/jobs', task3Request(task3Input({ submitKey: 'loser', productHash: product, scenes: [{ name: 'one.png', hash }], supportReferences: [] })), { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: new Task3Kv() } as never);
    const body = await response.json() as any;
    expect(response.status).toBe(201);
    expect(body.newScenes).toHaveLength(1);
    expect(body.duplicateScenes).toHaveLength(0);
    expect(DB.uniques.get(`owner|${product}|${hash}`)?.job_id).toBe(body.id);
  });

  it('keeps a ready reservation duplicate even when its real job was stopped', async () => {
    const DB = new Task3Db(); const hash = '1'.repeat(64); const product = 'a'.repeat(64);
    const producer = { id: 'stopped-producer', status: 'stopped', owner_id: 'owner', submit_key: 'winner' };
    DB.jobs.set('stopped-producer', producer); DB.scenes.set('stopped-scene', { id: 'stopped-scene', job_id: producer.id, source_name: 'one.png' });
    DB.uniques.set(`owner|${product}|${hash}`, { owner_id: 'owner', product_hash: product, scene_hash: hash, job_id: producer.id, scene_id: 'stopped-scene', source_name: 'one.png', job_status: 'stopped', ready: 1 });
    const response = await createApp().request('/api/jobs', task3Request(task3Input({ submitKey: 'retry', productHash: product, scenes: [{ name: 'one.png', hash }], supportReferences: [] })), { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: new Task3Kv() } as never);
    expect(await response.json()).toMatchObject({ id: null, status: 'duplicate', duplicateScenes: [{ jobId: producer.id, jobStatus: 'stopped' }] });
    expect(DB.uniques.get(`owner|${product}|${hash}`)?.job_id).toBe(producer.id);
  });

  it('does not run legacy repair when the same hashed submit key is still reserving', async () => {
    const DB = new Task3Db(); DB.holdNextSceneBatch = true;
    const env = { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: new Task3Kv() } as never;
    const input = task3Input({ productHash: 'a'.repeat(64), scenes: [{ name: 'one.png', hash: '1'.repeat(64) }], supportReferences: [] });
    const firstPromise = createApp().request('/api/jobs', task3Request(input), env);
    await DB.waitForHeldSceneBatch();
    const second = await createApp().request('/api/jobs', task3Request(input), env);
    const sceneCountBeforeRelease = DB.scenes.size; const stepCountBeforeRelease = DB.steps.size;
    DB.releaseHeldSceneBatch();
    const first = await firstPromise;
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: 'reservation-in-progress' });
    expect([sceneCountBeforeRelease, stepCountBeforeRelease]).toEqual([0, 0]);
    expect(first.status).toBe(201);
  });

  it('never leaves an empty draft when deleting an all-race-lost temporary job fails', async () => {
    const DB = new Task3Db(); DB.failJobDelete = true;
    const product = 'a'.repeat(64), hash = '1'.repeat(64);
    const originalBatch = DB.batch.bind(DB); let raced = false;
    DB.batch = async (batch: Task3Statement[]) => {
      if (!raced && batch.some(({ sql }) => sql.startsWith('INSERT INTO wash_scene_uniques'))) {
        raced = true; const winner = { id: 'winner', status: 'draft', owner_id: 'owner', submit_key: 'winner' };
        DB.jobs.set('winner', winner); DB.scenes.set('winner-scene', { id: 'winner-scene', job_id: 'winner', source_name: 'one.png' });
        DB.uniques.set(`owner|${product}|${hash}`, { owner_id: 'owner', product_hash: product, scene_hash: hash, job_id: 'winner', scene_id: 'winner-scene', source_name: 'one.png', job_status: 'draft', ready: 1 });
      }
      return originalBatch(batch);
    };
    const response = await createApp().request('/api/jobs', task3Request(task3Input({ submitKey: 'loser', productHash: product, scenes: [{ name: 'one.png', hash }], supportReferences: [] })), { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: new Task3Kv() } as never);
    expect(response.status).toBe(200);
    expect((await response.json() as any).status).toBe('duplicate');
    expect([...DB.jobs.values()].filter((job) => job.id !== 'winner').every((job) => job.status !== 'draft')).toBe(true);
  });

  it('creates idempotently with fixed four steps and ordered support metadata', async () => {
    const DB = new Task3Db(); const env = { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: new Task3Kv() } as never;
    const first = await createApp().request('/api/jobs', task3Request(task3Input()), env);
    const second = await createApp().request('/api/jobs', task3Request(task3Input()), env);
    const one = await first.json() as any; const two = await second.json() as any;
    expect(first.status).toBe(201); expect(second.status).toBe(200); expect(two.id).toBe(one.id);
    expect(DB.statements.filter(({ sql }) => sql.startsWith('INSERT INTO steps'))).toHaveLength(4);
    expect(one.references).toEqual([
      { id: expect.any(String), position: 0, originalName: 'structure-b.png' },
      { id: expect.any(String), position: 1, originalName: 'structure-a.png' },
    ]);
    expect([...DB.jobs.values()].some((job) => job.display_name === '客厅批次' && job.model === 'gpt-image-2' && job.custom_instructions === '保持窗帘颜色')).toBe(true);
  });

  it('recovers a concurrent owner and submit-key unique conflict without duplicate steps', async () => {
    const DB = new Task3Db(); DB.raceOnInsert = true;
    const env = { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: new Task3Kv() } as never;
    const response = await createApp().request('/api/jobs', task3Request(task3Input({ supportReferences: [] })), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: 'concurrent-winner', status: 'draft' });
    expect(DB.steps.size).toBe(4);
  });
  it('allows another owner to reuse a submit key and chunks one hundred scenes by twenty', async () => {
    const DB = new Task3Db(); const env = { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: new Task3Kv() } as never;
    expect((await createApp().request('/api/jobs', task3Request(task3Input()), env)).status).toBe(201);
    DB.staffPrincipal = 'staff-1';
    expect((await createApp().request('/api/jobs', task3Request(task3Input(), { 'X-Staff-Code': 'STAFF1', 'X-Device-Id': 'device' }), env)).status).toBe(201);
    const many = new Task3Db(); const manyEnv = { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB: many, ASSETS_KV: new Task3Kv() } as never;
    const scenes = Array.from({ length: 100 }, (_, index) => `${index}.png`);
    expect((await createApp().request('/api/jobs', task3Request(task3Input({ scenes, supportReferences: [] })), manyEnv)).status).toBe(201);
    expect(many.statements.filter(({ sql }) => sql.startsWith('INSERT INTO steps'))).toHaveLength(400);
    expect(many.batches.length).toBeGreaterThanOrEqual(5);
    expect(many.batches.every((batch) => batch.filter(({ sql }) => sql.startsWith('INSERT INTO scenes')).length <= 20)).toBe(true);
  });

  it('preserves legacy keepReplacement storage but keeps strict workbench true-only', async () => {
    const legacyDb = new Task3Db();
    const legacyEnv = { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB: legacyDb, ASSETS_KV: new Task3Kv() } as never;
    expect((await createApp().request('/api/jobs', task3Request({ scenes: ['old.png'], keepReplacement: false }), legacyEnv)).status).toBe(201);
    expect([...legacyDb.jobs.values()].some((job) => job.keep_replacement === 0)).toBe(true);
    expect(legacyDb.steps.size).toBe(4);
    const request = async (body: object) => { const DB = new Task3Db(); return createApp().request('/api/jobs', task3Request(body), { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: new Task3Kv() } as never); };
    expect((await request(task3Input({ keepReplacement: false }))).status).toBe(400);
    expect((await request(task3Input({ submitKey: 'x'.repeat(129) }))).status).toBe(400);
    expect((await request(task3Input({ displayName: ' ' }))).status).toBe(400);
    expect((await request(task3Input({ model: '' }))).status).toBe(400);
    expect((await request(task3Input({ model: 'x'.repeat(129) }))).status).toBe(400);
    expect((await request(task3Input({ customInstructions: 'x'.repeat(1201) }))).status).toBe(400);
    expect((await request(task3Input({ supportReferences: Array(5).fill('x.png') }))).status).toBe(400);
    expect((await request(task3Input({ scenes: Array(101).fill('x.png') }))).status).toBe(400);
  });

  it('stores a stable payload hash that excludes submitKey but binds ordered scenes and supports', async () => {
    const DB = new Task3Db(); const env = { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: new Task3Kv() } as never;
    const create = async (submitKey: string, scenes: string[], supportReferences: string[]) => {
      const response = await createApp().request('/api/jobs', task3Request(task3Input({ submitKey, scenes, supportReferences, customInstructions: '  保持颜色  ' })), env);
      const body = await response.json() as any;
      expect(response.status).toBe(201);
      return DB.jobs.get(body.id)?.submit_payload_hash;
    };
    const original = await create('hash-1', ['a.png', 'b.png'], ['one.png', 'two.png']);
    const samePayload = await create('hash-2', ['a.png', 'b.png'], ['one.png', 'two.png']);
    const sceneOrderChanged = await create('hash-3', ['b.png', 'a.png'], ['one.png', 'two.png']);
    const supportOrderChanged = await create('hash-4', ['a.png', 'b.png'], ['two.png', 'one.png']);
    expect(original).toMatch(/^[a-f0-9]{64}$/);
    expect(samePayload).toBe(original);
    expect(sceneOrderChanged).not.toBe(original);
    expect(supportOrderChanged).not.toBe(original);
  });

  it.each([
    ['first scene', { scenes: ['changed.png', 'middle.png', 'tail.png'] }],
    ['tail scene', { scenes: ['first.png', 'middle.png', 'changed.png'] }],
    ['support order', { supportReferences: ['two.png', 'one.png'] }],
    ['display name', { displayName: '不同批次' }],
    ['custom instructions', { customInstructions: '不同要求' }],
  ])('rejects %s changes after metadata exists but the first scene batch failed', async (_name, overrides) => {
    const DB = new Task3Db(); DB.failSceneBatchNumber = 1;
    const env = { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: new Task3Kv() } as never;
    const original = task3Input({ scenes: ['first.png', 'middle.png', 'tail.png'], supportReferences: ['one.png', 'two.png'] });
    expect((await createApp().request('/api/jobs', task3Request(original), env)).status).toBe(500);
    expect(DB.scenes.size).toBe(0);
    expect((await createApp().request('/api/jobs', task3Request({ ...original, ...overrides }), env)).status).toBe(409);
    expect(DB.scenes.size).toBe(0);
    expect((await createApp().request('/api/jobs', task3Request(original), env)).status).toBe(200);
    expect(DB.scenes.size).toBe(3); expect(DB.steps.size).toBe(12);
  });
  it('accepts a complete legacy null-hash row but never repairs an unprovable partial manifest', async () => {
    const DB = new Task3Db(); const env = { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: new Task3Kv() } as never;
    const original = task3Input({ scenes: ['first.png', 'tail.png'], supportReferences: [] });
    expect((await createApp().request('/api/jobs', task3Request(original), env)).status).toBe(201);
    for (const job of DB.jobs.values()) if (job.submit_key === 'submit-1') job.submit_payload_hash = null;
    expect((await createApp().request('/api/jobs', task3Request(original), env)).status).toBe(200);
    const victim = [...DB.steps.keys()][0]; DB.steps.delete(victim);
    expect((await createApp().request('/api/jobs', task3Request(original), env)).status).toBe(409);
    expect(DB.steps.size).toBe(7);
  });
  it('resumes a partially created job after repeated scene-batch failures and repairs a missing step', async () => {
    const DB = new Task3Db(); DB.failSceneBatchNumber = 2;
    const env = { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: new Task3Kv() } as never;
    const scenes = Array.from({ length: 25 }, (_, index) => `${index}.png`);
    const request = () => createApp().request('/api/jobs', task3Request(task3Input({ scenes, supportReferences: [] })), env);

    expect((await request()).status).toBe(500);
    expect(DB.scenes.size).toBe(20); expect(DB.steps.size).toBe(80);
    DB.failSceneBatchNumber = DB.sceneBatchCount + 1;
    expect((await request()).status).toBe(500);
    expect(DB.scenes.size).toBe(20); expect(DB.steps.size).toBe(80);

    const resumed = await request();
    expect(resumed.status).toBe(200);
    expect(DB.scenes.size).toBe(25); expect(DB.steps.size).toBe(100);
    expect(new Set([...DB.scenes.values()].map((scene) => scene.position)).size).toBe(25);
    const victim = [...DB.steps.entries()].find(([, step]) => step.kind === 'wide');
    expect(victim).toBeDefined(); DB.steps.delete(victim![0]);
    expect((await request()).status).toBe(200);
    expect(DB.steps.size).toBe(100);
    for (const scene of DB.scenes.values()) {
      const kinds = [...DB.steps.values()].filter((step) => step.scene_id === scene.id).map((step) => step.kind);
      expect(new Set(kinds)).toEqual(new Set(['replace', 'front', 'side', 'wide']));
    }
    expect(DB.batches.filter((batch) => batch.some(({ sql }) => sql.startsWith('INSERT INTO scenes') || sql.startsWith('INSERT INTO steps'))).every((batch) => new Set(batch.filter(({ sql }) => sql.startsWith('INSERT INTO scenes')).map((statement) => statement.args[2])).size <= 20)).toBe(true);
  });

  it('rejects a reused submit key when critical workbench payload differs', async () => {
    const DB = new Task3Db(); const env = { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: new Task3Kv() } as never;
    expect((await createApp().request('/api/jobs', task3Request(task3Input()), env)).status).toBe(201);
    for (const overrides of [
      { displayName: '另一批次' },
      { model: 'different-image-model' },
      { customInstructions: '另一要求' },
      { scenes: ['different.png'] },
      { supportReferences: ['different-structure.png'] },
    ]) expect((await createApp().request('/api/jobs', task3Request(task3Input(overrides)), env)).status).toBe(409);
    for (const job of DB.jobs.values()) if (job.submit_key === 'submit-1') job.keep_replacement = 0;
    expect((await createApp().request('/api/jobs', task3Request(task3Input()), env)).status).toBe(409);
  });
  it('uploads a support reference once to its fixed key and enforces draft ownership', async () => {
    const DB = new Task3Db(); const KV = new Task3Kv(); const env = { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: KV } as never;
    const created = await (await createApp().request('/api/jobs', task3Request(task3Input()), env)).json() as any;
    const path = `/api/jobs/${created.id}/assets/support/${created.references[0].id}`;
    const upload = () => createApp().request(path, { method: 'PUT', headers: { Authorization: 'Bearer owner', 'content-type': 'image/jpeg' }, body: 'jpeg' }, env);
    expect((await upload()).status).toBe(200); expect(KV.puts).toEqual([`jobs/${created.id}/inputs/support/${created.references[0].id}`]);
    expect((await upload()).status).toBe(409); expect(KV.puts).toHaveLength(1);
    expect((await createApp().request(`/api/jobs/${created.id}/assets/support/not-a-ref`, { method: 'PUT', headers: { Authorization: 'Bearer owner', 'content-type': 'image/png' }, body: 'x' }, env)).status).toBe(404);
    DB.staffPrincipal = 'staff-2';
    const foreign = await createApp().request(`/api/jobs/${created.id}/assets/support/${created.references[1].id}`, { method: 'PUT', headers: { 'X-Staff-Code': 'STAFF2', 'X-Device-Id': 'foreign', 'content-type': 'image/png' }, body: 'x' }, env);
    expect(foreign.status).toBe(404); expect(KV.puts).toHaveLength(1);
    DB.jobs.get(created.id)!.status = 'queued';
    expect((await createApp().request(`/api/jobs/${created.id}/assets/support/${created.references[1].id}`, { method: 'PUT', headers: { Authorization: 'Bearer owner', 'content-type': 'image/png' }, body: 'x' }, env)).status).toBe(409);
  });

  it.each(['main', 'scene'] as const)('rejects %s bytes that do not match the reserved hash before any write', async (scope) => {
    const DB = new Task3Db(); const KV = new Task3Kv(); const env = { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: KV } as never;
    const matchingBytes = 'reserved bytes';
    const expectedHash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(matchingBytes)))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    const created = await (await createApp().request('/api/jobs', task3Request(task3Input({ productHash: expectedHash, scenes: [{ name: 'scene.png', hash: expectedHash }], supportReferences: [] })), env)).json() as any;
    const assetId = scope === 'main' ? 'main' : created.newScenes[0].id;
    const response = await createApp().request(`/api/jobs/${created.id}/assets/${scope}/${assetId}`, { method: 'PUT', headers: { Authorization: 'Bearer owner' }, body: 'different bytes' }, env);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'image-hash-mismatch' });
    expect(KV.puts).toHaveLength(0);
    expect(DB.statements.some(({ sql }) => sql.startsWith(scope === 'main' ? 'UPDATE jobs SET main_asset_key' : 'UPDATE scenes SET source_asset_key'))).toBe(false);
  });

  it.each(['main', 'scene'] as const)('accepts %s bytes matching the reserved hash', async (scope) => {
    const DB = new Task3Db(); const KV = new Task3Kv(); const env = { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: KV } as never;
    const bytes = 'matching bytes';
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(bytes)))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    const created = await (await createApp().request('/api/jobs', task3Request(task3Input({ productHash: hash, scenes: [{ name: 'scene.png', hash }], supportReferences: [] })), env)).json() as any;
    const assetId = scope === 'main' ? 'main' : created.newScenes[0].id;
    const response = await createApp().request(`/api/jobs/${created.id}/assets/${scope}/${assetId}`, { method: 'PUT', headers: { Authorization: 'Bearer owner' }, body: bytes }, env);
    expect(response.status).toBe(200);
    expect(KV.puts).toEqual([`jobs/${created.id}/inputs/${scope}/${assetId}`]);
  });

  it('keeps legacy null hashes upload-compatible', async () => {
    const DB = new Task3Db(); const KV = new Task3Kv(); const env = { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: KV } as never;
    const created = await (await createApp().request('/api/jobs', task3Request(task3Input({ supportReferences: [] })), env)).json() as any;
    expect((await createApp().request(`/api/jobs/${created.id}/assets/main/main`, { method: 'PUT', headers: { Authorization: 'Bearer owner' }, body: 'legacy-main' }, env)).status).toBe(200);
    expect((await createApp().request(`/api/jobs/${created.id}/assets/scene/${created.scenes[0].id}`, { method: 'PUT', headers: { Authorization: 'Bearer owner' }, body: 'legacy-scene' }, env)).status).toBe(200);
  });

  it('deletes the main KV object and returns conflict when the draft changes during upload', async () => {
    const DB = new Task3Db(); DB.rejectMainAssetUpdate = true;
    const KV = new Task3Kv(); const env = { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: KV } as never;
    const created = await (await createApp().request('/api/jobs', task3Request(task3Input({ supportReferences: [] })), env)).json() as any;
    const key = `jobs/${created.id}/inputs/main/main`;
    const response = await createApp().request(`/api/jobs/${created.id}/assets/main/main`, { method: 'PUT', headers: { Authorization: 'Bearer owner' }, body: 'main' }, env);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'job-not-draft' });
    expect(KV.puts).toEqual([key]);
    expect(KV.deletes).toEqual([key]);
    expect(KV.objects.has(key)).toBe(false);
  });

  it('confirms only fully persisted support uploads and rolls back failed reservations', async () => {
    const DB = new Task3Db(); const KV = new Task3Kv(); const env = { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: KV } as never;
    const created = await (await createApp().request('/api/jobs', task3Request(task3Input({ supportReferences: ['a.png', 'b.png', 'c.png', 'd.png'] })), env)).json() as any;
    const refs = created.references as Array<{ id: string }>;
    DB.references.get(refs[0].id)!.asset_key = '__uploading__:held';
    expect((await createApp().request(`/api/jobs/${created.id}/confirm`, { method: 'POST', headers: { Authorization: 'Bearer owner' } }, env)).status).toBe(409);
    DB.references.get(refs[0].id)!.asset_key = null;
    const upload = (id: string) => createApp().request(`/api/jobs/${created.id}/assets/support/${id}`, { method: 'PUT', headers: { Authorization: 'Bearer owner', 'content-type': 'image/png' }, body: 'x' }, env);
    KV.failPut = true;
    expect((await upload(refs[0].id)).status).toBe(503);
    expect(DB.references.get(refs[0].id)!.asset_key).toBeNull();
    KV.failPut = false;
    for (const ref of refs) expect((await upload(ref.id)).status).toBe(200);
    const missingKey = `jobs/${created.id}/inputs/support/${refs[3].id}`;
    KV.objects.delete(missingKey);
    expect((await createApp().request(`/api/jobs/${created.id}/confirm`, { method: 'POST', headers: { Authorization: 'Bearer owner' } }, env)).status).toBe(409);
    KV.objects.add(missingKey);
    expect((await createApp().request(`/api/jobs/${created.id}/confirm`, { method: 'POST', headers: { Authorization: 'Bearer owner' } }, env)).status).toBe(200);
  });

  it('recovers a support reservation when D1 finalization throws after KV persistence', async () => {
    const DB = new Task3Db(); const KV = new Task3Kv(); const env = { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: KV } as never;
    const created = await (await createApp().request('/api/jobs', task3Request(task3Input({ supportReferences: ['a.png'] })), env)).json() as any;
    const refId = created.references[0].id as string; const key = `jobs/${created.id}/inputs/support/${refId}`;
    const upload = () => createApp().request(`/api/jobs/${created.id}/assets/support/${refId}`, { method: 'PUT', headers: { Authorization: 'Bearer owner', 'content-type': 'image/png' }, body: 'x' }, env);
    DB.failSupportFinalize = true;
    expect((await upload()).status).toBe(500);
    expect(KV.deletes).toEqual([key]);
    expect(DB.references.get(refId)!.asset_key).toBeNull();
    const rollback = DB.statements.find(({ sql }) => sql.startsWith('UPDATE job_support_references SET asset_key=NULL'));
    expect(rollback?.args[2]).toMatch(/^__uploading__:/);
    DB.failSupportFinalize = false;
    expect((await upload()).status).toBe(200);

    const cleanupDb = new Task3Db(); const cleanupKv = new Task3Kv(); const cleanupEnv = { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB: cleanupDb, ASSETS_KV: cleanupKv } as never;
    const cleanupCreated = await (await createApp().request('/api/jobs', task3Request(task3Input({ submitKey: 'cleanup', supportReferences: ['b.png'] })), cleanupEnv)).json() as any;
    const cleanupRef = cleanupCreated.references[0].id as string; const cleanupKey = `jobs/${cleanupCreated.id}/inputs/support/${cleanupRef}`;
    cleanupDb.failSupportFinalize = true; cleanupDb.failSupportRollback = true; cleanupKv.failDelete = true;
    const response = await createApp().request(`/api/jobs/${cleanupCreated.id}/assets/support/${cleanupRef}`, { method: 'PUT', headers: { Authorization: 'Bearer owner', 'content-type': 'image/png' }, body: 'x' }, cleanupEnv);
    expect(response.status).toBe(500); expect(await response.text()).not.toContain('sensitive');
    expect(cleanupKv.deletes).toEqual([cleanupKey]);
    expect(cleanupDb.statements.some(({ sql }) => sql.startsWith('UPDATE job_support_references SET asset_key=NULL'))).toBe(true);
  });

  it('returns new sofa claim fields with safe legacy defaults', async () => {
    const DB = new Task3Db(); DB.claimStep = { id: 'step', job_id: 'job', scene_id: 'scene', kind: 'replace', status: 'claimed', claim_token: 'token', lease_until: 'later', main_asset_key: 'main', source_asset_key: 'scene', task_type: 'sofa_pipeline', custom_instructions: 'extra' };
    DB.references.set('b', { id: 'b', job_id: 'job', position: 1, asset_key: 'jobs/job/inputs/support/b' }); DB.references.set('a', { id: 'a', job_id: 'job', position: 0, asset_key: 'jobs/job/inputs/support/a' }); DB.references.set('held', { id: 'held', job_id: 'job', position: 2, asset_key: '__uploading__:held' });
    const env = { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: new Task3Kv() } as never;
    const response = await createApp().request('/api/bridge/claim', { method: 'POST', headers: { 'X-Bridge-Key': 'bridge' } }, env);
    expect((await response.json() as any).step).toMatchObject({ customInstructions: 'extra', supportReferenceAssetKeys: ['jobs/job/inputs/support/a', 'jobs/job/inputs/support/b'] });
    DB.claimStep = { ...DB.claimStep, id: 'old', custom_instructions: null }; DB.references.clear();
    const old = await createApp().request('/api/bridge/claim', { method: 'POST', headers: { 'X-Bridge-Key': 'bridge' } }, env);
    expect((await old.json() as any).step).toMatchObject({ customInstructions: '', supportReferenceAssetKeys: [] });
  });

  it('retries failed or skipped sofa steps, rejects success, and restores only dependency skips for replace', async () => {
    const DB = new Task3Db(); DB.retryJob = { id: 'job', owner_id: 'owner', status: 'completed' }; DB.retryStep = { id: 'replace', job_id: 'job', scene_id: 'scene', kind: 'replace', status: 'failed', next_attempt_at: '2999-01-01T00:00:00.000Z' };
    DB.steps.set('dependent', { id: 'dependent', job_id: 'job', scene_id: 'scene', kind: 'front', status: 'skipped', error: 'prerequisite-replace-failed', next_attempt_at: '2999-01-01T00:00:00.000Z' });
    const env = { OWNER_KEY: 'owner', BRIDGE_KEY: 'bridge', DB, ASSETS_KV: new Task3Kv() } as never;
    const retry = () => createApp().request('/api/jobs/job/steps/replace/retry', { method: 'POST', headers: { Authorization: 'Bearer owner' } }, env);
    expect((await retry()).status).toBe(200); expect(DB.retryStep.status).toBe('pending');
    expect([DB.retryStep.next_attempt_at, DB.steps.get('dependent')?.next_attempt_at]).toEqual([null, null]);
    expect(DB.statements.some(({ sql }) => sql.includes("error='prerequisite-replace-failed'") && sql.includes("status='skipped'"))).toBe(true);
    DB.retryJob.status = 'completed'; DB.retryStep = { id: 'skipped', job_id: 'job', scene_id: 'scene', kind: 'wide', status: 'skipped', error: 'prerequisite-replace-failed' };
    expect((await createApp().request('/api/jobs/job/steps/skipped/retry', { method: 'POST', headers: { Authorization: 'Bearer owner' } }, env)).status).toBe(409);
    expect(DB.retryStep.status).toBe('skipped'); expect(DB.retryJob.status).toBe('completed');
    DB.retryStep = { id: 'done', job_id: 'job', scene_id: 'scene', kind: 'front', status: 'succeeded' };
    expect((await createApp().request('/api/jobs/job/steps/done/retry', { method: 'POST', headers: { Authorization: 'Bearer owner' } }, env)).status).toBe(409);
    DB.retryJob.status = 'stopped'; DB.retryStep = { id: 'failed', job_id: 'job', scene_id: 'scene', kind: 'front', status: 'failed' };
    expect((await createApp().request('/api/jobs/job/steps/failed/retry', { method: 'POST', headers: { Authorization: 'Bearer owner' } }, env)).status).toBe(409);
  });
});
