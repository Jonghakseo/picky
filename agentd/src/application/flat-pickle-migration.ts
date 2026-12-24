import { mkdir, open, readdir, readFile, rm, unlink } from "node:fs/promises";
import { join } from "node:path";
import { renameWithRetry } from "../platform/atomic-file.js";
import { hasPickleSessionMarkerLog } from "../domain/pi-session-files.js";
import { logAgentd } from "../local-log.js";
import type { SessionSupervisorOptions } from "./session-supervisor-options.js";

/** Under the app support folder, never inside `sessions/`, on the same volume: where a session's home is built before it takes its place. */
export const FLAT_PICKLE_STAGING_FOLDER = ".flat-pickle-migration";

export interface FlatPickleMigration {
  readonly sessionId: string;
  readonly outcome: "moved" | "left-in-place";
  readonly reason: string;
  /** The errno code of a failed step, apart from `reason` so the log line stays free of paths and messages. */
  readonly errorCode?: string;
}

export interface FlatPickleMigrationOptions extends Pick<SessionSupervisorOptions, "childSessionId" | "liveChildSessionIds"> {
  /** One call per session. Defaults to one scalar-only line in the daemon log. */
  readonly log?: (result: FlatPickleMigration) => void;
}

/**
 * Moves the primary's legacy flat Pickles (`sessions/<id>.json`, the Pickles from before every Pickle got a child) into child
 * homes (`sessions/<id>/<id>.json`), once, inside the primary's own startup load. After it the primary holds them as it holds any
 * child-home Pickle: no runtime, and the next runtime command makes the Host start the child (docs/per-pickle-daemon-topology.md).
 *
 * Only in a primary a Host started (`liveChildSessionIds` is the Host's list of live children, so it is set only then): a primary
 * without a Host has no one to start a child and keeps running its Pickles itself. Never in a child's store.
 *
 * The bytes move, they are never parsed into a session and saved again: saving writes the validated value, which drops unknown
 * fields and reorders keys, and an archived Pickle's release evidence (`asyncControl.releasePrepared` against its journal) must
 * stay as the child that released it wrote it. The home is built in a staging folder and renamed into place, so no reader sees a
 * `sessions/<id>/` without its file (the Host decides placement from the folder alone, one stat per command). A crash between the
 * rename and the removal of the flat file leaves two identical copies, which `consolidateFlatCopies` resolves at the next start.
 *
 * Only a file that parses, names the id of its own file, and carries a Pickle marker log moves. Anything else, the sessions the
 * mock runtime's `route` and `createTask` write for example, stays flat.
 */
export async function migrateFlatPickles(appSupportDir: string, options: FlatPickleMigrationOptions): Promise<FlatPickleMigration[]> {
  if (options.childSessionId !== undefined || options.liveChildSessionIds === undefined) return [];
  const sessionsDir = join(appSupportDir, "sessions");
  const stagingRoot = join(appSupportDir, FLAT_PICKLE_STAGING_FOLDER);
  let entries;
  try {
    entries = await readdir(sessionsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  // A crash during an earlier pass can leave a half-built home here. Nothing in it is ever read, and the flat file it came from is still in place.
  await rm(stagingRoot, { recursive: true, force: true }).catch(() => {});
  const homes = new Set(entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name));
  const results: FlatPickleMigration[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith(".") || !entry.name.endsWith(".json")) continue;
    const name = entry.name.slice(0, -".json".length);
    if (homes.has(name) || options.liveChildSessionIds.has(name) || !isAddressable(name)) continue;
    const result = await migrateOne(sessionsDir, stagingRoot, name).catch((error: unknown): FlatPickleMigration => ({
      sessionId: name,
      outcome: "left-in-place",
      reason: "the move failed; the flat file is still in place and the next start tries again",
      errorCode: (error as NodeJS.ErrnoException).code,
    }));
    if (result === undefined) continue;
    results.push(result);
    (options.log ?? logMigration)(result);
  }
  await rm(stagingRoot, { recursive: true, force: true }).catch(() => {});
  return results;
}

/** The store addresses a session's home by its id, so only an id that survives its file-name sanitizing unchanged can have one. */
function isAddressable(name: string): boolean {
  return /^[a-zA-Z0-9._-]+$/.test(name) && name !== "." && name !== "..";
}

async function migrateOne(sessionsDir: string, stagingRoot: string, name: string): Promise<FlatPickleMigration | undefined> {
  const flatPath = join(sessionsDir, `${name}.json`);
  const bytes = await readFile(flatPath);
  if (!isPickleFile(bytes, name)) return undefined;
  const staged = join(stagingRoot, name);
  await mkdir(staged, { recursive: true });
  const file = await open(join(staged, `${name}.json`), "w");
  try {
    await file.writeFile(bytes);
    // Flushed before the rename: a home must never appear with an empty file after a power loss.
    await file.sync();
  } finally {
    await file.close();
  }
  await renameWithRetry(staged, join(sessionsDir, name));
  // The new entry is flushed before the flat file goes: a power loss must leave one of the two copies, never neither.
  await syncFolder(sessionsDir);
  await unlink(flatPath);
  return { sessionId: name, outcome: "moved", reason: "legacy flat Pickle moved into its child home" };
}

/** Flushes a folder's entries to disk. Best effort: a platform that cannot open a folder for flushing only loses the extra guarantee. */
async function syncFolder(folder: string): Promise<void> {
  const handle = await open(folder, "r").catch(() => undefined);
  if (!handle) return;
  try {
    await handle.sync();
  } catch {
    // Not every filesystem supports flushing a folder.
  } finally {
    await handle.close();
  }
}

function isPickleFile(bytes: Buffer, name: string): boolean {
  try {
    const parsed: unknown = JSON.parse(bytes.toString("utf8"));
    if (typeof parsed !== "object" || parsed === null) return false;
    const { id, logs } = parsed as { id?: unknown; logs?: unknown };
    if (id !== name || !Array.isArray(logs)) return false;
    return hasPickleSessionMarkerLog({ logs: logs.filter((line): line is string => typeof line === "string") });
  } catch {
    return false;
  }
}

function logMigration(result: FlatPickleMigration): void {
  logAgentd("flat pickle migrated", { sessionId: result.sessionId, outcome: result.outcome, reason: result.reason, errorCode: result.errorCode });
}
