import { statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

/** The child's store names the file after the id with every character outside this set replaced. */
function addressable(sessionId: string): boolean {
  return /^[a-zA-Z0-9._-]+$/.test(sessionId) && sessionId !== "." && sessionId !== "..";
}

/**
 * True when `sessions/<id>/` exists under the app support folder: the session has a child home, which is what makes it a
 * child session (docs/multi-platform-plan.md 6.5, step 2c-2b-2). A synchronous stat of one path, because a command is
 * placed in the same turn it arrives.
 */
export function hasChildHome(appSupportDir: string, sessionId: string): boolean {
  if (!addressable(sessionId)) return false;
  try {
    return statSync(path.join(appSupportDir, "sessions", sessionId)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * True when `sessions/<id>.json` exists: the flat file of a session the primary runs itself (the Pickles from before every
 * Pickle got a child). Like `hasChildHome`, one synchronous stat.
 */
export function hasFlatSessionFile(appSupportDir: string, sessionId: string): boolean {
  if (!addressable(sessionId)) return false;
  try {
    return statSync(path.join(appSupportDir, "sessions", `${sessionId}.json`)).isFile();
  } catch {
    return false;
  }
}

/** True when `cwd` is a folder: a regular file at that path is no working folder, the same test the daemon's own folder checks make. */
export function isExistingFolder(cwd: string): boolean {
  try {
    return statSync(cwd).isDirectory();
  } catch {
    return false;
  }
}

/** What the Host reads from a child session's own file. */
export interface StoredSessionFile {
  /** The working folder the file names, if it names one. */
  cwd?: string;
  /** Present and true when the session is archived. */
  archived?: true;
}

/**
 * The session's own file (`sessions/<id>/<id>.json`, the file its child writes), or nothing when it is missing,
 * unreadable, or not a session of that id. Read right before a child is started, after the primary stopped writing it,
 * so the file is final and a folder change made by `recoverWorkingDirectory` is seen.
 */
export async function readStoredSessionFile(appSupportDir: string, sessionId: string): Promise<StoredSessionFile | undefined> {
  if (!addressable(sessionId)) return undefined;
  try {
    const parsed: unknown = JSON.parse(await readFile(path.join(appSupportDir, "sessions", sessionId, `${sessionId}.json`), "utf8"));
    if (typeof parsed !== "object" || parsed === null || (parsed as { id?: unknown }).id !== sessionId) return undefined;
    const cwd = (parsed as { cwd?: unknown }).cwd;
    const archived = (parsed as { archived?: unknown }).archived === true ? { archived: true as const } : {};
    return typeof cwd === "string" && cwd.trim() !== "" ? { cwd, ...archived } : archived;
  } catch {
    return undefined;
  }
}

/**
 * A session's stored file in whichever home it has: the child home, otherwise the flat file the primary writes for a session
 * it runs itself. Read to learn where a copy of the session starts; a missing or unreadable file resolves to nothing.
 */
export async function readAnyStoredSessionFile(appSupportDir: string, sessionId: string): Promise<StoredSessionFile | undefined> {
  const scoped = await readStoredSessionFile(appSupportDir, sessionId);
  if (scoped || !addressable(sessionId)) return scoped;
  try {
    const parsed: unknown = JSON.parse(await readFile(path.join(appSupportDir, "sessions", `${sessionId}.json`), "utf8"));
    if (typeof parsed !== "object" || parsed === null || (parsed as { id?: unknown }).id !== sessionId) return undefined;
    const cwd = (parsed as { cwd?: unknown }).cwd;
    return typeof cwd === "string" && cwd.trim() !== "" ? { cwd } : {};
  } catch {
    return undefined;
  }
}

/** The working folder stored in a Pickle's own session file, or nothing when the file is missing, unreadable, or names none. */
export async function readStoredSessionCwd(appSupportDir: string, sessionId: string): Promise<string | undefined> {
  return (await readStoredSessionFile(appSupportDir, sessionId))?.cwd;
}

/** What a Pickle's stored file says about its work: busy (working, queued, or waiting for an answer), and when it was last written. */
export interface StoredSessionRun {
  running: boolean;
  /** The file's `updatedAt`, which is when the last turn ended while the Pickle is not busy. */
  lastTurnEndedAtMs?: number;
}

const BUSY_STATUSES = new Set(["queued", "running", "waiting_for_input"]);

/** The stored `status` of a Pickle (its child's file, then the flat one), or nothing when neither can be read. */
export async function readStoredSessionStatus(appSupportDir: string, sessionId: string): Promise<string | undefined> {
  if (!addressable(sessionId)) return undefined;
  for (const file of [path.join(appSupportDir, "sessions", sessionId, `${sessionId}.json`), path.join(appSupportDir, "sessions", `${sessionId}.json`)]) {
    try {
      const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
      if (typeof parsed !== "object" || parsed === null || (parsed as { id?: unknown }).id !== sessionId) continue;
      const { status } = parsed as { status?: unknown };
      return typeof status === "string" ? status : undefined;
    } catch {
      // The other home, or nothing.
    }
  }
  return undefined;
}

/** The GitHub follow reads this to tell a Pickle's own comments from the user's, and to see whether it is still handling what it was handed. */
export async function readStoredSessionRun(appSupportDir: string, sessionId: string): Promise<StoredSessionRun | undefined> {
  if (!addressable(sessionId)) return undefined;
  for (const file of [path.join(appSupportDir, "sessions", sessionId, `${sessionId}.json`), path.join(appSupportDir, "sessions", `${sessionId}.json`)]) {
    try {
      const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
      if (typeof parsed !== "object" || parsed === null || (parsed as { id?: unknown }).id !== sessionId) continue;
      const { status, updatedAt } = parsed as { status?: unknown; updatedAt?: unknown };
      const running = typeof status === "string" && BUSY_STATUSES.has(status);
      const updatedAtMs = typeof updatedAt === "string" ? Date.parse(updatedAt) : Number.NaN;
      return { running, ...(!running && Number.isFinite(updatedAtMs) ? { lastTurnEndedAtMs: updatedAtMs } : {}) };
    } catch {
      // The other home, or nothing.
    }
  }
  return undefined;
}
