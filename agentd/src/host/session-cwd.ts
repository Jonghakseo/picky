import { readFile } from "node:fs/promises";
import path from "node:path";

/**
 * The working folder stored in a Pickle's own session file (`sessions/<id>/<id>.json` under the app support folder,
 * the file its child writes), or nothing when the file is missing, unreadable, or names no folder. Read when a child
 * is started again, after the previous one has exited, so the file is final and a folder change made by
 * `recoverWorkingDirectory` is seen.
 */
export async function readStoredSessionCwd(appSupportDir: string, sessionId: string): Promise<string | undefined> {
  // The child's store names the file after the id with every character outside this set replaced.
  if (!/^[a-zA-Z0-9._-]+$/.test(sessionId) || sessionId === "." || sessionId === "..") return undefined;
  try {
    const parsed: unknown = JSON.parse(await readFile(path.join(appSupportDir, "sessions", sessionId, `${sessionId}.json`), "utf8"));
    const cwd = typeof parsed === "object" && parsed !== null ? (parsed as { cwd?: unknown }).cwd : undefined;
    return typeof cwd === "string" && cwd.trim() !== "" ? cwd : undefined;
  } catch {
    return undefined;
  }
}
