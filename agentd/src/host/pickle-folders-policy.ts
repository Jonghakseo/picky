import os from "node:os";
import path from "node:path";
import { z } from "zod";

/**
 * The recent and pinned Pickle folders and the rules that change them (docs/multi-platform-plan.md step 2e). A port of
 * `Picky/App/Settings/PickySettings+RecentPickleFolders.swift`, as pure functions on immutable values.
 *
 * A pinned folder stays until it is unpinned and keeps the order the user gave it. A recent folder is one a Pickle was
 * started in, newest first, at most `MAX_RECENT_PICKLE_FOLDERS`; a pinned folder is never also recent.
 *
 * Paths are compared after `normalizePickleFolder`: trimmed, `~` expanded, `.` and `..` and repeated slashes resolved, no
 * trailing slash. `NSString.standardizingPath` also drops a leading `/private` when the shorter path exists; the Host does
 * not look at the disk, so `/private/tmp/x` and `/tmp/x` stay two folders here.
 */

export const MAX_RECENT_PICKLE_FOLDERS = 8;

export interface PickleFolders {
  /** In the order the user gave them. */
  readonly pinned: readonly string[];
  /** Newest first. */
  readonly recent: readonly string[];
}

export const PickleFoldersSchema: z.ZodType<PickleFolders> = z.object({ pinned: z.array(z.string()), recent: z.array(z.string()) });

export const EMPTY_PICKLE_FOLDERS: PickleFolders = { pinned: [], recent: [] };

/** `undefined` for a blank path. */
export function normalizePickleFolder(cwd: string, home: string = os.homedir()): string | undefined {
  const trimmed = cwd.trim();
  if (trimmed === "") return undefined;
  const expanded = trimmed === "~" ? home : trimmed.startsWith("~/") ? path.posix.join(home, trimmed.slice(2)) : trimmed;
  const normalized = path.posix.normalize(expanded);
  return normalized.length > 1 && normalized.endsWith("/") ? normalized.slice(0, -1) : normalized;
}

function normalizedPinned(cwds: readonly string[], home?: string): string[] {
  const result: string[] = [];
  for (const cwd of cwds) {
    const folder = normalizePickleFolder(cwd, home);
    if (folder !== undefined && !result.includes(folder)) result.push(folder);
  }
  return result;
}

/** Normalizes both lists: pinned deduplicated in order, recent without pinned folders or repeats, capped. */
export function normalizeFolders(folders: PickleFolders, home?: string): PickleFolders {
  const pinned = normalizedPinned(folders.pinned, home);
  const pinnedSet = new Set(pinned);
  const recent: string[] = [];
  for (const cwd of folders.recent) {
    const folder = normalizePickleFolder(cwd, home);
    if (folder === undefined || pinnedSet.has(folder) || recent.includes(folder)) continue;
    recent.push(folder);
    if (recent.length === MAX_RECENT_PICKLE_FOLDERS) break;
  }
  return { pinned, recent };
}

/** A Pickle started in this folder: it moves to the front of the recent ones, unless it is pinned. */
export function recordFolder(folders: PickleFolders, cwd: string, home?: string): PickleFolders {
  const folder = normalizePickleFolder(cwd, home);
  if (folder === undefined) return folders;
  const pinned = normalizedPinned(folders.pinned, home);
  if (pinned.includes(folder)) return { pinned, recent: folders.recent.filter((entry) => entry !== folder) };
  return { pinned, recent: [folder, ...folders.recent.filter((entry) => entry !== folder)].slice(0, MAX_RECENT_PICKLE_FOLDERS) };
}

export function removeRecentFolder(folders: PickleFolders, cwd: string, home?: string): PickleFolders {
  const folder = normalizePickleFolder(cwd, home);
  if (folder === undefined) return folders;
  return { pinned: folders.pinned, recent: folders.recent.filter((entry) => entry !== folder) };
}

/** Pins at the end of the pinned folders; a recent folder that gets pinned leaves the recent ones. */
export function pinFolder(folders: PickleFolders, cwd: string, home?: string): PickleFolders {
  const folder = normalizePickleFolder(cwd, home);
  if (folder === undefined) return folders;
  const pinned = normalizedPinned(folders.pinned, home);
  if (!pinned.includes(folder)) pinned.push(folder);
  return { pinned, recent: folders.recent.filter((entry) => entry !== folder) };
}

/** An unpinned folder becomes the newest recent one. A folder that was not pinned changes nothing. */
export function unpinFolder(folders: PickleFolders, cwd: string, home?: string): PickleFolders {
  const folder = normalizePickleFolder(cwd, home);
  if (folder === undefined) return folders;
  const pinned = normalizedPinned(folders.pinned, home);
  if (!pinned.includes(folder)) return { pinned, recent: folders.recent };
  return recordFolder({ pinned: pinned.filter((entry) => entry !== folder), recent: folders.recent }, folder, home);
}

/**
 * Orders the pinned folders as `ordered` says. Only folders that are pinned count; a pinned folder `ordered` leaves out (one
 * the picker hides because it no longer exists) stays at the end, so a reorder from the picker never drops a hidden pin.
 */
export function reorderPinnedFolders(folders: PickleFolders, ordered: readonly string[], home?: string): PickleFolders {
  const current = normalizedPinned(folders.pinned, home);
  const currentSet = new Set(current);
  const result = normalizedPinned(ordered, home).filter((folder) => currentSet.has(folder));
  for (const folder of current) if (!result.includes(folder)) result.push(folder);
  return { pinned: result, recent: folders.recent };
}
