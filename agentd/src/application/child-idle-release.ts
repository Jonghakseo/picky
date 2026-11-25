import { logAgentd } from "../local-log.js";
import type { RuntimeEvent } from "../runtime/types.js";
import { ControlFailure } from "./async-control-coordinator.js";

/**
 * A Pickle child that ran a turn, or was started to create the Pickle, goes quiet for this long before it asks to release itself.
 * Measured on the user's Mac: the next message after a finished turn arrives within 10 minutes for 75% of Pickles.
 */
export const CHILD_IDLE_RELEASE_MS = 600_000;
/** A child that only a view or a hint woke: after an idle card is opened, 55% of messages come within 3 minutes and few after. */
export const CHILD_VIEW_IDLE_RELEASE_MS = 180_000;
/** Test overrides; `0` turns the matching release off. */
export const CHILD_IDLE_RELEASE_ENV = "PICKY_CHILD_IDLE_RELEASE_MS";
export const CHILD_VIEW_IDLE_RELEASE_ENV = "PICKY_CHILD_VIEW_IDLE_RELEASE_MS";

/** A whole number of milliseconds, `0` included (off). Anything else, or nothing, is the default. */
export function parseIdleReleaseMs(value: string | undefined, fallback: number): number {
  const text = value?.trim();
  if (!text || !/^\d+$/.test(text)) return fallback;
  const ms = Number(text);
  return Number.isSafeInteger(ms) ? ms : fallback;
}

/** The Host's own housekeeping on its link to this child: it says nothing about whether anyone uses the Pickle. */
const HOST_HOUSEKEEPING_COMMANDS: ReadonlySet<string> = new Set([
  "registerAppCapabilities", "completePickleCompletion", "completePickleIdleRelease", "lendSessionLease", "returnSessionLease", "listLentSessionLeases", "listOwnedSessions",
]);
/** A child started for one of these exists to create the Pickle, so the Pickle is not a mere view target. */
const CREATING_COMMANDS: ReadonlySet<string> = new Set(["createEmptyPickleSession", "createPickleFromHandoff", "duplicatePickleSession"]);
/** Runtime events that report nothing happening in the Pickle. Pi's idle cache warming sends `prompt_cache`. */
const QUIET_RUNTIME_EVENTS: ReadonlySet<RuntimeEvent["type"]> = new Set(["context_usage", "log", "prompt_cache"]);

export interface ChildIdleReleaseDeps {
  sessionId: string;
  interactedMs: number;
  viewOnlyMs: number;
  /** The first reason the child must stay up (`idleReleaseBlocker`). */
  blocker(): string | undefined;
  /** Asks the Host. Resolves with its decision; rejects when it does not answer in time. */
  requestRelease(request: { sessionId: string; quietMs: number; viewedOnly: boolean }): Promise<boolean>;
  /** Fences the session and tears its runtime down in one synchronous turn from the call; the process exits once the reply is written. */
  commitRelease(): Promise<void>;
  now?: () => number;
}

/** What the server hands every parsed command to, and asks to commit an approved release. */
export interface ChildIdleReleasePort {
  noteCommand(command: { type: string; sessionId?: string }): void;
  commit(): Promise<void>;
}

/**
 * The idle clock of a Pickle child (child mode only). The child asks the Host to release it once its Pickle has been quiet for
 * `interactedMs` (a turn ran in it, or it was started to create the Pickle) or `viewOnlyMs` (a view or a hint woke it).
 * Quiet means no externally triggered activity: a command for this session, an event of its Pi runtime, the start or end of its
 * completion forward. The daemon's own writes (a title refresh, a scheduled-message projection, a recovery commit) are not
 * activity, or a child would stay up forever on its own bookkeeping.
 *
 * The timer is re-armed by every activity. When it fires and the Pickle is not quiet by `blocker`, it waits another threshold.
 * The Host decides; an approval comes back as `completePickleIdleRelease`, whose handler calls `commit`.
 */
export class ChildIdleRelease implements ChildIdleReleasePort {
  private interacted = false;
  private activity = 0;
  private lastActivityAt: number;
  /** When the last request or refusal ended: the next check waits a threshold from there. */
  private lastCheckAt: number;
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  /** A request is out, or approved and not yet committed. */
  private requesting = false;
  private activityAtRequest = 0;
  private completionForwards = 0;

