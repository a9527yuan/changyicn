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
});
