import { describe, expect, it } from "vitest";
import { parseBridgeRuntime } from "./bridge-runtime";

describe("parseBridgeRuntime", () => {
  it("maps an old heartbeat to safe single-channel defaults", () => {
    expect(parseBridgeRuntime({})).toEqual({
      mode: "single",
      maxWorkers: 1,
      activeWorkers: 0,
      degradedUntil: null,
      degradeReason: null,
      authBlocked: false,
    });
  });

  it("accepts a bounded dual-channel runtime report", () => {
    expect(parseBridgeRuntime({
      mode: "dual",
      maxWorkers: 2,
      activeWorkers: 2,
      degradedUntil: null,
      degradeReason: null,
      authBlocked: false,
    })).toMatchObject({ mode: "dual", maxWorkers: 2, activeWorkers: 2 });
  });

  it.each([
    { mode: "fast" },
    { mode: "dual", maxWorkers: 3, activeWorkers: 0 },
    { mode: "dual", maxWorkers: 2, activeWorkers: 3 },
    { mode: "single_protection", maxWorkers: 1, activeWorkers: 1, degradeReason: "x".repeat(257) },
  ])("rejects unsafe runtime payload %#", (value) => {
    expect(parseBridgeRuntime(value)).toBeNull();
  });
});
