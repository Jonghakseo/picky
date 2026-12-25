/**
 * Counts the audio sent to Groq, so that meetings never take what dictation needs (`PickyGroqAudioBudget`). The limits are the user's
 * whole account's (7,200 s an hour, 28,800 s a day on the free plan) and Groq does not say what is left, so Picky keeps its own tally,
 * dictation included, in the file the Mac app uses too. A meeting may use 4,800 s of any hour and 21,600 s of any day.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomicSync } from "@src/platform/atomic-file";
import { errorMessage, type Log } from "../log";

export type AudioUse = "dictation" | "meeting";
interface Entry {
  readonly at: number;
  readonly seconds: number;
  readonly kind: AudioUse;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const MEETING_SHARE = { hour: 4_800, day: 21_600 };
const TOTAL = { hour: 7_200, day: 28_800 };
/** Groq bills no request for less. */
const MINIMUM_BILLED_SECONDS = 10;

export const billedSeconds = (audioSeconds: number): number => Math.max(MINIMUM_BILLED_SECONDS, audioSeconds);
export const groqUsageFile = (supportDir: string): string => join(supportDir, "Groq", "audio-usage.json");

export class GroqAudioBudget {
  private entries: Entry[];

  constructor(private readonly file: string, private readonly log: Log, now = new Date()) {
    this.entries = read(file).filter(({ at }) => at > now.getTime() - DAY_MS);
  }

  /** Audio that Groq took. `seconds`: what it bills. */
  record(seconds: number, kind: AudioUse, now: Date): void {
    if (!(seconds > 0)) return;
    const at = now.getTime();
    this.entries = [...this.entries, { at, seconds, kind }].filter((entry) => entry.at > at - DAY_MS);
    this.save();
  }

  /** The seconds a meeting may send now. */
  meetingRoom(now: Date): number {
    const at = now.getTime();
    const used = (span: number, kind?: AudioUse): number => this.entries
      .filter((entry) => entry.at <= at && at - entry.at < span && (kind === undefined || entry.kind === kind))
      .reduce((sum, { seconds }) => sum + seconds, 0);
    return Math.max(0, Math.min(MEETING_SHARE.hour - used(HOUR_MS, "meeting"), MEETING_SHARE.day - used(DAY_MS, "meeting"), TOTAL.hour - used(HOUR_MS), TOTAL.day - used(DAY_MS)));
  }

  /** When a meeting may first send that much in one request; undefined when waiting never makes it fit. */
  meetingTimeFor(seconds: number, now: Date): Date | undefined {
    if (seconds > Math.min(MEETING_SHARE.hour, MEETING_SHARE.day)) return undefined;
    // There is more room only once an entry leaves the hour or the day.
    const moments = this.entries.flatMap(({ at }) => [at + HOUR_MS, at + DAY_MS]).filter((at) => at > now.getTime()).sort((left, right) => left - right);
    return [now, ...moments.map((at) => new Date(at))].find((moment) => this.meetingRoom(moment) >= seconds);
  }

  private save(): void {
    // The Mac app reads times without fractions only.
    const entries = this.entries.map(({ at, seconds, kind }) => ({ kind, seconds, time: new Date(at).toISOString().replace(/\.\d+Z$/, "Z") }));
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileAtomicSync(this.file, JSON.stringify({ entries }), { temporaryPath: `${this.file}.${process.pid}.tmp` });
    } catch (error) {
      // It only counts less exactly after a restart; nothing is held back for it.
      this.log("Groq usage could not be saved", { error: errorMessage(error) });
    }
  }
}

function read(file: string): Entry[] {
  try {
    const { entries } = JSON.parse(readFileSync(file, "utf8")) as { entries: { time: string; seconds: number; kind: AudioUse }[] };
    return entries.map(({ time, seconds, kind }) => ({ at: Date.parse(time), seconds, kind }));
  } catch {
    return [];
  }
}
