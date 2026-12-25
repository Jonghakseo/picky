/** A path of the reviewed repository on this computer (PickyReviewLocalFile in PickyReviewLimits.swift and PickyReviewFileActions.swift). */
import { stat } from "node:fs/promises";
import path, { type PlatformPath } from "node:path";

/** Names Windows gives to devices, in any folder and with any extension. */
const DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(?:[. ].*)?$/i;

/** `relative` under `root`, or undefined when it would leave the root or name something that is no file of it. */
export function fileInside(root: string, relative: string, paths: PlatformPath = path): string | undefined {
  if (relative.includes("\0") || paths.isAbsolute(relative)) return undefined;
  const isWindows = paths.sep === "\\";
  // `C:x` counts from the drive's own current folder, and `a.txt:b` is a stream inside a.txt.
  if (isWindows && relative.split(/[\\/]/).some((part) => part.includes(":") || DEVICE.test(part))) return undefined;
  const base = paths.resolve(root);
  const full = paths.resolve(base, relative);
  const inside = paths.relative(base, full);
  return inside === "" || inside === ".." || inside.startsWith(`..${paths.sep}`) || paths.isAbsolute(inside) ? undefined : full;
}

export const isThere = (file: string): Promise<boolean> => stat(file).then(() => true, () => false);

/** The closest path at or above `file` that exists, never above `root`. Undefined when even the root is gone. */
export async function closestExisting(file: string, root: string): Promise<string | undefined> {
  const base = path.resolve(root);
  for (let candidate = file; ; candidate = path.dirname(candidate)) {
    if (await isThere(candidate)) return candidate;
    if (candidate === base || candidate === path.dirname(candidate)) return undefined;
  }
}
