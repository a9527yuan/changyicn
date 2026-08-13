import type { PlannedStep, StepKind } from "./contracts";

const collator = new Intl.Collator("zh-CN", {
  numeric: true,
  sensitivity: "base",
});

export function naturalCompare(a: string, b: string): number {
  return collator.compare(a, b);
}

export function fileStem(fileName: string): string {
  const lastDot = fileName.lastIndexOf(".");
  return lastDot > 0 ? fileName.slice(0, lastDot) : fileName;
}

export function safeGroupName(fileName: string): string {
  const safe = fileStem(fileName)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/[ .]+$/g, "");
  return safe || "未命名场景";
}

export const BATCH_OUTPUTS: ReadonlyArray<Pick<PlannedStep, "kind" | "angleNumber" | "angleName">> = [
  { kind: "replace", angleNumber: "00", angleName: "替换基础图" },
  { kind: "front", angleNumber: "01", angleName: "正面" },
  { kind: "side", angleNumber: "02", angleName: "侧面" },
  { kind: "wide", angleNumber: "04", angleName: "远景" },
];

export const BATCH_OUTPUT_COUNT = BATCH_OUTPUTS.length;

export function buildScenePlan(fileName: string, keepReplacement: boolean): PlannedStep[] {
  const stem = safeGroupName(fileName);
  return BATCH_OUTPUTS.map((angle) => {
    const outputName = `${stem}_${angle.angleNumber}_${angle.angleName}.png`;
    return {
      ...angle,
      outputName,
      formalOutputName: angle.kind === "replace" && !keepReplacement ? undefined : outputName,
    };
  });
}

export function successfulResumeKey(sourceName: string, kind: StepKind): string {
  return `${sourceName}::${kind}`;
}
