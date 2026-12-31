import { AsyncLocalStorage } from "node:async_hooks";
import type { BuiltPrompt } from "../prompt-builder.js";
import { logAgentd } from "../local-log.js";

export type PiPromptStreamingBehavior = "steer" | "followUp";

export interface PiQueueSnapshot {
  steering: readonly string[];
  followUp: readonly string[];
}

type QueueKind = keyof PiQueueSnapshot;

interface HeldPrompt {
  prompt: BuiltPrompt;
  streamingBehavior: PiPromptStreamingBehavior;
  /** Set while the flush gives this prompt to Pi. It cannot be edited until that ends. */
  handoff?: Handoff;
}

interface Handoff {
  ended: Promise<void>;
  /** What Pi queued for it, once it did. */
  piText?: string;
  /** The held queue was cleared while this prompt was still listed: Pi must not keep it. */
  cancelled: boolean;
}

interface PendingSlashSubmission {
  raw: string;
  beforeQueue: ReadonlyMap<string, number>;
}

interface FlushCompactionQueueOptions {
  willRetry: boolean;
  /** Pi cannot take input now: it compacts, or runs its end-of-turn hooks. The caller flushes again when that ends. */
  isBlocked: () => boolean;
  isStreaming: () => boolean;
  /** Held follow-ups let a newer message go first. Asked before each one, because a stop can change it during a flush. */
  followUpsYield: () => boolean;
  /** Pi refuses to queue an extension command; only `startPrompt` runs one. */
  canQueue: (prompt: BuiltPrompt) => boolean;
  /** Submits as user input: starts a turn, or queues when one runs. `false`: a compaction began first, so it stays held. */
  startPrompt: (prompt: BuiltPrompt, streamingBehavior: PiPromptStreamingBehavior, isCancelled: () => boolean) => Promise<boolean>;
  queuePrompt: (prompt: BuiltPrompt, streamingBehavior: PiPromptStreamingBehavior, isCancelled: () => boolean) => Promise<void>;
  /** Takes a prompt back out of Pi's queue. False when Pi no longer has it there. */
  withdraw: (kind: QueueKind, piText: string, rawText: string) => boolean;
  onQueueChanged: () => void;
  onError: (error: unknown) => void;
  /**
   * Keeps matching entries held (in order) instead of delivering them. Used while a plugin
   * reload waits for the active turn: follow-ups must reach Pi only after the reload.
   */
  retain?: (streamingBehavior: PiPromptStreamingBehavior) => boolean;
}

/**
 * Owns the adapter-only queue state that Pi does not expose directly: prompts held during
 * compaction or a pending plugin reload, and reverse mappings for slash commands that Pi
 * expands before enqueueing.
 */
export class PiPromptQueue {
  private compactionPrompts: HeldPrompt[] = [];
  private isFlushingCompactionQueue = false;
  // Bumped when held prompts are discarded (abort, /new) so a failed hand-over does not bring one back.
  private heldEpoch = 0;
  // The held prompt whose hand-over the running code belongs to; tells Pi's queue update for it from any other.
  private readonly handoffContext = new AsyncLocalStorage<HeldPrompt>();
  private slashExpansions = new Map<string, { raw: string; count: number }>();
  private pendingSlashSubmissions: PendingSlashSubmission[] = [];

  constructor(
    private readonly sessionId: string,
    private readonly slashExpansionCap: number,
  ) {}

  get isFlushing(): boolean {
    return this.isFlushingCompactionQueue;
  }

  get hasCompactionPrompts(): boolean {
    return this.compactionPrompts.some((entry) => !entry.handoff);
  }

  /** Including one that is being given to Pi, which can still come back. */
  holds(streamingBehavior: PiPromptStreamingBehavior): boolean {
    return this.compactionPrompts.some((entry) => entry.streamingBehavior === streamingBehavior);
  }

  enqueueDuringCompaction(prompt: BuiltPrompt, streamingBehavior: PiPromptStreamingBehavior): void {
    this.compactionPrompts.push({ prompt, streamingBehavior });
  }

  discardCompactionPrompts(): boolean {
    return this.takeAllHeld().length > 0;
  }

