export const REVIEW_TEMPLATE_TYPES = ["general", "fabric", "functional", "leather"] as const;

export type ReviewTemplateType = typeof REVIEW_TEMPLATE_TYPES[number];

const openings = [
  "收到后第一感觉很舒服，",
  "实物比预想中更耐看，",
  "摆进客厅以后很有氛围，",
  "看了几天还是很喜欢，",
  "整体效果很清爽，",
  "家里人都觉得选对了，",
];

const categoryFragments: Record<ReviewTemplateType, readonly string[]> = {
  general: [
    "沙发的颜色和造型都很协调，",
    "整体比例合适，细节看起来也很利落，",
    "外观简洁但不单调，质感很自然，",
    "款式耐看，和家里的软装很好搭，",
    "做工和轮廓都挺规整，",
  ],
  fabric: [
    "布料摸起来细腻柔和，纹理也很耐看，",
    "面料手感舒服，没有生硬粗糙的感觉，",
    "布艺质感自然，近看也很有层次，",
    "面料颜色柔和，和木色家具很搭，",
    "布面平整，触感和视觉效果都不错，",
  ],
  functional: [
    "功能调节顺手，日常切换很方便，",
    "靠背和坐姿可以灵活调整，使用很省心，",
    "伸展功能实用，收起后也不会显得笨重，",
    "操作很直观，家里老人也能轻松使用，",
    "需要放松时调一下角度就很舒服，",
  ],
  leather: [
    "皮面触感细腻，光泽自然不过分，",
    "皮质看起来很有质感，摸着也柔软，",
    "皮面纹理自然，整体显得很干净利落，",
    "颜色沉稳耐看，皮质触感也不错，",
    "皮面平整柔和，坐下时不会觉得生硬，",
  ],
};

const sittingFragments = [
  "坐垫支撑感刚好，久坐也比较轻松，",
  "靠背承托很舒服，坐下以后很放松，",
  "座深对我们家很合适，起身也方便，",
  "软硬度适中，日常看电视很舒服，",
  "坐感扎实又不会太硬，全家都能接受，",
];

const roomFragments = [
  "放在客厅里不会显得拥挤，",
  "和家里的墙面、地毯搭配得很自然，",
  "把整个空间衬得更温馨了，",
  "尺寸和空间比例很合适，",
  "不同光线下颜色都比较耐看，",
];

const closings = [
  "整体是一次很满意的选择。",
  "每天回家看到都觉得很舒服。",
  "实用和颜值都照顾到了。",
  "越用越觉得适合日常生活。",
  "目前体验很好，家里人也满意。",
];

export function parseBuyerReviewTemplate(text: string): string[] {
  const seen = new Set<string>();
  const candidates = text
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n+/)
    .map((candidate) => candidate.trim())
    .filter((candidate) => candidate.length >= 10 && candidate.length <= 500)
    .filter((candidate) => !seen.has(candidate) && (seen.add(candidate), true))
    .slice(0, 2500);
  if (candidates.length === 0) throw new Error("invalid-review-template");
  return candidates;
}

const imageUnsafeReviewTerms = [
  "物流", "快递", "发货", "到货", "送货", "安装", "师傅", "客服", "售后", "商家", "店家", "包装", "赠品", "退款", "退货", "价格", "性价比", "便宜", "头层", "真皮", "牛皮", "材质", "海绵", "实木", "尺寸", "色差", "异味",
] as const;

export function selectImageSafeBuyerReviews(candidates: readonly string[]): string[] {
  return candidates.filter((candidate) => !imageUnsafeReviewTerms.some((term) => candidate.includes(term)));
}

function stableStringHash(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 0x01000193);
  }
  return hash >>> 0;
}

export function buildBuyerReview(input: {
  templateType: ReviewTemplateType;
  position: number;
  sceneName: string;
  customCandidates?: readonly string[];
  selectionSeed?: string;
}): string {
  const position = Math.max(0, Math.trunc(input.position));
  if (input.templateType === "general" && input.customCandidates?.length) {
    const start = input.selectionSeed ? stableStringHash(input.selectionSeed) % input.customCandidates.length : 0;
    return input.customCandidates[(start + position) % input.customCandidates.length].trim();
  }
  const category = categoryFragments[input.templateType] ?? categoryFragments.general;
  return [
    openings[position % openings.length],
    category[Math.floor(position / openings.length) % category.length],
    sittingFragments[Math.floor(position / (openings.length * category.length)) % sittingFragments.length],
    roomFragments[(position * 3 + 1) % roomFragments.length],
    closings[(position * 2 + 3) % closings.length],
  ].join("");
}

export function finalBuyerReview(input: { automaticText: string; manualText: string }): string {
  return (input.manualText.trim() || input.automaticText.trim());
}
