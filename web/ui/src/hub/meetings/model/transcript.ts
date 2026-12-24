/** Lines, voices, runs and find marks of a transcript (`PickyHubMeetingsPresentation`). */
import { t } from "../../../i18n";
import type { MeetingAction, MeetingAttendee, MeetingSegment, MeetingSummary, MeetingTranscriptRun, MeetingVoiceName } from "../types";
import { attendeeLabel } from "./detail";
import { clock } from "./format";

/** The text without case and accents, and where each of its units stands in the original. */
function folded(text: string): { text: string; at: number[] } {
  let [result, index] = ["", 0];
  const at: number[] = [];
  for (const character of text) {
    // Latin accents only: taking a Hangul syllable apart would find one inside another.
    const plain = character.normalize("NFD").replace(/[\u0300-\u036f]/g, "").normalize("NFC").toLowerCase();
    for (let unit = 0; unit < plain.length; unit += 1) at.push(index);
    result += plain;
    index += character.length;
  }
  at.push(text.length);
  return { text: result, at };
}

export function matchRanges(text: string, query: string): [start: number, end: number][] {
  const wanted = folded(query.trim()).text;
  if (wanted === "") return [];
  const { text: hay, at } = folded(text);
  const ranges: [number, number][] = [];
  for (let found = hay.indexOf(wanted); found >= 0; found = hay.indexOf(wanted, found + wanted.length)) ranges.push([at[found]!, at[found + wanted.length]!]);
  return ranges;
}
const contains = (segment: MeetingSegment, query: string): boolean => matchRanges(segment.text, query).length > 0;
/** Lines with the words, not how often they stand there. */
export const matchCount = (segments: readonly MeetingSegment[], query: string): number => segments.filter((segment) => contains(segment, query)).length;
/** Where those lines start, as shares of the recording. */
export function hitMarks(segments: readonly MeetingSegment[], query: string, durationMs: number): number[] {
  if (durationMs <= 0) return [];
  return [...new Set(segments.filter((segment) => contains(segment, query)).map(({ startMs }) => Math.min(1, startMs / durationMs)))];
}

export const unclearCount = (segments: readonly MeetingSegment[]): number => segments.filter(({ suspect }) => suspect).length;
/** The lines on screen. Marks, tags and the line to scroll to count in this list. */
export const listedSegments = (segments: readonly MeetingSegment[], showsUnclear: boolean): readonly MeetingSegment[] => (showsUnclear ? segments : segments.filter(({ suspect }) => !suspect));

/** The last line that began by then, or -1. */
function lastStarted(segments: readonly MeetingSegment[], at: number): number {
  let index = segments.length - 1;
  while (index >= 0 && segments[index]!.startMs > at) index -= 1;
  return index;
}

/** Each action by the line that holds its evidence, or the last one before it. */
export function actionTags(segments: readonly MeetingSegment[], actions: readonly MeetingAction[]): Map<number, MeetingAction[]> {
  const tags = new Map<number, MeetingAction[]>();
  for (const action of actions) {
    const at = action.evidenceMs;
    if (at === undefined) continue;
    const inside = segments.findIndex(({ startMs, endMs }) => startMs <= at && at < endMs);
    const index = inside >= 0 ? inside : lastStarted(segments, at);
    if (index >= 0) tags.set(index, [...(tags.get(index) ?? []), action]);
  }
  return tags;
}
/** The line a link or a search hit points at. */
export function lineAt(segments: readonly MeetingSegment[], startMs: number): number | undefined {
  const exact = segments.findIndex((segment) => segment.startMs === startMs);
  const index = exact >= 0 ? exact : lastStarted(segments, startMs);
  return index < 0 ? undefined : index;
}

export const longestPosition = (durationMs: number | undefined, segments: readonly MeetingSegment[]): number => segments.reduce((longest, { endMs }) => Math.max(longest, endMs), durationMs ?? 0);
export const playerLabel = (positionMs: number, durationMs: number): string => `${clock(positionMs, durationMs)} / ${clock(durationMs, durationMs)}`;

export const isVoiceNamed = (voice: MeetingVoiceName | undefined): boolean => Boolean(voice?.me) || (voice?.name ?? "").trim() !== "";
export const voiceNameOf = (run: MeetingTranscriptRun | undefined, voice: number | undefined): MeetingVoiceName | undefined => run?.voiceNames?.find((entry) => entry.voice === voice);
export const hasUnnamedVoice = (segments: readonly MeetingSegment[], run: MeetingTranscriptRun): boolean => segments.some(({ voice }) => voice !== undefined && !isVoiceNamed(voiceNameOf(run, voice)));
/** The attendees other than the user, each once. */
export const voiceNameChoices = (attendees: readonly MeetingAttendee[]): string[] => [...new Set(attendees.filter(({ self }) => !self).map(attendeeLabel).filter((label) => label !== ""))];
/** A name goes into the notes when the voice is one of the run they are written from. */
export const namingRewritesNotes = ({ status, visibleRunId }: MeetingSummary, runId: string): boolean => runId === visibleRunId && (status === "ready" || status === "failed" || status === "summarizing");

export function speakerLabel({ speaker, voice }: MeetingSegment, name: MeetingVoiceName | undefined): string | undefined {
  if (voice !== undefined) return name?.me ? t("hub.meetings.speaker.me") : name?.name || t("hub.meetings.speaker.voice", voice);
  return speaker && t(speaker === "me" ? "hub.meetings.speaker.me" : "hub.meetings.speaker.them");
}

const newest = (runs: readonly MeetingTranscriptRun[]): MeetingTranscriptRun | undefined => runs.reduce<MeetingTranscriptRun | undefined>((best, run) => (!best || Date.parse(run.createdAt) > Date.parse(best.createdAt) ? run : best), undefined);
export const finishedRuns = (runs: readonly MeetingTranscriptRun[]): MeetingTranscriptRun[] => runs.filter(({ state }) => state === "done").sort((one, other) => Date.parse(other.createdAt) - Date.parse(one.createdAt));
/** The one the user picked, else the meeting's own, else the newest finished one. */
export function shownRun(runs: readonly MeetingTranscriptRun[], picked: string | undefined, visible: string | undefined): MeetingTranscriptRun | undefined {
  return runs.find(({ id }) => id === picked) ?? runs.find(({ id }) => id === visible) ?? finishedRuns(runs)[0];
}
/** The newest run, while it is not a finished one. */
export function openRun(runs: readonly MeetingTranscriptRun[]): MeetingTranscriptRun | undefined {
  const last = newest(runs);
  return last?.state === "done" ? undefined : last;
}
