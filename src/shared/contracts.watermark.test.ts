import { describe, expect, it } from "vitest";
import type { BridgeClaim, TaskKind, WatermarkRemovalClaim } from "./contracts";

describe("watermark removal contracts", () => {
  it("exposes a discriminated bridge claim with private source metadata", () => {
    const kind: TaskKind = "watermark_removal";
    const claim: WatermarkRemovalClaim = {
      id: "step-1",
      jobId: "job-1",
      claimToken: "token",
      leaseUntil: "later",
      taskType: kind,
      sourceAssetKey: "jobs/job-1/inputs/watermark/scene-1",
      sourceName: "详情图01.jpg",
      sourceType: "image/jpeg",
      sourceWidth: 1200,
      sourceHeight: 1600,
      outputName: "详情图01.jpg",
    };
    const bridgeClaim: BridgeClaim = claim;
    expect(bridgeClaim.taskType).toBe("watermark_removal");
  });
});
