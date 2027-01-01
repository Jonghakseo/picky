import { randomUUID } from "node:crypto";
import type { Dirent } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { prefixedUserInputFromLogLine } from "./domain/log-prefixes.js";
import { hasQuiescentReleasedAsyncOwner, wasInterruptedMidTurn } from "./domain/session-supervisor-projection-policy.js";
import { isTerminalStatus } from "./domain/session-status.js";
import { buildToolResultPreview } from "./domain/tool-result-preview.js";
import { PickyAgentSessionSchema, PickyMainAgentStateSchema, type PickyAgentSession, type PickyMainAgentState, type PickyToolActivity } from "./protocol.js";
import { KeyedSerialQueue } from "./domain/keyed-serial-queue.js";
import { logAgentd } from "./local-log.js";

/** What `loadChildSession` found; see there. */
export type ChildSessionLoad =
  | { status: "loaded"; session: PickyAgentSession }
  | { status: "missing" }
  | { status: "unreadable" };

/** Filled by `loadOne` when a file exists but cannot be used. */
interface LoadOutcome { unreadable?: boolean }

/** A write the store refused because the session's write lease is lent to its child daemon. */
export class SessionLeaseLentError extends Error {
  readonly code = "session_lease_lent";
  constructor(sessionId: string) {
    super(`Session ${sessionId} is written by its child daemon right now; this daemon holds no write lease for it`);
  }
}

export const ORPHANED_CHILD_SESSION_RECOVERY_LOG = "orphaned child Pickle session recovered from scoped metadata";
export const ORPHANED_CHILD_SESSION_RECOVERY_SUMMARY = "Child Pickle daemon is not attached after Picky restart; send a follow-up or steer message to continue.";

/**
 * One session file exactly as it sits on disk, together with the path it was
 * read from. Metadata-only rewrites (an offline rename) persist back to that
 * same file, so a primary daemon can never leave a stale flat copy next to the
 * scoped child file that owns the session.
 */
export interface StoredSessionRecord {
  readonly session: PickyAgentSession;
  /** Minimally migrated raw JSON; unknown fields from newer clients survive a rewrite. */
  readonly raw: Record<string, unknown>;
  readonly path: string;
}

interface SessionStoreOptions {
  // When set, the store reads/writes session JSON under `sessions/<scopeSessionId>/` instead
  // of the shared `sessions/` directory. Phase 1 of the per-Pickle agentd plan uses this to
  // isolate each child daemon's metadata so concurrent processes do not race on writes in
  // the shared root. Primary daemons leave it unset: they write a session in place, which is the
  // scoped file when the session has one and the legacy flat file otherwise.
  scopeSessionId?: string;
}

/** What `consolidateFlatCopies` did for one session that had a flat copy next to a scoped home. */
export interface FlatCopyConsolidation {
  readonly sessionId: string;
  readonly outcome: "kept-scoped" | "promoted-flat" | "moved-flat-into-scoped" | "left-in-place" | "skipped-running";
  readonly reason: string;
  /** Where the flat copy was moved, when it was. */
  readonly backupPath?: string;
  /** The errno code of a failed step. Kept apart from `reason` so the log line stays free of paths and messages. */
  readonly errorCode?: string;
}

export interface FlatCopyConsolidationOptions {
  /**
   * Sessions whose child daemon is running; their files are not touched. The primary gets the Host's
   * list of live children (`PICKY_AGENTD_LIVE_CHILD_SESSION_IDS`) when the Host starts it: a primary that
   * restarts inside an app run finds children still alive, and a child owns its session's files.
   */
  readonly skipSessionIds?: ReadonlySet<string>;
  readonly now?: Date;
  /** One call per session. Defaults to one scalar-only line in the daemon log. */
  readonly log?: (result: FlatCopyConsolidation) => void;
}

/** Folder under the app support root (never inside `sessions/`) that receives retired flat copies. */
export const FLAT_COPY_BACKUP_PREFIX = "sessions-pre-2c-";

export class SessionStore {
  private readonly sessionsDir: string;
  private readonly pickyStatePath: string;
  private readonly scopeSessionId?: string;
  // Offline adoption does not transfer write ownership to the primary. Refuse later
  // full-cache saves rather than overwriting a child's file or forking a flat copy.
  private readonly adoptedScopedSessions = new Set<string>();
  /**
   * Sessions whose write lease the primary lent to a child daemon (docs/multi-platform-plan.md 6.5, step 2c-2b-2).
   * While a session is here every write the store would make for it is refused, so the primary cannot overwrite what
   * the child writes. The primary keeps the session in memory; only the writing stops.
   */
  private readonly lentSessions = new Set<string>();
  constructor(readonly appSupportDir: string, options: SessionStoreOptions = {}) {
    this.scopeSessionId = options.scopeSessionId;
    if (this.scopeSessionId !== undefined) {
      const sanitized = safeName(this.scopeSessionId);
      // safeName rewrites traversal characters to `_` but leaves dots intact, so `.` / `..`
      // would otherwise resolve to the appSupportRoot itself or its parent. Reject the
      // degenerate cases so the scoped subdir is always a real child of `sessions/`.
      if (!sanitized || sanitized === "." || sanitized === "..") {
        throw new Error(`Invalid scopeSessionId: ${JSON.stringify(this.scopeSessionId)}`);
      }
      this.sessionsDir = join(appSupportDir, "sessions", sanitized);
    } else {
      this.sessionsDir = join(appSupportDir, "sessions");
    }
    this.pickyStatePath = join(appSupportDir, "picky.json");
  }

