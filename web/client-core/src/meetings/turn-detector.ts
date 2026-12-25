/** The time rules of a conversation (PickyConversationTiming.swift): where the user's words end in hands-free, and when nobody spoke for long. Seconds. */
import type { HeardResult } from "./ports";

/** A recognizer answers a breath or a key with a lone "." or "?", which is nothing said. */
export const hasWords = (text: string): boolean => /[\p{L}\p{M}\p{N}]/u.test(text);

const END_SILENCE = 1.2;
/** Words that never settle were lost by the recognizer. */
const ABANDON_AFTER = 8;
/** How long before its first result an utterance can have begun, where nothing settled. */
const LEAD_IN_MS = 1_500;

export interface HeardWords { readonly text: string; readonly startMs: number; readonly endMs: number }
/** Null: something was heard and no words came of it. Undefined: not over. */
export type TurnOutcome = HeardWords | null | undefined;

const least = (held: number | undefined, value: number): number => Math.min(held ?? value, value);

export class TurnDetector {
  isInProgress = false;
  hasUnsettled = false;
  /** What the user sees while speaking. */
  hearing = "";
  private settled: string[] = [];
  private activeAt = 0;
  private settledStart?: number;
  private unsettledStart?: number;
  private earliestStart = 0;
  private endMs?: number;

  /** True for the first sign of a new utterance. */
  observe({ text, isFinal, startMs, endMs, heardAtMs }: HeardResult, now: number): boolean {
    const words = hasWords(text) ? text.trim() : "";
    // An empty settled result only settles what was not.
    if (words === "" && !(isFinal && this.isInProgress)) return false;
    const began = !this.isInProgress;
    if (began) this.earliestStart = Math.max(0, heardAtMs - LEAD_IN_MS);
    this.isInProgress = true;
    this.activeAt = now;
    // An unsettled result begins where the last settled one ended, long before the user spoke.
    if (startMs !== undefined && isFinal && words !== "") this.settledStart = least(this.settledStart, startMs);
    if (startMs !== undefined && !isFinal) this.unsettledStart = least(this.unsettledStart, startMs);
    if (endMs !== undefined) this.endMs = Math.max(this.endMs ?? endMs, endMs);
    if (isFinal && words !== "") this.settled.push(words);
    this.hasUnsettled = !isFinal;
    this.hearing = [...this.settled, ...(isFinal ? [] : [words])].join(" ");
    return began;
  }

  /** Asked every 150 ms. */
  check(now: number): TurnOutcome {
    if (!this.isInProgress) return undefined;
    const quiet = now - this.activeAt;
    if (quiet < (this.hasUnsettled ? ABANDON_AFTER : END_SILENCE)) return undefined;
    return this.end(this.settled.join(" "));
  }

  /** The meeting pauses or ends: the settled words with their unsettled tail. */
  finishNow(): TurnOutcome {
    return this.isInProgress ? this.end(this.hearing) : undefined;
  }

  reset(): void {
    this.isInProgress = false;
    this.hasUnsettled = false;
    this.hearing = "";
    this.settled = [];
    this.settledStart = undefined;
    this.unsettledStart = undefined;
    this.endMs = undefined;
  }

  private end(text: string): HeardWords | null {
    const bounded = Math.min(Math.max(this.unsettledStart ?? this.earliestStart, this.earliestStart), this.endMs ?? Infinity);
    const startMs = this.settledStart ?? bounded;
    const outcome = text.trim() === "" ? null : { text: text.trim(), startMs, endMs: Math.max(startMs, this.endMs ?? startMs) };
    this.reset();
    return outcome;
  }
}

const SILENCE_LIMIT = 5 * 60;

/** Fires once when the user had the floor and nobody spoke for five minutes, and again only after something happened. */
export class SilenceClock {
  private hasFired = false;

  constructor(private quietSince: number) {}

  activity(now: number): void {
    this.quietSince = now;
    this.hasFired = false;
  }

  check(now: number, isQuiet: boolean): boolean {
    if (!isQuiet) {
      this.activity(now);
      return false;
    }
    if (this.hasFired || now - this.quietSince < SILENCE_LIMIT) return false;
    this.hasFired = true;
    return true;
  }
}
