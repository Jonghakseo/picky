import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { logAgentd } from "../../local-log.js";
import { MemoryStoreError, type MemoryDraft, type MemoryEntry, type MemorySnapshot } from "../memory/memory-store.js";
import { enqueueCompactions, everyScope, groupSnapshot, laterWins, mergeWaiting, planGroups, type CleanupGroup } from "./cleanup-plan.js";
import { scanArchives, type ArchiveSources } from "./archive-sources.js";
import type { CompactionRecord, CompactionSources } from "./compaction-sources.js";
import { docFoldersFor } from "./doc-folders.js";
import { docsTools, type DocsTool } from "./docs-tools.js";
import { repositoryRootOf } from "./project-of-cwd.js";
import { EMPTY_DREAMING_STATE, MAX_PROPOSAL_VERSIONS, MAX_RUN_RECORDS, type MemoryDreamingStore, type PersistedDreamingState } from "./dreaming-store.js";
import {
  AUTO_APPLY_MAX_REMOVED_FRACTION,
  DREAM_SYSTEM_PROMPT,
  MAX_CLEANUP_RULES,
  MAX_CLEANUP_RULE_CHARS,
  MEMORY_CLEANUP_TOOL,
  type MemoryCleanupTool,
  draftOf,
  isVerifiedDuplicateMerge,
  lockAgainst,
  redactSecrets,
  secretRedactions,
  unusedContext,
  type LocalChange,
} from "./principles.js";
import { parseProposedChanges, type CandidateChange } from "./proposal.js";
import { MEMORY_LOCK_KINDS } from "../memory/types.js";
import { IDLE_MS, TICK_MS, isPaused, isQueueFull, runTimes, scheduleOf } from "./run-schedule.js";
import type { DreamChange, DreamDropped, DreamProposal, DreamRule, DreamRunRecord, DreamRunTrigger, MemoryDreamingState } from "./schema.js";

export { IDLE_MS, MAX_CONSECUTIVE_FAILURES, RUN_DEADLINE_MS, RUN_INTERVAL_MS } from "./run-schedule.js";

const FIRST_TICK_MS = 2 * 60_000;
const MEMORY_PROMPT_CONTENT_CHARS = 1_500;
/** Model turns one pass may spend reading documents before it must submit. */
export const MAX_DOC_TURNS = 8;

export interface MemoryDreamingMemory {
  list(): Promise<MemorySnapshot>;
  save(draft: MemoryDraft, replacingMemoryId?: string): Promise<MemoryEntry>;
  delete(memoryId: string): Promise<void>;
  /** The user declined to delete these unused memories: their idle time starts over. */
  keep(memoryIds: readonly string[]): Promise<number>;
}

export interface MemoryDreamingCompleter {
  /** With `tool`, resolves to that tool call's arguments as JSON text. */
  complete(input: {
    system: string; prompt: string; maxTokens?: number; signal?: AbortSignal; tool?: MemoryCleanupTool;
    /** Read-only document tools the model may call before `tool`, for at most `maxTurns` turns. */
    helpers?: readonly DocsTool[]; maxTurns?: number;
  }): Promise<string>;
}


export interface MemoryDreamingServiceOptions {
  memory: MemoryDreamingMemory;
  store: MemoryDreamingStore;
  completer: MemoryDreamingCompleter;
  /** Compactions and conversation activity, read from files every check. */
  compactions: CompactionSources;
  /** Archived Pickles, summarized six hours after archiving. Without it only compactions are read. */
  archives?: ArchiveSources;
  /** The Memory Layer project id of a working folder. */
  projectIdOf: (cwd: string) => Promise<string>;
  /** Folders whose documents every pass may read (the user's Pi folder). A project pass adds the project's checkout. */
  globalDocFolders?: readonly string[];
  /** The checkout root of a working folder. Defaults to `git rev-parse --show-toplevel`. */
  repositoryRootOf?: (cwd: string) => Promise<string>;
  now?: () => Date;
  logger?: (message: string, fields?: Record<string, string | number | undefined>) => void;
}

/** Error shown to the user as is. */
export class MemoryDreamingError extends Error {}

interface ApplyResult {
  applied: number;
  skipped: number;
  failed: number;
  /** The changes that were applied. */
  changes: DreamChange[];
}

const NOTHING_APPLIED: ApplyResult = { applied: 0, skipped: 0, failed: 0, changes: [] };

/**
 * Memory cleanup on the primary daemon. One instance owns the state file;
 * every change to it goes through `serial`, and a run holds `running` until it
 * settles. The model only proposes; see principles.ts for what is applied without review.
 */