  async save(session: PickyAgentSession): Promise<void> {
    await this.persistSessionValue(session.id, session);
  }

  private async persistSessionValue(sessionId: string, value: unknown): Promise<void> {
    if (this.scopeSessionId && sessionId !== this.scopeSessionId) {
      throw new Error(`SessionStore scoped to ${this.scopeSessionId} cannot save session ${sessionId}`);
    }
    this.assertNotLent(sessionId);
    if (this.adoptedScopedSessions.has(sessionId)) throw new Error(`Session ${sessionId} requires its owning child daemon for further writes`);
    await this.persistValueAtPath(await this.homePath(sessionId), value);
  }

  /** From now on every write for this session is refused (`SessionLeaseLentError`), until `takeBackSession`. */
  lendSession(sessionId: string): void {
    this.lentSessions.add(sessionId);
  }

  takeBackSession(sessionId: string): void {
    this.lentSessions.delete(sessionId);
  }

  isLent(sessionId: string): boolean {
    return this.lentSessions.has(sessionId);
  }

  /** Every session whose write lease is lent out right now, so a restarted Host can give back what no child holds. */
  lentSessionIds(): string[] {
    return [...this.lentSessions];
  }

  private assertNotLent(sessionId: string): void {
    if (this.lentSessions.has(sessionId)) throw new SessionLeaseLentError(sessionId);
  }

  /**
   * Makes the session's child home (`sessions/<id>/`) before the session has a file. A write the primary makes for the session
   * then goes in place, into the scoped file, so a session that no child ever ran is a child session from its first write on.
   * Only the primary makes one: a scoped store's home is its own and the child's first save creates it.
   */
  async createChildHome(sessionId: string): Promise<void> {
    if (this.scopeSessionId) throw new Error("A child daemon's store has its own home already");
    const safe = safeName(sessionId);
    if (!safe || safe === "." || safe === ".." || safe !== sessionId) throw new Error(`Invalid sessionId for a child home: ${JSON.stringify(sessionId)}`);
    await mkdir(join(this.sessionsDir, safe), { recursive: true });
  }

  /** True when `sessions/<id>/` exists: the session has a child home, so it is a child session. */
  async hasChildHome(sessionId: string): Promise<boolean> {
    const safe = safeName(sessionId);
    if (!safe || safe === "." || safe === ".." || safe !== sessionId) return false;
    return stat(join(this.sessionsDir, safe)).then((info) => info.isDirectory(), () => false);
  }

  /**
   * The session as its child home holds it, read the way startup reads it (`loadAll`): a session that was mid-run
   * comes back blocked with the orphan marker. Nothing is written except what `loadAll` writes for an unreadable file
   * (it is moved aside, never deleted). The answer tells "gone" from "unreadable", because only a session its child
   * deleted may have its folder cleaned up:
   * - `missing`: no file and no quarantined copy of one (the child deleted the session, or never stored one in the home it made).
   * - `unreadable`: the file failed to parse or validate (now quarantined next to its folder's other files), or only a
   *   quarantined copy is left, or the file names another session. Nothing of it may be deleted.
   */
  async loadChildSession(sessionId: string): Promise<ChildSessionLoad> {
    if (this.scopeSessionId || !(await this.hasChildHome(sessionId))) return { status: "missing" };
    const safe = safeName(sessionId);
    const filePath = join(this.sessionsDir, safe, `${safe}.json`);
    const gone = async (): Promise<ChildSessionLoad> => (await this.hasQuarantinedCopy(safe)) ? { status: "unreadable" } : { status: "missing" };
    if (!(await stat(filePath).then((info) => info.isFile(), () => false))) return gone();
    const outcome: LoadOutcome = {};
    const session = await this.loadNestedSession(safe, outcome);
    if (session) return { status: "loaded", session };
    return outcome.unreadable ? { status: "unreadable" } : gone();
  }

  /** `<id>.json.corrupt-<time>` in the session's folder: what `quarantineCorruptFile` leaves of an unreadable session file. */
  private async hasQuarantinedCopy(safe: string): Promise<boolean> {
    try {
      return (await readdir(join(this.sessionsDir, safe))).some((name) => name.startsWith(`${safe}.json.corrupt-`));
    } catch {
      return false;
    }
  }