  private takeAllHeld(): HeldPrompt[] {
    const taken = this.compactionPrompts;
    this.compactionPrompts = [];
    this.heldEpoch += 1;
    for (const entry of taken) if (entry.handoff) entry.handoff.cancelled = true;
    return taken;
  }

  /** Resolves when the held prompt at this position is no longer being given to Pi; undefined when it is not. */
  heldHandoff(kind: QueueKind, index: number): Promise<void> | undefined {
    return this.heldOfKind(kind)[index]?.handoff?.ended;
  }

  removeHeld(kind: QueueKind, index: number): boolean {
    const entry = this.editableHeld(kind, index);
    if (entry) this.dropHeld(entry);
    return entry !== undefined;
  }

  /** Drops the images too, like the edit of an entry in Pi's queue. */
  replaceHeldFollowUp(index: number, text: string): boolean {
    const entry = this.editableHeld("followUp", index);
    if (entry) entry.prompt = { text, imagePaths: [] };
    return entry !== undefined;
  }

  /** Goes behind the steering already held and ahead of every held follow-up. */
  promoteHeldFollowUp(index: number): boolean {
    const entry = this.editableHeld("followUp", index);
    if (!entry) return false;
    this.dropHeld(entry);
    entry.streamingBehavior = "steer";
    const lastSteer = this.compactionPrompts.map((held) => held.streamingBehavior).lastIndexOf("steer");
    this.compactionPrompts.splice(lastSteer + 1, 0, entry);
    return true;
  }

  /**
   * Call with each Pi queue update before reading `combinedSnapshot`. When Pi just queued the prompt being handed over, the
   * held copy leaves in the same update, so the prompt is listed exactly once throughout and keeps its place.
   */
  claimHandedOverPrompt(piQueues: PiQueueSnapshot): void {
    const entry = this.handoffContext.getStore();
    if (!entry?.handoff || entry.handoff.piText !== undefined) return;
    entry.handoff.piText = piQueues[queueKind(entry)].at(-1);
    this.dropHeld(entry);
  }

  private heldOfKind(kind: QueueKind): HeldPrompt[] {
    return this.compactionPrompts.filter((entry) => queueKind(entry) === kind);
  }

  private editableHeld(kind: QueueKind, index: number): HeldPrompt | undefined {
    const entry = this.heldOfKind(kind)[index];
    return entry?.handoff ? undefined : entry;
  }

  private dropHeld(entry: HeldPrompt): boolean {
    const index = this.compactionPrompts.indexOf(entry);
    if (index >= 0) this.compactionPrompts.splice(index, 1);
    return index >= 0;
  }

  combinedSnapshot(piQueues: PiQueueSnapshot): { steering: string[]; followUp: string[] } {
    return {
      steering: [
        ...piQueues.steering.map((entry) => this.translate(entry)),
        ...this.compactionPrompts.filter((entry) => entry.streamingBehavior === "steer").map((entry) => entry.prompt.text),
      ],
      followUp: [
        ...piQueues.followUp.map((entry) => this.translate(entry)),
        ...this.compactionPrompts.filter((entry) => entry.streamingBehavior === "followUp").map((entry) => entry.prompt.text),
      ],
    };
  }

  clear(clearedPiQueues: PiQueueSnapshot): { steering: string[]; followUp: string[] } {
    const queuedDuringCompaction = this.takeAllHeld();
    for (const entry of [...clearedPiQueues.steering, ...clearedPiQueues.followUp]) {
      this.slashExpansions.delete(this.normalizedExpansionKey(entry));
    }
    return {
      steering: [
        ...clearedPiQueues.steering.map((entry) => this.translate(entry)),
        ...queuedDuringCompaction.filter((entry) => entry.streamingBehavior === "steer").map((entry) => entry.prompt.text),
      ],
      followUp: [
        ...clearedPiQueues.followUp.map((entry) => this.translate(entry)),
        ...queuedDuringCompaction.filter((entry) => entry.streamingBehavior === "followUp").map((entry) => entry.prompt.text),
      ],
    };
  }

