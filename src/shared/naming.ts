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

const ANGLES: ReadonlyArray<Pick<PlannedStep, "kind" | "angleNumber" | "angleName">> = [
  { kind: "replace", angleNumber: "00", angleName: "替换基础图" },
  { kind: "front", angleNumber: "01", angleName: "正面" },
  { kind: "left45", angleNumber: "02", angleName: "左前45度" },
  { kind: "right45", angleNumber: "03", angleName: "右前45度" },
  { kind: "wide", angleNumber: "04", angleName: "远景" },
];

export function buildScenePlan(fileName: string, keepReplacement: boolean): PlannedStep[] {
  const stem = safeGroupName(fileName);
  return ANGLES.map((angle) => {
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