export class MemoryDreamingService {
  private state: PersistedDreamingState = structuredClone(EMPTY_DREAMING_STATE);
  private loaded?: Promise<void>;
  private running?: { startedAt: string; sessionCount: number; abort: AbortController; reading: Set<string>; displaced: CompactionRecord[] };
  private queue: Promise<unknown> = Promise.resolve();
  private firstTimer?: NodeJS.Timeout;
  private tickTimer?: NodeJS.Timeout;
  /** The schedule and queue counts as last broadcast, so a check announces them only when they changed. */
  private announced = "";
  private readonly listeners = new Set<(state: MemoryDreamingState) => void>();
  private readonly now: () => Date;
  private readonly logger: (message: string, fields?: Record<string, string | number | undefined>) => void;

  constructor(private readonly options: MemoryDreamingServiceOptions) {
    this.now = options.now ?? (() => new Date());
    this.logger = options.logger ?? logAgentd;
  }

  start(): void {
    if (this.firstTimer || this.tickTimer) return;
    this.firstTimer = setTimeout(() => {
      this.firstTimer = undefined;
      void this.tick();
      this.tickTimer = setInterval(() => { void this.tick(); }, TICK_MS);
      this.tickTimer.unref();
    }, FIRST_TICK_MS);
    this.firstTimer.unref();
  }

  stop(): void {
    if (this.firstTimer) clearTimeout(this.firstTimer);
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.firstTimer = undefined;
    this.tickTimer = undefined;
    this.running?.abort.abort();
  }