  constructor(private readonly deps: ChildIdleReleaseDeps) {
    this.lastActivityAt = this.now();
    this.lastCheckAt = this.lastActivityAt;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.lastActivityAt = this.lastCheckAt = this.now();
    this.arm();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** Whether the Pickle ran a turn in this child, or the child was started to create it. */
  get hasInteracted(): boolean { return this.interacted; }

  /** Anything for the Host's own housekeeping, or for another session, is not activity. */
  noteCommand(command: { type: string; sessionId?: string }): void {
    if (command.sessionId !== this.deps.sessionId || HOST_HOUSEKEEPING_COMMANDS.has(command.type)) return;
    if (CREATING_COMMANDS.has(command.type)) this.interacted = true;
    this.noteActivity();
  }

  noteRuntimeEvent(event: Pick<RuntimeEvent, "type"> & { status?: string }): void {
    if (QUIET_RUNTIME_EVENTS.has(event.type)) return;
    if (event.type === "status" && event.status === "running") this.interacted = true;
    this.noteActivity();
  }

  /** Wraps the forward of this Pickle's completion to the Host: both ends are activity, and it blocks a release while it runs. */
  async trackCompletionForward<T>(forward: () => Promise<T>): Promise<T> {
    this.completionForwards += 1;
    this.noteActivity();
    try {
      return await forward();
    } finally {
      this.completionForwards -= 1;
      this.noteActivity();
    }
  }

  completionForwardInFlight(): boolean { return this.completionForwards > 0; }

  private noteActivity(): void {
    this.activity += 1;
    this.lastActivityAt = this.now();
    if (this.running && !this.requesting) this.arm();
  }

  private threshold(): number { return this.interacted ? this.deps.interactedMs : this.deps.viewOnlyMs; }

  private now(): number { return this.deps.now?.() ?? Date.now(); }

  private arm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const threshold = this.threshold();
    if (!this.running || threshold <= 0) return;
    const due = Math.max(this.lastActivityAt, this.lastCheckAt) + threshold;
    this.timer = setTimeout(() => this.fire(), Math.max(0, due - this.now()));
    this.timer.unref();
  }

  private blocker(): string | undefined {
    return this.running ? this.deps.blocker() : "the daemon is shutting down";
  }

  private fire(): void {
    this.timer = undefined;
    const threshold = this.threshold();
    const now = this.now();
    if (!this.running || this.requesting || threshold <= 0) return;
    if (now - Math.max(this.lastActivityAt, this.lastCheckAt) < threshold) { this.arm(); return; }
    const reason = this.blocker();
    if (reason !== undefined) {
      this.lastCheckAt = now;
      logAgentd("idle release refused", { sessionId: this.deps.sessionId, reason });
      this.arm();
      return;
    }
    const request = { sessionId: this.deps.sessionId, quietMs: now - this.lastActivityAt, viewedOnly: !this.interacted };
    this.requesting = true;
    this.activityAtRequest = this.activity;
    logAgentd("idle release requested", { sessionId: request.sessionId, quietMs: request.quietMs, viewedOnly: request.viewedOnly ? 1 : 0 });
    this.deps.requestRelease(request).then(
      (approved) => { if (!approved) this.requestEnded("the Host denied it"); },
      (error: unknown) => this.requestEnded(`no answer from the Host: ${error instanceof Error ? error.message : String(error)}`),
    );
  }

  private requestEnded(reason: string): void {
    this.requesting = false;
    this.lastCheckAt = this.now();
    logAgentd("idle release refused", { sessionId: this.deps.sessionId, reason });
    this.arm();
  }

  /**
   * The Host approved. Frames already in the socket buffers are parsed first (one macrotask), then, in one synchronous turn, the
   * child checks that nothing happened since the request and that it is still quiet, and fences its session. A refusal throws, so
   * the Host gets an error reply and the child stays up.
   */
  async commit(): Promise<void> {
    if (!this.requesting) throw new ControlFailure("rejected", "No idle release was requested");
    await new Promise<void>((resolve) => setImmediate(resolve));
    const reason = this.activity !== this.activityAtRequest ? "the Pickle was used after the request" : this.blocker();
    if (reason !== undefined) {
      this.requestEnded(reason);
      throw new ControlFailure("rejected", `Idle release refused: ${reason}`);
    }
    try {
      await this.deps.commitRelease();
    } catch (error) {
      // A failure after the fence leaves a half torn-down process, which exits after the error reply; one before it changed nothing.
      if (error instanceof ControlFailure) this.requestEnded(error.message);
      throw error;
    }
    logAgentd("idle release committed", { sessionId: this.deps.sessionId });
  }
}
