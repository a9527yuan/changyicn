import { BATCH_OUTPUT_COUNT, buildScenePlan, naturalCompare, safeGroupName } from "../../shared/naming";

export function isSupportedImage(name: string): boolean {
  return /\.(png|jpe?g|webp)$/i.test(name);
}

export function markDuplicates(files: Array<{ name: string; hash: string }>): Array<string | undefined> {
  const firstByHash = new Map<string, string>();
  return files.map((file) => {
    const original = firstByHash.get(file.hash);
    if (original) return original;
    firstByHash.set(file.hash, file.name);
    return undefined;
  });
}

export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const copy = [...items];
  const [item] = copy.splice(from, 1);
  if (item === undefined) return copy;
  copy.splice(Math.max(0, Math.min(to, copy.length)), 0, item);
  return copy;
}

export function buildPreflight(sourceNames: string[]) {
  const sorted = [...sourceNames].filter(isSupportedImage).sort(naturalCompare);
  return {
    sceneCount: sorted.length,
    folders: sorted.map(safeGroupName),
    files: sorted.map((name) => buildScenePlan(name, false).slice(1).map((step) => step.outputName)),
    replacementCalls: sorted.length,
    angleCalls: sorted.length * (BATCH_OUTPUT_COUNT - 1),
    totalCalls: sorted.length * BATCH_OUTPUT_COUNT,
  };
}
