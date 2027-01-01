/**
 * Which main-agent turn a messenger request is waiting on, and when the main
 * conversation is free for the next one (docs/remote-messenger-plan.md, "메인 대화").
 *
 * The gateway names the context of every message it sends (`main.send.contextId`),
 * and the daemon's `quickReply` and `mainTurnSettled` carry that id, so a reply
 * is matched to its request by id, never by timing. The watcher only reads
 * events; the channel owns the queue and the timers.
 */
import { PickyMessagePresentationSchema, type PickyMessagePresentation } from "../../protocol-message-presentation.js";
import { quickReplyEndsMainTurn } from "../main-conversation.js";

/** How a messenger request ended. */
export type MainTurnOutcome =
  /**
   * `failure`: the turn failed and `text` is the raw error, which the channel replaces with its own sentence,
   * after `unfinished`, what the agent had last written. */
  | { kind: "reply"; text: string; failure?: PickyMessagePresentation; unfinished?: string }
  | { kind: "noReply" }
  /** Another turn ended while this one ran: input on the Mac replaced it. */
  | { kind: "interrupted" }
  /** The main agent went quiet without ending this turn: someone stopped it on the Mac. */
  | { kind: "stoppedOnMac" };

/** A final reply of a turn no messenger request started (a Pickle or Task report, a Mac turn). */
export interface ForeignReply {
  contextId: string;
  text: string;
  failure?: PickyMessagePresentation;
  unfinished?: string;
  replyKind?: string;
}

export interface WatchResult {
  settled?: MainTurnOutcome;
  foreignReply?: ForeignReply;
  /** The main agent's activity was cleared while this request ran; check again after the grace period. */
  armIdleCheck?: boolean;
  /** Activity came back; drop a pending idle check. */
  disarmIdleCheck?: boolean;
  /** The event belongs to a turn (activity, a message, a reply, a question), not to some other main state. */
  turnEvent?: boolean;
  /** A turn was seen to end (a final reply or a final settle); the next one may start inside the agent at once. */
  turnEnded?: boolean;
}

/** Events that say something about a main turn. Anything else (task lists, titles) does not keep a turn alive. */
const TURN_EVENTS = new Set(["mainActivityUpdated", "mainMessageAppended", "quickReply", "mainTurnSettled", "mainExtensionUiRequested"]);

/** Without any main event for this long, an open turn that shows no activity is taken as over. */
export const MAIN_TURN_STALE_MS = 2 * 60 * 1000;

export class MainTurnWatcher {
  private activityVisible = false;
  /** A turn started (a user message, activity) and has not been seen to end. */
  private turnOpen = false;
  private lastEventMs = 0;
  private active?: { contextId: string; steps: string[] };
  /** The last step text of a turn nobody here waits for. */
  private foreignStep?: { contextId: string; text: string };

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** The main conversation can take a new message without cutting into a turn. */
  isIdle(): boolean {
    if (this.activityVisible) return false;
    if (!this.turnOpen) return true;
    return this.now() - this.lastEventMs > MAIN_TURN_STALE_MS;
  }

  /** The agent shows activity right now. */
  get activityShown(): boolean {
    return this.activityVisible;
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

  /** The turn was stopped from here (`/stop`): nothing of it is waited on any more. */
  abandon(): void {
    this.active = undefined;
    this.turnOpen = false;
  }

  /**
   * The idle check for a turn no messenger request started: its activity cleared
   * and no end came within the grace, so it was stopped on the Mac. True when
   * that closed the turn.
   */
  closeIfQuiet(): boolean {
    if (this.active || this.activityVisible || !this.turnOpen) return false;
    this.turnOpen = false;
    return true;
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
    if (!TURN_EVENTS.has(event.type)) return {};
    this.lastEventMs = this.now();
    return { ...this.observeTurn(event), turnEvent: true };
  }

  private observeTurn(event: { type: string; [key: string]: unknown }): WatchResult {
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
    return this.active || this.turnOpen ? { armIdleCheck: true } : {};
  }

  private observeReply(event: { [key: string]: unknown }): WatchResult {
    const contextId = typeof event.contextId === "string" ? event.contextId : "";
    const text = typeof event.text === "string" ? event.text : "";
    const final = event.isFinal !== false;
    const failure = PickyMessagePresentationSchema.safeParse(event.presentation).data;
    if (this.active && contextId === this.active.contextId) {
      if (!final) {
        if (text.trim()) this.active.steps.push(text);
        return {};
      }
      const unfinished = failure ? this.active.steps.at(-1) : undefined;
      this.active = undefined;
      this.turnOpen = false;
      return { settled: text.trim() ? { kind: "reply", text, ...(failure ? { failure } : {}), ...(unfinished ? { unfinished } : {}) } : { kind: "noReply" }, turnEnded: true };
    }
    return this.observeForeignReply({ contextId, text, final, failure, replyKind: typeof event.replyKind === "string" ? event.replyKind : undefined });
  }

  private observeForeignReply({ contextId, text, final, failure, replyKind }: { contextId: string; text: string; final: boolean; failure?: PickyMessagePresentation; replyKind?: string }): WatchResult {
    if (!final) {
      if (text.trim()) this.foreignStep = { contextId, text };
      return {};
    }
    this.turnOpen = false;
    const unfinished = failure && this.foreignStep?.contextId === contextId ? this.foreignStep.text : undefined;
    this.foreignStep = undefined;
    return {
      turnEnded: true,
      ...(this.active ? this.interrupt() : {}),
      ...(text.trim() ? { foreignReply: { contextId, text, ...(failure ? { failure } : {}), ...(unfinished ? { unfinished } : {}), ...(replyKind ? { replyKind } : {}) } } : {}),
    };
  }

  /** A turn that ended without a final reply of its own (empty, or only step texts). */
  private observeSettled(contextId: string): WatchResult {
    if (this.active && contextId === this.active.contextId) {
      const steps = this.active.steps;
      this.active = undefined;
      this.turnOpen = false;
      return { settled: steps.length > 0 ? { kind: "reply", text: steps.join("\n\n") } : { kind: "noReply" }, turnEnded: true };
    }
    this.turnOpen = false;
    return { turnEnded: true, ...(this.active ? this.interrupt() : {}) };
  }

  private interrupt(): WatchResult {
    this.active = undefined;
    return { settled: { kind: "interrupted" } };
  }
}
