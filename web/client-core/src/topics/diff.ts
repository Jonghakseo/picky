import type { PatchOp, PatchPath } from "../page/protocol";

/**
 * The patch from one topic state to the next. States are immutable JSON values built from the fold's own objects, so an equal
 * reference is an unchanged subtree and a long conversation costs no more than the message that changed.
 */
export function diffStates(previous: unknown, next: unknown): PatchOp[] {
  const ops: PatchOp[] = [];
  diff(previous, next, [], ops);
  return ops;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function diff(previous: unknown, next: unknown, path: PatchPath, ops: PatchOp[]): void {
  if (Object.is(previous, next)) return;
  if (typeof previous === "string" && typeof next === "string" && previous.length > 0 && next.startsWith(previous)) {
    ops.push({ op: "append", path, text: next.slice(previous.length) });
  } else if (Array.isArray(previous) && Array.isArray(next)) {
    diffArrays(previous, next, path, ops);
  } else if (isRecord(previous) && isRecord(next)) {
    for (const key of Object.keys(previous)) {
      if (previous[key] !== undefined && (!Object.hasOwn(next, key) || next[key] === undefined)) ops.push({ op: "remove", path: [...path, key] });
    }
    for (const key of Object.keys(next)) {
      if (next[key] === undefined) continue;
      if (!Object.hasOwn(previous, key) || previous[key] === undefined) ops.push({ op: "set", path: [...path, key], value: next[key] });
      else diff(previous[key], next[key], [...path, key], ops);
    }
  } else {
    ops.push({ op: "set", path, value: next });
  }
}

function diffArrays(before: readonly unknown[], next: readonly unknown[], path: PatchPath, ops: PatchOp[]): void {
  let previous = before;
  // A window that moved on: the oldest items left, the rest is as it was.
  const shift = next.length > 0 ? previous.indexOf(next[0]) : 0;
  if (shift > 0) {
    ops.push({ op: "splice", path, index: 0, remove: shift, insert: [] });
    previous = previous.slice(shift);
  }
  let head = 0;
  while (head < previous.length && head < next.length && Object.is(previous[head], next[head])) head += 1;
  let tail = 0;
  while (tail < previous.length - head && tail < next.length - head && Object.is(previous[previous.length - 1 - tail], next[next.length - 1 - tail])) tail += 1;
  const removed = previous.length - head - tail;
  const inserted = next.slice(head, next.length - tail);
  if (removed === inserted.length) {
    inserted.forEach((value, offset) => diff(previous[head + offset], value, [...path, head + offset], ops));
  } else {
    ops.push({ op: "splice", path, index: head, remove: removed, insert: inserted });
  }
}