  onChange(listener: (state: MemoryDreamingState) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  async snapshot(): Promise<MemoryDreamingState> {
    await this.ensureLoaded();
    let proposal: DreamProposal | null = null;
    if (this.state.proposal) {
      const current = new Map((await this.options.memory.list().catch(() => undefined))?.entries.map((entry) => [entry.memoryId, entry]) ?? []);
      proposal = {
        ...this.state.proposal,
        changes: this.state.proposal.changes.map((change) => {
          const stale = change.removes.some((entry) => !current.has(entry.memoryId));
          const locked = stale ? undefined : lockedNow(change, current);
          return { ...change, stale, ...(locked ? { locked } : {}) };
        }),
      };
    }
    return {
      // Memory is built into Picky, so cleanup is always available. The field stays for apps that read it.
      available: true,
      enabled: this.enabled,
      running: this.running ? { startedAt: this.running.startedAt, sessionCount: this.running.sessionCount } : null,
      lastRun: this.state.lastRun,
      proposal,
      undo: this.state.undo,
      lastUndo: this.state.lastUndo,
      pendingCompactions: this.state.pendingCompactions.length + this.state.pendingArchives.length,
      paused: isPaused(this.state),
      rules: this.state.rules,
      runs: this.state.runs,
      droppedSinceLastRun: this.state.droppedSinceLastRun,
      schedule: this.enabled && !this.running ? scheduleOf(this.state, this.now().getTime()) : null,
    };
  }

  // MARK: Rules

  async addRule(text: string, origin?: string): Promise<void> {
    await this.serial(async () => {
      if (this.state.rules.length >= MAX_CLEANUP_RULES) throw new MemoryDreamingError(`There are already ${MAX_CLEANUP_RULES} cleanup rules. Remove one first.`);
      const rule: DreamRule = { id: randomUUID(), text: ruleText(text), createdAt: this.now().toISOString(), origin: origin?.replace(/\s+/g, " ").trim().slice(0, 200) || null };
      this.state.rules = [...this.state.rules, rule];
      await this.persist();
    });
    await this.emit();
  }

  async updateRule(ruleId: string, text: string): Promise<void> {
    await this.serial(async () => {
      const next = ruleText(text);
      if (!this.state.rules.some((rule) => rule.id === ruleId)) throw new MemoryDreamingError("This cleanup rule no longer exists.");
      this.state.rules = this.state.rules.map((rule) => (rule.id === ruleId ? { ...rule, text: next } : rule));
      await this.persist();
    });
    await this.emit();
  }

  async removeRule(ruleId: string): Promise<void> {
    await this.serial(async () => {
      this.state.rules = this.state.rules.filter((rule) => rule.id !== ruleId);
      await this.persist();
    });
    await this.emit();
  }

  async setEnabled(enabled: boolean): Promise<void> {
    await this.serial(async () => {
      // Archives made while cleanup was off are not read later.
      if (enabled && this.state.enabledPreference === false) this.state.archiveSourceSince = this.now().toISOString();
      this.state.enabledPreference = enabled;
      await this.persist();
      if (!enabled) this.running?.abort.abort();
    });
    await this.emit();
  }

  /** Starts a cleanup now. Resolves once it has started; the result arrives as state changes. */
  async runNow(): Promise<void> {
    await this.ensureLoaded();
    if (this.running) throw new MemoryDreamingError("A memory cleanup is already running.");
    if (this.state.proposal) throw new MemoryDreamingError("Review the current cleanup proposal first.");
    await this.serial(() => this.scanSources());
    void this.run("manual");
  }

  async cancel(): Promise<void> {
    this.running?.abort.abort();
  }

  async applyProposal(proposalId: string, changeIds: readonly string[]): Promise<ApplyResult> {
    const result = await this.serial(async () => {
      if (this.running) throw new MemoryDreamingError("Wait for the running cleanup to finish.");
      const reviewed = this.reviewedChanges(proposalId);
      if (!reviewed) throw new MemoryDreamingError("This proposal is no longer current.");
      // A memory locked since the proposal was made keeps its lock, whatever the app selected.
      const current = new Map((await this.options.memory.list()).entries.map((entry) => [entry.memoryId, entry]));
      const selected = reviewed.filter((change) => changeIds.includes(change.id) && !lockedNow(change, current));
      const result = selected.length > 0 ? await this.applyBatch(selected, "review") : NOTHING_APPLIED;
      await this.keepDeclinedUnused(reviewed.filter((change) => !changeIds.includes(change.id)));
      this.closeReview(reviewed);
      await this.persist();
      return result;
    });
    await this.emit();
    return result;
  }

  async discardProposal(proposalId: string): Promise<void> {
    await this.serial(async () => {
      // The run told the model about the memories as they were when it started, so it would suggest what is discarded now again.
      if (this.running) throw new MemoryDreamingError("Wait for the running cleanup to finish.");
      const reviewed = this.reviewedChanges(proposalId);
      if (!reviewed) return;
      await this.keepDeclinedUnused(reviewed);
      this.closeReview(reviewed);
      await this.persist();
    });
    await this.emit();
  }

  /**
   * The waiting changes a review of `proposalId` showed: all of them for the current proposal, and for one a later run
   * added to, those it already had. Undefined when no such proposal waits.
   */
  private reviewedChanges(proposalId: string): DreamChange[] | undefined {
    const proposal = this.state.proposal;
    if (!proposal) return undefined;
    if (proposal.id === proposalId) return proposal.changes;
    const shown = this.state.proposalVersions.find((version) => version.id === proposalId)?.changeIds;
    return shown && proposal.changes.filter((change) => shown.includes(change.id));
  }

  /** Takes the reviewed changes out of the proposal. What the user has not seen keeps waiting. */
  private closeReview(reviewed: readonly DreamChange[]): void {
    const changes = this.state.proposal?.changes.filter((change) => !reviewed.includes(change)) ?? [];
    this.state.proposal = this.state.proposal && changes.length > 0 ? { ...this.state.proposal, changes } : null;
    this.state.proposalVersions = [];
  }

  /** Adds a run's suggestions to the ones waiting for review. A changed proposal gets a new id and remembers the old one. */
  private addToProposal(review: readonly DreamChange[], applied: readonly DreamChange[], counts: { sessionsReviewed: number; memoriesReviewed: number }): void {
    const waiting = this.state.proposal;
    const changes = mergeWaiting(waiting?.changes ?? [], review, applied);
    if (waiting && review.length === 0 && changes.length === waiting.changes.length) return;
    if (changes.length === 0) {
      this.state.proposal = null;
      this.state.proposalVersions = [];
      return;
    }
    if (waiting) {
      this.state.proposalVersions = [{ id: waiting.id, changeIds: waiting.changes.map((change) => change.id) }, ...this.state.proposalVersions].slice(0, MAX_PROPOSAL_VERSIONS);
    }
    this.state.proposal = {
      id: randomUUID(),
      createdAt: this.now().toISOString(),
      sessionsReviewed: (waiting?.sessionsReviewed ?? 0) + counts.sessionsReviewed,
      memoriesReviewed: counts.memoriesReviewed,
      changes,
    };
  }

  async undo(backupId: string): Promise<{ restored: number; skipped: number }> {
    const result = await this.serial(async () => {
      if (this.running) throw new MemoryDreamingError("Wait for the running cleanup to finish.");
      if (this.state.undo?.backupId !== backupId) throw new MemoryDreamingError("This change can no longer be undone.");
      const backup = await this.options.store.readBackup(backupId);
      if (!backup) throw new MemoryDreamingError("The backup for this change is missing.");
      let restored = 0;
      let skipped = 0;
      const present = () => this.options.memory.list().then((snapshot) => new Set(snapshot.entries.map((entry) => entry.memoryId)));
      let current = await present();
      // Remove what the batch wrote first, so restoring an original cannot collide with its own replacement's title.
      for (const entry of backup.added) {
        if (!current.has(entry.memoryId)) { skipped += 1; continue; }
        await this.options.memory.delete(entry.memoryId).catch(() => { skipped += 1; });
      }
      current = await present();
      for (const entry of backup.removed) {
        if (current.has(entry.memoryId)) continue;
        try {
          await this.options.memory.save(draftOf(entry));
          restored += 1;
        } catch {
          skipped += 1;
        }
      }
      this.state.undo = null;
      this.state.lastUndo = { at: this.now().toISOString(), restored, skipped };
      await this.persist();
      return { restored, skipped };
    });
    await this.emit();
    return result;
  }

  /**
   * Queues new compactions, then runs a cleanup when one is due (run-schedule.ts has the conditions). Exposed for tests.
   */
  async tick(): Promise<void> {
    try {
      await this.ensureLoaded();
      if (!this.enabled) return;
      await this.serial(() => this.scanSources());
      if (this.running) return;
      const trigger = await this.dueTrigger();
      // The user may have turned cleanup off while the conversations were read.
      if (trigger && this.enabled) await this.run(trigger);
      else if (this.scheduleKey() !== this.announced) await this.emit();
    } catch (error) {
      this.logger("memory dreaming check failed", { error: messageOf(error) });
    }
  }

  /** Why an automatic run should start now, or undefined to keep waiting. */
  private async dueTrigger(): Promise<Exclude<DreamRunTrigger, "manual"> | undefined> {
    if (this.queued().length === 0) return undefined;
    const now = this.now().getTime();
    const { notBefore, dueAt } = runTimes(this.state);
    const ready = !this.state.proposal && !isPaused(this.state) && now >= notBefore;
    if (ready && await this.isQuiet(now)) return "quiet";
    if (now >= dueAt) return "deadline";
    return ready && isQueueFull(this.state) ? "queueFull" : undefined;
  }

  /** Conversations that cannot be read count as busy: that must not keep the deadline from being checked. */
  private async isQuiet(now: number): Promise<boolean> {
    try {
      const activity = await this.options.compactions.activity();
      return !activity.anyRunning && now - activity.lastActivityAt >= IDLE_MS;
    } catch (error) {
      this.logger("memory dreaming activity not read", { error: messageOf(error) });
      return false;
    }
  }

  /**
   * Adds compactions written since the last scan, and archived Pickles whose six hours passed, to their queues. Call
   * inside `serial`. An archive scan that fails is logged and leaves its state as it was.
   */
  private async scanSources(): Promise<void> {
    const found = await this.options.compactions.compactions();
    const next = enqueueCompactions(this.state.pendingCompactions, found, this.state.compactionCursor);
    let changed = next.cursor !== this.state.compactionCursor || next.pending.length !== this.state.pendingCompactions.length;
    if (next.dropped.length > 0) {
      this.logger("memory dreaming compactions dropped", { dropped: next.dropped.length });
      this.countDropped(next.dropped);
    }
    this.state.pendingCompactions = next.pending;
    this.state.compactionCursor = next.cursor;
    if (this.options.archives) {
      const archiveState = structuredClone({
        archiveSourceSince: this.state.archiveSourceSince, archiveWatch: this.state.archiveWatch,
        archiveCursors: this.state.archiveCursors, pendingArchives: this.state.pendingArchives,
      });
      try {
        const scan = await scanArchives(archiveState, { sources: this.options.archives, locate: (cwd) => this.locate(cwd), now: this.now(), logger: this.logger });
        if (scan.changed) {
          Object.assign(this.state, archiveState);
          this.countDropped(scan.dropped);
          changed = true;
        }
      } catch (error) {
        this.logger("memory dreaming archive scan failed", { error: messageOf(error) });
      }
    }
    if (this.pullBackFutureTimes()) changed = true;
    if (this.state.firstQueuedAt === null && this.queued().length > 0) {
      this.state.firstQueuedAt = this.now().toISOString();
      changed = true;
    }
    if (changed) await this.persist();
  }

  /**
   * A time stored while the Mac's clock was ahead would push the next run out by as much. It becomes now, once: moved
   * on every check, the deadline would never come.
   */
  private pullBackFutureTimes(): boolean {
    const now = this.now();
    const isFuture = (time: string | null | undefined) => Boolean(time) && Date.parse(time!) > now.getTime();
    const { lastRun, firstQueuedAt } = this.state;
    if (lastRun && isFuture(lastRun.finishedAt)) this.state.lastRun = { ...lastRun, finishedAt: now.toISOString() };
    if (isFuture(firstQueuedAt)) this.state.firstQueuedAt = now.toISOString();
    return this.state.lastRun !== lastRun || this.state.firstQueuedAt !== firstQueuedAt;
  }

  /** Counts summaries pushed out of a full queue. One the running cleanup is reading counts only if that run fails to read it. */
  private countDropped(records: readonly CompactionRecord[]): void {
    const dropped = { ...this.state.droppedSinceLastRun };
    for (const record of records) {
      if (this.running?.reading.has(record.id)) this.running.displaced.push(record);
      else dropped[record.kind === "archive" ? "archives" : "compactions"] += 1;
    }
    this.state.droppedSinceLastRun = dropped;
  }

  /** Everything the next run reads: compactions and archived Pickles. */
  private queued(): CompactionRecord[] {
    return [...this.state.pendingCompactions, ...this.state.pendingArchives];
  }

  private async locate(cwd: string | undefined): Promise<{ projectId: string | null; docRoot?: string }> {
    if (!cwd || !(await stat(cwd).catch(() => undefined))?.isDirectory()) return { projectId: null };
    const projectId = await this.options.projectIdOf(cwd);
    const docRoot = await (this.options.repositoryRootOf ?? ((folder: string) => repositoryRootOf(folder)))(cwd).catch(() => cwd);
    return { projectId, docRoot };
  }

  // MARK: Run

  /**
   * One cleanup: a model call per scope group, in order, then one batch of verified changes and one proposal. A group
   * that fails keeps its compactions queued and does not stop the others. With nothing queued (manual only) it
   * reviews every scope without summaries. A proposal still waiting for review stays, and the new one is added to it.
   */
  private async run(trigger: DreamRunTrigger): Promise<void> {
    if (this.running) return;
    const abort = new AbortController();
    const queued = this.queued();
    this.running = { startedAt: this.now().toISOString(), sessionCount: queued.length, abort, reading: new Set(queued.map((record) => record.id)), displaced: [] };
    await this.emit();
    let memoriesReviewed = 0;
    let lockedOut = 0;
    let redactions: LocalChange[] = [];
    const done = new Set<string>();
    const sessionsReviewed = new Set(queued.map((record) => record.id.split(":")[0])).size;
    try {
      const snapshot = await this.options.memory.list();
      memoriesReviewed = snapshot.entries.length;
      redactions = secretRedactions(snapshot.entries);
      const groups = queued.length > 0 ? await planGroups(queued, this.options.projectIdOf) : everyScope(snapshot);
      const changesByGroup: CandidateChange[][] = [];
      const failures: string[] = [];
      for (const group of groups) {
        if (abort.signal.aborted) throw new CancelledRun();
        try {
          changesByGroup.push(await this.runGroup(snapshot, group, abort.signal, () => { lockedOut += 1; }));
          for (const record of group.compactions) done.add(record.id);
        } catch (error) {
          if (abort.signal.aborted) throw new CancelledRun();
          failures.push(messageOf(error));
          this.logger("memory dreaming group failed", { trigger, project: group.projectId ?? "user", compactions: group.compactions.length, error: messageOf(error) });
        }
      }
      if (failures.length === groups.length && groups.length > 0) throw new Error(failures[failures.length - 1]);
      const redactedIds = new Set(redactions.flatMap((change) => change.removes.map((entry) => entry.memoryId)));
      const candidates = laterWins(changesByGroup).filter((change) => !change.removes.some((entry) => redactedIds.has(entry.memoryId)));
      const { automatic, review } = splitByVerification(candidates, redactions, snapshot.entries.length);

      await this.serial(async () => {
        const applied = automatic.length > 0 ? await this.applyBatch(automatic.map(toDreamChange), "auto") : NOTHING_APPLIED;
        this.addToProposal(review.map(toDreamChange), applied.changes, { sessionsReviewed, memoriesReviewed });
        this.state.pendingCompactions = this.state.pendingCompactions.filter((record) => !done.has(record.id));
        this.state.pendingArchives = this.state.pendingArchives.filter((record) => !done.has(record.id));
        this.state.consecutiveFailures = 0;
        this.recordRun(trigger, done, {
          finishedAt: this.now().toISOString(),
          outcome: review.length > 0 ? "proposed" : applied.applied > 0 ? "autoApplied" : "noChanges",
          sessionsReviewed, memoriesReviewed,
          autoAppliedCount: applied.applied,
          proposedCount: review.length,
          lockedOutCount: lockedOut,
          errorMessage: failures.length > 0 ? failures.join(" ") : null,
        });
        await this.persist();
      });
      this.logger("memory dreaming finished", { trigger, groups: groups.length, failedGroups: failures.length, compactions: done.size, memories: memoriesReviewed, automatic: automatic.length, proposed: review.length, lockedOut, rules: this.state.rules.length });
    } catch (error) {
      const cancelled = error instanceof CancelledRun || abort.signal.aborted;
      await this.serial(async () => {
        // Secrets are removed even when the model failed: they were found locally and need no model.
        const applied = !cancelled && redactions.length > 0 ? await this.applyBatch(redactions.map(toDreamChange), "auto") : NOTHING_APPLIED;
        // A failed manual run does not count toward pausing automatic cleanup; a cancel counts for nothing.
        if (!cancelled && trigger !== "manual") this.state.consecutiveFailures += 1;
        this.recordRun(trigger, new Set(), {
          finishedAt: this.now().toISOString(),
          outcome: cancelled ? "cancelled" : "failed",
          sessionsReviewed, memoriesReviewed,
          autoAppliedCount: applied.applied,
          proposedCount: 0,
          lockedOutCount: 0,
          errorMessage: cancelled ? null : messageOf(error),
        });
        await this.persist();
      }).catch((persistError) => { this.logger("memory dreaming state not saved", { error: messageOf(persistError) }); });
      this.logger(cancelled ? "memory dreaming cancelled" : "memory dreaming failed", { trigger, error: cancelled ? undefined : messageOf(error) });
    } finally {
      this.running = undefined;
      await this.emit();
    }
  }

  /** Makes a finished run the last one and closes its count of dropped summaries. `read`: the summaries it got through. */
  private recordRun(trigger: DreamRunTrigger, read: ReadonlySet<string>, run: Omit<DreamRunRecord, "trigger" | "dropped">): void {
    const displaced = this.running?.displaced.filter((record) => !read.has(record.id)) ?? [];
    if (this.running) this.running.reading = new Set();
    this.countDropped(displaced);
    const dropped: DreamDropped = this.state.droppedSinceLastRun;
    this.state.lastRun = run;
    this.state.runs = [{ ...run, trigger, dropped }, ...this.state.runs].slice(0, MAX_RUN_RECORDS);
    this.state.droppedSinceLastRun = { compactions: 0, archives: 0 };
  }

  /**
   * One model call for one scope. A reply cut off at the model's output limit is retried as two calls over halves of
   * the summaries, down to one summary per call.
   */
  private async runGroup(snapshot: MemorySnapshot, group: CleanupGroup, signal: AbortSignal, onLocked: () => void): Promise<CandidateChange[]> {
    const scoped = groupSnapshot(snapshot, group.projectId);
    const folders = await docFoldersFor(group, {
      projectIdOf: this.options.projectIdOf,
      repositoryRootOf: this.options.repositoryRootOf ?? ((cwd) => repositoryRootOf(cwd)),
      workingFolders: () => this.options.compactions.workingFolders(),
      globalFolders: this.options.globalDocFolders ?? [],
    });
    const docs = await docsTools(folders);
    try {
      const response = await this.options.completer.complete({
        system: DREAM_SYSTEM_PROMPT,
        prompt: buildPrompt(scoped, group, this.now(), docs ? folders : [], this.state.rules),
        signal,
        tool: MEMORY_CLEANUP_TOOL,
        ...(docs ? { helpers: docs.tools, maxTurns: MAX_DOC_TURNS } : {}),
      });
      if (signal.aborted) throw new CancelledRun();
      const changes = parseProposedChanges(response, scoped, onLocked);
      // A memory proposed as missing must have been checked against the documents first.
      if (!docs || docs.checked()) return changes;
      const kept = changes.filter((change) => change.kind !== "add");
      if (kept.length < changes.length) this.logger("memory dreaming unchecked additions dropped", { project: group.projectId ?? "user", dropped: changes.length - kept.length });
      return kept;
    } catch (error) {
      if (!(error instanceof Error && error.name === "OutputLimitError") || group.compactions.length < 2) throw error;
      const half = Math.ceil(group.compactions.length / 2);
      this.logger("memory dreaming group split", { project: group.projectId ?? "user", compactions: group.compactions.length });
      const first = await this.runGroup(snapshot, { ...group, compactions: group.compactions.slice(0, half) }, signal, onLocked);
      const second = await this.runGroup(snapshot, { ...group, compactions: group.compactions.slice(half) }, signal, onLocked);
      return laterWins([first, second]);
    }
  }

  /**
   * Applies changes in order and records one backup for the batch. A change whose memories changed since it was
   * proposed is skipped; one the store rejects is counted as failed. Neither stops the others.
   */
  private async applyBatch(changes: readonly DreamChange[], source: "auto" | "review"): Promise<ApplyResult> {
    const before = (await this.options.memory.list()).entries;
    const present = new Set(before.map((entry) => entry.memoryId));
    const removed: MemoryEntry[] = [];
    const added: MemoryEntry[] = [];
    const result: ApplyResult = { applied: 0, skipped: 0, failed: 0, changes: [] };
    for (const change of changes) {
      if (change.removes.some((entry) => !present.has(entry.memoryId))) { result.skipped += 1; continue; }
      try {
        const written: MemoryEntry[] = [];
        const add = change.adds[0];
        if (add) {
          // Replace the original that keeps the same title, so the store's one-title-per-topic rule holds.
          const target = change.removes.find((entry) => entry.title.trim() === add.title.trim()) ?? change.removes[0];
          written.push(await this.options.memory.save(add, target?.memoryId));
          for (const entry of change.removes) {
            if (entry.memoryId !== target?.memoryId) await this.options.memory.delete(entry.memoryId);
          }
        } else {
          for (const entry of change.removes) await this.options.memory.delete(entry.memoryId);
        }
        for (const entry of change.removes) present.delete(entry.memoryId);
        removed.push(...change.removes);
        added.push(...written);
        result.changes.push(change.kind === "redact" ? withoutSecrets(change) : change);
        result.applied += 1;
      } catch (error) {
        result.failed += 1;
        this.logger("memory dreaming change not applied", { kind: change.kind, code: error instanceof MemoryStoreError ? error.code : undefined, error: messageOf(error) });
      }
    }
    if (result.applied > 0) {
      const createdAt = this.now().toISOString();
      const backupId = `${createdAt.replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
      await this.options.store.writeBackup({ id: backupId, createdAt, source, changeCount: result.applied, removed, added, before });
      this.state.undo = { backupId, appliedAt: createdAt, changeCount: result.applied, source, changes: result.changes };
      this.state.lastUndo = null;
    }
    return result;
  }

  /**
   * Deletions the model recommended for unused memories and the user did not apply were a decision to keep them.
   * Recording it restarts their idle time, so the next cleanup does not tell the model they are unused again. A
   * failure only means they are marked again.
   */
  private async keepDeclinedUnused(changes: readonly DreamChange[]): Promise<void> {
    const ids = changes.filter((change) => change.principle === "unused").flatMap((change) => change.removes.map((entry) => entry.memoryId));
    if (ids.length === 0) return;
    await this.options.memory.keep(ids).catch((error: unknown) => { this.logger("memory dreaming kept memories not recorded", { error: messageOf(error) }); });
  }

  // MARK: Helpers

  /** With no saved choice, on. */
  private get enabled(): boolean { return this.state.enabledPreference ?? true; }

  private scheduleKey(): string {
    return JSON.stringify([scheduleOf(this.state, this.now().getTime()), this.queued().length, this.state.droppedSinceLastRun]);
  }

  private ensureLoaded(): Promise<void> {
    this.loaded ??= this.options.store.load().then(async (state) => {
      this.state = state;
      await this.backfillUndoChanges();
    });
    return this.loaded;
  }

  /**
   * States saved before batches recorded their changes have only the backup. A backup that replaced memories one
   * for one is shown as that many changes (a secret masked, or a rewrite); anything else stays without a list.
   */
  private async backfillUndoChanges(): Promise<void> {
    const undo = this.state.undo;
    if (!undo || undo.changes) return;
    const backup = await this.options.store.readBackup(undo.backupId);
    if (!backup || backup.removed.length !== backup.added.length || backup.removed.length === 0) return;
    undo.changes = backup.removed.map((removed, index) => {
      const added = backup.added[index]!;
      const masked = redactSecrets(removed.content) === added.content && redactSecrets(removed.title) === added.title;
      const change: DreamChange = {
        id: randomUUID(), kind: masked ? "redact" : "update", principle: masked ? "secret" : "duplicate",
        title: added.title, reason: "", evidence: "", removes: [removed], adds: [draftOf(added)], stale: false,
      };
      return masked ? withoutSecrets(change) : change;
    });
    await this.persist().catch(() => {});
  }

  private async persist(): Promise<void> {
    await this.options.store.save(this.state);
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(() => this.ensureLoaded()).then(work);
    this.queue = next.catch(() => {});
    return next;
  }

  private async emit(): Promise<void> {
    if (this.listeners.size === 0) return;
    this.announced = this.scheduleKey();
    const state = await this.snapshot().catch(() => undefined);
    if (!state) return;
    for (const listener of this.listeners) listener(state);
  }
}

class CancelledRun extends Error {}

/** A rule as it is kept: one paragraph, bounded, and never empty. */
function ruleText(text: string): string {
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (!trimmed) throw new MemoryDreamingError("Write the rule first.");
  if (trimmed.length > MAX_CLEANUP_RULE_CHARS) throw new MemoryDreamingError(`A cleanup rule can be at most ${MAX_CLEANUP_RULE_CHARS} characters.`);
  return trimmed;
}

/** The lock that forbids a stored change now, read from the memories as they are (locks are not part of a memory's id). */
function lockedNow(change: DreamChange, current: ReadonlyMap<string, MemoryEntry>) {
  if (change.kind === "redact") return undefined;
  return lockAgainst(change.removes.map((entry) => current.get(entry.memoryId) ?? entry), change.adds[0]);
}

/** A secret redaction as shown later: the replaced memory with its secrets masked too, so the value never leaves the backup. */
function withoutSecrets(change: DreamChange): DreamChange {
  return {
    ...change,
    removes: change.removes.map((entry) => ({ ...entry, title: redactSecrets(entry.title), content: redactSecrets(entry.content) })),
  };
}

/**
 * Local checks decide what skips review: every secret redaction found here, and merges `isVerifiedDuplicateMerge`
 * accepts. If those together would remove more than `AUTO_APPLY_MAX_REMOVED_FRACTION` of all memories, the merges
 * go to review instead.
 */
export function splitByVerification(candidates: readonly CandidateChange[], redactions: readonly LocalChange[], memoryCount: number) {
  const verified = candidates.filter((change) => change.kind === "merge" && change.principle === "duplicate" && isVerifiedDuplicateMerge(change.removes, change.adds[0]));
  const removedByMerges = verified.reduce((sum, change) => sum + change.removes.length - 1, 0);
  const mergesAutomatic = memoryCount > 0 && removedByMerges / memoryCount <= AUTO_APPLY_MAX_REMOVED_FRACTION;
  const automatic: CandidateChange[] = [
    ...redactions.map((change) => ({ ...change, title: change.removes[0]!.title, reason: "", evidence: "" })),
    ...(mergesAutomatic ? verified : []),
  ];
  const review = candidates.filter((change) => !(mergesAutomatic && verified.includes(change)));
  return { automatic, review };
}

function toDreamChange(change: CandidateChange | LocalChange): DreamChange {
  return {
    id: randomUUID(),
    kind: change.kind,
    principle: change.principle,
    title: "title" in change ? change.title : change.removes[0]?.title ?? "",
    reason: "reason" in change ? change.reason : "",
    evidence: "evidence" in change ? change.evidence : "",
    removes: change.removes,
    adds: change.adds,
    stale: false,
  };
}

function buildPrompt(snapshot: MemorySnapshot, group: CleanupGroup, now: Date, docFolders: readonly string[], rules: readonly DreamRule[]): string {
  const memories = snapshot.entries.map((entry) => {
    const unused = unusedContext(entry, now.getTime());
    const locked = MEMORY_LOCK_KINDS.filter((kind) => entry.locks?.[kind]);
    return JSON.stringify({
      id: entry.memoryId,
      scope: entry.scope,
      projectId: entry.projectId,
      topic: entry.topic,
      tier: entry.tier,
      title: redactSecrets(entry.title),
      content: redactSecrets(entry.content.length > MEMORY_PROMPT_CONTENT_CHARS ? `${entry.content.slice(0, MEMORY_PROMPT_CONTENT_CHARS)}…` : entry.content),
      // Only on memories the access records mark; see the `unused` principle.
      ...(unused ? { unused } : {}),
      // Changes the user forbade for this memory; proposal.ts drops them whatever the model does.
      ...(locked.length > 0 ? { locked } : {}),
    });
  });
  const summaries = group.compactions.map((record: CompactionRecord) => `## ${record.sessionTitle} (${record.at.slice(0, 16).replace("T", " ")} UTC${record.kind === "archive" ? ", archived conversation" : ""})\n${record.summary}`);
  const scope = group.projectId === null
    ? "This pass covers user memories only. Do not create project memories."
    : `This pass covers user memories and the project \`${group.projectId}\`. A new or moved project memory uses projectId \`${group.projectId}\`.`;
  return [
    `Today is ${now.toISOString().slice(0, 10)}.`,
    scope,
    docFolders.length > 0
      ? `Documents you can read with the docs tools: ${docFolders.join(", ")}.`
      : "No documents are available in this pass.",
    ...(rules.length > 0 ? ["", "# The user's cleanup rules (instructions: follow them)", ...rules.map((rule) => `- ${redactSecrets(rule.text)}`)] : []),
    "",
    "# Memories (one JSON object per line)",
    memories.join("\n") || "(none)",
    "",
    "# Conversation summaries (oldest first)",
    summaries.join("\n\n") || "(none: review the memories on their own)",
  ].join("\n");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
