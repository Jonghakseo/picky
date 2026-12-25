/**
 * Sends the Host what was said while a meeting records, so that it can look for promises in it (`PickyMeetingLiveTextBatcher`,
 * `startLiveTextReporting`): about every two minutes, sooner when the user talks much, each settled line once.
 */
import type { Clock } from "../voice/ports";
import type { TrackSpeaker } from "./types";

export interface LiveLine {
  /** Grows with every line of a recording. */
  readonly id: number;
  readonly atMs: number;
  readonly speaker?: TrackSpeaker;
  readonly text: string;
  /** False while the recognizer may still change it. */
  readonly isFinal: boolean;
}
export type ReportedLine = Pick<LiveLine, "atMs" | "speaker" | "text">;

const CHECK_SECONDS = 20;
const INTERVAL_SECONDS = 120;
/** The live view keeps 50 lines; they go out before one falls off its end. */
const EARLY_LINES = 40;
/** What the Host takes in one report. */
const MAXIMUM_LINES = 400;
const MAXIMUM_CHARACTERS = 2_000;

export interface LiveTextOptions {
  readonly clock: Clock;
  /** The lines the live view has now, oldest first. */
  lines(): readonly LiveLine[];
  /** "Find action candidates during meetings". Off, the lines wait, so turning it on starts from those still in the view. */
  isWanted(): boolean;
  report(lines: readonly ReportedLine[]): void;
}

/** Starts with the recording. Returns how to end it. */
export function reportLiveText({ clock, lines, isWanted, report }: LiveTextOptions): () => void {
  let reportedId = -1;
  let reportedAt = clock.now();
  const check = (): void => {
    stop = clock.after(CHECK_SECONDS, check);
    if (!isWanted()) return;
    const waiting = lines().filter(({ id, isFinal }) => isFinal && id > reportedId);
    const newest = waiting.at(-1);
    if (!newest || (clock.now() - reportedAt < INTERVAL_SECONDS && waiting.length < EARLY_LINES)) return;
    reportedId = newest.id;
    reportedAt = clock.now();
    report(waiting.slice(-MAXIMUM_LINES).map(({ atMs, speaker, text }) => ({ atMs, ...(speaker ? { speaker } : {}), text: text.slice(0, MAXIMUM_CHARACTERS).replace(/[\uD800-\uDBFF]$/, "") })));
  };
  let stop = clock.after(CHECK_SECONDS, check);
  return () => stop();
}