  /**
   * One home per session. A scoped store always writes its own `sessions/<id>/<id>.json`. The primary
   * writes there too when that folder exists, so a Pickle that has a child home never grows a second,
   * flat copy next to it; a session without a scoped home keeps the flat file. This choice is also the
   * guard: the primary cannot reach `sessions/<id>.json` while `sessions/<id>/` exists.
   */
  private async homePath(sessionId: string): Promise<string> {
    const safe = safeName(sessionId);
    const flatPath = join(this.sessionsDir, `${safe}.json`);
    if (this.scopeSessionId || !safe || safe === "." || safe === "..") return flatPath;
    const scopedDirectory = join(this.sessionsDir, safe);
    return (await stat(scopedDirectory).then((info) => info.isDirectory(), () => false)) ? join(scopedDirectory, `${safe}.json`) : flatPath;
  }

  private async persistValueAtPath(targetPath: string, value: unknown): Promise<void> {
    await this.persistTextAtPath(targetPath, JSON.stringify(value, null, 2));
  }

  private async persistTextAtPath(targetPath: string, text: string): Promise<void> {
    const directory = dirname(targetPath);
    await mkdir(directory, { recursive: true });
    const tempPath = join(directory, `.${safeName(basename(targetPath))}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`);
    await writeFileAtomically(tempPath, targetPath, text);
  }

  async deleteSession(sessionId: string): Promise<void> {
    if (this.scopeSessionId && sessionId !== this.scopeSessionId) {
      throw new Error(`SessionStore scoped to ${this.scopeSessionId} cannot delete session ${sessionId}`);
    }
    const safe = safeName(sessionId);
    // Reject degenerate names. Empty / "." / ".." would resolve to the
    // sessions directory itself or its parent (appSupportDir), causing the
    // recursive rm to wipe unrelated Picky metadata. Mirrors the guard in
    // the SessionStore constructor for scopeSessionId.
    if (!safe || safe === "." || safe === "..") {
      throw new Error(`Invalid sessionId for deleteSession: ${JSON.stringify(sessionId)}`);
    }
    this.assertNotLent(sessionId);
    // The shared root, also for a scoped store: its own `sessionsDir` is the session's home, which has to go as well. A child that
    // left it would depend on the primary to remove it after the child's exit, which never happens when the Host stops first.
    const sessionsRoot = join(this.appSupportDir, "sessions");
    await rm(join(sessionsRoot, `${safe}.json`), { force: true });
    await rm(join(sessionsRoot, safe), { recursive: true, force: true });
    await this.removeFromBackups(safe);
    this.adoptedScopedSessions.delete(sessionId);
    this.lentSessions.delete(sessionId);
  }

  /**
   * A permanently deleted session must leave no copy behind, so the retired flat copies in
   * `backups/sessions-pre-2c-*` go with it (a name taken in a backup folder gets a suffix, which goes too).
   */
  private async removeFromBackups(safe: string): Promise<void> {
    for (const folder of await this.flatCopyBackupFolders()) {
      let names: string[];
      try {
        names = await readdir(folder);
      } catch {
        continue;
      }
      for (const name of names) {
        if (name === `${safe}.json` || name.startsWith(`${safe}.json.`)) await rm(join(folder, name), { force: true });
      }
    }
  }

  private async flatCopyBackupFolders(): Promise<string[]> {
    const root = join(this.appSupportDir, "backups");
    try {
      return (await readdir(root, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() && backupFolderDate(entry.name) !== undefined)
        .map((entry) => join(root, entry.name));
    } catch {
      return [];
    }
  }

  /**
   * Removes whole `sessions-pre-2c-<date>` backup folders older than `CORRUPT_COPY_RETENTION_DAYS` (counted from the
   * end of the date in the name). The backups exist only to undo a bad consolidation; after that window they are copies of
   * Pickles the user may have deleted since. Scoped (child) stores skip this.
   */
  async pruneFlatCopyBackups(now: number = Date.now()): Promise<string[]> {
    if (this.scopeSessionId) return [];
    const removed: string[] = [];
    for (const folder of await this.flatCopyBackupFolders()) {
      const date = backupFolderDate(basename(folder));
      // The folder holds copies made at any time of its UTC day, so the window counts from the day's end.
      if (date === undefined || now - (date + 24 * 60 * 60 * 1000) < CORRUPT_COPY_RETENTION_MS) continue;
      try {
        await rm(folder, { recursive: true, force: true });
        removed.push(folder);
      } catch (error) {
        console.warn(`Could not remove old session backup ${folder}: ${messageOf(error)}`);
      }
    }
    return removed;
  }

  async saveMainAgentState(state: PickyMainAgentState): Promise<void> {
    await mkdir(this.appSupportDir, { recursive: true });
    const tempPath = join(this.appSupportDir, `.picky.${process.pid}.${Date.now()}.${randomUUID()}.tmp`);
    await writeFileAtomically(tempPath, this.pickyStatePath, JSON.stringify(state, null, 2));
  }

  async loadMainAgentState(): Promise<PickyMainAgentState> {
    try {
      return PickyMainAgentStateSchema.parse(migrateLegacyMainAgentState(JSON.parse(await readFile(this.pickyStatePath, "utf8"))));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        console.warn(`Skipping unreadable Picky metadata ${this.pickyStatePath}: ${messageOf(error)}`);
        // The next save would overwrite this file with an empty state, so move the original aside first.
        await quarantineCorruptFile(this.pickyStatePath);
      }
      return { messages: [] };
    }
  }

