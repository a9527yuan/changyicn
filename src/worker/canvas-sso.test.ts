import { verify } from "hono/jwt";
import { afterEach, describe, expect, it, vi } from "vitest";
import { issueCanvasSSOTicket } from "./canvas-sso";

describe("issueCanvasSSOTicket", () => {
  const now = new Date("2026-08-10T00:00:00.000Z");
  const secret = "canvas-sso-secret-that-is-at-least-32-characters";

  afterEach(() => {
    vi.useRealTimers();
  });

  it("issues a short-lived HS256 ticket for the canvas owner", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);

    const issued = await issueCanvasSSOTicket(secret, now);

    expect(issued.expiresAt).toBe("2026-08-10T00:01:00.000Z");
    const claims = await verify(issued.ticket, secret, "HS256");
    expect(claims).toMatchObject({
      iss: "changyicn-workbench",
      aud: "infinite-canvas",
      sub: "owner",
      role: "admin",
      iat: 1_786_320_000,
      exp: 1_786_320_060,
    });
    expect(claims.jti).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });

  it.each(["", "short-secret", "                              "])(
    "rejects an empty or short CANVAS_SSO_SECRET (%j)",
    async (invalidSecret) => {
      await expect(issueCanvasSSOTicket(invalidSecret, now)).rejects.toThrow(/CANVAS_SSO_SECRET/);
    },
  );
});
