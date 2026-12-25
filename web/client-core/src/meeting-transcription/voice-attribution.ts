/**
 * Puts the diarizer's voices on a finished transcript (`PickyMeetingVoiceAttribution`). A line with timed words is split where the voice
 * changes; one without takes the voice it overlaps most. When exactly one voice is mostly on the microphone and another mostly on the
 * system's track, that one is the user: its lines read `me` without a number. The others are numbered in the order first heard.
 */
import type { TimedWord, TranscribedLine, VoiceTurn } from "./types";

/** A shorter stretch inside a line joins its neighbour, so a word of crosstalk does not cut a sentence. */
const SHORTEST_TURN_MS = 1_000;
/** A word outside every turn takes the nearest one within this distance. */
const NEAREST_TURN_MS = 1_000;

export function attributeVoices(turns: readonly VoiceTurn[], lines: readonly TranscribedLine[]): readonly TranscribedLine[] {
  if (turns.length === 0) return lines;
  const inOrder = [...turns].sort((left, right) => left.startMs - right.startMs);
  return numbered(lines.flatMap((line) => split(line, inOrder)));
}

/** Words next to each other with one voice. */
interface Run {
  readonly words: readonly TimedWord[];
  readonly voice: number | undefined;
}
const lengthOf = ({ words }: Run): number => words.at(-1)!.endMs - words[0]!.startMs;

function split(line: TranscribedLine, turns: readonly VoiceTurn[]): TranscribedLine[] {
  const { words = [] } = line;
  if (words.length === 0) return [{ ...line, voice: voiceBetween(line.startMs, line.endMs, turns) }];
  const heard = words.map(({ startMs, endMs }) => voiceBetween(startMs, endMs, turns));
  // A word between two turns keeps the voice before it, and at the start of the line the one after it.
  const first = heard.find((voice) => voice !== undefined);
  let voice = first;
  const runs = absorbed(joined(words.map((word, index) => ({ words: [word], voice: voice = heard[index] ?? voice }))));
  if (runs.length === 1) return [{ ...line, voice: runs[0]!.voice }];
  return runs.flatMap((run) => {
    const text = run.words.map((word) => word.text).join("").trim();
    if (text === "") return [];
    return [{ ...line, startMs: run.words[0]!.startMs, endMs: run.words.at(-1)!.endMs, voice: run.voice, text, words: run.words }];
  });
}

function joined(runs: readonly Run[]): Run[] {
  const result: Run[] = [];
  for (const run of runs) {
    const last = result.at(-1);
    if (last && last.voice === run.voice) result[result.length - 1] = { words: [...last.words, ...run.words], voice: run.voice };
    else result.push(run);
  }
  return result;
}

/** Folds the shortest run under the limit into its longer neighbour until none is left. */
function absorbed(runs: Run[]): Run[] {
  while (runs.length > 1) {
    const short = runs.filter((run) => lengthOf(run) < SHORTEST_TURN_MS);
    if (short.length === 0) break;
    const index = runs.indexOf(short.reduce((least, run) => (lengthOf(run) < lengthOf(least) ? run : least)));
    const [before, after] = [runs[index - 1], runs[index + 1]];
    const { voice } = before && (!after || lengthOf(before) >= lengthOf(after)) ? before : after!;
    runs = joined(runs.map((run, at) => (at === index ? { ...run, voice } : run)));
  }
  return runs;
}

function voiceBetween(startMs: number, endMs: number, turns: readonly VoiceTurn[]): number | undefined {
  const overlap = new Map<number, number>();
  for (const turn of turns) {
    if (turn.startMs >= endMs || turn.endMs <= startMs) continue;
    overlap.set(turn.voice, (overlap.get(turn.voice) ?? 0) + Math.min(turn.endMs, endMs) - Math.max(turn.startMs, startMs));
  }
  const [most] = [...overlap].sort(([left, long], [right, longer]) => longer - long || left - right);
  if (most) return most[0];
  const middle = Math.trunc((startMs + endMs) / 2);
  const distance = (turn: VoiceTurn): number => Math.max(turn.startMs - middle, middle - turn.endMs, 0);
  const nearest = turns.reduce((best, turn) => (distance(turn) < distance(best) ? turn : best));
  return distance(nearest) <= NEAREST_TURN_MS ? nearest.voice : undefined;
}

function numbered(lines: readonly TranscribedLine[]): TranscribedLine[] {
  /** By voice: how much longer it was on the microphone than on the system's track. */
  const onMic = new Map<number, number>();
  for (const { voice, speaker, startMs, endMs } of lines) {
    if (voice === undefined) continue;
    const length = Math.max(1, endMs - startMs);
    onMic.set(voice, (onMic.get(voice) ?? 0) + (speaker === "me" ? length : speaker === "them" ? -length : 0));
  }
  const mostlyMic = [...onMic].filter(([, balance]) => balance > 0);
  // In a room around one microphone nobody is on the other track, so nothing tells who the user is.
  const isCall = mostlyMic.length === 1 && [...onMic.values()].some((balance) => balance < 0);
  const user = isCall ? mostlyMic[0]![0] : undefined;

  const numbers = new Map<number, number>();
  for (const { voice } of [...lines].sort((left, right) => left.startMs - right.startMs)) {
    if (voice !== undefined && voice !== user && !numbers.has(voice)) numbers.set(voice, numbers.size + 1);
  }
  return lines.map((line) => {
    const { voice } = line;
    if (voice === undefined) return line;
    return { ...line, voice: numbers.get(voice), ...(isCall ? { speaker: voice === user ? "me" as const : "them" as const } : {}) };
  });
}