  /** Fresh single-session lookup. Never migrates files or applies orphan recovery state. */
  async loadReadOnly(sessionId: string): Promise<PickyAgentSession | undefined> {
    return (await this.readStoredSession(sessionId))?.session;
  }

  /**
   * The stored record of any session, in either home, read-only. A scoped (child) store writes only its own session, but a
   * copy of another Pickle starts from that Pickle's record, so the read is not scoped; nothing is ever written through it.
   */
  async loadAnyReadOnly(sessionId: string): Promise<PickyAgentSession | undefined> {
    if (!this.scopeSessionId) return this.loadReadOnly(sessionId);
    return (await new SessionStore(this.appSupportDir).readStoredSession(sessionId))?.session;
  }

  /**
   * Every file this store may read or write for one session, most authoritative
   * first. Empty for a name that cannot address a session file at all.
   */
  private sessionFilePaths(sessionId: string): string[] {
    const safe = safeName(sessionId);
    if (!safe || safe === "." || safe === ".." || safe !== sessionId) return [];
    if (this.scopeSessionId) return sessionId === this.scopeSessionId ? [join(this.sessionsDir, `${safe}.json`)] : [];
    return [join(this.sessionsDir, safe, `${safe}.json`), join(this.sessionsDir, `${safe}.json`)];
  }

  /** `loadReadOnly` plus the originating file, for callers that must write back in place. */
  async readStoredSession(sessionId: string): Promise<StoredSessionRecord | undefined> {
    // Scoped child metadata is authoritative even when an older flat copy remains.
    for (const path of this.sessionFilePaths(sessionId)) {
      try {
        const stored = parseStoredSession(JSON.parse(await readFile(path, "utf8")));
        if (stored.session.id !== sessionId) return undefined;
        if (!stored.raw || typeof stored.raw !== "object" || Array.isArray(stored.raw)) return undefined;
        return { session: stored.session, raw: stored.raw as Record<string, unknown>, path };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") return undefined;
      }
    }
    return undefined;
  }

  /** A display-name edit never grants the primary ongoing write ownership. */
  protectAdoptedScopedSession(record: StoredSessionRecord): void {
    if (!this.scopeSessionId && record.path === join(this.sessionsDir, safeName(record.session.id), `${safeName(record.session.id)}.json`)) {
      this.adoptedScopedSessions.add(record.session.id);
    }
  }

  /**
   * Atomically rewrites the exact file a record came from, keeping every field
   * the reader did not touch. Used for metadata-only edits of a session this
   * process does not run; `save()` would relocate a scoped child session into
   * the primary's flat layout and silently fork its state.
   *
   * The record's path and identity are re-derived here rather than trusted: a
   * caller must not be able to aim a metadata patch at another file or rewrite
   * the session id stored inside it.
   */
  async writeStoredSession(record: StoredSessionRecord, patch: Record<string, unknown>): Promise<void> {
    const sessionId = record.session.id;
    this.assertNotLent(sessionId);
    if (!this.sessionFilePaths(sessionId).includes(record.path)) {
      throw new Error(`Refusing to write session ${sessionId} outside its session files: ${record.path}`);
    }
    if ("id" in patch && patch.id !== sessionId) throw new Error(`Refusing to change stored session id: ${sessionId}`);
    await this.persistValueAtPath(record.path, { ...record.raw, ...patch, id: sessionId });
  }

  /**
   * Deletes `.corrupt-<timestamp>` copies older than `CORRUPT_COPY_RETENTION_DAYS`. They exist only
   * so a bad file can be inspected or sent with feedback; after that window nobody reads them.
   * Scoped (child) stores skip this so only the primary daemon touches shared folders.
   */
  async pruneCorruptCopies(now: number = Date.now()): Promise<string[]> {
    if (this.scopeSessionId) return [];
    const directories = [this.appSupportDir, this.sessionsDir];
    try {
      for (const entry of await readdir(this.sessionsDir, { withFileTypes: true })) {
        if (entry.isDirectory()) directories.push(join(this.sessionsDir, entry.name));
      }
    } catch {
      // No sessions folder yet.
    }
    const removed: string[] = [];
    for (const directory of directories) {
      let names: string[];
      try {
        names = await readdir(directory);
      } catch {
        continue;
      }
      for (const name of names) {
        const quarantinedAt = corruptCopyTimestamp(name);
        if (quarantinedAt === undefined || now - quarantinedAt < CORRUPT_COPY_RETENTION_MS) continue;
        const path = join(directory, name);
        try {
          await rm(path, { force: true });
          removed.push(path);
        } catch (error) {
          console.warn(`Could not remove old corrupt copy ${path}: ${messageOf(error)}`);
        }
      }
    }
    return removed;
  }

