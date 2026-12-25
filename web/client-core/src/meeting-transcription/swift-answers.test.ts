/**
 * The transcription rules against the answers of the Mac app's own code (`contracts/meeting-transcription/swift-answers.json`, recorded
 * by `scripts/meeting-transcription-fixture/run.sh`).
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { silentLog } from "../log";
import { LONGEST_CHUNK_SECONDS, planChunks, spellingPrompt } from "./chunk-planner";
import { GroqAudioBudget, type AudioUse } from "./groq-budget";
import { readVerboseAnswer } from "./groq-client";
import { finishedThroughMs, planSignature } from "./groq-progress";
import { louderSpeaker } from "./levels";
import type { TimedWord, TrackSpeaker, TranscribedLine, VoiceTurn } from "./types";
import { attributeVoices } from "./voice-attribution";

interface Cases {
  plans: { stretches: [number, number][]; longest: number | null }[];
  voices: { lines: { startMs: number; endMs: number; speaker: TrackSpeaker | null; suspect: boolean; text: string; words: TimedWord[] }[]; turns: VoiceTurn[] }[];
  budgets: { used: [number, number, AudioUse][]; now: number; seconds: number }[];
  vocabularies: string[][];
  verbose: { offset: number; seconds: number; body: object }[];
  progress: { plan: string[]; finishedChunks: number; ends: number[] }[];
  levels: { system: number | null; mic: number | null }[];
}
const { cases, answers } = JSON.parse(readFileSync(resolve(fileURLToPath(import.meta.url), "../../../../../contracts/meeting-transcription/swift-answers.json"), "utf8")) as { cases: Cases; answers: Record<keyof Cases, unknown[]> };

/** Every case that is answered otherwise, so that a failure names them all. */
function differences<Key extends keyof Cases>(key: Key, answer: (input: Cases[Key][number], index: number) => unknown): unknown[] {
  expect(cases[key].length).toBeGreaterThan(0);
  return cases[key].flatMap((input, index) => {
    const ours = answer(input as Cases[Key][number], index);
    return JSON.stringify(ours) === JSON.stringify(answers[key][index]) ? [] : [{ index, ours, swift: answers[key][index] }];
  });
}
const written = ({ startMs, endMs, speaker, voice, suspect, text }: TranscribedLine) => [startMs, endMs, speaker ?? null, voice ?? null, suspect, text];
const scratch = mkdtempSync(join(tmpdir(), "picky-groq-usage-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("what goes to Groq is what the Mac sends", () => {
  // parity: P18-018, P17-191
  it("in one piece when it fits, else cut at quiet points and without silence", () => {
    expect(differences("plans", ({ stretches, longest }) => planSignature(planChunks(stretches.flatMap(([frames, db]) => Array<number>(frames).fill(db)), longest ?? LONGEST_CHUNK_SECONDS)))).toEqual([]);
  });

  // parity: P17-192
  it("with the names it should spell, each once, as many as fit", () => {
    expect(differences("vocabularies", (vocabulary) => spellingPrompt(vocabulary) ?? null)).toEqual([]);
  });

  // parity: P17-187, P17-188
  it("only while the meetings' share of the hour and the day has room", () => {
    const start = 1_800_000_000_000;
    expect(differences("budgets", ({ used, now, seconds }, index) => {
      const budget = new GroqAudioBudget(join(scratch, `${index}.json`), silentLog, new Date(start));
      for (const [at, amount, kind] of used) budget.record(amount, kind, new Date(start + at * 1_000));
      const moment = new Date(start + now * 1_000);
      const room = budget.meetingRoom(moment);
      const resumesAt = budget.meetingTimeFor(seconds, moment);
      // Swift calls less than one billed request nothing.
      return { resumesAt: resumesAt ? (resumesAt.getTime() - start) / 1_000 : null, room: room < 10 ? 0 : room };
    })).toEqual([]);
  });
});

describe("what comes back means what it means on the Mac", () => {
  // parity: P18-030, P17-193
  it("lines at their place in the recording, those Whisper doubts marked", () => {
    expect(differences("verbose", ({ body, offset, seconds }) => readVerboseAnswer(JSON.stringify(body), offset, seconds).map(written))).toEqual([]);
  });

  // parity: P18-027
  it("finished up to the end of the last piece, or of the last line without a plan", () => {
    expect(differences("progress", ({ ends, ...progress }) => finishedThroughMs({ ...progress, model: "m", sentSeconds: 0, segments: ends.map((endMs) => ({ startMs: 0, endMs, text: "a", suspect: false })) }))).toEqual([]);
  });
});

describe("who speaks is who the Mac hears", () => {
  // parity: P18-038, P18-039, P18-040, P18-041, P18-042, P18-043
  it("by the voices, in rooms and on calls, with and without timed words", () => {
    expect(differences("voices", ({ lines, turns }) => attributeVoices(turns, lines.map(({ speaker, ...line }) => ({ ...line, ...(speaker ? { speaker } : {}) }))).map(written))).toEqual([]);
  });

  it("by the louder track", () => {
    expect(differences("levels", ({ system, mic }) => louderSpeaker(system ?? undefined, mic ?? undefined) ?? null)).toEqual([]);
  });
});
