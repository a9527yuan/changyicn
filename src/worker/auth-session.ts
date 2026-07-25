export const SESSION_COOKIE = "changyi_session";
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 180;

const encoder = new TextEncoder();
const validToken = /^[A-Za-z0-9_-]{43}$/;

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)]
  .map((value) => value.toString(16).padStart(2, "0"))
  .join("");

const sha256 = async (value: string) => hex(
  await crypto.subtle.digest("SHA-256", encoder.encode(value)),
);

const sessionHash = (token: string, credential: string) =>
  sha256(credential ? `credential-v1:${credential}\u0000${token}` : token);

const randomToken = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
};

const tokenFromCookie = (cookieHeader?: string) => {
  if (!cookieHeader || typeof cookieHeader !== "string") return null;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== SESSION_COOKIE) continue;
    let token: string;
    try {
      token = decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      return null;
    }
    return validToken.test(token) ? token : null;
  }
  return null;
};

export const sessionCookie = (token: string) =>
  `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}`;

export const clearSessionCookie = () =>
  `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;

export async function createSession(db: D1Database, ownerId: string, now = new Date(), credential = "") {
  const token = randomToken();
  const tokenHash = await sessionHash(token, credential);
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_SECONDS * 1000).toISOString();
  await db.prepare(
    "INSERT INTO auth_sessions(id,token_hash,owner_id,expires_at,revoked_at,created_at,last_seen_at) VALUES(?,?,?,?,NULL,?,?)",
  ).bind(crypto.randomUUID(), tokenHash, ownerId, expiresAt, createdAt, createdAt).run();
  return { token, expiresAt };
}

export async function readSession(db: D1Database, cookieHeader?: string, now = new Date(), credential = "") {
  const token = tokenFromCookie(cookieHeader);
  if (!token) return null;
  const tokenHash = await sessionHash(token, credential);
  const nowIso = now.toISOString();
  const session = await db.prepare(
    "SELECT owner_id,expires_at FROM auth_sessions WHERE token_hash=? AND revoked_at IS NULL AND expires_at>? LIMIT 1",
  ).bind(tokenHash, nowIso).first<{ owner_id: string; expires_at: string }>();
  if (!session) return null;
  try {
    await db.prepare(
      "UPDATE auth_sessions SET last_seen_at=? WHERE token_hash=? AND revoked_at IS NULL AND expires_at>?",
    ).bind(nowIso, tokenHash, nowIso).run();
  } catch {
    // Authentication remains valid if this optional activity timestamp cannot be persisted.
  }
  return { ownerId: session.owner_id, expiresAt: session.expires_at };
}

export async function revokeSession(db: D1Database, cookieHeader?: string, now = new Date(), credential = "") {
  const token = tokenFromCookie(cookieHeader);
  if (!token) return false;
  const tokenHash = await sessionHash(token, credential);
  const result = await db.prepare(
    "UPDATE auth_sessions SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL",
  ).bind(now.toISOString(), tokenHash).run();
  return (result.meta?.changes ?? 0) > 0;
}

export async function passwordMatches(candidate: string, expected: string) {
  const [candidateDigest, expectedDigest] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(candidate)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const left = new Uint8Array(candidateDigest);
  const right = new Uint8Array(expectedDigest);
  let difference = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return difference === 0;
}