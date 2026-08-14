import { describe, expect, it } from "vitest";
import {
  REVIEW_TEMPLATE_TYPES,
  buildBuyerReview,
  finalBuyerReview,
  parseBuyerReviewTemplate,
  selectImageSafeBuyerReviews,
} from "./buyer-review";

describe("buyer review templates", () => {
  it("exposes the four supported sofa review categories", () => {
    expect(REVIEW_TEMPLATE_TYPES).toEqual(["general", "fabric", "functional", "leather"]);
  });

  it.each(REVIEW_TEMPLATE_TYPES)("builds at least thirty stable unique %s reviews without filename hashes", (templateType) => {
    const reviews = Array.from({ length: 30 }, (_, position) => buildBuyerReview({
      templateType,
      position,
      sceneName: "e9ebdff1cdd27ff93171aa1eb791dbf0.png",
    }));

    expect(new Set(reviews).size).toBe(30);
    expect(reviews.every((review) => !review.includes("e9ebdff1"))).toBe(true);
  });

  it("parses blank-line-separated UTF-8 candidates", () => {
    expect(parseBuyerReviewTemplate("第一条买家秀评价内容\r\n\r\n第二条买家秀评价内容")).toEqual([
      "第一条买家秀评价内容",
      "第二条买家秀评价内容",
    ]);
  });


  it("normalizes, deduplicates, and retains a 2034-entry review library", () => {
    const candidates = Array.from({ length: 2034 }, (_, index) => `第${index}条空间展示自然耐看的买家秀评价`);
    const text = [...candidates, candidates[0], `  ${candidates[1]}  `].join("\r\n\r\n");

    expect(parseBuyerReviewTemplate(text)).toEqual(candidates);
  });

  it("keeps only reviews that are safe to show with an image", () => {
    expect(selectImageSafeBuyerReviews([
      "客厅里的沙发和光线搭配自然，整体很耐看。",
      "物流很快，包装也仔细，收到后非常满意。",
      "坐在窗边看起来很放松，空间层次也很舒服。",
      "真皮手感很好，颜色也很有质感。",
    ])).toEqual([
      "客厅里的沙发和光线搭配自然，整体很耐看。",
      "坐在窗边看起来很放松，空间层次也很舒服。",
    ]);
  });
  it("rejects an empty or malformed reusable template", () => {
    expect(() => parseBuyerReviewTemplate("\n\n")).toThrow("invalid-review-template");
    expect(() => parseBuyerReviewTemplate("短\n\n" + "长".repeat(501))).toThrow("invalid-review-template");
  });

  it("uses custom candidates deterministically and lets a manual review win", () => {
    const candidates = ["第一条自定义买家秀评价", "第二条自定义买家秀评价"];
    expect(buildBuyerReview({ templateType: "general", position: 1, sceneName: "hash.png", customCandidates: candidates })).toBe(candidates[1]);
    expect(finalBuyerReview({ automaticText: "生成正文", manualText: " 我的正文 " })).toBe("我的正文");
    expect(finalBuyerReview({ automaticText: " 生成正文 ", manualText: "" })).toBe("生成正文");
  });
  it("rotates a seeded custom library through 120 unique reviews", () => {
    const candidates = Array.from({ length: 2034 }, (_, index) => `第${index}条空间展示自然耐看的买家秀评价`);
    const firstBatch = Array.from({ length: 120 }, (_, position) => buildBuyerReview({
      templateType: "general", position, sceneName: "hash.png", customCandidates: candidates, selectionSeed: "job-a",
    }));
    const otherSeed = buildBuyerReview({
      templateType: "general", position: 0, sceneName: "hash.png", customCandidates: candidates, selectionSeed: "job-b",
    });

    expect(new Set(firstBatch).size).toBe(120);
    expect(otherSeed).not.toBe(firstBatch[0]);
  });
});
