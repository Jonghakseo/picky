import { symlinkSync } from "node:fs";

/** Links a folder. A junction on Windows, which needs no privilege; a symlink elsewhere. `target` must be absolute. */
export function linkFolder(target: string, link: string): void {
  symlinkSync(target, link, "junction");
}

/**
 * Links a file. False when this Windows user may not create file links (no Developer Mode), and only then: such a user meets none that
 * Picky or a tool of theirs made. Cover the rule with `linkFolder` as well, which always works.
 */
export function tryLinkFile(target: string, link: string): boolean {
  try {
    symlinkSync(target, link, "file");
    return true;
  } catch (error) {
    if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM") return false;
    throw error;
  }
}
