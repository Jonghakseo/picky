import os from "node:os";
import path from "node:path";
import { z } from "zod";

/**
 * The recent and pinned Pickle folders and the rules that change them (docs/multi-platform-plan.md step 2e). A port of
 * `Picky/App/Settings/PickySettings+RecentPickleFolders.swift`, as pure functions on immutable values.
 *
 * A pinned folder stays until it is unpinned and keeps the order the user gave it. A recent folder is one a Pickle was
 * started in, newest first, at most `MAX_RECENT_PICKLE_FOLDERS`; a pinned folder is never also recent. A frequent folder is
 * one Pickles were started in at least `MIN_FREQUENT_PICKLE_FOLDER_STARTS` times in the last 30 days (`starts` keeps when).
 *
 * Paths are compared after `normalizePickleFolder`: trimmed, `~` expanded, `.` and `..` and repeated slashes resolved, no
 * trailing slash. `NSString.standardizingPath` also drops a leading `/private` when the shorter path exists; the Host does
 * not look at the disk, so `/private/tmp/x` and `/tmp/x` stay two folders here.
 */

export const MAX_RECENT_PICKLE_FOLDERS = 8;

/** Only starts inside this window count toward the frequent folders; older ones are dropped when a folder is counted. */
export const FREQUENT_PICKLE_FOLDER_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
/** A folder becomes frequent once this many Pickles were started in it inside the window. */
export const MIN_FREQUENT_PICKLE_FOLDER_STARTS = 3;
/** How many frequent folders a snapshot names. The picker shows fewer; the extra ones stand in for folders that no longer exist. */
export const MAX_FREQUENT_PICKLE_FOLDERS = 6;
/** Starts kept per folder: enough to rank folders, bounded so a busy folder cannot grow the file. */
const MAX_STARTS_PER_FOLDER = 50;

export interface PickleFolders {
  /** In the order the user gave them. */
  readonly pinned: readonly string[];
  /** Newest first. */
  readonly recent: readonly string[];
  /** When Pickles were started in each folder (epoch ms, oldest first), inside the frequent window. Absent in files written before it existed. */
  readonly starts?: Readonly<Record<string, readonly number[]>>;
}

export const PickleFoldersSchema: z.ZodType<PickleFolders> = z.object({
  pinned: z.array(z.string()),
  recent: z.array(z.string()),
  starts: z.record(z.string(), z.array(z.number())).optional(),
});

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
  const starts = normalizedStarts(folders.starts, home);
  return starts ? { pinned, recent, starts } : { pinned, recent };
}

function normalizedStarts(starts: PickleFolders["starts"], home?: string): Record<string, number[]> | undefined {
  if (starts === undefined) return undefined;
  const result: Record<string, number[]> = {};
  for (const [cwd, times] of Object.entries(starts)) {
    const folder = normalizePickleFolder(cwd, home);
    if (folder === undefined) continue;
    result[folder] = [...(result[folder] ?? []), ...times].sort((a, b) => a - b).slice(-MAX_STARTS_PER_FOLDER);
  }
  return result;
}

/** A Pickle started in this folder: it moves to the front of the recent ones, unless it is pinned. */
export function recordFolder(folders: PickleFolders, cwd: string, home?: string): PickleFolders {
  const folder = normalizePickleFolder(cwd, home);
  if (folder === undefined) return folders;
  const pinned = normalizedPinned(folders.pinned, home);
  if (pinned.includes(folder)) return { ...folders, pinned, recent: folders.recent.filter((entry) => entry !== folder) };
  return { ...folders, pinned, recent: [folder, ...folders.recent.filter((entry) => entry !== folder)].slice(0, MAX_RECENT_PICKLE_FOLDERS) };
}

export function removeRecentFolder(folders: PickleFolders, cwd: string, home?: string): PickleFolders {
  const folder = normalizePickleFolder(cwd, home);
  if (folder === undefined) return folders;
  return { ...folders, recent: folders.recent.filter((entry) => entry !== folder) };
}

/** Pins at the end of the pinned folders; a recent folder that gets pinned leaves the recent ones. */
export function pinFolder(folders: PickleFolders, cwd: string, home?: string): PickleFolders {
  const folder = normalizePickleFolder(cwd, home);
  if (folder === undefined) return folders;
  const pinned = normalizedPinned(folders.pinned, home);
  if (!pinned.includes(folder)) pinned.push(folder);
  return { ...folders, pinned, recent: folders.recent.filter((entry) => entry !== folder) };
}

/** An unpinned folder becomes the newest recent one. A folder that was not pinned changes nothing. */
export function unpinFolder(folders: PickleFolders, cwd: string, home?: string): PickleFolders {
  const folder = normalizePickleFolder(cwd, home);
  if (folder === undefined) return folders;
  const pinned = normalizedPinned(folders.pinned, home);
  if (!pinned.includes(folder)) return { ...folders, pinned };
  return recordFolder({ ...folders, pinned: pinned.filter((entry) => entry !== folder) }, folder, home);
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
  return { ...folders, pinned: result };
}

/**
 * A Pickle was started in this folder at `now`: it counts toward the frequent folders. Starts outside the window are dropped
 * for every folder, so the record only ever holds the last 30 days.
 */
export function countFolderStart(folders: PickleFolders, cwd: string, now: number, home?: string): PickleFolders {
  const folder = normalizePickleFolder(cwd, home);
  if (folder === undefined) return folders;
  const starts = recentStarts(folders.starts, now);
  starts[folder] = [...(starts[folder] ?? []), now].slice(-MAX_STARTS_PER_FOLDER);
  return { ...folders, starts };
}

/** Takes a folder out of the frequent ones by forgetting its starts. Pickles started there later count again from zero. */
export function forgetFolderStarts(folders: PickleFolders, cwd: string, home?: string): PickleFolders {
  const folder = normalizePickleFolder(cwd, home);
  if (folder === undefined || folders.starts?.[folder] === undefined) return folders;
  const starts = { ...folders.starts };
  delete starts[folder];
  return { ...folders, starts };
}

/**
 * The folders Pickles were started in most often inside the window, at least `MIN_FREQUENT_PICKLE_FOLDER_STARTS` times, most
 * starts first and the latest start breaking ties. Pinned folders are left out: they are already at the top of the picker.
 */
export function frequentFolders(folders: PickleFolders, now: number): string[] {
  const pinned = new Set(folders.pinned);
  return Object.entries(recentStarts(folders.starts, now))
    .filter(([folder, times]) => !pinned.has(folder) && times.length >= MIN_FREQUENT_PICKLE_FOLDER_STARTS)
    .sort(([, a], [, b]) => b.length - a.length || (b.at(-1) ?? 0) - (a.at(-1) ?? 0))
    .slice(0, MAX_FREQUENT_PICKLE_FOLDERS)
    .map(([folder]) => folder);
}

function recentStarts(starts: PickleFolders["starts"], now: number): Record<string, number[]> {
  const since = now - FREQUENT_PICKLE_FOLDER_WINDOW_MS;
  const result: Record<string, number[]> = {};
  for (const [folder, times] of Object.entries(starts ?? {})) {
    const kept = times.filter((time) => time > since);
    if (kept.length > 0) result[folder] = kept;
  }
  return result;
}