  /**
   * One-time cleanup of sessions that have a flat copy next to a scoped home, the pairs older primaries
   * left behind. Run by the primary before `loadAll`; idempotent, and safe to interrupt: the winner is
   * written to the scoped path first (atomically) and only then is the flat copy moved out, so a crash
   * in between leaves two identical copies that the next run finishes without losing either.
   *
   * The copy to keep is the one whose release evidence is intact (`hasQuiescentReleasedAsyncOwner`),
   * otherwise the newer `updatedAt`, and on a tie the scoped file. The flat copy goes to
   * `<appSupport>/backups/sessions-pre-2c-<UTC date>/`, outside `sessions/`, so neither this nor an
   * older Picky reads it as a session. A file that cannot be read leaves both copies where they are.
   * It first prunes the backup folders past their retention (`pruneFlatCopyBackups`), so one startup call covers both.
   */
  async consolidateFlatCopies(options: FlatCopyConsolidationOptions = {}): Promise<FlatCopyConsolidation[]> {
    if (this.scopeSessionId) return [];
    await this.pruneFlatCopyBackups((options.now ?? new Date()).getTime()).catch(() => []);
    let entries: Dirent[];
    try {
      entries = await readdir(this.sessionsDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const directories = new Set(entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name));
    const backupDirectory = join(this.appSupportDir, "backups", `${FLAT_COPY_BACKUP_PREFIX}${(options.now ?? new Date()).toISOString().slice(0, 10)}`);
    const skipped = skippedNames(options.skipSessionIds);
    const results: FlatCopyConsolidation[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.startsWith(".") || !entry.name.endsWith(".json")) continue;
      const name = entry.name.slice(0, -".json".length);
      if (!directories.has(name)) continue;
      const result = await this.consolidateOne(name, backupDirectory, skipped.has(name)).catch((error: unknown): FlatCopyConsolidation => ({
        sessionId: name,
        outcome: "left-in-place",
        reason: "cleanup failed unexpectedly; nothing is known to have moved",
        errorCode: errorCodeOf(error),
      }));
      results.push(result);
      (options.log ?? logConsolidation)(result);
    }
    return results;
  }

  private async consolidateOne(name: string, backupDirectory: string, skip: boolean): Promise<FlatCopyConsolidation> {
    if (skip) return { sessionId: name, outcome: "skipped-running", reason: "its child daemon is running" };
    const flatPath = join(this.sessionsDir, `${name}.json`);
    const scopedPath = join(this.sessionsDir, name, `${name}.json`);
    const flat = await readSessionCopy(flatPath, name);
    const scoped = await readSessionCopy(scopedPath, name);
    if (flat === "missing") return { sessionId: name, outcome: "left-in-place", reason: "flat copy disappeared while reading, nothing to do" };
    if (flat === "unreadable" || scoped === "unreadable") {
      return { sessionId: name, outcome: "left-in-place", reason: `${flat === "unreadable" ? "flat" : "scoped"} copy is unreadable, both copies left in place` };
    }
    if (scoped === "missing") {
      try {
        await rename(flatPath, scopedPath);
      } catch (error) {
        return { sessionId: name, outcome: "left-in-place", reason: "could not move the flat copy into the scoped folder, it stays where it was", errorCode: errorCodeOf(error) };
      }
      return { sessionId: name, outcome: "moved-flat-into-scoped", reason: "scoped folder had no session file" };
    }
    const flatIntact = hasQuiescentReleasedAsyncOwner(flat.session);
    const scopedIntact = hasQuiescentReleasedAsyncOwner(scoped.session);
    const order = flat.session.updatedAt.localeCompare(scoped.session.updatedAt);
    const flatWins = flatIntact !== scopedIntact ? flatIntact : order > 0;
    const reason = flatIntact !== scopedIntact
      ? `${flatWins ? "flat" : "scoped"} copy has intact release evidence`
      : order === 0 ? "same updatedAt, scoped copy kept" : `${flatWins ? "flat" : "scoped"} copy is newer`;
    if (flatWins) {
      try {
        await this.persistTextAtPath(scopedPath, flat.text);
      } catch (error) {
        return { sessionId: name, outcome: "left-in-place", reason: `${reason}, but writing it to the scoped file failed; both copies are unchanged`, errorCode: errorCodeOf(error) };
      }
    }
    let backupPath: string;
    try {
      backupPath = await moveAside(flatPath, backupDirectory);
    } catch (error) {
      // The winner is in place; only the flat copy could not be moved out, and the next start retries (same updatedAt, scoped kept).
      return {
        sessionId: name,
        outcome: "left-in-place",
        reason: `${reason}${flatWins ? ", written to the scoped file" : ""}, but moving the flat copy to backups failed; the flat copy is still in sessions/ and the next start retries`,
        errorCode: errorCodeOf(error),
      };
    }
    return { sessionId: name, outcome: flatWins ? "promoted-flat" : "kept-scoped", reason, backupPath };
  }

