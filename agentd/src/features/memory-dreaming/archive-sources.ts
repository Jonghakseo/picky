import { piSessionFilePathForSession } from "../../domain/pi-session-files.js";
import type { PickyAgentSession } from "../../protocol.js";
import { enqueueArchives } from "./cleanup-plan.js";
import { clipSummary, type CompactionRecord } from "./compaction-sources.js";
import type { PersistedDreamingState } from "./dreaming-store.js";

/** An archived Pickle becomes a cleanup candidate this long after it was archived, if it stays archived. */
export const ARCHIVE_SETTLE_MS = 6 * 60 * 60_000;

export interface ArchivedPickle {
  id: string;
  title: string;
  cwd?: string;
  /** Present only while the Pickle is archived. */
  archivedAt?: string;
  sessionFile?: string;
}

/** `summarizeArchivedSession` in runtime/vcc/archive-summary.ts, declared here so cleanup does not import the SDK side. */
export type ArchiveSummary =
  | { kind: "summary"; summary: string; lastEntryId: string; lastAt: string }
  | { kind: "tooShort"; lastEntryId?: string }
  | { kind: "unreadable"; reason: string };

export interface ArchiveSources {
  /** Every Pickle on disk, read on every check. Rejects when they cannot be read: an empty list would forget every cursor. */
  pickles(): Promise<ArchivedPickle[]>;
  /** The vcc-ko summary of the session after `afterEntryId`, without compacting it. */
  summarize(sessionFile: string, afterEntryId: string | undefined): Promise<ArchiveSummary>;
}

export function fileArchiveSources(
  loadSessions: () => Promise<PickyAgentSession[]>,
  summarize: ArchiveSources["summarize"],
): ArchiveSources {
  return {
    pickles: async () => (await loadSessions()).map((session) => ({
      id: session.id,
      title: session.title,
      ...(session.cwd ? { cwd: session.cwd } : {}),
      ...(session.archived === true && session.archivedAt ? { archivedAt: session.archivedAt } : {}),
      ...(piSessionFilePathForSession(session) ? { sessionFile: piSessionFilePathForSession(session) } : {}),
    })),
    summarize,
  };
}

type ArchiveState = Pick<PersistedDreamingState, "archiveSourceSince" | "archiveWatch" | "archiveCursors" | "pendingArchives">;

export interface ArchiveScan {
  sources: ArchiveSources;
  /** The Memory Layer project and checkout root of a working folder, or `null` when the folder is gone. */
  locate: (cwd: string | undefined) => Promise<{ projectId: string | null; docRoot?: string }>;
  now: Date;
  logger: (message: string, fields?: Record<string, string | number | undefined>) => void;
}

/**
 * One pass over the archived Pickles; changes `state` in place and says whether it changed and what the full queue dropped.
 *
 * - Only archives at or after `archiveSourceSince` count. The first pass sets it, so archives from before the feature
 *   existed are never read.
 * - A newly seen archive gets its project resolved right away, because a worktree may be deleted within six hours.
 * - Six hours after archiving, the session is summarized once. A range vcc would refuse to compact leaves the cursor
 *   where it was, so a reopened conversation later brings it along.
 */
export async function scanArchives(state: ArchiveState, scan: ArchiveScan): Promise<{ changed: boolean; dropped: CompactionRecord[] }> {
  const nowMs = scan.now.getTime();
  let changed = false;
  if (state.archiveSourceSince === null) {
    state.archiveSourceSince = scan.now.toISOString();
    changed = true;
  }
  const since = Date.parse(state.archiveSourceSince);
  const pickles = await scan.sources.pickles();
  changed = forgetGone(state, pickles, since) || changed;

  const fresh: CompactionRecord[] = [];
  for (const pickle of pickles) {
    const archivedAtMs = pickle.archivedAt ? Date.parse(pickle.archivedAt) : Number.NaN;
    if (!pickle.archivedAt || !Number.isFinite(archivedAtMs) || archivedAtMs < since) continue;
    let watch = state.archiveWatch[pickle.id];
    if (!watch || watch.archivedAt !== pickle.archivedAt) {
      watch = { archivedAt: pickle.archivedAt, ...(await scan.locate(pickle.cwd)), done: false };
      state.archiveWatch[pickle.id] = watch;
      changed = true;
    }
    if (watch.done || nowMs - archivedAtMs < ARCHIVE_SETTLE_MS) continue;
    watch.done = true;
    changed = true;
    const record = await summarizeOnce(state, pickle, watch, scan);
    if (record) fresh.push(record);
  }
  let dropped: CompactionRecord[] = [];
  if (fresh.length > 0) {
    const next = enqueueArchives(state.pendingArchives, fresh);
    state.pendingArchives = next.pending;
    dropped = next.dropped;
    if (dropped.length > 0) scan.logger("memory dreaming archives dropped", { dropped: dropped.length });
  }
  return { changed, dropped };
}

/** The candidate for one settled archive, moving that session's cursor; nothing when the range is too short or unreadable. */
async function summarizeOnce(
  state: ArchiveState,
  pickle: ArchivedPickle,
  watch: ArchiveState["archiveWatch"][string],
  scan: ArchiveScan,
): Promise<CompactionRecord | undefined> {
  if (!pickle.sessionFile) return undefined;
  const result = await scan.sources.summarize(pickle.sessionFile, state.archiveCursors[pickle.id])
    .catch((error: unknown): ArchiveSummary => ({ kind: "unreadable", reason: error instanceof Error ? error.message : String(error) }));
  if (result.kind !== "summary") {
    scan.logger("memory dreaming archive skipped", { sessionId: pickle.id, reason: result.kind === "unreadable" ? result.reason : "too short" });
    return undefined;
  }
  state.archiveCursors[pickle.id] = result.lastEntryId;
  return {
    id: `${pickle.id}:archive:${result.lastEntryId}`,
    kind: "archive",
    sessionTitle: pickle.title,
    ...(pickle.cwd ? { cwd: pickle.cwd } : {}),
    at: result.lastAt,
    summary: clipSummary(result.summary),
    projectId: watch.projectId,
    ...(watch.docRoot ? { docRoot: watch.docRoot } : {}),
  };
}

/** Drops what no longer applies: watches of Pickles reopened, deleted, or archived before `since`, and cursors of deleted Pickles. */
function forgetGone(state: ArchiveState, pickles: readonly ArchivedPickle[], since: number): boolean {
  const byId = new Map(pickles.map((pickle) => [pickle.id, pickle]));
  let changed = false;
  for (const [id, watch] of Object.entries(state.archiveWatch)) {
    if (byId.get(id)?.archivedAt === watch.archivedAt && Date.parse(watch.archivedAt) >= since) continue;
    delete state.archiveWatch[id];
    changed = true;
  }
  for (const id of Object.keys(state.archiveCursors)) {
    if (byId.has(id)) continue;
    delete state.archiveCursors[id];
    changed = true;
  }
  return changed;
}
