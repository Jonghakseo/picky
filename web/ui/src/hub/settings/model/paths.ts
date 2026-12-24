/** Splits a path so that a narrow row cuts it in the middle: the first part gives way, the last folder stays. */
export function cutMiddle(path: string): [head: string, tail: string] {
  const at = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return at <= 0 ? [path, ""] : [path.slice(0, at), path.slice(at)];
}
