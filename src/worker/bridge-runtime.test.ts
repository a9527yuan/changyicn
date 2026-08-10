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
    ["triple", 3],
    ["dual_protection", 2],
  ] as const)("accepts %s with three configured workers and %i active workers", (mode, activeWorkers) => {
    expect(parseBridgeRuntime({
      mode,
      maxWorkers: 3,
      activeWorkers,
      degradedUntil: null,
      degradeReason: null,
      authBlocked: false,
    })).toMatchObject({ mode, maxWorkers: 3, activeWorkers });
  });

  it.each([
    { mode: "fast" },
    { mode: "triple", maxWorkers: 0, activeWorkers: 0 },
    { mode: "triple", maxWorkers: 4, activeWorkers: 0 },
    { mode: "triple", maxWorkers: 3, activeWorkers: 4 },
    { mode: "dual", maxWorkers: 2, activeWorkers: 3 },
    { mode: "dual", maxWorkers: 2, activeWorkers: 0.5 },
    { mode: "dual", maxWorkers: 2, activeWorkers: true },
    { mode: "single_protection", maxWorkers: 1, activeWorkers: 1, degradeReason: "x".repeat(257) },
  ])("rejects unsafe runtime payload %#", (value) => {
    expect(parseBridgeRuntime(value)).toBeNull();
  });
});
