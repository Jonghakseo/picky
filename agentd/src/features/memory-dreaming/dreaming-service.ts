import { randomUUID } from "node:crypto";
import type { PickyAgentSession, PickySessionMessage } from "../../protocol.js";
import { logAgentd } from "../../local-log.js";
import { MemoryStoreError, type MemoryDraft, type MemoryEntry, type MemorySnapshot } from "../memory/memory-store.js";
import { buildConversationDigest, conversationsSince, DIGEST_MAX_CONVERSATIONS } from "./conversation-digest.js";
import { EMPTY_DREAMING_STATE, type MemoryDreamingStore, type PersistedDreamingState } from "./dreaming-store.js";
import {
  AUTO_APPLY_MAX_REMOVED_FRACTION,
  DREAM_SYSTEM_PROMPT,
  MEMORY_CLEANUP_TOOL,
  type MemoryCleanupTool,
  draftOf,
  isVerifiedDuplicateMerge,
  redactSecrets,
  secretRedactions,
  type LocalChange,
} from "./principles.js";
import { parseProposedChanges, type CandidateChange } from "./proposal.js";
import type { DreamChange, DreamProposal, MemoryDreamingState } from "./schema.js";

const HOUR_MS = 60 * 60_000;
/** A successful cleanup runs at most once a day. */
const RUN_INTERVAL_MS = 24 * HOUR_MS;
const RETRY_AFTER_FAILURE_MS = 6 * HOUR_MS;
/** Automatic cleanup waits for this many conversations it has not read yet. */
export const MIN_NEW_CONVERSATIONS = 5;
/** ...and for this long without any conversation activity. */
export const QUIET_MS = 15 * 60_000;
/** The first cleanup reads conversations from this far back. */
const FIRST_RUN_LOOKBACK_MS = 7 * 24 * HOUR_MS;
const TICK_MS = 10 * 60_000;
const FIRST_TICK_MS = 2 * 60_000;
/**
 * Output ceiling for the cleanup reply. Models with adaptive thinking (Claude 5.5) spend their thinking from this same
 * ceiling, so it leaves room for high-effort thinking on top of a reply of up to 20 changes (about 8,000 tokens).
 * Only the tokens a model uses are billed.
 */
export const MAX_OUTPUT_TOKENS = 32_000;
const MEMORY_PROMPT_CONTENT_CHARS = 1_500;

export interface MemoryDreamingMemory {
  list(): Promise<MemorySnapshot>;
  save(draft: MemoryDraft, replacingMemoryId?: string): Promise<MemoryEntry>;
  delete(memoryId: string): Promise<void>;
}

export interface MemoryDreamingCompleter {
  /** With `tool`, resolves to that tool call's arguments as JSON text. */
  complete(input: { system: string; prompt: string; maxTokens?: number; signal?: AbortSignal; tool?: MemoryCleanupTool }): Promise<string>;
}

export interface MemoryDreamingConversations {
  sessions(): Promise<PickyAgentSession[]>;
  mainMessages(): Promise<PickySessionMessage[]>;
}

export interface MemoryDreamingServiceOptions {
  memory: MemoryDreamingMemory;
  store: MemoryDreamingStore;
  completer: MemoryDreamingCompleter;
  conversations: MemoryDreamingConversations;
  /** Whether Memory Layer is installed. Read on every check, so an install or removal applies right away. */
  isMemoryLayerInstalled: () => boolean;
  now?: () => Date;
  logger?: (message: string, fields?: Record<string, string | number | undefined>) => void;
}

/** Error shown to the user as is. */
export class MemoryDreamingError extends Error {}

interface ApplyResult {
  applied: number;
  skipped: number;
  failed: number;
}

/**
 * Memory cleanup on the primary daemon. One instance owns the state file;
 * every change to it goes through `serial`, and a run holds `running` until it
 * settles. The model only proposes; see principles.ts for what is applied without review.
 */
