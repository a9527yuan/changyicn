export function toggleResultSelection(
  selected: ReadonlySet<string>,
  id: string,
): Set<string> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

export function selectVisibleResults(
  selected: ReadonlySet<string>,
  visibleIds: readonly string[],
): Set<string> {
  return new Set([...selected, ...visibleIds]);
}

export function clearResultSelection(): Set<string> {
  return new Set();
}
