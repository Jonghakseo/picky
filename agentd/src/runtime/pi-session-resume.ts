import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";

/**
 * Opens a Pi session file for a resume, keeping the session id of a file Pi has not written yet.
 *
 * Pi writes a session's file at its first assistant message. A Pickle that has only been created, or that only holds a
 * scheduled message, has a path but no file, and `SessionManager.open` on a missing or empty file starts a session with a
 * new id under that path. Everything stored under the Pi session id is then orphaned: the delayed-action extension's
 * schedule (`~/.pi/delayed-action/<id>.json`), so a scheduled message vanished when the app restarted before the first turn.
 * Writing the header Pi itself builds for that id makes the resume read the id back, as Pi does for an empty file.
 */
export function openPiSessionForResume(sessionFilePath: string, cwd: string): SessionManager {
  seedUnwrittenSessionFile(sessionFilePath, cwd);
  return SessionManager.open(sessionFilePath, undefined, cwd);
}

/** The id in the name Pi gives a session file: `<timestamp>_<id>.jsonl`. */
export function piSessionIdFromFileName(sessionFilePath: string): string | undefined {
  return basename(sessionFilePath).match(/^\d{4}-\d{2}-\d{2}T[\d-]+Z_(.+)\.jsonl$/)?.[1];
}

function seedUnwrittenSessionFile(sessionFilePath: string, cwd: string): void {
  const id = piSessionIdFromFileName(sessionFilePath);
  if (!id) return;
  try {
    if (existsSync(sessionFilePath) && statSync(sessionFilePath).size > 0) return;
    const header = SessionManager.inMemory(cwd, { id }).getHeader();
    if (!header) return;
    mkdirSync(dirname(sessionFilePath), { recursive: true });
    writeFileSync(sessionFilePath, `${JSON.stringify(header)}\n`);
  } catch {
    // Left to Pi: it opens the path with a new id, as before.
  }
}
