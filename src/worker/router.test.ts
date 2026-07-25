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
  });});
