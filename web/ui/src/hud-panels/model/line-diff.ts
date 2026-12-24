/** Which lines left and which came (`CollectionDifference`, as PickyToolCallCard.diffFromEdits uses it). Myers' greedy algorithm. */

/** Past this many changed lines the shortest script is not worth its memory: everything between the common ends counts as changed. */
const EDIT_LIMIT = 1_500;

export function changedLines(before: readonly string[], after: readonly string[]): { removed: Set<number>; added: Set<number> } {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start += 1;
  let end = 0;
  while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end += 1;
  const [width, height] = [before.length - start - end, after.length - start - end];
  const removed = new Set<number>();
  const added = new Set<number>();
  const trace: Map<number, number>[] = [];
  let reach = new Map<number, number>([[1, 0]]);
  search: for (let edits = 0; ; edits += 1) {
    if (edits > EDIT_LIMIT) {
      for (let x = 0; x < width; x += 1) removed.add(start + x);
      for (let y = 0; y < height; y += 1) added.add(start + y);
      return { removed, added };
    }
    trace.push(reach);
    const next = new Map(reach);
    for (let diagonal = -edits; diagonal <= edits; diagonal += 2) {
      let x = goesDown(next, diagonal, edits) ? next.get(diagonal + 1)! : next.get(diagonal - 1)! + 1;
      while (x < width && x - diagonal < height && before[start + x] === after[start + x - diagonal]) x += 1;
      next.set(diagonal, x);
      if (x >= width && x - diagonal >= height) break search;
    }
    reach = next;
  }
  let [x, y] = [width, height];
  for (let edits = trace.length - 1; edits > 0; edits -= 1) {
    const held = trace[edits]!;
    const diagonal = x - y;
    const down = goesDown(held, diagonal, edits);
    const fromX = held.get(down ? diagonal + 1 : diagonal - 1)!;
    const fromY = fromX - (down ? diagonal + 1 : diagonal - 1);
    if (down) added.add(start + fromY);
    else removed.add(start + fromX);
    [x, y] = [fromX, fromY];
  }
  return { removed, added };
}

function goesDown(reach: ReadonlyMap<number, number>, diagonal: number, edits: number): boolean {
  return diagonal === -edits || (diagonal !== edits && reach.get(diagonal - 1)! < reach.get(diagonal + 1)!);
}
