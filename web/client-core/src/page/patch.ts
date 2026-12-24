import type { PatchOp, PatchPath } from "./protocol";

/** Applies a patch without changing `state`: what the patch does not touch keeps its identity, so a view can compare by reference. */
export function applyPatch(state: unknown, ops: readonly PatchOp[]): unknown {
  return ops.reduce<unknown>((current, op) => applyAt(current, op.path, 0, op), state);
}

function applyAt(node: unknown, path: PatchPath, depth: number, op: PatchOp): unknown {
  if (depth === path.length) return applyHere(node, op);
  const key = path[depth]!;
  if (Array.isArray(node)) {
    if (typeof key !== "number" || key < 0 || key >= node.length) throw new Error(`patch path ${path.join("/")} leaves the state`);
    const next = [...(node as unknown[])];
    next[key] = applyAt(node[key], path, depth + 1, op);
    return next;
  }
  if (typeof node !== "object" || node === null) throw new Error(`patch path ${path.join("/")} leaves the state`);
  const record = node as Record<string, unknown>;
  const name = String(key);
  if (op.op === "remove" && depth === path.length - 1) {
    return Object.fromEntries(Object.entries(record).filter(([other]) => other !== name));
  }
  const held = Object.hasOwn(record, name) ? record[name] : undefined;
  return { ...record, [name]: applyAt(held, path, depth + 1, op) };
}

function applyHere(node: unknown, op: PatchOp): unknown {
  switch (op.op) {
    case "set": return op.value;
    case "append":
      if (typeof node !== "string") throw new Error("append needs a string");
      return node + op.text;
    case "splice": {
      if (!Array.isArray(node) || op.index + op.remove > node.length) throw new Error("splice leaves the array");
      return [...(node as unknown[]).slice(0, op.index), ...op.insert, ...(node as unknown[]).slice(op.index + op.remove)];
    }
    case "remove": throw new Error("the whole state cannot be removed");
  }
}