  /** `skipSessionIds`: sessions a running child owns; neither their flat file nor their folder is read, migrated, or quarantined. */
  async loadAll(options: { skipSessionIds?: ReadonlySet<string> } = {}): Promise<PickyAgentSession[]> {
    const skipped = skippedNames(options.skipSessionIds);
    let entries: Dirent[];
    try {
      entries = await readdir(this.sessionsDir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }

    const flatSessions = await Promise.all(
      entries
        .filter((entry) => entry.isFile() && entry.name.endsWith(".json") && !skipped.has(entry.name.slice(0, -".json".length)))
        .map(async (entry) => this.loadOne(join(this.sessionsDir, entry.name))),
    );
    const nestedSessions = this.scopeSessionId
      ? []
      : await Promise.all(
          entries
            .filter((entry) => entry.isDirectory() && !skipped.has(entry.name))
            .map(async (entry) => this.loadNestedSession(entry.name)),
        );
    return dedupeLatestSessions([...flatSessions, ...nestedSessions])
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  private async loadOne(filePath: string, options: { persistMigration?: boolean; outcome?: LoadOutcome } = {}): Promise<PickyAgentSession | undefined> {
    const persistMigration = options.persistMigration ?? true;
    let migrated: { value: unknown; changed: boolean };
    let session: PickyAgentSession;
    try {
      const stored = parseStoredSession(JSON.parse(await readFile(filePath, "utf8")));
      migrated = { value: stored.raw, changed: stored.changed };
      session = stored.session;
    } catch (error) {
      console.warn(`Skipping unreadable Picky session metadata ${filePath}: ${messageOf(error)}`);
      // Keep the bytes so a bad file does not just vanish from the dock. ENOENT means it was
      // removed between readdir and read, so there is nothing to keep.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        if (options.outcome) options.outcome.unreadable = true;
        await quarantineCorruptFile(filePath);
      }
      return undefined;
    }
    // Validate known fields, but write the minimally migrated raw value:
    // Zod strips unknown fields, including nested metadata from newer clients.
    // Migrate the file that was read, never the session's authoritative path: an old flat
    // copy must not be promoted over the scoped file a child daemon owns.
    if (migrated.changed && persistMigration) {
      try {
        await this.persistValueAtPath(filePath, migrated.value);
      } catch (error) {
        // The in-memory session is valid; a failed rewrite only means we migrate again next start.
        console.warn(`Could not persist migrated Picky session metadata ${filePath}: ${messageOf(error)}`);
      }
    }
    return projectLegacyToolResultJSONPreviews(session);
  }

  private async loadNestedSession(directoryName: string, outcome?: LoadOutcome): Promise<PickyAgentSession | undefined> {
    const filePath = join(this.sessionsDir, directoryName, `${directoryName}.json`);
    const session = await this.loadOne(filePath, { persistMigration: false, ...(outcome ? { outcome } : {}) });
    if (!session) return undefined;
    if (safeName(session.id) !== directoryName) {
      if (outcome) outcome.unreadable = true;
      return undefined;
    }
    // Only a turn the last child left in flight shows the guidance. A child Pickle waiting for input is idle: no child runs
    // it until the next follow-up, which starts one.
    if (isTerminalStatus(session.status) || session.archived === true || !wasInterruptedMidTurn(session)) return session;
    return {
      ...session,
      status: "blocked",
      lastSummary: ORPHANED_CHILD_SESSION_RECOVERY_SUMMARY,
      logs: appendUniqueLog(session.logs, ORPHANED_CHILD_SESSION_RECOVERY_LOG),
    };
  }
}

/**
 * Writes `data` to `tempPath`, then renames over `targetPath`. A failed attempt removes its temp
 * file so repeated failures do not litter the directory. No fsync yet: it slowed every save enough
 * to destabilize async-task timing under load, so durability against power loss is a follow-up.
 */
async function writeFileAtomically(tempPath: string, targetPath: string, data: string): Promise<void> {
  // Serialize per target so renames land in call order; otherwise an earlier, slower write could
  // finish last and replace a newer state on disk.
  await atomicWrites.run(targetPath, () => writeAndRename(tempPath, targetPath, data));
}

/** Process-wide so separate SessionStore instances over the same directory also stay ordered. */
const atomicWrites = new KeyedSerialQueue();

/** The tails of the per-target write chains in flight in this process (session files and `picky.json`). */
export function pendingFileWrites(): Promise<void>[] {
  return atomicWrites.pending();
}

let finishedWrites = 0;

/** How many of those writes have reached the disk so far. A shutdown tells a slow disk from a stuck write by it. */
export function finishedFileWrites(): number {
  return finishedWrites;
}

async function writeAndRename(tempPath: string, targetPath: string, data: string): Promise<void> {
  try {
    await writeFile(tempPath, data);
    await rename(tempPath, targetPath);
    finishedWrites += 1;
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export const CORRUPT_COPY_RETENTION_DAYS = 30;
const CORRUPT_COPY_RETENTION_MS = CORRUPT_COPY_RETENTION_DAYS * 24 * 60 * 60 * 1000;

/** The quarantine time encoded by `quarantineCorruptFile`, or undefined for any other file. */
function corruptCopyTimestamp(name: string): number | undefined {
  const match = /\.corrupt-(\d{10,})$/.exec(name);
  if (!match) return undefined;
  const value = Number(match[1]);
  return Number.isSafeInteger(value) ? value : undefined;
}

/** Moves an unreadable file to `<name>.corrupt-<timestamp>` (never matches `*.json`). Best effort. */
async function quarantineCorruptFile(filePath: string): Promise<void> {
  const quarantinePath = `${filePath}.corrupt-${Date.now()}`;
  try {
    await rename(filePath, quarantinePath);
    console.warn(`Preserved unreadable Picky file as ${quarantinePath}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    console.warn(`Could not preserve unreadable Picky file ${filePath}: ${messageOf(error)}`);
  }
}

/** The on-disk names (`safeName`) of the sessions to leave alone. */
function skippedNames(ids: ReadonlySet<string> | undefined): ReadonlySet<string> {
  return new Set([...(ids ?? [])].map(safeName));
}

function errorCodeOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

/** The UTC date (ms) in a `sessions-pre-2c-<yyyy-mm-dd>` folder name, or undefined for any other name. */
function backupFolderDate(name: string): number | undefined {
  const match = new RegExp(`^${FLAT_COPY_BACKUP_PREFIX}(\\d{4}-\\d{2}-\\d{2})$`).exec(name);
  const time = match ? Date.parse(`${match[1]}T00:00:00.000Z`) : Number.NaN;
  return Number.isNaN(time) ? undefined : time;
}

function logConsolidation(result: FlatCopyConsolidation): void {
  logAgentd("session copy consolidated", { sessionId: result.sessionId, outcome: result.outcome, reason: result.reason, errorCode: result.errorCode });
}

/** One readable session file: its parsed session and the exact text, which is what gets copied. */
async function readSessionCopy(path: string, name: string): Promise<{ session: PickyAgentSession; text: string } | "missing" | "unreadable"> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unreadable";
  }
  try {
    const { session } = parseStoredSession(JSON.parse(text));
    return safeName(session.id) === name ? { session, text } : "unreadable";
  } catch {
    return "unreadable";
  }
}

/** Moves a file into `directory` under its own name, or a unique one when that name is taken. */
async function moveAside(path: string, directory: string): Promise<string> {
  await mkdir(directory, { recursive: true });
  let target = join(directory, basename(path));
  if (await stat(target).then(() => true, () => false)) target = `${target}.${Date.now()}-${randomUUID().slice(0, 8)}`;
  await rename(path, target);
  return target;
}

function dedupeLatestSessions(sessions: Array<PickyAgentSession | undefined>): PickyAgentSession[] {
  const byId = new Map<string, PickyAgentSession>();
  for (const session of sessions) {
    if (!session) continue;
    const previous = byId.get(session.id);
    if (!previous || session.updatedAt.localeCompare(previous.updatedAt) > 0) byId.set(session.id, session);
  }
  return [...byId.values()];
}

function appendUniqueLog(logs: string[], line: string): string[] {
  return logs.includes(line) ? logs : [...logs, line];
}

/**
 * The one way to read a session from stored JSON: migrate older shapes, then validate. Throws when the value is not a
 * session. `raw` is the migrated JSON, which a write back should keep (Zod strips fields a newer client wrote), and
 * `changed` says the migration altered the file's content.
 */
export function parseStoredSession(value: unknown): { session: PickyAgentSession; raw: unknown; changed: boolean } {
  const migrated = migrateLegacySession(value);
  return { session: PickyAgentSessionSchema.parse(migrated.value), raw: migrated.value, changed: migrated.changed };
}

function migrateLegacySession(value: unknown): { value: unknown; changed: boolean } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { value, changed: false };

  const session = value as { revision?: unknown; messages?: unknown; logs?: unknown; lastRequest?: unknown; asyncControl?: unknown; asyncControlJournal?: unknown };
  let changed = false;
  const migrated: Record<string, unknown> = { ...session };
  if (!("revision" in session)) {
    migrated.revision = 0;
    changed = true;
  }

  if (Array.isArray(session.messages)) {
    const messages = session.messages.map((message: unknown) => {
      if (!isRecord(message)) return message;
      let next = withInboxItemReference(message);
      if (next.kind === "agent_report") next = { ...next, kind: "agent_text" };
      if (next !== message) changed = true;
      return next;
    });
    migrated.messages = messages;
  }

  if (!("lastRequest" in session)) {
    const lastRequest = lastRequestFromLegacyLogs(session.logs);
    if (lastRequest) {
      migrated.lastRequest = lastRequest;
      changed = true;
    }
  }

  const releaseApprovals = withoutReleaseChildGeneration(session);
  if (releaseApprovals) {
    Object.assign(migrated, releaseApprovals);
    changed = true;
  }

  return changed ? { value: migrated, changed: true } : { value, changed: false };
}

/**
 * A runtime release approval carried a `childGeneration` that nothing read once the app stopped counting child
 * generations. The approval schema is strict, so a file that still has the key would fail to load and be
 * quarantined. The key lives in two places: the prepared release that stays after the release commits (it is the
 * evidence a restore needs) and the release approval of every journaled command result. Returns the replacement
 * fields, or undefined when the session has none to strip.
 */
function withoutReleaseChildGeneration(session: { asyncControl?: unknown; asyncControlJournal?: unknown }): Record<string, unknown> | undefined {
  const patch: Record<string, unknown> = {};
  const control = session.asyncControl;
  if (isRecord(control) && isRecord(control.releasePrepared) && "childGeneration" in control.releasePrepared) {
    patch.asyncControl = { ...control, releasePrepared: withoutKey(control.releasePrepared, "childGeneration") };
  }
  if (Array.isArray(session.asyncControlJournal)) {
    let stripped = false;
    const journal = session.asyncControlJournal.map((entry: unknown) => {
      if (!isRecord(entry) || !isRecord(entry.result) || !isRecord(entry.result.releaseApproval) || !("childGeneration" in entry.result.releaseApproval)) return entry;
      stripped = true;
      return { ...entry, result: { ...entry.result, releaseApproval: withoutKey(entry.result.releaseApproval, "childGeneration") } };
    });
    if (stripped) patch.asyncControlJournal = journal;
  }
  return Object.keys(patch).length > 0 ? patch : undefined;
}

/**
 * The main agent's stored conversation (`picky.json`), with the inbox item a user message was about under its current name. The file
 * is written back in the current shape on the next save.
 */
function migrateLegacyMainAgentState(value: unknown): unknown {
  if (!isRecord(value) || !Array.isArray(value.messages)) return value;
  return { ...value, messages: value.messages.map((message: unknown) => (isRecord(message) ? withInboxItemReference(message) : message)) };
}

/**
 * The inbox was called reminders in 0.20.7 and 0.20.8-beta.1, and a user message saved then kept the item it was about as `reminder`.
 * Such a message loads with that reference as `inboxItem`; a message that has both keeps `inboxItem`. Returns the same object when
 * there is nothing to move.
 */
function withInboxItemReference(message: Record<string, unknown>): Record<string, unknown> {
  if (!("reminder" in message)) return message;
  const { reminder, ...rest } = message;
  return "inboxItem" in rest || reminder === undefined ? rest : { ...rest, inboxItem: reminder };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function withoutKey(value: Record<string, unknown>, key: string): Record<string, unknown> {
  const { [key]: _removed, ...rest } = value;
  return rest;
}

function lastRequestFromLegacyLogs(logs: unknown): PickyAgentSession["lastRequest"] | undefined {
  if (!Array.isArray(logs)) return undefined;
  for (let index = logs.length - 1; index >= 0; index -= 1) {
    const line = logs[index];
    if (typeof line !== "string") continue;
    // Match the retired Swift log reader only during legacy migration. Live
    // journal parsing remains strict, and transcript lines keep their raw prefix.
    const transcriptPrefix = "source transcript:";
    const input = prefixedUserInputFromLogLine(line.trim())
      ?? (line.startsWith(transcriptPrefix) ? { source: "transcript" as const, text: line.slice(transcriptPrefix.length) } : undefined);
    const text = input?.text.trim();
    if (input && text) return { source: input.source, text };
  }
  return undefined;
}

function projectLegacyToolResultJSONPreviews(session: PickyAgentSession): PickyAgentSession {
  let changed = false;
  const tools = session.tools.map((tool) => {
    const projected = projectLegacyToolResultJSONPreview(tool);
    if (projected !== tool) changed = true;
    return projected;
  });
  return changed ? { ...session, tools } : session;
}

function projectLegacyToolResultJSONPreview(tool: PickyToolActivity): PickyToolActivity {
  const original = tool.resultPreview;
  if (!original || tool.resultJSONPreview) return tool;

  const result = buildToolResultPreview(original);
  if (!result.jsonText || !result.repaired) return tool;

  return {
    ...tool,
    resultJSONPreview: result.jsonText,
    ...(result.truncated || tool.resultPreviewTruncated ? { resultPreviewTruncated: true } : {}),
    resultPreviewRepaired: true,
  };
}

function safeName(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, "_");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
