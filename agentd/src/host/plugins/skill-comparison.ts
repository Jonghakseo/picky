import { setImmediate as nextTurn } from "node:timers/promises";
import type { SkillComparison } from "../plugin-catalog-protocol.js";
import { compareSwiftStrings, type PluginFile } from "./plugin-files.js";

/** What an update of an edited skill would change (`PickySkillComparison`). */

type Line = NonNullable<SkillComparison["changes"][number]["lines"]>[number];

const MOST_BYTES = 256 * 1024;
const MOST_LINES = 4_000;
const CONTEXT = 2;

/** A file that cannot be shown is still named, never passed off as unchanged. */
export async function compareSkillFiles(installed: readonly PluginFile[], bundled: readonly PluginFile[]): Promise<SkillComparison> {
  const [before, after] = [installed, bundled].map((files) => new Map(files.map(({ path, data }) => [path, data]))) as [Map<string, Buffer>, Map<string, Buffer>];
  const changes: SkillComparison["changes"] = [];
  for (const path of [...new Set([...before.keys(), ...after.keys()])].sort(compareSwiftStrings)) {
    const [old, next] = [before.get(path), after.get(path)];
    if (old && next && old.equals(next)) continue;
    const lines = diffLines(old, next);
    changes.push({ path, ...(lines ? { lines } : {}) });
    // A large pair takes a while, and this process carries every client's traffic.
    await nextTurn();
  }
  return { canOpen: before.has("SKILL.md"), changes };
}

function linesOf(data: Buffer | undefined): string[] | undefined {
  if (!data) return [];
  if (data.length > MOST_BYTES || data.includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data).split("\n");
  } catch {
    return undefined;
  }
}

function diffLines(old: Buffer | undefined, next: Buffer | undefined): Line[] | undefined {
  const [before, after] = [linesOf(old), linesOf(next)];
  if (!before || !after || before.length + after.length > MOST_LINES) return undefined;
  const { removed, added } = shortestEdit(before, after);
  // Bytes that differ without a line that does, such as a byte order mark.
  if (removed.size === 0 && added.size === 0) return undefined;
  const all: Line[] = [];
  for (let [i, j] = [0, 0]; i < before.length || j < after.length;) {
    if (removed.has(i)) all.push({ mark: "removed", text: before[i++]! });
    else if (added.has(j)) all.push({ mark: "added", text: after[j++]! });
    else {
      all.push({ mark: "same", text: before[i++]! });
      j += 1;
    }
  }
  const near = new Set(all.flatMap(({ mark }, index) => (mark === "same" ? [] : Array.from({ length: 2 * CONTEXT + 1 }, (_, step) => index - CONTEXT + step))));
  return all.flatMap((line, index) => {
    if (near.has(index)) return [line];
    return index === 0 || near.has(index - 1) ? [{ mark: "gap" as const, text: "" }] : [];
  });
}

/**
 * Myers' shortest edit. Where several are equally short (one of two equal lines went), Swift's `difference(from:)` may name another one, and
 * which one depends on the macOS version. Each round keeps only the diagonals it reached, so the longest pair (4,000 lines, all different)
 * stays at some 32 MB for a moment.
 */
function shortestEdit(before: readonly string[], after: readonly string[]): { removed: Set<number>; added: Set<number> } {
  // Swift compares text by its composed form.
  const ids = new Map<string, number>();
  const idOf = (line: string): number => {
    const key = line.normalize("NFC");
    const id = ids.get(key) ?? ids.size;
    ids.set(key, id);
    return id;
  };
  const [a, b] = [before.map(idOf), after.map(idOf)];
  /** `rounds[d][(k + d) / 2]`: how far into `a` the best path with `d` edits gets on diagonal `k`. */
  const rounds: Int32Array[] = [];
  const reached = (depth: number, diagonal: number): number => rounds[depth]![(diagonal + depth) / 2]!;
  /** Whether a path comes to this diagonal by adding a line, not by removing one. */
  const comesByAdding = (depth: number, diagonal: number): boolean => diagonal === -depth || (diagonal !== depth && reached(depth - 1, diagonal - 1) < reached(depth - 1, diagonal + 1));
  let isDone = false;
  for (let depth = 0; !isDone; depth += 1) {
    const round = new Int32Array(depth + 1);
    for (let diagonal = -depth; diagonal <= depth && !isDone; diagonal += 2) {
      let x = 0;
      if (depth > 0) x = comesByAdding(depth, diagonal) ? reached(depth - 1, diagonal + 1) : reached(depth - 1, diagonal - 1) + 1;
      while (x < a.length && x - diagonal < b.length && a[x] === b[x - diagonal]) x += 1;
      round[(diagonal + depth) / 2] = x;
      isDone = x >= a.length && x - diagonal >= b.length;
    }
    rounds.push(round);
  }
  const [removed, added] = [new Set<number>(), new Set<number>()];
  for (let [depth, diagonal] = [rounds.length - 1, a.length - b.length]; depth > 0; depth -= 1) {
    const adds = comesByAdding(depth, diagonal);
    diagonal += adds ? 1 : -1;
    const x = reached(depth - 1, diagonal);
    if (adds) added.add(x - diagonal);
    else removed.add(x);
  }
  return { removed, added };
}