  translate(text: string): string {
    return this.slashExpansions.get(this.normalizedExpansionKey(text))?.raw ?? text;
  }

  registerAlias(expansion: string, rawText: string): void {
    this.registerSlashExpansion(expansion, rawText);
  }

  consumeExpansion(expansion: string): boolean {
    const expansionKey = this.normalizedExpansionKey(expansion);
    const existing = this.slashExpansions.get(expansionKey);
    if (!existing) return false;
    existing.count -= 1;
    if (existing.count <= 0) this.slashExpansions.delete(expansionKey);
    return true;
  }

  beginSlashSubmission(rawText: string, piQueues: PiQueueSnapshot): PendingSlashSubmission | undefined {
    if (!rawText.trim().startsWith("/")) return undefined;
    const counts = new Map<string, number>();
    for (const entry of [...piQueues.steering, ...piQueues.followUp]) {
      const key = this.normalizedExpansionKey(entry);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const pending = { raw: rawText.trim(), beforeQueue: counts };
    this.pendingSlashSubmissions.push(pending);
    return pending;
  }

  completeSlashSubmission(pending: PendingSlashSubmission | undefined, piQueues: PiQueueSnapshot): void {
    if (!pending) return;
    const after = [...piQueues.steering, ...piQueues.followUp];
    const hasPendingRaw = this.pendingSlashSubmissions.some((submission) => submission.raw === pending.raw);
    const seen = new Map<string, number>();
    for (const entry of after) {
      const entryKey = this.normalizedExpansionKey(entry);
      const occurrence = (seen.get(entryKey) ?? 0) + 1;
      seen.set(entryKey, occurrence);
      if (entryKey === pending.raw) continue;
      if (occurrence <= (pending.beforeQueue.get(entryKey) ?? 0)) continue;
      if (this.slashExpansions.has(entryKey) && !hasPendingRaw) continue;
      this.registerSlashExpansion(entry, pending.raw);
    }
    this.removePendingSlashSubmission(pending);
  }

  cancelSlashSubmission(pending: PendingSlashSubmission | undefined): void {
    this.removePendingSlashSubmission(pending);
  }

  rememberQueueUpdate(entries: readonly string[]): void {
    const seen = new Map<string, number>();
    for (const entry of entries) {
      const entryKey = this.normalizedExpansionKey(entry);
      const occurrence = (seen.get(entryKey) ?? 0) + 1;
      seen.set(entryKey, occurrence);
      if (!entryKey || this.slashExpansions.has(entryKey)) continue;
      const pending = this.pendingSlashSubmissions.find((submission) => submission.raw !== entryKey && occurrence > (submission.beforeQueue.get(entryKey) ?? 0));
      if (!pending) continue;
      this.registerSlashExpansion(entry, pending.raw);
      this.removePendingSlashSubmission(pending);
    }
  }

  /**
   * Gives the held prompts to Pi one by one. Each stays listed and editable until its turn, so a prompt deleted meanwhile is
   * never sent and one still waiting is not mistaken for a delivered one.
   */
  async flushCompactionQueue(options: FlushCompactionQueueOptions): Promise<void> {
    if (this.isFlushingCompactionQueue || !this.hasCompactionPrompts) return;
    this.isFlushingCompactionQueue = true;
    let failed = false;
    try {
      for (;;) {
        const next = this.nextToHandOver(options);
        if (!next || (!options.willRetry && options.isBlocked())) return;
        const outcome = await this.handOver(next, options);
        if (outcome === "failed") failed = true;
        if (outcome !== "done") return;
      }
    } finally {
      this.isFlushingCompactionQueue = false;
      // Retained entries wait for their owner (the reload drain); re-flushing them here would spin.
      if (!options.retain && !failed && !options.isBlocked() && this.nextToHandOver(options)) {
        queueMicrotask(() => void this.flushCompactionQueue(options));
      }
    }
  }

  private nextToHandOver(options: FlushCompactionQueueOptions): HeldPrompt | undefined {
    return this.compactionPrompts.find((entry) => !options.retain?.(entry.streamingBehavior) && !(entry.streamingBehavior === "followUp" && options.followUpsYield()));
  }

  private async handOver(entry: HeldPrompt, options: FlushCompactionQueueOptions): Promise<"done" | "held" | "failed"> {
    const epoch = this.heldEpoch;
    let end!: () => void;
    const handoff: Handoff = { ended: new Promise<void>((resolve) => { end = resolve; }), cancelled: false };
    const isCancelled = () => handoff.cancelled;
    const keepHeld = () => {
      // Undelivered entries were submitted before anything held later, so they go first.
      if (this.heldEpoch !== epoch || this.compactionPrompts.includes(entry)) return;
      this.compactionPrompts.unshift(entry);
      options.onQueueChanged();
    };
    entry.handoff = handoff;
    try {
      // Queued into a running turn, a prompt can still be taken back when the user stops; one that was submitted cannot.
      const queue = options.willRetry || (options.isStreaming() && options.canQueue(entry.prompt));
      if (!queue && !options.isStreaming()) {
        // It starts a turn, which nothing can take back: it counts as sent from here.
        this.dropHeld(entry);
        options.onQueueChanged();
      }
      const { prompt, streamingBehavior } = entry;
      let taken = true;
      if (queue) {
        await this.handoffContext.run(entry, () => options.queuePrompt(prompt, streamingBehavior, isCancelled));
        // The turn can end while an input hook runs. Pi then keeps the prompt queued with nothing left to take it.
        const stranded = !options.willRetry && !options.isStreaming();
        if ((handoff.cancelled || stranded) && handoff.piText !== undefined) {
          // Held again before Pi lets go of it, so its row never leaves; the next round starts a turn with it.
          if (!handoff.cancelled) this.compactionPrompts.unshift(entry);
          if (options.withdraw(queueKind(entry), handoff.piText, prompt.text)) return handoff.cancelled ? "done" : "held";
          this.dropHeld(entry);
          return "done";
        }
      } else {
        taken = await this.handoffContext.run(entry, () => options.startPrompt(prompt, streamingBehavior, isCancelled));
      }
      if (handoff.cancelled) return "done";
      if (!taken) {
        keepHeld();
        return "held";
      }
      // Taken without entering Pi's queue: an input hook handled it, or the running turn had just ended.
      if (this.dropHeld(entry)) options.onQueueChanged();
      return "done";
    } catch (error) {
      if (this.heldEpoch !== epoch) return "done";
      keepHeld();
      options.onError(error);
      return "failed";
    } finally {
      entry.handoff = undefined;
      end();
    }
  }

  private normalizedExpansionKey(text: string): string {
    return text.trim();
  }

  private registerSlashExpansion(expansion: string, rawText: string): void {
    const expansionKey = this.normalizedExpansionKey(expansion);
    const raw = rawText.trim();
    if (!expansionKey || !raw || expansionKey === raw) return;
    const existing = this.slashExpansions.get(expansionKey);
    if (existing) {
      existing.count += 1;
      return;
    }
    while (this.slashExpansions.size >= this.slashExpansionCap) {
      const oldestKey = this.slashExpansions.keys().next().value;
      if (oldestKey === undefined) break;
      this.slashExpansions.delete(oldestKey);
    }
    this.slashExpansions.set(expansionKey, { raw, count: 1 });
    logAgentd("pi slash expansion captured", {
      sessionId: this.sessionId,
      rawChars: raw.length,
      expansionChars: expansionKey.length,
    });
  }

  private removePendingSlashSubmission(pending: PendingSlashSubmission | undefined): void {
    if (!pending) return;
    const index = this.pendingSlashSubmissions.indexOf(pending);
    if (index >= 0) this.pendingSlashSubmissions.splice(index, 1);
  }
}

function queueKind(entry: { streamingBehavior: PiPromptStreamingBehavior }): QueueKind {
  return entry.streamingBehavior === "steer" ? "steering" : "followUp";
}

export function isRegisteredExtensionCommand(text: string, registeredCommands: readonly { invocationName: string }[]): boolean {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return false;
  const commandName = trimmed.slice(1).split(/\s/, 1)[0];
  return commandName !== undefined && commandName.length > 0
    && registeredCommands.some((command) => command.invocationName === commandName);
}
