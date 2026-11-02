/** `gh version 2.99.0 (2026-10-01)` and the first line of `gh --version`. */
export function parseGhVersion(output: string): string | undefined {
  return /gh version (\d+\.\d+\.\d+)/.exec(output)?.[1];
}

/** Negative when `a` is older than `b`. Only the numeric `major.minor.patch` parts count. */
export function compareGhVersions(a: string, b: string): number {
  const left = a.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const right = b.split(".").map((part) => Number.parseInt(part, 10) || 0);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

export function isGhVersionName(name: string): boolean {
  return /^\d+\.\d+\.\d+$/.test(name);
}
