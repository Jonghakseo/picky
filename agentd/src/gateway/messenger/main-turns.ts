/**
 * Which main-agent turn a messenger request is waiting on, and when the main
 * conversation is free for the next one (docs/remote-messenger-plan.md, "메인 대화").
 *
 * The gateway names the context of every message it sends (`main.send.contextId`),
 * and the daemon's `quickReply` and `mainTurnSettled` carry that id, so a reply
 * is matched to its request by id, never by timing. The watcher only reads
 * events; the channel owns the queue and the timers.
 */
import { quickReplyEndsMainTurn } from "../main-conversation.js";

/** How a messenger request ended. */
export type MainTurnOutcome =
  | { kind: "reply"; text: string }
  | { kind: "noReply" }
  /** Another turn ended while this one ran: input on the Mac replaced it. */
  | { kind: "interrupted" }
  /** The main agent went quiet without ending this turn: someone stopped it on the Mac. */
  | { kind: "stoppedOnMac" };

/** A final reply of a turn no messenger request started (a Pickle or Task report, a Mac turn). */
export interface ForeignReply {
  contextId: string;
  text: string;
  replyKind?: string;
}

export interface WatchResult {
  settled?: MainTurnOutcome;
  foreignReply?: ForeignReply;
  /** The main agent's activity was cleared while this request ran; check again after the grace period. */
  armIdleCheck?: boolean;
  /** Activity came back; drop a pending idle check. */
  disarmIdleCheck?: boolean;
}

/** Without any main event for this long, an open turn that shows no activity is taken as over. */
export const MAIN_TURN_STALE_MS = 2 * 60 * 1000;

export class MainTurnWatcher {
  private activityVisible = false;
  /** A turn started (a user message, activity) and has not been seen to end. */
  private turnOpen = false;
  private lastEventMs = 0;
  private active?: { contextId: string; steps: string[] };

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** The main conversation can take a new message without cutting into a turn. */
  isIdle(): boolean {
    if (this.activityVisible) return false;
    if (!this.turnOpen) return true;
    return this.now() - this.lastEventMs > MAIN_TURN_STALE_MS;
  }

  get activeContextId(): string | undefined {
    return this.active?.contextId;
  }

  /** The request's message is on its way; its turn is the one to watch from now on. */
  begin(contextId: string): void {
    this.active = { contextId, steps: [] };
    this.turnOpen = true;
    this.lastEventMs = this.now();
  }

  /** The request ended without a turn event (send failed, `/stop`, the link dropped). */
  forget(): void {
    this.active = undefined;
  }

  /** Called when the idle check fires: still quiet, so the turn is over without a word. */
  idleCheck(): MainTurnOutcome | undefined {
    if (!this.active || this.activityVisible) return undefined;
    this.active = undefined;
    this.turnOpen = false;
    return { kind: "stoppedOnMac" };
  }

  /** The Host link dropped or came back: nothing seen before says anything about now. */
  reset(): void {
    this.activityVisible = false;
    this.turnOpen = false;
  }

  observe(event: { type: string; [key: string]: unknown }): WatchResult {
    this.lastEventMs = this.now();
    switch (event.type) {
      case "mainActivityUpdated":
        return this.observeActivity(event.activity !== undefined && event.activity !== null);
      case "mainMessageAppended":
        if ((event.message as { role?: string } | undefined)?.role === "user") this.turnOpen = true;
        return {};
      case "quickReply":
        return quickReplyEndsMainTurn(event) ? this.observeReply(event) : {};
      case "mainTurnSettled":
        return event.isFinal === true ? this.observeSettled(typeof event.contextId === "string" ? event.contextId : "") : {};
      default:
        return {};
    }
  }

  private observeActivity(visible: boolean): WatchResult {
    this.activityVisible = visible;
    if (visible) {
      this.turnOpen = true;
      return { disarmIdleCheck: true };
    }
    return this.active ? { armIdleCheck: true } : {};
  }

  private observeReply(event: { [key: string]: unknown }): WatchResult {
    const contextId = typeof event.contextId === "string" ? event.contextId : "";
    const text = typeof event.text === "string" ? event.text : "";
    const final = event.isFinal !== false;
    if (this.active && contextId === this.active.contextId) {
      if (!final) {
        if (text.trim()) this.active.steps.push(text);
        return {};
      }
      this.active = undefined;
      this.turnOpen = false;
      return { settled: text.trim() ? { kind: "reply", text } : { kind: "noReply" } };
    }
    if (!final) return {};
    this.turnOpen = false;
    const replyKind = typeof event.replyKind === "string" ? event.replyKind : undefined;
    return {
      ...(this.active ? this.interrupt() : {}),
      ...(text.trim() ? { foreignReply: { contextId, text, ...(replyKind ? { replyKind } : {}) } } : {}),
    };
  }

  /** A turn that ended without a final reply of its own (empty, or only step texts). */
  private observeSettled(contextId: string): WatchResult {
    if (this.active && contextId === this.active.contextId) {
      const steps = this.active.steps;
      this.active = undefined;
      this.turnOpen = false;
      return { settled: steps.length > 0 ? { kind: "reply", text: steps.join("\n\n") } : { kind: "noReply" } };
    }
    this.turnOpen = false;
    return this.active ? this.interrupt() : {};
  }

  private interrupt(): WatchResult {
    this.active = undefined;
    return { settled: { kind: "interrupted" } };
  }
}
