import { sign } from "hono/jwt";

export async function issueCanvasSSOTicket(
  secret: string,
  now = new Date(),
): Promise<{ ticket: string; expiresAt: string }> {
  const signingSecret = secret.trim();
  if (signingSecret.length < 32) {
    throw new Error("CANVAS_SSO_SECRET must be at least 32 characters");
  }

  const iat = Math.floor(now.getTime() / 1000);
  const exp = iat + 60;
  const ticket = await sign(
    {
      iss: "changyicn-workbench",
      aud: "infinite-canvas",
      sub: "owner",
      role: "admin",
      iat,
      exp,
      jti: crypto.randomUUID(),
    },
    signingSecret,
    "HS256",
  );

  return {
    ticket,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}
