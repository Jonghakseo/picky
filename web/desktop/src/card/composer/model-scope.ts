/** The list of models every picker shows, while the user edits it (`PickyComposerRuntimeScopeStaging`), and moving through a list by keys. */
export interface ScopeDraft { mode: "all" | "exact"; /** As Pi keeps them; compared without case. */ patterns: string[] }

const canonical = (pattern: string): string => pattern.trim().toLowerCase();
export const hasPattern = ({ patterns }: ScopeDraft, pattern: string): boolean => patterns.some((held) => canonical(held) === canonical(pattern));

export function scopeDraft(scope: { mode: string; patterns: readonly string[] } | undefined): ScopeDraft {
  const seen = new Set<string>();
  return { mode: scope?.mode === "exact" ? "exact" : "all", patterns: (scope?.patterns ?? []).filter((pattern) => canonical(pattern) !== "" && !seen.has(canonical(pattern)) && seen.add(canonical(pattern))) };
}

/** Turning "all" off starts with one model, since none cannot be applied. */
export const withAll = (draft: ScopeDraft, isAll: boolean, first: string | undefined): ScopeDraft => (isAll ? { ...draft, mode: "all" } : { mode: "exact", patterns: draft.patterns.length === 0 && first !== undefined ? [first] : draft.patterns });
export function withPattern(draft: ScopeDraft, pattern: string, isOn: boolean): ScopeDraft {
  if (!isOn) return { ...draft, patterns: draft.patterns.filter((held) => canonical(held) !== canonical(pattern)) };
  return hasPattern(draft, pattern) ? draft : { ...draft, patterns: [...draft.patterns, pattern] };
}
export const canApply = (draft: ScopeDraft, scope: { editable: boolean; revision?: string | undefined } | undefined): boolean => scope?.editable === true && !!scope.revision && (draft.mode === "all" || draft.patterns.length > 0);

/** Stops at the ends; without a current row both directions start at the first. */
export function rowAfter(ids: readonly string[], current: string | undefined, step: 1 | -1): string | undefined {
  const at = current === undefined ? -1 : ids.indexOf(current);
  return at < 0 ? ids[0] : ids[Math.max(0, Math.min(at + step, ids.length - 1))];
}
/** A filter that takes the current row away moves to the first match. */
export const rowAfterFilter = (ids: readonly string[], current: string | undefined): string | undefined => (current === undefined || ids.includes(current) ? current : ids[0]);
