import type {
  ImageDraft,
  ImageDraftValidation,
  ImageMode,
  ImageRatio,
} from "../../shared/contracts";

export const MAX_IMAGE_REFERENCES = 10;
export const MAX_REFERENCE_BYTES = 25 * 1024 * 1024;
const SUPPORTED_REFERENCE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const SUPPORTED_REFERENCE_EXTENSION = /\.(?:png|jpe?g|webp)$/i;
const BASE_RATIOS: ImageRatio[] = ["auto", "square", "landscape", "portrait"];

export function resolveImageMode(references: readonly File[]): ImageMode {
  return references.length === 0 ? "generation" : "reference_edit";
}

export function availableRatios(references: readonly File[]): ImageRatio[] {
  return references.length === 0 ? [...BASE_RATIOS] : [...BASE_RATIOS, "source"];
}

export function validateImageDraft(draft: ImageDraft): ImageDraftValidation {
  if (!draft.prompt.trim()) {
    return { ok: false, message: "请输入生图提示词" };
  }
  if (draft.references.length > MAX_IMAGE_REFERENCES) {
    return { ok: false, message: "参考图最多上传 10 张" };
  }
  if (draft.ratio === "source" && draft.references.length === 0) {
    return { ok: false, message: "跟随参考图比例需要先上传参考图" };
  }
  for (const reference of draft.references) {
    const type = reference.type.toLowerCase();
    if (type ? !SUPPORTED_REFERENCE_TYPES.has(type) : !SUPPORTED_REFERENCE_EXTENSION.test(reference.name)) {
      return { ok: false, message: "参考图仅支持 PNG、JPG、JPEG 或 WEBP 格式" };
    }
    if (reference.size > MAX_REFERENCE_BYTES) {
      return { ok: false, message: "单张参考图不能超过 25 MiB" };
    }
  }
  return { ok: true };
}

export function resolveRequestedRatio(prompt: string): ImageRatio {
  const patterns: Array<[ImageRatio, RegExp]> = [
    ["square", /(正方形|方图|square|1\s*[:：x×]\s*1)/gi],
    ["portrait", /(竖图|竖版|纵向|portrait|9\s*[:：x×]\s*16|3\s*[:：x×]\s*4)/gi],
    ["landscape", /(横图|横版|横向|landscape|16\s*[:：x×]\s*9|4\s*[:：x×]\s*3)/gi],
  ];
  const matches = patterns.flatMap(([ratio, pattern]) =>
    [...prompt.matchAll(pattern)].map((match) => ({ ratio, index: match.index ?? 0, end: (match.index ?? 0) + match[0].length })),
  ).sort((a, b) => a.index - b.index);
  let previousEnd = 0;
  const positive: Array<{ ratio: ImageRatio; index: number }> = [];
  for (const match of matches) {
    const punctuation = Math.max(prompt.lastIndexOf("，", match.index - 1), prompt.lastIndexOf(",", match.index - 1), prompt.lastIndexOf("。", match.index - 1), prompt.lastIndexOf("；", match.index - 1), prompt.lastIndexOf(";", match.index - 1));
    const context = prompt.slice(Math.max(previousEnd, punctuation + 1), match.index);
    if (!/(不要|避免|不应|禁止|别|无需|不是|不需要|勿|not\s*|avoid\s*)$/i.test(context.trim())) positive.push({ ratio: match.ratio, index: match.index });
    previousEnd = Math.max(previousEnd, match.end);
  }
  return positive.at(-1)?.ratio ?? "auto";
}