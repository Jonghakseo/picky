import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { renameWithRetry } from "../../platform/atomic-file.js";
import { MemoryEntrySchema } from "../memory/schema.js";
import { DreamLastRunSchema, DreamProposalSchema, DreamRuleSchema, DreamUndoSchema } from "./schema.js";

const BACKUPS_KEPT = 10;

const QueuedSummarySchema = z.object({
  id: z.string().min(1), sessionTitle: z.string(), cwd: z.string().optional(), at: z.string(), summary: z.string(),
  kind: z.literal("archive").optional(), projectId: z.string().nullable().optional(), docRoot: z.string().optional(),
});

/** An archived Pickle seen since `archiveSourceSince`, keyed by session id. */
const ArchiveWatchSchema = z.object({
  /** The archive this entry is about; a new archive time (archived again) starts a new entry. */
  archivedAt: z.string(),
  /** Resolved when first seen, while a worktree folder still exists. `null`: user memories only. */
  projectId: z.string().nullable(),
  docRoot: z.string().optional(),
  /** This archive was looked at after its six hours, whether or not it made a summary. */
  done: z.boolean().default(false),
});

/** What survives a restart. `enabledPreference: null` means the user never chose, so the default applies. */
const PersistedStateSchema = z.object({
  version: z.literal(1),
  enabledPreference: z.boolean().nullable(),
  /** No longer used: cleanup is driven by compactions now. Kept so older state files still load. */
  reviewedThrough: z.string().nullable().optional(),
  /** Compactions found and not yet cleaned up after, newest last, at most `MAX_PENDING_COMPACTIONS`. */
  pendingCompactions: z.array(QueuedSummarySchema).default([]),
  /** Archived Pickles summarized and not yet cleaned up after, newest last, at most `MAX_PENDING_ARCHIVES`. */
  pendingArchives: z.array(QueuedSummarySchema).default([]),
  /** Only Pickles archived at or after this are read: when cleanup first ran with archives, or was last turned back on. */
  archiveSourceSince: z.string().nullable().default(null),
  archiveWatch: z.record(z.string(), ArchiveWatchSchema).default({}),
  /** Per session, the last Pi session entry already summarized, so archiving again adds only what came after. */
  archiveCursors: z.record(z.string(), z.string()).default({}),
  /** Compactions at or before this were already queued, so a scan only picks up new ones. Null before the first scan. */
  compactionCursor: z.string().nullable().default(null),
  /** Automatic runs that failed in a row; the wait grows with it, and automatic cleanup stops at the limit. */
  consecutiveFailures: z.number().int().nonnegative().default(0),
  lastRun: DreamLastRunSchema.nullable(),
  /** Stored without `stale`; it is computed against the memories when the state is sent. */
  proposal: DreamProposalSchema.nullable(),
  undo: DreamUndoSchema.nullable(),
  lastUndo: z.object({ at: z.string(), restored: z.number().int().nonnegative(), skipped: z.number().int().nonnegative() }).nullable(),
  /** The user's cleanup rules, oldest first. */
  rules: z.array(DreamRuleSchema).default([]),
});
export type PersistedDreamingState = z.infer<typeof PersistedStateSchema>;

export const DreamBackupSchema = z.object({
  id: z.string().min(1),
  createdAt: z.string(),
  source: z.enum(["auto", "review"]),
  changeCount: z.number().int().nonnegative(),
  /** Memories the batch replaced or deleted, as they were. */
  removed: z.array(MemoryEntrySchema),
  /** Memories the batch wrote. */
  added: z.array(MemoryEntrySchema),
  /** Every memory before the batch, for recovery by hand. Undo uses `removed` and `added`. */
  before: z.array(MemoryEntrySchema),
});
export type DreamBackup = z.infer<typeof DreamBackupSchema>;

export const EMPTY_DREAMING_STATE: PersistedDreamingState = {
  version: 1, enabledPreference: null, lastRun: null, proposal: null, undo: null, lastUndo: null,
  pendingCompactions: [], compactionCursor: null, consecutiveFailures: 0,
  pendingArchives: [], archiveSourceSince: null, archiveWatch: {}, archiveCursors: {}, rules: [],
};

export class MemoryDreamingStore {
  constructor(private readonly directory: string) {}

  private get statePath(): string { return path.join(this.directory, "state.json"); }
  private get backupsDir(): string { return path.join(this.directory, "backups"); }

  async load(): Promise<PersistedDreamingState> {
    try {
      return PersistedStateSchema.parse(JSON.parse(await readFile(this.statePath, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return structuredClone(EMPTY_DREAMING_STATE);
      // An unreadable state must not keep cleanup from running forever; keep the file for inspection.
      await renameWithRetry(this.statePath, `${this.statePath}.unreadable-${Date.now()}`).catch(() => {});
      return structuredClone(EMPTY_DREAMING_STATE);
    }
  }

  async save(state: PersistedDreamingState): Promise<void> {
    await writeAtomically(this.statePath, JSON.stringify(PersistedStateSchema.parse(state), null, 2));
  }

  async writeBackup(backup: DreamBackup): Promise<void> {
    await writeAtomically(path.join(this.backupsDir, `${backup.id}.json`), JSON.stringify(backup, null, 2));
    await this.pruneBackups();
  }

  async readBackup(id: string): Promise<DreamBackup | undefined> {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return undefined;
    try {
      return DreamBackupSchema.parse(JSON.parse(await readFile(path.join(this.backupsDir, `${id}.json`), "utf8")));
    } catch {
      return undefined;
    }
  }

  private async pruneBackups(): Promise<void> {
    const names = (await readdir(this.backupsDir).catch(() => [] as string[])).filter((name) => name.endsWith(".json")).sort();
    for (const name of names.slice(0, Math.max(0, names.length - BACKUPS_KEPT))) {
      await rm(path.join(this.backupsDir, name), { force: true });
    }
  }
}

async function writeAtomically(target: string, contents: string): Promise<void> {
  await mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, contents, "utf8");
  await renameWithRetry(temp, target);
}
