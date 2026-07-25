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
            if (sql.startsWith("UPDATE access_codes SET quota_used=quota_used+")) {
              statements.push({ sql, args: this.args });
              return { cycle_number: 1, expires_at: "2099-01-01T00:00:00.000Z" };
            }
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
    expect(statements.some(({ sql, args }) => sql.startsWith("UPDATE access_codes SET quota_used=quota_used+") && args.includes(5))).toBe(true);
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
  legacyActor: "staff" | "customer" | null = null;
  failRevoke = false;

  prepare(sql: string) {
    const statement = {
      args: [] as unknown[],
      bind(...args: unknown[]) {
        this.args = args;
        return this;
      },
      first: async () => {
        if (sql.includes("FROM auth_sessions")) {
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
  const setup = () => {
    const DB = new AuthSessionDb();
    const sessionEnv = { OWNER_KEY: configuredSecret, BRIDGE_KEY: "bridge", DB } as never;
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
