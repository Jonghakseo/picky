/** What an update of an edited skill would change (`PickySkillComparison`). Runs where the files are, not on the page. */

export interface DiffLine {
  /** `gap` stands for lines that are left out. */
  mark: "removed" | "added" | "same" | "gap";
  text: string;
}
export interface FileChange {
  path: string;
  /** Absent: the file differs and cannot be shown. */
  lines?: DiffLine[];
}
export interface SkillComparison {
  changes: FileChange[];
  /** The installed folder has a `SKILL.md`. */
  canOpen: boolean;
}

const MOST_BYTES = 256 * 1024;
const MOST_LINES = 4_000;
const CONTEXT = 2;

function linesOf(data: Uint8Array | undefined): string[] | undefined {
  if (!data) return [];
  if (data.length > MOST_BYTES || data.includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data).split("\n");
  } catch {
    return undefined;
  }
}

/** Myers' shortest edit: which old lines go and which new ones come. */
function edits(before: readonly string[], after: readonly string[]): { removed: Set<number>; added: Set<number> } {
  const most = before.length + after.length;
  const furthest = new Map<number, number>([[1, 0]]);
  const trace: Map<number, number>[] = [];
  const isDown = (at: Map<number, number>, diagonal: number, depth: number): boolean => diagonal === -depth || (diagonal !== depth && at.get(diagonal - 1)! < at.get(diagonal + 1)!);
  search: for (let depth = 0; depth <= most; depth += 1) {
    trace.push(new Map(furthest));
    for (let diagonal = -depth; diagonal <= depth; diagonal += 2) {
      let x = isDown(furthest, diagonal, depth) ? furthest.get(diagonal + 1)! : furthest.get(diagonal - 1)! + 1;
      while (x < before.length && x - diagonal < after.length && before[x] === after[x - diagonal]) x += 1;
      furthest.set(diagonal, x);
      if (x >= before.length && x - diagonal >= after.length) break search;
    }
  }
  const [removed, added] = [new Set<number>(), new Set<number>()];
  let [x, y] = [before.length, after.length];
  for (let depth = trace.length - 1; depth > 0; depth -= 1) {
    const at = trace[depth]!;
    const diagonal = x - y;
    const down = isDown(at, diagonal, depth);
    const from = down ? diagonal + 1 : diagonal - 1;
    x = at.get(from)!;
    y = x - from;
    if (down) added.add(y);
    else removed.add(x);
  }
  return { removed, added };
}

export function diffLines(old: Uint8Array | undefined, next: Uint8Array | undefined): DiffLine[] | undefined {
  const [before, after] = [linesOf(old), linesOf(next)];
  if (!before || !after || before.length + after.length > MOST_LINES) return undefined;
  const { removed, added } = edits(before, after);
  // Bytes that differ without a line that does: a file that was added empty.
  if (removed.size === 0 && added.size === 0) return undefined;
  const all: DiffLine[] = [];
  for (let [i, j] = [0, 0]; i < before.length || j < after.length;) {
    if (removed.has(i)) all.push({ mark: "removed", text: before[i++]! });
    else if (added.has(j)) all.push({ mark: "added", text: after[j++]! });
    else {
      all.push({ mark: "same", text: before[i++]! });
      j += 1;
    }
  }
  const isNear = (index: number): boolean => all.slice(Math.max(0, index - CONTEXT), index + CONTEXT + 1).some(({ mark }) => mark !== "same");
  return all.flatMap((line, index) => (isNear(index) ? [line] : index === 0 || isNear(index - 1) ? [{ mark: "gap" as const, text: "" }] : []));
}

const isSame = (one: Uint8Array | undefined, other: Uint8Array | undefined): boolean => one !== undefined && other !== undefined && one.length === other.length && one.every((byte, index) => byte === other[index]);

/** `installed` and `bundled`: the files of both folders by relative path. A file that cannot be shown is still named. */
export function compareSkill(installed: ReadonlyMap<string, Uint8Array>, bundled: ReadonlyMap<string, Uint8Array>): SkillComparison {
  const paths = [...new Set([...installed.keys(), ...bundled.keys()])].sort().filter((path) => !isSame(installed.get(path), bundled.get(path)));
  return {
    canOpen: installed.has("SKILL.md"),
    changes: paths.map((path) => { const lines = diffLines(installed.get(path), bundled.get(path)); return { path, ...(lines ? { lines } : {}) }; }),
  };
}
