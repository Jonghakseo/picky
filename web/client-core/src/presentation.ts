import type { HostFrame } from "./host/host-client";
import type { Log } from "./log";
import type { PresentationEvent, PresentationState } from "./page/protocol";
import { isOfRemoteTurn } from "./voice/host-inputs";

/** What the main agent says and draws on the screen. All but the last two reach only a desktop client. */
const PRESENTED_TYPES: ReadonlySet<string> = new Set<PresentationEvent["event"]["type"]>([
  "pointerOverlayRequested",
  "annotationOverlayRequested",
  "mainNarrationChunk",
  "mainVisualNarrationSegmentPrepared",
  "mainVisualNarrationSegmentSentence",
  "mainVisualNarrationSegmentCommitted",
  "quickReply",
  "mainTurnSettled",
]);
/** A long answer is some hundred sentences. */
const MAX_WAITING = 1_000;

/**
 * Narration and overlay events in the order the Host sent them, each held until the presenter took it. One that nobody took in
 * time is dropped: a sentence or a pointer that comes late says something about a screen that is gone.
 */
export class Presentation {
  private attached = false;
  private events: Array<PresentationEvent & { expires: number }> = [];
  private seq = 0;
  private timer?: NodeJS.Timeout;

  constructor(private readonly acknowledgeMs: number, private readonly onChanged: () => void, private readonly log: Log) {}

  state(): PresentationState {
    return { attached: this.attached, events: this.events.map(({ seq, event }) => ({ seq, event })) };
  }

  setAttached(attached: boolean): void {
    this.attached = attached;
    if (!attached) this.drop(this.events.length, "the presenter left");
    this.onChanged();
  }

  /** Also takes frames other parts of client-core read (`quickReply`). What a phone or a messenger asked for is not for this screen. */
  receive(frame: HostFrame): void {
    if (!this.attached || !PRESENTED_TYPES.has(frame.type) || isOfRemoteTurn(frame)) return;
    const { id: _id, protocolVersion: _version, timestamp: _timestamp, ...event } = frame;
    this.events.push({ seq: (this.seq += 1), event: event as PresentationEvent["event"], expires: Date.now() + this.acknowledgeMs });
    this.drop(this.events.length - MAX_WAITING, "too many wait");
    this.schedule();
    this.onChanged();
  }

  acknowledge(through: number): void {
    this.events = this.events.filter(({ seq }) => seq > through);
    this.schedule();
    this.onChanged();
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  private expire(): void {
    const now = Date.now();
    this.drop(this.events.filter(({ expires }) => expires <= now).length, "nobody took them");
    this.schedule();
    this.onChanged();
  }

  private drop(count: number, reason: string): void {
    if (count <= 0) return;
    this.events = this.events.slice(count);
    this.log("presentation events dropped", { count, reason });
  }

  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const first = this.events[0];
    if (first) this.timer = setTimeout(() => this.expire(), Math.max(first.expires - Date.now(), 0) + 1);
  }
}
