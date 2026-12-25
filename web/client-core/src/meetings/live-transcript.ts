/** What the dock and the card show while a meeting records (`PickyMeetingLiveTranscript`, `PickyMeetingLiveTextBatcher`). The recording never depends on it. */
import type { RecorderEvent } from "./ports";

export interface LiveLine {
  readonly id: number;
  readonly speaker?: "me" | "them";
  readonly text: string;
  /** False while the recognizer may still change the words. */
  readonly isFinal: boolean;
  readonly atMs: number;
}
export type LiveHealth = "listening" | "stalled" | "silent" | "unavailable";

const MAX_LINES = 50;
/** No text, or no sound, for this long. */
const PATIENCE_SECONDS = 20;
/** Louder is speech, not the noise of a room. */
const AUDIBLE_DB = -45;
/** A longer pause ends a stretch of sound; the next one waits for its text anew. */
const SPEECH_GAP_SECONDS = 5;

export class LiveTranscript {
  lines: readonly LiveLine[] = [];
  elapsedMs = 0;
  private nextId = 0;
  private isUnavailable = false;
  private quietFrom: number;
  private audibleAt?: number;
  private audibleSince?: number;

  constructor(private readonly now: () => number) {
    this.quietFrom = now();
  }

  get health(): LiveHealth {
    if (this.isUnavailable) return "unavailable";
    const now = this.now();
    if (now - (this.audibleAt ?? this.quietFrom) >= PATIENCE_SECONDS) return "silent";
    const isSounding = this.audibleAt !== undefined && now - this.audibleAt <= SPEECH_GAP_SECONDS;
    return isSounding && this.audibleSince !== undefined && now - this.audibleSince >= PATIENCE_SECONDS ? "stalled" : "listening";
  }

  /** A pause ends the feed, so the waiting starts again. */
  resumed(): void {
    this.quietFrom = this.now();
    this.audibleAt = undefined;
    this.audibleSince = undefined;
  }

  receive(event: Exclude<RecorderEvent, { type: "stopped" }>): void {
    switch (event.type) {
      case "elapsed": this.elapsedMs = event.ms; return;
      case "liveUnavailable": this.isUnavailable = true; return;
      case "level": return this.heard(event.db);
      case "text": return this.write(event);
    }
  }

  private heard(db: number): void {
    if (db <= AUDIBLE_DB) return;
    const now = this.now();
    if (this.audibleSince === undefined || this.audibleAt === undefined || now - this.audibleAt > SPEECH_GAP_SECONDS) this.audibleSince = now;
    this.audibleAt = now;
  }

  private write({ text, isFinal, speaker }: Extract<RecorderEvent, { type: "text" }>): void {
    const words = text.trim();
    if (words === "") return;
    this.audibleSince = undefined;
    const last = this.lines.at(-1);
    const isSame = last !== undefined && !last.isFinal;
    const line: LiveLine = { ...(isSame ? { id: last.id, atMs: last.atMs } : { id: this.nextId++, atMs: Math.round(this.elapsedMs) }), text: words, isFinal, ...(speaker ? { speaker } : {}) };
    this.lines = [...(isSame ? this.lines.slice(0, -1) : this.lines), line].slice(-MAX_LINES);
  }
}

const REPORT_SECONDS = 120;
/** Reported earlier, before the oldest lines leave the list. */
const EARLY_LINES = 40;
const MAX_TEXT_CHARS = 2_000;

/** Which settled lines the Host gets next, to look for promises in. */
export class LiveTextBatches {
  private lastLine = -1;

  constructor(private reportedAt: number) {}

  next(lines: readonly LiveLine[], now: number): { atMs: number; speaker?: "me" | "them"; text: string }[] | undefined {
    const waiting = lines.filter(({ id, isFinal }) => isFinal && id > this.lastLine);
    if (waiting.length === 0 || (now - this.reportedAt < REPORT_SECONDS && waiting.length < EARLY_LINES)) return undefined;
    this.lastLine = waiting.at(-1)!.id;
    this.reportedAt = now;
    return waiting.map(({ atMs, speaker, text }) => ({ atMs, text: text.slice(0, MAX_TEXT_CHARS), ...(speaker ? { speaker } : {}) }));
  }
}