export class MemoryDreamingService {
  private state: PersistedDreamingState = structuredClone(EMPTY_DREAMING_STATE);
  private loaded?: Promise<void>;
  private running?: { startedAt: string; sessionCount: number; abort: AbortController };
  private queue: Promise<unknown> = Promise.resolve();
  private firstTimer?: NodeJS.Timeout;
  private tickTimer?: NodeJS.Timeout;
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
    const available = this.isAvailable();
    let proposal: DreamProposal | null = null;
    if (this.state.proposal) {
      const present = new Set((await this.options.memory.list().catch(() => undefined))?.entries.map((entry) => entry.memoryId) ?? []);
      proposal = {
        ...this.state.proposal,
        changes: this.state.proposal.changes.map((change) => ({ ...change, stale: change.removes.some((entry) => !present.has(entry.memoryId)) })),
      };
    }
    return {
      available,
      enabled: this.state.enabledPreference ?? available,
      running: this.running ? { startedAt: this.running.startedAt, sessionCount: this.running.sessionCount } : null,
      lastRun: this.state.lastRun,
      proposal,
      undo: this.state.undo,
      lastUndo: this.state.lastUndo,
    };
  }

  async setEnabled(enabled: boolean): Promise<void> {
    await this.serial(async () => {
      this.state.enabledPreference = enabled;
      await this.persist();
      if (!enabled) this.running?.abort.abort();
    });
    await this.emit();
  }

  /** Starts a cleanup now. Resolves once it has started; the result arrives as state changes. */
  async runNow(): Promise<void> {
    await this.ensureLoaded();
    if (!this.isAvailable()) throw new MemoryDreamingError("Memory Layer is not installed.");
    if (this.running) throw new MemoryDreamingError("A memory cleanup is already running.");
    if (this.state.proposal) throw new MemoryDreamingError("Review the current cleanup proposal first.");
    void this.run("manual");
  }

  async cancel(): Promise<void> {
    this.running?.abort.abort();
  }

  async applyProposal(proposalId: string, changeIds: readonly string[]): Promise<ApplyResult> {
    const result = await this.serial(async () => {
      if (this.running) throw new MemoryDreamingError("Wait for the running cleanup to finish.");
      const proposal = this.state.proposal;
      if (!proposal || proposal.id !== proposalId) throw new MemoryDreamingError("This proposal is no longer current.");
      const selected = proposal.changes.filter((change) => changeIds.includes(change.id));
      const result = selected.length > 0 ? await this.applyBatch(selected, "review") : { applied: 0, skipped: 0, failed: 0 };
      this.state.proposal = null;
      await this.persist();
      return result;
    });
    await this.emit();
    return result;
  }

  async discardProposal(proposalId: string): Promise<void> {
    await this.serial(async () => {
      if (this.state.proposal?.id !== proposalId) return;
      this.state.proposal = null;
      await this.persist();
    });
    await this.emit();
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

  /** Runs a cleanup when every automatic condition holds. Exposed for tests. */
  async tick(): Promise<void> {
    try {
      await this.ensureLoaded();
      if (this.running || this.state.proposal || !this.isAvailable()) return;
      if (!(this.state.enabledPreference ?? true)) return;
      const now = this.now().getTime();
      const last = this.state.lastRun;
      if (last) {
        const wait = last.outcome === "failed" ? RETRY_AFTER_FAILURE_MS : RUN_INTERVAL_MS;
        if (now - Date.parse(last.finishedAt) < wait) return;
      }
      const conversations = await this.loadConversations();
      if (conversations.length < MIN_NEW_CONVERSATIONS) return;
      const latestActivity = Math.max(...conversations.map((conversation) => Date.parse(conversation.updatedAt)));
      if (now - latestActivity < QUIET_MS) return;
      await this.run("automatic");
    } catch (error) {
      this.logger("memory dreaming check failed", { error: messageOf(error) });
    }
  }

  // MARK: Run

  private async run(trigger: "automatic" | "manual"): Promise<void> {
    if (this.running) return;
    const abort = new AbortController();
    const startedAt = this.now();
    this.running = { startedAt: startedAt.toISOString(), sessionCount: 0, abort };
    await this.emit();
    let sessionsReviewed = 0;
    let memoriesReviewed = 0;
    let redactions: LocalChange[] = [];
    try {
      const conversations = await this.loadConversations();
      const digest = buildConversationDigest(conversations);
      sessionsReviewed = digest.count;
      this.running.sessionCount = Math.min(conversations.length, DIGEST_MAX_CONVERSATIONS);
      await this.emit();

      const snapshot = await this.options.memory.list();
      memoriesReviewed = snapshot.entries.length;
      redactions = secretRedactions(snapshot.entries);
      let candidates: CandidateChange[] = [];
      if (snapshot.entries.length > 0 || digest.count > 0) {
        const response = await this.options.completer.complete({
          system: DREAM_SYSTEM_PROMPT,
          prompt: buildPrompt(snapshot, digest.text, startedAt),
          maxTokens: MAX_OUTPUT_TOKENS,
          signal: abort.signal,
          tool: MEMORY_CLEANUP_TOOL,
        });
        if (abort.signal.aborted) throw new CancelledRun();
        candidates = parseProposedChanges(response, snapshot);
      }
      const redactedIds = new Set(redactions.flatMap((change) => change.removes.map((entry) => entry.memoryId)));
      candidates = candidates.filter((change) => !change.removes.some((entry) => redactedIds.has(entry.memoryId)));
      const { automatic, review } = splitByVerification(candidates, redactions, snapshot.entries.length);

      await this.serial(async () => {
        const applied = automatic.length > 0 ? await this.applyBatch(automatic.map(toDreamChange), "auto") : { applied: 0, skipped: 0, failed: 0 };
        this.state.proposal = review.length > 0
          ? { id: randomUUID(), createdAt: this.now().toISOString(), sessionsReviewed, memoriesReviewed, changes: review.map(toDreamChange) }
          : null;
        this.state.reviewedThrough = startedAt.toISOString();
        this.state.lastRun = {
          finishedAt: this.now().toISOString(),
          outcome: review.length > 0 ? "proposed" : applied.applied > 0 ? "autoApplied" : "noChanges",
          sessionsReviewed, memoriesReviewed,
          autoAppliedCount: applied.applied,
          proposedCount: review.length,
          errorMessage: null,
        };
        await this.persist();
      });
      this.logger("memory dreaming finished", { trigger, sessions: sessionsReviewed, memories: memoriesReviewed, automatic: automatic.length, proposed: review.length });
    } catch (error) {
      const cancelled = error instanceof CancelledRun || abort.signal.aborted;
      await this.serial(async () => {
        // Secrets are removed even when the model failed: they were found locally and need no model.
        const applied = !cancelled && redactions.length > 0 ? await this.applyBatch(redactions.map(toDreamChange), "auto") : { applied: 0, skipped: 0, failed: 0 };
        this.state.lastRun = {
          finishedAt: this.now().toISOString(),
          outcome: cancelled ? "cancelled" : "failed",
          sessionsReviewed, memoriesReviewed,
          autoAppliedCount: applied.applied,
          proposedCount: 0,
          errorMessage: cancelled ? null : messageOf(error),
        };
        await this.persist();
      }).catch((persistError) => { this.logger("memory dreaming state not saved", { error: messageOf(persistError) }); });
      this.logger(cancelled ? "memory dreaming cancelled" : "memory dreaming failed", { trigger, error: cancelled ? undefined : messageOf(error) });
    } finally {
      this.running = undefined;
      await this.emit();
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
    const result: ApplyResult = { applied: 0, skipped: 0, failed: 0 };
    const appliedChanges: DreamChange[] = [];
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
        appliedChanges.push(change.kind === "redact" ? withoutSecrets(change) : change);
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
      this.state.undo = { backupId, appliedAt: createdAt, changeCount: result.applied, source, changes: appliedChanges };
      this.state.lastUndo = null;
    }
    return result;
  }

  // MARK: Helpers

  private isAvailable(): boolean {
    try {
      return this.options.isMemoryLayerInstalled();
    } catch {
      return false;
    }
  }

  private async loadConversations() {
    const since = this.state.reviewedThrough ? new Date(this.state.reviewedThrough) : new Date(this.now().getTime() - FIRST_RUN_LOOKBACK_MS);
    const [sessions, mainMessages] = await Promise.all([
      this.options.conversations.sessions().catch(() => [] as PickyAgentSession[]),
      this.options.conversations.mainMessages().catch(() => [] as PickySessionMessage[]),
    ]);
    return conversationsSince(sessions, mainMessages, since, "Picky main conversation");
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
    const state = await this.snapshot().catch(() => undefined);
    if (!state) return;
    for (const listener of this.listeners) listener(state);
  }
}

class CancelledRun extends Error {}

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

function buildPrompt(snapshot: MemorySnapshot, digest: string, now: Date): string {
  const memories = snapshot.entries.map((entry) => JSON.stringify({
    id: entry.memoryId,
    scope: entry.scope,
    projectId: entry.projectId,
    topic: entry.topic,
    tier: entry.tier,
    title: redactSecrets(entry.title),
    content: redactSecrets(entry.content.length > MEMORY_PROMPT_CONTENT_CHARS ? `${entry.content.slice(0, MEMORY_PROMPT_CONTENT_CHARS)}…` : entry.content),
  }));
  return [
    `Today is ${now.toISOString().slice(0, 10)}.`,
    `Projects: ${snapshot.projects.map((project) => project.projectId).join(", ") || "none"}.`,
    "",
    "# Memories (one JSON object per line)",
    memories.join("\n") || "(none)",
    "",
    "# Recent conversations",
    digest || "(none)",
  ].join("\n");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
