export type SceneReviewSource = "local" | "ai";

export type SceneReview = {
  sceneId: string;
  position: number;
  sourceName: string;
  groupName: string;
  automaticText: string;
  automaticSource: SceneReviewSource;
  promptSnapshot: string;
  manualText: string;
  updatedAt: string;
};

function sceneLabel(value: string): string {
  const trimmed = value.trim();
  const dot = trimmed.lastIndexOf(".");
  return (dot > 0 ? trimmed.slice(0, dot) : trimmed) || "当前场景";
}

export function normalizeReviewText(value: string, maxLength: number): string {
  const normalized = value.replace(/\r\n?/g, "\n").trim();
  if (normalized.length > maxLength) throw new Error("review-text-too-long");
  return normalized;
}

export function buildLocalSceneReview(input: { sceneName: string; taskName: string }): string {
  const scene = sceneLabel(input.sceneName);
  return `${scene}这组画面整体自然协调，沙发主体清晰，和空间的色彩、光线搭配舒服，作为家居展示图很耐看。`;
}

export function formatSceneReviewTxt(
  review: Pick<SceneReview, "automaticText" | "promptSnapshot" | "manualText">,
): string {
  return [
    "【自动买家评价】",
    review.automaticText || "无",
    "",
    "【任务说明 / 提示词】",
    review.promptSnapshot || "无",
    "",
    "【手动补充】",
    review.manualText || "无",
  ].join("\n");
}
