import { describe, expect, it } from "vitest";
import { bridgeRetryDecision } from "./retry-policy";

describe("bridgeRetryDecision", () => {
  it.each([401, 403])("never retries authentication HTTP %s", (status) => {
    expect(bridgeRetryDecision({ status, errorKind: "authentication", retryCount: 0, random: 0.5 }))
      .toEqual({ retryable: false, delayMs: null });
  });

  it.each([[0, 30_000], [1, 60_000], [2, 120_000]])(
    "uses bounded transient backoff for retry %s",
    (retryCount, delayMs) => {
      expect(bridgeRetryDecision({ status: 500, errorKind: "upstream", retryCount, random: 0.5 }))
        .toEqual({ retryable: true, delayMs });
    },
  );

  it("stops after four total transient attempts", () => {
    expect(bridgeRetryDecision({ status: 500, errorKind: "upstream", retryCount: 3, random: 0.5 }))
      .toEqual({ retryable: false, delayMs: null });
  });

  it("keeps jitter within twenty percent", () => {
    expect(bridgeRetryDecision({ status: 429, errorKind: "rate_limit", retryCount: 0, random: 0 }).delayMs).toBe(24_000);
    expect(bridgeRetryDecision({ status: 429, errorKind: "rate_limit", retryCount: 0, random: 1 }).delayMs).toBe(36_000);
  });
});
