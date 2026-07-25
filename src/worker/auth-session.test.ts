import { describe, expect, it } from "vitest";
import {
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  clearSessionCookie,
  createSession,
  passwordMatches,
  readSession,
  revokeSession,
  sessionCookie,
} from "./auth-session";

type SessionRow = {
  id: string;
  token_hash: string;
  owner_id: string;
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
  last_seen_at: string;
};

class MemorySessionDb {
  sessions = new Map<string, SessionRow>();
  failLastSeen = false;

  prepare(sql: string) {
    const statement = {
      args: [] as unknown[],
      bind(...args: unknown[]) {
        this.args = args;
        return this;
      },
      first: async () => {
        if (!sql.includes("FROM auth_sessions")) return null;
        const [tokenHash, now] = statement.args.map(String);
        const session = this.sessions.get(tokenHash);
        if (!session || session.revoked_at || session.expires_at <= now) return null;
        return { owner_id: session.owner_id, expires_at: session.expires_at };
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
        if (sql.startsWith("UPDATE auth_sessions SET last_seen_at")) {
          if (this.failLastSeen) throw new Error("simulated last-seen write failure");
          const [lastSeenAt, tokenHash] = statement.args.map(String);
          const session = this.sessions.get(tokenHash);
          if (session) session.last_seen_at = lastSeenAt;
          return { meta: { changes: session ? 1 : 0 } };
        }
        if (sql.startsWith("UPDATE auth_sessions SET revoked_at")) {
          const [revokedAt, tokenHash] = statement.args.map(String);
          const session = this.sessions.get(tokenHash);
          if (session) session.revoked_at = revokedAt;
          return { meta: { changes: session ? 1 : 0 } };
        }
        return { meta: { changes: 0 } };
      },
    };
    return statement;
  }
}

describe("auth sessions", () => {
  const start = new Date("2026-01-01T00:00:00.000Z");

  it("serializes secure session and clearing cookies", () => {
    expect(SESSION_COOKIE).toBe("changyi_session");
    expect(SESSION_TTL_SECONDS).toBe(60 * 60 * 24 * 180);
    expect(sessionCookie("one-time-value")).toBe(
      `changyi_session=one-time-value; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}`,
    );
    expect(clearSessionCookie()).toBe(
      "changyi_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0",
    );
  });

  it("stores only a SHA-256 token hash and returns the raw token once", async () => {
    const DB = new MemorySessionDb();

    const created = await createSession(DB as never, "owner", start);

    expect(created.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(created.expiresAt).toBe(new Date(start.getTime() + SESSION_TTL_SECONDS * 1000).toISOString());
    const stored = [...DB.sessions.values()][0];
    expect(stored.token_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(stored.token_hash).not.toBe(created.token);
    expect(JSON.stringify(stored)).not.toContain(created.token);
  });

  it("reads valid cookies safely and ignores last-seen write failures", async () => {
    const DB = new MemorySessionDb();
    const created = await createSession(DB as never, "owner", start);
    DB.failLastSeen = true;

    const session = await readSession(
      DB as never,
      `theme=dark; ${SESSION_COOKIE}=${created.token}; preference=compact`,
      new Date("2026-01-02T00:00:00.000Z"),
    );

    expect(session).toEqual({ ownerId: "owner", expiresAt: created.expiresAt });
    await expect(readSession(DB as never, `${SESSION_COOKIE}=%E0%A4%A`, start)).resolves.toBeNull();
    await expect(readSession(DB as never, `${SESSION_COOKIE}=short`, start)).resolves.toBeNull();
    await expect(readSession(DB as never, undefined, start)).resolves.toBeNull();
  });

  it("binds session hashes to the configured credential version", async () => {
    const DB = new MemorySessionDb();
    const created = await createSession(DB as never, "owner", start, "credential-v1");
    const cookie = `${SESSION_COOKIE}=${created.token}`;

    await expect(readSession(DB as never, cookie, start, "credential-v1")).resolves.toMatchObject({ ownerId: "owner" });
    await expect(readSession(DB as never, cookie, start, "credential-v2")).resolves.toBeNull();
  });
  it("revokes only the session named by the cookie hash", async () => {
    const DB = new MemorySessionDb();
    const first = await createSession(DB as never, "owner", start);
    const second = await createSession(DB as never, "owner", start);
    const revokedAt = new Date("2026-01-02T00:00:00.000Z");

    await revokeSession(DB as never, `${SESSION_COOKIE}=${first.token}`, revokedAt);

    const records = [...DB.sessions.values()];
    expect(records.filter((record) => record.revoked_at === revokedAt.toISOString())).toHaveLength(1);
    await expect(readSession(DB as never, `${SESSION_COOKIE}=${first.token}`, revokedAt)).resolves.toBeNull();
    await expect(readSession(DB as never, `${SESSION_COOKIE}=${second.token}`, revokedAt)).resolves.toMatchObject({ ownerId: "owner" });
  });

  it("compares passwords without throwing when lengths differ", async () => {
    const expected = ["configured", "secret"].join(":");

    await expect(passwordMatches(expected, expected)).resolves.toBe(true);
    await expect(passwordMatches(`${expected}:longer`, expected)).resolves.toBe(false);
    await expect(passwordMatches("", expected)).resolves.toBe(false);
  });
});