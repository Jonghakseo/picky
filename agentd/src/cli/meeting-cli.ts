import type { Command } from "commander";
import type { z } from "zod";
import { readOptionalCliCallerContext } from "./caller-context.js";
import { AlarmTimeError, formatAlarmTime, parseAlarmAt } from "./alarm-time.js";
import { MeetingCommandResultEventSchema } from "../host/meeting-protocol.js";
import { MEETING_BRIEFING_INSTRUCTIONS_MAX_CHARS } from "../domain/meeting.js";
import { MEETING_MATERIAL_TEXT_MAX_CHARS, MEETING_MATERIAL_TITLE_MAX_CHARS, type MeetingMaterial } from "../domain/meeting-material.js";
import { MEETING_MEMO_MAX_CHARS } from "../domain/meeting-memo.js";
import type { PickyCliCallerContext } from "../domain/picky-cli-context.js";
import { parseMeetingOffset, parseMeetingReference } from "../domain/meeting-reference.js";
import type {
  MeetingAction,
  MeetingActionOwner,
  MeetingAttendee,
  MeetingDetail,
  MeetingEvent,
  MeetingSegment,
  MeetingSettings,
  MeetingSummary,
} from "../domain/meeting.js";
import { MEETING_SPEAKER_COUNT_MAX, meetingSegmentSpeakerLabel } from "../domain/meeting.js";
import { describeVirtualFeedback, describeVirtualMeeting, describeVirtualPersona, registerVirtualMeetingCommands } from "./meeting-virtual-cli.js";
import { resolvePathArgument } from "../platform/path-argument.js";

/** `picky meeting-*`: the input mistakes the CLI reports with exit code 64 before anything is sent. */
export class MeetingCliInputError extends Error {}

export type MeetingFrame = { type: string; [key: string]: unknown };
export type MeetingCommandResult = z.infer<typeof MeetingCommandResultEventSchema>;

const DEFAULT_GROQ_MODEL = "whisper-large-v3-turbo";
/** The `--kind` values of the builds before actions had owners. `--kind` is a hidden alias now, and each of them means the user's own. */
const LEGACY_ACTION_KINDS = ["draft", "pickle", "mine"];

// ---------------------------------------------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------------------------------------------

/** `apple`, `groq` (the default Groq model), or `groq:<model>`. */
export function parseMeetingTranscriber(value: string): string {
  const text = value.trim().toLowerCase();
  if (text === "apple") return "apple";
  if (text === "groq") return `groq:${DEFAULT_GROQ_MODEL}`;
  if (/^groq:[a-z0-9.\-]+$/.test(text)) return text;
  throw new MeetingCliInputError(`Invalid transcriber "${value}". Use apple, groq, or groq:<model>`);
}

const SINCE_PATTERN = /^(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m(?:in)?)?$/i;

/** `--since 3h`, `90m`, `2d`, `1h30m`: the time that long before `now`, as an ISO timestamp. */
export function parseMeetingSince(value: string, now: Date): string {
  const text = value.trim();
  const match = SINCE_PATTERN.exec(text);
  if (!text || !match || (match[1] === undefined && match[2] === undefined && match[3] === undefined)) {
    throw new MeetingCliInputError(`Invalid --since "${value}". Use minutes, hours, or days, such as 90m, 3h, or 2d`);
  }
  const minutes = Number(match[1] ?? 0) * 1440 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0);
  if (minutes <= 0) throw new MeetingCliInputError("--since must be at least one minute");
  return new Date(now.getTime() - minutes * 60_000).toISOString();
}

/** A time for an event or a recording: past times are fine because meetings are usually linked after they happen. */
export function parseMeetingTime(value: string, now: Date, flag: string, options: { allowPast?: boolean } = { allowPast: true }): Date {
  try {
    return parseAlarmAt(value, now, options);
  } catch (error) {
    if (error instanceof AlarmTimeError) throw new MeetingCliInputError(`${flag}: ${error.message}`);
    throw error;
  }
}

/** `04:12` (minutes:seconds) or `1:04:12`: a position in the recording, in milliseconds. */
export function parseRecordingOffset(value: string, flag: string): number {
  const ms = parseMeetingOffset(value);
  if (ms === undefined) throw new MeetingCliInputError(`Invalid ${flag} "${value}". Use mm:ss or h:mm:ss, such as 04:12`);
  return ms;
}

/** `Name` or `Name <email>`. */
export function parseMeetingAttendee(value: string): MeetingAttendee {
  const text = value.trim();
  const withEmail = /^(.*?)\s*<([^<>\s]+)>$/.exec(text);
  const name = (withEmail ? withEmail[1]! : text).trim();
  if (!name) throw new MeetingCliInputError(`Invalid --attendee "${value}". Use "Name" or "Name <email>"`);
  return withEmail ? { name, email: withEmail[2]! } : { name };
}

export function parseActionNumber(value: string): number {
  if (!/^\d+$/.test(value.trim()) || Number(value) < 1) throw new MeetingCliInputError(`Invalid action number "${value}". Use the number shown by meeting-actions`);
  return Number(value);
}

/** `--owner`: `me`, `unknown`, `other`, or a person's name (someone else, named). */
export function parseActionOwner(value: string): { owner: MeetingActionOwner; ownerName?: string } {
  const trimmed = value.trim();
  const word = trimmed.toLowerCase();
  if (word === "") throw new MeetingCliInputError("Empty --owner. Use me, unknown, other, or the person's name");
  if (word === "me" || word === "unknown" || word === "other") return { owner: word };
  if ([...trimmed].length > 100) throw new MeetingCliInputError("The owner's name is at most 100 characters");
  return { owner: "other", ownerName: trimmed };
}

function parseLegacyActionKind(value: string): { owner: MeetingActionOwner } {
  if (!LEGACY_ACTION_KINDS.includes(value.trim().toLowerCase())) throw new MeetingCliInputError(`Invalid --kind "${value}". Use --owner me, unknown, other, or a name`);
  return { owner: "me" };
}

function actionOwnerOption(options: { owner?: string; kind?: string }): { owner?: MeetingActionOwner; ownerName?: string } {
  if (options.owner !== undefined) return parseActionOwner(options.owner);
  if (options.kind !== undefined) return parseLegacyActionKind(options.kind);
  return {};
}

function parseLimit(value: string): number {
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 500) throw new MeetingCliInputError(`Invalid --limit "${value}". Use 1 to 500`);
  return Number(value);
}

export function requireText(value: string | undefined, flag: string): string {
  const text = value?.trim();
  if (!text) throw new MeetingCliInputError(`${flag} must not be empty`);
  return text;
}

interface EventOptions {
  event?: string;
  at?: string;
  end?: string;
  attendee?: string[];
}

/** `--event google:<id>`: the event of the connected Google calendar the values were read from. */
function parseEventRef(options: EventOptions): string {
  if (options.event === undefined) {
    throw new MeetingCliInputError("Only an event of the connected Google calendar can be linked: pass --event google:<eventId> with its --title and --at (read them with google_calendar_list_events)");
  }
  const ref = options.event.trim();
  if (!/^google:\S+$/.test(ref)) throw new MeetingCliInputError(`Invalid --event "${options.event}". Use google:<eventId>`);
  return ref;
}

/**
 * The record of a Google calendar event a meeting belongs to. Picky keeps the values itself, so the title and the start are always
 * passed here as the calendar has them; `--event google:<id>` is the link to the event.
 */
export function buildMeetingEvent(title: string | undefined, options: EventOptions, now: Date, extra: { allowPast?: boolean } = {}): MeetingEvent {
  const flagsHint = "pass the event's title and start time as the calendar has them (--title and --at); Picky does not look up an event by its id yet";
  const ref = parseEventRef(options);
  if (!title?.trim()) throw new MeetingCliInputError(`An event needs a title: ${flagsHint}`);
  if (options.at === undefined) throw new MeetingCliInputError(`An event needs a start time: ${flagsHint}`);
  const allowPast = extra.allowPast ?? true;
  const start = parseMeetingTime(options.at, now, "--at", { allowPast });
  const end = options.end !== undefined ? parseMeetingTime(options.end, now, "--end", { allowPast }) : undefined;
  if (end && end.getTime() <= start.getTime()) throw new MeetingCliInputError("--end must be after --at");
  return {
    title: title.trim(),
    start: start.toISOString(),
    ...(end ? { end: end.toISOString() } : {}),
    attendees: (options.attendee ?? []).map(parseMeetingAttendee),
    origin: "google",
    ref,
  };
}

/** The event flags of commands where the event is optional: nothing means no event; `--event` asks for one. */
function optionalEvent(title: string | undefined, options: EventOptions, now: Date): MeetingEvent | undefined {
  const given = options.event !== undefined;
  if (!given) {
    if (options.end !== undefined || (options.attendee?.length ?? 0) > 0) {
      throw new MeetingCliInputError("--end and --attendee describe an event: add --event google:<eventId> with --title and --at, or use meeting-link afterwards");
    }
    return undefined;
  }
  return buildMeetingEvent(title, options, now);
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Command frames
// ---------------------------------------------------------------------------------------------------------------------------------

export interface MeetingBuildContext {
  cwd: string;
  now: Date;
  callerContext?: PickyCliCallerContext;
}

export interface MeetingListOptions {
  since?: string;
  upcoming?: boolean;
  imported?: boolean;
  limit?: string;
}

export function buildMeetingListCommand(options: MeetingListOptions, now: Date): MeetingFrame {
  if (options.upcoming && options.imported) throw new MeetingCliInputError("Pass at most one of --upcoming and --imported");
  return {
    type: "listMeetings",
    ...(options.since !== undefined ? { since: parseMeetingSince(options.since, now) } : {}),
    ...(options.upcoming ? { upcoming: true } : {}),
    ...(options.imported ? { imported: true } : {}),
    ...(options.limit !== undefined ? { limit: parseLimit(options.limit) } : {}),
  };
}

/** A `picky://meeting/<id>?t=mm:ss` link starts the transcript at its position unless `--from` says otherwise. */
export function buildMeetingTranscriptCommand(meetingId: string, options: { from?: string; to?: string; run?: string }): MeetingFrame {
  const fromMs = options.from !== undefined ? parseRecordingOffset(options.from, "--from") : parseMeetingReference(meetingId).atMs;
  const toMs = options.to !== undefined ? parseRecordingOffset(options.to, "--to") : undefined;
  if (fromMs !== undefined && toMs !== undefined && toMs <= fromMs) throw new MeetingCliInputError("--to must be after --from");
  return {
    type: "getMeetingTranscript",
    meetingId,
    ...(options.run !== undefined ? { runId: requireText(options.run, "--run") } : {}),
    ...(fromMs !== undefined ? { fromMs } : {}),
    ...(toMs !== undefined ? { toMs } : {}),
  };
}

export interface MeetingRecordStartOptions extends EventOptions {
  title?: string;
  meeting?: string;
  switch?: boolean;
}

/** `meeting-record-start`. The caller context lets the Host refuse a recording that was asked for from the phone. */
export function buildMeetingRecordStartCommand(options: MeetingRecordStartOptions, context: MeetingBuildContext): MeetingFrame {
  const event = optionalEvent(options.title, options, context.now);
  return {
    type: "startMeetingRecording",
    ...(options.meeting !== undefined ? { meetingId: requireText(options.meeting, "--meeting") } : {}),
    ...(options.title !== undefined ? { title: requireText(options.title, "--title") } : {}),
    ...(event ? { event } : {}),
    ...(options.switch ? { switchRecording: true } : {}),
    ...(context.callerContext ? { callerContext: context.callerContext } : {}),
  };
}

export interface MeetingImportOptions extends EventOptions {
  title?: string;
  transcriber?: string;
}

export function buildMeetingImportCommand(file: string, options: MeetingImportOptions, context: MeetingBuildContext): MeetingFrame {
  const event = optionalEvent(options.title, options, context.now);
  const at = options.at !== undefined ? parseMeetingTime(options.at, context.now, "--at") : undefined;
  return {
    type: "importMeeting",
    path: resolvePathArgument(context.cwd, requireText(file, "<file>")),
    ...(options.title !== undefined ? { title: requireText(options.title, "--title") } : {}),
    ...(at ? { at: at.toISOString() } : {}),
    ...(event ? { event } : {}),
    ...(options.transcriber !== undefined ? { transcriber: parseMeetingTranscriber(options.transcriber) } : {}),
    ...(context.callerContext ? { callerContext: context.callerContext } : {}),
  };
}

export function buildMeetingLinkCommand(meetingId: string, options: EventOptions & { title?: string }, now: Date): MeetingFrame {
  return { type: "linkMeetingEvent", meetingId, event: buildMeetingEvent(options.title, options, now) };
}

/** An upcoming meeting must start in the future. */
export function buildMeetingPlanCommand(title: string, options: EventOptions, now: Date): MeetingFrame {
  return { type: "planMeeting", event: buildMeetingEvent(title, options, now, { allowPast: false }) };
}

/** `--speakers`: a whole number of voices, or `auto` (sent as 0) to let the diarizer count them. */
function parseSpeakerCount(value: string): number {
  const text = value.trim().toLowerCase();
  if (text === "auto") return 0;
  const count = Number(text);
  if (!/^\d+$/.test(text) || count < 1 || count > MEETING_SPEAKER_COUNT_MAX) throw new MeetingCliInputError(`--speakers takes a number from 1 to ${MEETING_SPEAKER_COUNT_MAX}, or auto`);
  return count;
}

export function buildMeetingEditCommand(meetingId: string, options: { title?: string; attendee?: string[]; clearAttendees?: boolean; at?: string; speakers?: string; location?: string }, now: Date): MeetingFrame {
  const attendees = options.attendee ?? [];
  if (options.clearAttendees && attendees.length > 0) throw new MeetingCliInputError("Pass --attendee or --clear-attendees, not both");
  if (options.title === undefined && attendees.length === 0 && !options.clearAttendees && options.at === undefined && options.speakers === undefined && options.location === undefined) {
    throw new MeetingCliInputError("Nothing to change: pass --title, --at, --location, --attendee, --clear-attendees, or --speakers");
  }
  const startedAt = options.at !== undefined ? parseMeetingTime(options.at, now, "--at") : undefined;
  return {
    type: "editMeeting",
    meetingId,
    ...(options.title !== undefined ? { title: requireText(options.title, "--title") } : {}),
    ...(startedAt ? { startedAt: startedAt.toISOString() } : {}),
    ...(options.clearAttendees ? { attendees: [] } : attendees.length > 0 ? { attendees: attendees.map(parseMeetingAttendee) } : {}),
    ...(options.speakers !== undefined ? { speakerCount: parseSpeakerCount(options.speakers) } : {}),
    ...(options.location !== undefined ? { location: options.location.trim() } : {}),
  };
}

export function buildMeetingRetranscribeCommand(meetingId: string, options: { transcriber?: string }): MeetingFrame {
  if (options.transcriber === undefined) throw new MeetingCliInputError("Pass --transcriber apple, groq, or groq:<model>");
  return { type: "retranscribeMeeting", meetingId, transcriber: parseMeetingTranscriber(options.transcriber) };
}

const MEMO_MAX_CHARS = 4000;
const CONTEXT_MAX_CHARS = 4000;

/** `meeting-memo`: adds one line to the meeting's memo. `--at` is a position in the recording; without it the Host uses the elapsed time while recording. */
export function buildMeetingMemoCommand(meetingId: string, text: string, options: { at?: string }): MeetingFrame {
  const memo = requireText(text, "<text>");
  if ([...memo].length > MEMO_MAX_CHARS) throw new MeetingCliInputError(`A memo line is at most ${MEMO_MAX_CHARS} characters`);
  return {
    type: "addMeetingMemo",
    meetingId,
    text: memo,
    ...(options.at !== undefined ? { atMs: parseRecordingOffset(options.at, "--at") } : {}),
  };
}

/** `meeting-memo-set`: replaces the whole memo (Markdown); empty text clears it. */
export function buildMeetingMemoSetCommand(meetingId: string, text: string): MeetingFrame {
  if ([...text].length > MEETING_MEMO_MAX_CHARS) throw new MeetingCliInputError(`The memo is at most ${MEETING_MEMO_MAX_CHARS} characters`);
  return { type: "setMeetingMemo", meetingId, text };
}

/** `meeting-context`: what the user tells about the meeting for its transcript and notes; `--clear` empties it. */
export function buildMeetingContextCommand(meetingId: string, text: string | undefined, options: { clear?: boolean }): MeetingFrame {
  if (options.clear) {
    if (text !== undefined && text.trim() !== "") throw new MeetingCliInputError("Give either <text> or --clear, not both");
    return { type: "setMeetingContext", meetingId, text: "" };
  }
  const context = requireText(text ?? "", "<text>");
  if ([...context].length > CONTEXT_MAX_CHARS) throw new MeetingCliInputError(`The context is at most ${CONTEXT_MAX_CHARS} characters`);
  return { type: "setMeetingContext", meetingId, text: context };
}

/** `meeting-material-add`: a link Picky reads, or a text kept as written. `--title` names a text. */
export function buildMeetingMaterialAddCommand(meetingId: string, content: string, options: { title?: string }): MeetingFrame {
  const text = requireText(content, "<link or text>");
  if ([...text].length > MEETING_MATERIAL_TEXT_MAX_CHARS) throw new MeetingCliInputError(`A material's text is at most ${MEETING_MATERIAL_TEXT_MAX_CHARS} characters`);
  return { type: "addMeetingMaterial", meetingId, content: text, ...materialTitle(options.title) };
}

/** `meeting-material-text`: the user's own text for a material, such as the content of a link Picky could not read. */
export function buildMeetingMaterialTextCommand(meetingId: string, materialId: string, text: string, options: { title?: string }): MeetingFrame {
  const body = requireText(text, "<text>");
  if ([...body].length > MEETING_MATERIAL_TEXT_MAX_CHARS) throw new MeetingCliInputError(`A material's text is at most ${MEETING_MATERIAL_TEXT_MAX_CHARS} characters`);
  return { type: "setMeetingMaterialText", meetingId, materialId: requireText(materialId, "<material>"), text: body, ...materialTitle(options.title) };
}

function materialTitle(title: string | undefined): { title?: string } {
  if (title === undefined) return {};
  const name = requireText(title, "--title");
  if ([...name].length > MEETING_MATERIAL_TITLE_MAX_CHARS) throw new MeetingCliInputError(`--title is at most ${MEETING_MATERIAL_TITLE_MAX_CHARS} characters`);
  return { title: name };
}

/** One material: its id, where it stands, where it came from, its title and link, then its text indented. */
export function describeMeetingMaterial(material: MeetingMaterial, options: { text: boolean }): string {
  const state = material.state === "failed" ? `failed (${material.failure ?? "failed"})` : material.state;
  const by = material.state === "read" && material.textBy === "user" ? ", text by the user" : "";
  const head = `${material.id}  ${state}  ${material.origin}${by}  ${material.title}${material.url ? `  ${material.url}` : ""}`;
  if (!options.text || !material.text) return head;
  return [head, ...material.text.split("\n").map((line) => `    ${line}`)].join("\n");
}

function formatMaterials(meeting: MeetingDetail | undefined): string {
  if (!meeting) return "No meeting";
  return meeting.materials.length === 0 ? `No materials (${meeting.id})` : meeting.materials.map((material) => describeMeetingMaterial(material, { text: true })).join("\n\n");
}

/** `meeting-speaker`: who `speaker-N` of the shown transcript (or `--run`) is: a name, `--me` for the user, or `--clear`. */
export function buildMeetingSpeakerCommand(meetingId: string, voice: string, name: string | undefined, options: { me?: boolean; clear?: boolean; run?: string }): MeetingFrame {
  const number = /^(?:speaker-)?(\d{1,2})$/.exec(voice.trim())?.[1];
  if (number === undefined || Number(number) < 1) throw new MeetingCliInputError("<speaker> is a speaker number, such as 2 or speaker-2");
  const given = [name !== undefined && name.trim() !== "", options.me === true, options.clear === true].filter(Boolean).length;
  if (given !== 1) throw new MeetingCliInputError("Give exactly one of <name>, --me, or --clear");
  const trimmed = name?.replace(/\s+/g, " ").trim() ?? "";
  if ([...trimmed].length > 100) throw new MeetingCliInputError("The name is at most 100 characters");
  return {
    type: "setMeetingVoiceName",
    meetingId,
    voice: Number(number),
    ...(options.run !== undefined ? { runId: requireText(options.run, "--run") } : {}),
    ...(options.me ? { me: true } : { name: trimmed }),
  };
}

export function buildMeetingActionAddCommand(meetingId: string, title: string, options: { at?: string; owner?: string; kind?: string }): MeetingFrame {
  return {
    type: "addMeetingAction",
    meetingId,
    title: requireText(title, "<action>"),
    ...actionOwnerOption(options),
    ...(options.at !== undefined ? { evidenceMs: parseRecordingOffset(options.at, "--at") } : {}),
  };
}

export function buildMeetingActionEditCommand(meetingId: string, number: string, options: { title?: string; owner?: string; kind?: string }): MeetingFrame {
  if (options.title === undefined && options.owner === undefined && options.kind === undefined) throw new MeetingCliInputError("Nothing to change: pass --title or --owner");
  return {
    type: "editMeetingAction",
    meetingId,
    number: parseActionNumber(number),
    ...(options.title !== undefined ? { title: requireText(options.title, "--title") } : {}),
    ...actionOwnerOption(options),
  };
}

/** `meeting-handoff`: one Pickle per action by default (`--each`), or one for all of them (`--group`). */
export function buildMeetingHandoffCommand(
  meetingId: string,
  numbers: string[],
  options: { each?: boolean; group?: boolean; cwd?: string },
  context: MeetingBuildContext,
): MeetingFrame {
  if (options.each && options.group) throw new MeetingCliInputError("Pass --each or --group, not both");
  const parsed = [...new Set(numbers.map(parseActionNumber))];
  if (parsed.length === 0) throw new MeetingCliInputError("Pass at least one action number");
  if (parsed.length > 50) throw new MeetingCliInputError("At most 50 actions can be handed off at once");
  return {
    type: "handOffMeetingActions",
    meetingId,
    numbers: parsed,
    mode: options.group ? "group" : "each",
    ...(options.cwd !== undefined ? { cwd: resolvePathArgument(context.cwd, requireText(options.cwd, "--cwd")) } : {}),
    ...(context.callerContext ? { callerContext: context.callerContext } : {}),
  };
}

/** Deleting cannot be undone, so it needs `--yes`. */
export function buildMeetingDeleteCommand(type: "deleteMeeting" | "deleteMeetingAudio", meetingId: string, options: { yes?: boolean }): MeetingFrame {
  if (!options.yes) {
    const what = type === "deleteMeeting" ? "deletes the meeting with its transcripts, notes, and actions" : "deletes the original audio (transcripts, notes, and actions stay)";
    throw new MeetingCliInputError(`This ${what} and cannot be undone. Run it again with --yes only if the user asked for it`);
  }
  return { type, meetingId };
}

/** `on` or `off` (also true/false, yes/no, 1/0). */
export function parseOnOff(value: string, flag: string): boolean {
  const text = value.trim().toLowerCase();
  if (["on", "true", "yes", "1"].includes(text)) return true;
  if (["off", "false", "no", "0"].includes(text)) return false;
  throw new MeetingCliInputError(`Invalid ${flag} "${value}". Use on or off`);
}

/** `10m`, `1h`, `1h30m`, or a bare number of minutes: how long before a meeting its briefing arrives (1 to 120 minutes). */
export function parseBriefLead(value: string): number {
  const text = value.trim();
  const match = /^(?:(\d+)h)?(?:(\d+)m(?:in)?)?$|^(\d+)$/i.exec(text);
  const minutes = match && text !== "" ? (match[3] !== undefined ? Number(match[3]) : Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0)) : Number.NaN;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 120) throw new MeetingCliInputError(`Invalid --brief-lead "${value}". Use 1 to 120 minutes, such as 10m or 1h`);
  return minutes;
}

/** `meeting-brief --wait` outlasts the Host's wait for the primary (`DEFAULT_MEETING_BRIEFING_RESEARCH_TIMEOUT_MS`, 11 minutes), so the Host's own error is the one printed. */
export const MEETING_BRIEF_CLI_TIMEOUT_MS = 12 * 60_000;

/** Standing briefing instructions or a note to one briefing: at most `MEETING_BRIEFING_INSTRUCTIONS_MAX_CHARS` characters. */
function parseBriefText(value: string, flag: string): string {
  const text = value.trim();
  if ([...text].length > MEETING_BRIEFING_INSTRUCTIONS_MAX_CHARS) throw new MeetingCliInputError(`${flag} is at most ${MEETING_BRIEFING_INSTRUCTIONS_MAX_CHARS} characters`);
  return text;
}

export interface MeetingSettingsOptions {
  transcriber?: string;
  calendarSync?: string;
  briefings?: string;
  briefAuto?: string;
  briefLead?: string;
  briefInstructions?: string;
  detectCalls?: string;
  liveCandidates?: string;
}

/** Without flags it reads the settings; with any, it changes those and prints the result. */
export function buildMeetingSettingsCommand(options: MeetingSettingsOptions): MeetingFrame {
  const changes: Record<string, unknown> = {
    ...(options.transcriber !== undefined ? { transcriber: parseMeetingTranscriber(options.transcriber) } : {}),
    ...(options.calendarSync !== undefined ? { calendarSync: parseOnOff(options.calendarSync, "--calendar-sync") } : {}),
    ...(options.briefings !== undefined ? { briefings: parseOnOff(options.briefings, "--briefings") } : {}),
    ...(options.briefAuto !== undefined ? { briefingAuto: parseOnOff(options.briefAuto, "--brief-auto") } : {}),
    ...(options.briefLead !== undefined ? { briefingLeadMinutes: parseBriefLead(options.briefLead) } : {}),
    ...(options.briefInstructions !== undefined ? { briefingInstructions: parseBriefText(options.briefInstructions, "--brief-instructions") } : {}),
    ...(options.detectCalls !== undefined ? { detectCalls: parseOnOff(options.detectCalls, "--detect-calls") } : {}),
    ...(options.liveCandidates !== undefined ? { liveCandidates: parseOnOff(options.liveCandidates, "--live-candidates") } : {}),
  };
  return Object.keys(changes).length > 0 ? { type: "setMeetingSettings", ...changes } : { type: "getMeetingSettings" };
}

/**
 * `meeting-brief`: write the briefing of a planned meeting now. `--at` is when it arrives (default: the briefing lead before the start);
 * `--note` is what the user asks of this briefing.
 */
export function buildMeetingBriefCommand(meetingId: string, options: { at?: string; note?: string; wait?: boolean }, now: Date): MeetingFrame {
  const note = options.note !== undefined ? parseBriefText(options.note, "--note") : "";
  if (options.note !== undefined && note === "") throw new MeetingCliInputError("--note needs some text");
  return {
    type: "writeMeetingBriefing",
    meetingId,
    ...(options.at !== undefined ? { deliverAt: parseMeetingTime(options.at, now, "--at", { allowPast: false }).toISOString() } : {}),
    ...(note ? { note } : {}),
    ...(options.wait ? { wait: true } : {}),
  };
}

/** What `meeting-brief` prints: started (the default), posted, or dropped because the meeting changed while it was written (`--wait`). */
export function describeMeetingBriefResult(meeting: MeetingSummary | undefined, ref: string, waited: boolean): string {
  if (!waited && meeting?.briefingWriting) {
    return `Writing the briefing (${ref}). It arrives in the inbox when done, in a few minutes with a Task; meeting-show says "briefing: being written" until then, and why if it failed`;
  }
  return meeting?.briefingItemId ? `Briefing written (${ref}, inbox item ${meeting.briefingItemId})` : `No briefing was posted (${ref}): the meeting changed while it was written`;
}

/** `meeting-auto-record`: record a planned meeting on its own when it starts. The caller context lets the Host refuse turning it on from the phone. */
export function buildMeetingAutoRecordCommand(meetingId: string, state: string, context: MeetingBuildContext): MeetingFrame {
  return {
    type: "setMeetingAutoRecord",
    meetingId,
    on: parseOnOff(state, "<on|off>"),
    ...(context.callerContext ? { callerContext: context.callerContext } : {}),
  };
}

/**
 * `meeting-series-exclude`: a recurring event leaves meeting mode (or comes back with `--undo`). The series is named by one of its
 * meetings, or by `--series` with the `google:<id>` that `meeting-calendar` and `meeting-series` print.
 */
export function buildMeetingSeriesCommand(meetingId: string | undefined, options: { series?: string; undo?: boolean }): MeetingFrame {
  const series = options.series?.trim();
  if ((meetingId === undefined) === (series === undefined)) throw new MeetingCliInputError("Name the series with exactly one of a meeting or --series google:<id>");
  if (series !== undefined && !/^google:\S+$/.test(series)) throw new MeetingCliInputError("--series must be google:<id>, as meeting-calendar prints it");
  return { type: "setMeetingSeriesExcluded", ...(series !== undefined ? { seriesRef: series } : { meetingId: meetingId as string }), excluded: options.undo !== true };
}

/** One line per recurring event that is out of meeting mode. */
export function describeExcludedSeries(series: MeetingCommandResult["excludedSeries"]): string {
  if (!series || series.length === 0) return "No recurring event is excluded";
  return series.map((entry) => `${entry.ref}  ${entry.title || "(no title)"}  excluded ${formatAlarmTime(entry.excludedAt, new Date(0))}`).join("\n");
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Output (English, compact, stable: agents read it)
// ---------------------------------------------------------------------------------------------------------------------------------

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** `33m`, `1h05m`, `45s`. */
export function formatMeetingDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${pad(minutes % 60)}m`;
}

/** `04:12`, or `1:04:12` past an hour. */
export function formatRecordingOffset(ms: number): string {
  const total = Math.floor(ms / 1000);
  const hours = Math.floor(total / 3600);
  const rest = `${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
  return hours > 0 ? `${hours}:${rest}` : rest;
}

function waitNote(meeting: MeetingSummary): string {
  if (meeting.wait?.reason === "needsApp") return "waiting for the Picky app";
  if (meeting.wait?.reason === "groqBudget") return meeting.wait.resumeAt ? `waiting for Groq until ${formatAlarmTime(meeting.wait.resumeAt)}` : "waiting for Groq";
  return "";
}

/** `m_7f2  ready  2026-11-04 14:58  33m  Partner call  [actions 1/3 open] (event 15:00)` */
export function describeMeeting(meeting: MeetingSummary): string {
  const when = meeting.startedAt ?? meeting.event?.start;
  const parts = [meeting.id, meeting.status, when ? formatAlarmTime(when) : "-"];
  if (meeting.durationMs !== undefined) parts.push(formatMeetingDuration(meeting.durationMs));
  parts.push(meeting.title);
  let line = parts.join("  ");
  if (meeting.source === "imported") line += meeting.textOnly ? "  [imported text]" : "  [imported]";
  line += describeVirtualMeeting(meeting);
  if (meeting.interrupted) line += "  [interrupted]";
  if (meeting.autoRecord && meeting.status === "planned") line += "  [records on its own]";
  if (meeting.actionCounts.total > 0) line += `  [actions ${meeting.actionCounts.open}/${meeting.actionCounts.total} open]`;
  const note = waitNote(meeting);
  if (note) line += `  (${note})`;
  if (meeting.failure) line += `  (failed: ${meeting.failure})`;
  return line;
}

function describeEvent(event: MeetingEvent): string {
  const end = event.end ? `-${formatAlarmTime(event.end).replace(/^\d{4}-\d{2}-\d{2} /, "")}` : "";
  const ref = event.ref ? ` ${event.ref}` : "";
  return `${event.title}, ${formatAlarmTime(event.start)}${end} (${event.origin}${ref})`;
}

function describeAttendee(attendee: MeetingAttendee): string {
  return attendee.email ? `${attendee.name} <${attendee.email}>` : attendee.name;
}

export function describeMeetingAction(action: MeetingAction): string {
  const owner = action.owner === "other" ? action.ownerName ?? "other" : action.owner;
  let line = `#${action.number}  ${action.status}  ${owner}  ${action.title}`;
  if (action.pickleSessionId) line += `  -> ${action.pickleSessionId}`;
  if (action.reason) line += `  (${action.reason})`;
  return line;
}

/** How many voices the next transcription tells apart: `auto`, the user's number, or the attendee count it follows. */
function describeSpeakerCount(meeting: MeetingDetail): string {
  if (meeting.speakerCount === undefined) return "auto";
  return meeting.speakerCountFromAttendees ? `${meeting.speakerCount} (the number of attendees)` : String(meeting.speakerCount);
}

/** The event a meeting belongs to, who was there, and where. */
function describeMeetingOccasion(meeting: MeetingDetail): string[] {
  const lines: string[] = [];
  if (meeting.event) lines.push(`event: ${describeEvent(meeting.event)}`);
  if (meeting.attendees.length > 0) lines.push(`attendees: ${meeting.attendees.map(describeAttendee).join(", ")}`);
  if (meeting.location) lines.push(`location: ${meeting.location}`);
  return lines;
}

/** A planned meeting's briefing: being written (since when, and the post it replaces), posted, and how the last run failed. */
function describeBriefing(meeting: MeetingSummary): string[] {
  const lines: string[] = [];
  if (meeting.briefingWriting) lines.push(`briefing: being written since ${formatAlarmTime(meeting.briefingWriting.since)}${meeting.briefingItemId ? ` (replaces inbox item ${meeting.briefingItemId} if it has not arrived)` : ""}`);
  else if (meeting.briefingItemId) lines.push(`briefing: inbox item ${meeting.briefingItemId}`);
  if (meeting.briefingFailure) lines.push(`briefing failed at ${formatAlarmTime(meeting.briefingFailure.at)}: ${meeting.briefingFailure.reason}`);
  return lines;
}

export function formatMeetingDetail(meeting: MeetingDetail): string {
  const lines = [describeMeeting(meeting), ...describeMeetingOccasion(meeting), ...describeVirtualPersona(meeting)];
  if (!meeting.textOnly && !meeting.virtual) lines.push(`speakers: ${describeSpeakerCount(meeting)}`);
  if (meeting.transcriber) lines.push(`transcriber: ${meeting.transcriber}${meeting.visibleRunId ? ` (run ${meeting.visibleRunId})` : ""}`);
  if (meeting.textOnly) lines.push("text transcript: no audio, so it cannot be transcribed again");
  lines.push(...describeBriefing(meeting));
  if (meeting.liveCandidates.length > 0) lines.push("", "possible actions heard so far:", ...meeting.liveCandidates.map((candidate) => `- [${formatRecordingOffset(candidate.atMs)}] ${candidate.title}`));
  lines.push(`folder: ${meeting.folder}`);
  for (const file of meeting.audio) lines.push(`audio: ${file.role} ${file.path} (${file.bytes} bytes)`);
  for (const run of meeting.runs) lines.push(`run: ${run.id}  ${run.state}  ${run.transcriber}  ${formatAlarmTime(run.createdAt)}${run.error ? `  (${run.error})` : ""}`);
  if (meeting.notes) {
    lines.push("", "summary:", meeting.notes.summary.trim());
    if (meeting.notes.decisions.length > 0) lines.push("", "decisions:", ...meeting.notes.decisions.map((decision) => `- ${decision}`));
  }
  lines.push(...describeVirtualFeedback(meeting));
  if (meeting.actions.length > 0) lines.push("", "actions:", ...meeting.actions.map(describeMeetingAction));
  if (meeting.memo) lines.push("", "memo:", meeting.memo);
  if (meeting.context) lines.push("", "context:", meeting.context);
  if (meeting.materials.length > 0) lines.push("", "materials (meeting-materials prints their text):", ...meeting.materials.map((material) => describeMeetingMaterial(material, { text: false })));
  return lines.join("\n");
}

export function describeSegment(segment: MeetingSegment): string {
  const label = meetingSegmentSpeakerLabel(segment);
  const speaker = label ? `${label}: ` : "";
  return `[${formatRecordingOffset(segment.startMs)}] ${speaker}${segment.text}${segment.suspect ? " (?)" : ""}`;
}

function meetingRef(result: MeetingCommandResult, fallbackId?: string): string {
  return result.meeting?.id ?? fallbackId ?? "?";
}

/** The values of one answer, without the envelope fields, for `--json`. */
/**
 * Every answer field without the event envelope. A list of fields to keep let `calendarEvents` fall out of
 * `meeting-calendar --json` when it was added, so only the envelope is named here.
 */
export function meetingResultPayload(result: MeetingCommandResult): Record<string, unknown> {
  const { id: _id, protocolVersion: _version, timestamp: _timestamp, type: _type, commandId: _commandId, ...payload } = result;
  return Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== undefined));
}

function matchMeetingCommandResult(event: unknown, commandId: string): MeetingCommandResult | null {
  const parsed = MeetingCommandResultEventSchema.safeParse(event);
  return parsed.success && parsed.data.commandId === commandId ? parsed.data : null;
}

export interface MeetingCliDeps {
  /** Sends one command through the Host's session endpoint and resolves with the event `matchEvent` accepts. */
  send<T>(command: { type: string; [key: string]: unknown }, matchEvent: (event: unknown, commandId: string) => T | null): Promise<T>;
  run(action: () => Promise<void>): Promise<void>;
  fail(message: string, code: number): never;
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

const EVENT_TIME_HELP = 'HH:MM today, "YYYY-MM-DD HH:MM" (local time), or an ISO timestamp with an offset';

export interface MeetingCliKit {
  program: Command;
  /** Builds the frame (input errors exit 64), sends it, and prints the answer. */
  exec(json: boolean | undefined, build: () => MeetingFrame, render: (result: MeetingCommandResult) => string): Promise<void>;
  /**
   * For a command that asks the Host more than once: `read` checks the input first (errors exit 64, nothing sent), then `run` asks
   * with `ask` as often as it needs and returns the answer to print.
   */
  steps<T>(
    json: boolean | undefined,
    read: () => T,
    run: (input: T, ask: (frame: MeetingFrame) => Promise<MeetingCommandResult>) => Promise<MeetingCommandResult>,
    render: (result: MeetingCommandResult) => string,
  ): Promise<void>;
  /** The caller context of a Picky session, for the commands the Host checks it on. */
  caller(): { callerContext?: PickyCliCallerContext };
}

/** `picky meeting-*` (docs/meeting-mode-plan.md 4.6). The Host answers them itself; the screens send the same commands. */
export function registerMeetingCommands(program: Command, deps: MeetingCliDeps): void {
  const fail = deps.fail;
  const input = <T>(read: () => T): T => {
    try {
      return read();
    } catch (error) {
      if (error instanceof MeetingCliInputError) fail(error.message, 64);
      throw error;
    }
  };
  const print = (json: boolean | undefined, result: MeetingCommandResult, render: (result: MeetingCommandResult) => string): void => {
    process.stdout.write(json ? `${JSON.stringify({ schemaVersion: 1, ...meetingResultPayload(result) }, null, 2)}\n` : `${render(result)}\n`);
  };
  const kit: MeetingCliKit = {
    program,
    exec: async (json, build, render) => {
      await deps.run(async () => {
        print(json, await deps.send(input(build), matchMeetingCommandResult), render);
      });
    },
    steps: async (json, read, run, render) => {
      await deps.run(async () => {
        const given = input(read);
        print(json, await run(given, (frame) => deps.send(frame, matchMeetingCommandResult)), render);
      });
    },
    caller: () => {
      const callerContext = readOptionalCliCallerContext(process.env);
      return callerContext ? { callerContext } : {};
    },
  };
  registerReadingCommands(kit);
  registerRecordingCommands(kit);
  registerEventCommands(kit);
  registerPlanningCommands(kit);
  registerTranscriptCommands(kit);
  registerActionCommands(kit);
  registerMaterialCommands(kit);
  registerVirtualMeetingCommands(kit);
}

function registerMaterialCommands({ program, exec }: MeetingCliKit): void {
  const json = "Emit { schemaVersion: 1, meeting } to stdout";
  program
    .command("meeting-materials <meeting>")
    .description("List a meeting's materials with their text: the links Picky read and boiled down, and the texts the user wrote, which the briefing before the meeting and the notes after it read. Each starts with its id, its state (reading, read, failed with the reason), and where it came from (memo and context: a link written there, which leaves when the link is deleted there; briefing: a document the briefing found; added).")
    .option("--json", json)
    .action(async (meetingId: string, options: { json?: boolean }) => {
      await exec(options.json, () => ({ type: "getMeeting", meetingId }), (result) => formatMaterials(result.meeting));
    });

  program
    .command("meeting-material-add <meeting> <content>")
    .description("Add a material to a meeting. A link (one http or https address and nothing else) is read by a Task with the user's own tools and kept as a short text, which takes a few minutes: the answer comes at once and meeting-materials shows when it is read. Any link works that a tool, skill, or MCP server of the user's can open. Any other text is kept as written (at most 8000 characters). A link written in the meeting's memo or context becomes a material by itself, so this is for a link that belongs in neither.")
    .option("--title <name>", "A name for a text (default: its first line)")
    .option("--json", json)
    .addHelpText("after", `
Examples:
  $ picky meeting-material-add m_1a2b https://www.notion.so/team/pricing-faq
  $ picky meeting-material-add latest "Renewal on 2027-01-15, three-year term" --title "Contract terms"
`)
    .action(async (meetingId: string, content: string, options: { title?: string; json?: boolean }) => {
      await exec(options.json, () => buildMeetingMaterialAddCommand(meetingId, content, options), (result) => `Material added (${meetingRef(result, meetingId)})\n${formatMaterials(result.meeting)}`);
    });

  program
    .command("meeting-material-text <meeting> <material> <text>")
    .description("Write a material's text yourself: the content of a link Picky could not read, or an edit of a text the user wrote. It replaces the text that is there and is kept as written. <material> is the id meeting-materials prints.")
    .option("--title <name>", "Rename the material")
    .option("--json", json)
    .action(async (meetingId: string, materialId: string, text: string, options: { title?: string; json?: boolean }) => {
      await exec(options.json, () => buildMeetingMaterialTextCommand(meetingId, materialId, text, options), (result) => `Material text saved (${meetingRef(result, meetingId)})`);
    });

  program
    .command("meeting-material-reread <meeting> <material>")
    .description("Read a link material again, replacing what Picky kept of it. Refused for a material whose text the user wrote.")
    .option("--json", json)
    .action(async (meetingId: string, materialId: string, options: { json?: boolean }) => {
      await exec(options.json, () => ({ type: "rereadMeetingMaterial", meetingId, materialId }), (result) => `Reading again (${meetingRef(result, meetingId)})`);
    });

  program
    .command("meeting-material-remove <meeting> <material>")
    .description("Remove a material the user added or the briefing found. One that is a link in the memo or the context is refused: delete the link there (meeting-memo-set, meeting-context) and it leaves.")
    .option("--json", json)
    .action(async (meetingId: string, materialId: string, options: { json?: boolean }) => {
      await exec(options.json, () => ({ type: "removeMeetingMaterial", meetingId, materialId }), (result) => `Material removed (${meetingRef(result, meetingId)})`);
    });
}

function eventOptions(command: Command): Command {
  return command
    .option("--end <time>", `When the event ends: ${EVENT_TIME_HELP}`)
    .option("--attendee <person>", 'An attendee, "Name" or "Name <email>". Repeat for several', collect, [] as string[]);
}

function registerReadingCommands({ program, exec }: MeetingCliKit): void {
  program
    .command("meeting-list")
    .description("List meetings, recording first and then newest first. Planned (upcoming) meetings are included unless filtered.")
    .option("--since <duration>", "Only meetings that started (or were planned) within this long ago, such as 90m, 3h, or 2d")
    .option("--upcoming", "Only planned meetings that have not started")
    .option("--imported", "Only imported recordings")
    .option("--limit <n>", "At most this many meetings (1 to 500)")
    .option("--json", "Emit { schemaVersion: 1, meetings } to stdout")
    .addHelpText("after", `
Use this to find "the meeting from earlier": the id column works in every other meeting command, and \`latest\` stands for the most
recently started recorded or imported meeting.

Examples:
  $ picky meeting-list --since 6h
  $ picky meeting-list --upcoming --json
`)
    .action(async (options: MeetingListOptions & { json?: boolean }) => {
      await exec(options.json, () => buildMeetingListCommand(options, new Date()), (result) => {
        const meetings = result.meetings ?? [];
        return meetings.length === 0 ? "(no meetings)" : meetings.map(describeMeeting).join("\n");
      });
    });

  program
    .command("meeting-show <meeting>")
    .description("Print one meeting in full: event, audio, transcript runs, summary, decisions, and actions. <meeting> is an id, `latest`, or a picky://meeting/<id> link (every meeting command takes one).")
    .option("--json", "Emit { schemaVersion: 1, meeting } to stdout")
    .action(async (meetingId: string, options: { json?: boolean }) => {
      await exec(options.json, () => ({ type: "getMeeting", meetingId }), (result) => formatMeetingDetail(result.meeting!));
    });

  program
    .command("meeting-search <query>")
    .description("Search what was said in every meeting (or one). Queries under three characters scan for the exact text.")
    .option("--meeting <meeting>", "Only this meeting (id or `latest`)")
    .option("--json", "Emit { schemaVersion: 1, hits } to stdout")
    .action(async (query: string, options: { meeting?: string; json?: boolean }) => {
      await exec(
        options.json,
        () => ({ type: "searchMeetings", query: requireText(query, "<query>"), ...(options.meeting !== undefined ? { meetingId: requireText(options.meeting, "--meeting") } : {}) }),
        (result) => {
          const hits = result.hits ?? [];
          return hits.length === 0 ? "(no matches)" : hits.map((hit) => `${hit.meetingId}  ${hit.meetingTitle}  ${describeSegment(hit.segment)}`).join("\n");
        },
      );
    });

  program
    .command("meeting-transcript <meeting>")
    .description("Print the transcript the meeting shows, as `[mm:ss] me|them|speaker-N: text` lines. `me` is the microphone, `them` the other side, and `speaker-N` a voice the on-device diarizer told apart (the same N is the same person in that transcript). A text transcript has no `me` or `them`: the speaker's name, if any, leads the text. A picky://meeting/<id>?t=mm:ss link starts at its position.")
    .option("--from <mm:ss>", "Start at this position in the recording, such as 04:00")
    .option("--to <mm:ss>", "Stop at this position, such as 06:00")
    .option("--run <runId>", "Read another transcript run (see meeting-show)")
    .option("--json", "Emit { schemaVersion: 1, segments } to stdout")
    .action(async (meetingId: string, options: { from?: string; to?: string; run?: string; json?: boolean }) => {
      await exec(options.json, () => buildMeetingTranscriptCommand(meetingId, options), (result) => {
        const segments = result.segments ?? [];
        if (segments.length === 0) return "(no transcript)";
        const names = (result.voiceNames ?? []).map((entry) => `# speaker-${entry.voice}: ${entry.me ? "me (the user)" : entry.name}`);
        return [...names, ...segments.map(describeSegment)].join("\n");
      });
    });

  program
    .command("meeting-speaker <meeting> <speaker> [name]")
    .description("Say who a speaker-N voice of the shown transcript is: a name, --me for the user, or --clear to forget it. meeting-transcript prints the names first. The notes are not written again by this: once every voice is named, run meeting-summarize to write them with the names (handed-off and finished actions stay). In the app, leaving the transcript does that.")
    .option("--me", "The voice is the user")
    .option("--clear", "Forget who the voice is")
    .option("--run <runId>", "A transcript run other than the shown one (see meeting-show)")
    .option("--json", "Emit { schemaVersion: 1, meeting } to stdout")
    .addHelpText("after", `
Examples:
  $ picky meeting-speaker latest 1 --me
  $ picky meeting-speaker latest speaker-2 김도키
`)
    .action(async (meetingId: string, speaker: string, name: string | undefined, options: { me?: boolean; clear?: boolean; run?: string; json?: boolean }) => {
      await exec(options.json, () => buildMeetingSpeakerCommand(meetingId, speaker, name, options), (result) =>
        `${options.clear ? "Speaker forgotten" : "Speaker named"} (${meetingRef(result, meetingId)})`);
    });
}

function registerRecordingCommands({ program, exec, caller }: MeetingCliKit): void {
  eventOptions(
    program
      .command("meeting-record-start")
      .description("Start recording a meeting on this Mac (needs the Picky app). Refused when it was asked for from the phone.")
      .option("--title <title>", "Meeting title")
      .option("--meeting <meeting>", "Record this planned meeting instead of making a new one")
      .option("--switch", "Another meeting is recording: finish it, hand it to transcription, and record this one")
      .option("--event <ref>", "Link a Google calendar event, google:<eventId>. Needs --title and --at: Picky keeps the event's own values")
      .option("--at <time>", `The event's start (with --event): ${EVENT_TIME_HELP}`)
      .option("--json", "Emit { schemaVersion: 1, meeting } to stdout"),
  ).action(async (options: MeetingRecordStartOptions & { json?: boolean }) => {
    await exec(options.json, () => buildMeetingRecordStartCommand(options, { cwd: process.cwd(), now: new Date(), ...caller() }), (result) => `Recording started (${meetingRef(result)})`);
  });

  for (const [name, type, verb, past] of [
    ["meeting-record-pause", "pauseMeetingRecording", "Pause", "paused"],
    ["meeting-record-resume", "resumeMeetingRecording", "Resume", "resumed"],
    ["meeting-record-stop", "stopMeetingRecording", "Stop", "stopped; transcription follows"],
  ] as const) {
    program
      .command(`${name} [meeting]`)
      .description(`${verb} the recording${name === "meeting-record-stop" ? " and hand it to transcription (a virtual meeting's conversation goes to its notes)" : ""}. Without [meeting] it is the one recording now.`)
      .option("--json", "Emit { schemaVersion: 1, meeting } to stdout")
      .action(async (meetingId: string | undefined, options: { json?: boolean }) => {
        await exec(options.json, () => ({ type, ...(meetingId !== undefined ? { meetingId } : {}), ...caller() }), (result) =>
          // A virtual meeting is never transcribed: its transcript is the conversation, written while it ran.
          name === "meeting-record-stop" && result.meeting?.source === "virtual"
            ? `Virtual meeting ended (${meetingRef(result, meetingId)})`
            : `Recording ${past} (${meetingRef(result, meetingId)})`);
      });
  }

  program
    .command("meeting-import <file>")
    .description("Import an audio or video file as a meeting and transcribe it, or a text transcript (txt, md, srt, vtt) and summarize it at once. Picky copies the file; the same content imports once.")
    .option("--title <title>", "Meeting title (default: the file name)")
    .option("--at <time>", `When it was recorded: ${EVENT_TIME_HELP}`)
    .option("--event <ref>", "Link a Google calendar event, google:<eventId>. Needs --title and --at: Picky keeps the event's own values")
    .option("--end <time>", `When the event ends (with --event)`)
    .option("--attendee <person>", 'An attendee of the event (with --event), "Name" or "Name <email>". Repeat for several', collect, [] as string[])
    .option("--transcriber <name>", "apple, groq, or groq:<model> (default: the meeting setting). Ignored for a text transcript")
    .option("--json", "Emit { schemaVersion: 1, meeting, duplicate? } to stdout")
    .addHelpText("after", `
A text transcript is read as it is: srt and vtt cues with their times, lines such as "[00:12:03] Maya: ..." or "Maya 00:12" followed by
the words, or plain lines. Speaker names stay in the text ("Maya: ..."), the meeting cannot be transcribed again, and notes are written
straight away.

Examples:
  $ picky meeting-import ~/Downloads/weekly.vtt --title "Weekly sync"
`)
    .action(async (file: string, options: MeetingImportOptions & { json?: boolean }) => {
      await exec(options.json, () => buildMeetingImportCommand(file, options, { cwd: process.cwd(), now: new Date(), ...caller() }), (result) =>
        result.duplicate ? `Already imported (${meetingRef(result)})` : `Meeting imported (${meetingRef(result)}, ${result.meeting?.status ?? "transcribing"})`);
    });
}

function registerEventCommands({ program, exec }: MeetingCliKit): void {
  eventOptions(
    program
      .command("meeting-link <meeting>")
      .description("Link a meeting to an event of the connected Google calendar, with the values the calendar has. The meeting takes the event's title, and its attendees until the meeting has its own list. The meeting's time stays; change it with meeting-edit --at. A planned meeting made for the event gives way.")
      .option("--event <ref>", "The Google calendar event, google:<eventId> (required)")
      .option("--title <title>", "The event's title (required)")
      .option("--at <time>", `The event's start (required): ${EVENT_TIME_HELP}`)
      .option("--json", "Emit { schemaVersion: 1, meeting } to stdout")
      .addHelpText("after", `
Examples:
  $ picky meeting-link latest --event google:abc123 --title "Partner call" --at 15:00 --end 15:30 --attendee "Jiwon Kim <jiwon@example.com>"
`),
  ).action(async (meetingId: string, options: EventOptions & { title?: string; json?: boolean }) => {
    await exec(options.json, () => buildMeetingLinkCommand(meetingId, options, new Date()), (result) => `Meeting linked to ${describeEvent(result.meeting!.event!)} (${meetingRef(result, meetingId)})`);
  });

  program
    .command("meeting-unlink <meeting>")
    .description("Remove the event link of a meeting (the meeting itself stays).")
    .option("--json", "Emit { schemaVersion: 1, meeting } to stdout")
    .action(async (meetingId: string, options: { json?: boolean }) => {
      await exec(options.json, () => ({ type: "unlinkMeetingEvent", meetingId }), (result) => `Meeting unlinked (${meetingRef(result, meetingId)})`);
    });

  eventOptions(
    program
      .command("meeting-plan <title>")
      .description("Add an upcoming meeting for an event of the connected Google calendar the sync has not planned yet. Start recording it later with meeting-record-start --meeting <id>.")
      .option("--at <time>", `Start, in the future (required): ${EVENT_TIME_HELP}`)
      .option("--event <ref>", "The Google calendar event, google:<eventId> (required)")
      .option("--json", "Emit { schemaVersion: 1, meeting } to stdout"),
  ).action(async (title: string, options: EventOptions & { json?: boolean }) => {
    await exec(options.json, () => buildMeetingPlanCommand(title, options, new Date()), (result) => `Meeting planned (${meetingRef(result)}, ${describeEvent(result.meeting!.event!)})`);
  });

  program
    .command("meeting-plan-cancel <meeting>")
    .description("Remove a planned meeting that has not started.")
    .action(async (meetingId: string) => {
      await exec(false, () => ({ type: "cancelPlannedMeeting", meetingId }), () => `Planned meeting cancelled (${meetingId})`);
    });

  program
    .command("meeting-edit <meeting>")
    .description("Change a meeting's title, start, place, attendees, or number of speakers. --attendee replaces the whole list, and the meeting keeps it from then on even when its event's attendee list changes.")
    .option("--title <title>", "New title")
    .option("--at <time>", `When a recorded or imported meeting really started, such as an import whose file dates were wrong; its length stays: ${EVENT_TIME_HELP}`)
    .option("--attendee <person>", 'An attendee, "Name" or "Name <email>". Repeat for several', collect, [] as string[])
    .option("--location <place>", 'Where the meeting is held. Until set, the meeting shows its calendar event\'s place; the meeting keeps this one from then on. "" for no place')
    .option("--clear-attendees", "Remove all attendees")
    .option("--speakers <count>", `How many voices the transcript tells apart (speaker-N): 1 to ${MEETING_SPEAKER_COUNT_MAX}, or auto to let the diarizer count. Until set, a meeting with 2 to 10 attendees uses that number. It applies from the next transcription; run meeting-retranscribe for a meeting that already has one`)
    .option("--json", "Emit { schemaVersion: 1, meeting } to stdout")
    .action(async (meetingId: string, options: { title?: string; attendee?: string[]; clearAttendees?: boolean; at?: string; speakers?: string; location?: string; json?: boolean }) => {
      await exec(options.json, () => buildMeetingEditCommand(meetingId, options, new Date()), (result) => `Meeting updated (${meetingRef(result, meetingId)})`);
    });
}

function registerTranscriptCommands({ program, exec }: MeetingCliKit): void {
  program
    .command("meeting-retranscribe <meeting>")
    .description("Transcribe the audio again with another transcriber. The earlier transcript is kept as a run; switch with meeting-use-transcript.")
    .option("--transcriber <name>", "apple, groq, or groq:<model> (required)")
    .option("--json", "Emit { schemaVersion: 1, meeting } to stdout")
    .action(async (meetingId: string, options: { transcriber?: string; json?: boolean }) => {
      await exec(options.json, () => buildMeetingRetranscribeCommand(meetingId, options), (result) => `Transcribing again (${meetingRef(result, meetingId)})`);
    });

  program
    .command("meeting-use-transcript <meeting> <run>")
    .description("Show a different transcript run for the meeting (run ids are in meeting-show).")
    .option("--json", "Emit { schemaVersion: 1, meeting } to stdout")
    .action(async (meetingId: string, runId: string, options: { json?: boolean }) => {
      await exec(options.json, () => ({ type: "useMeetingTranscript", meetingId, runId: requireText(runId, "<run>") }), (result) => `Transcript ${runId} is now shown (${meetingRef(result, meetingId)})`);
    });

  program
    .command("meeting-finish-apple <meeting>")
    .description("A Groq transcript is waiting for its next hourly or daily share: keep what Groq already transcribed and let Apple do the rest now. Only while it waits; needs the Picky app.")
    .option("--json", "Emit { schemaVersion: 1, meeting } to stdout")
    .action(async (meetingId: string, options: { json?: boolean }) => {
      await exec(options.json, () => ({ type: "finishMeetingTranscriptWithApple", meetingId }), (result) => `Finishing with Apple (${meetingRef(result, meetingId)})`);
    });

  program
    .command("meeting-memo <meeting> <text>")
    .description("Add one line to the meeting's memo (a Markdown list item: \"- mm:ss text\" while it records or with --at, \"- text\" otherwise). The summary reads the memo and weighs it. To rewrite the whole memo, use meeting-memo-set.")
    .option("--at <mm:ss>", "Where in the recording the memo belongs, such as 04:12 (default: now while recording, none after)")
    .option("--json", "Emit { schemaVersion: 1, meeting } to stdout")
    .addHelpText("after", `
Examples:
  $ picky meeting-memo latest "Minji owns the budget decision" --at 12:30
`)
    .action(async (meetingId: string, text: string, options: { at?: string; json?: boolean }) => {
      await exec(options.json, () => buildMeetingMemoCommand(meetingId, text, options), (result) => `Memo line added (${meetingRef(result, meetingId)})`);
    });

  program
    .command("meeting-memo-set <meeting> <text>")
    .description("Replace the whole memo of a meeting with Markdown text (an empty text \"\" clears it; at most 20000 characters). meeting-show prints the memo; read it first to keep what is there. Put -- before a text that starts with a dash. The summary reads the memo the next time it is written.")
    .option("--json", "Emit { schemaVersion: 1, meeting } to stdout")
    .addHelpText("after", `
Examples:
  $ picky meeting-memo-set latest -- $'- [x] Send the deck to Joon\\n- 12:30 Minji owns the budget decision'
  $ picky meeting-memo-set latest ""
`)
    .action(async (meetingId: string, text: string, options: { json?: boolean }) => {
      await exec(options.json, () => buildMeetingMemoSetCommand(meetingId, text), (result) => `${text.trim() === "" ? "Memo cleared" : "Memo saved"} (${meetingRef(result, meetingId)})`);
    });

  program
    .command("meeting-context <meeting> [text]")
    .description("Tell what the transcript and the notes should know about a meeting: who is who, names of people, products, and companies, what it was for. Its short terms (between commas or lines) join the transcriber's vocabulary, the whole text goes to the summary, and the summary also reads what the user's memory holds about these names. It replaces the earlier context and takes effect the next time: run meeting-summarize to write the notes again, or meeting-retranscribe to transcribe again.")
    .option("--clear", "Remove the context")
    .option("--json", "Emit { schemaVersion: 1, meeting } to stdout")
    .addHelpText("after", `
Examples:
  $ picky meeting-context latest "마야(PM), 하르샤(디자이너), Altos(고객사), 결제 연동 B안"
  $ picky meeting-summarize latest
`)
    .action(async (meetingId: string, text: string | undefined, options: { clear?: boolean; json?: boolean }) => {
      await exec(options.json, () => buildMeetingContextCommand(meetingId, text, options), (result) =>
        `${options.clear ? "Context removed" : "Context saved"} (${meetingRef(result, meetingId)}); it applies to the next meeting-summarize or meeting-retranscribe`);
    });

  program
    .command("meeting-summarize <meeting>")
    .description("Write the summary again from the shown transcript. Only open actions are replaced; handed-off and finished ones stay.")
    .option("--json", "Emit { schemaVersion: 1, meeting } to stdout")
    .action(async (meetingId: string, options: { json?: boolean }) => {
      await exec(options.json, () => ({ type: "summarizeMeeting", meetingId }), (result) => `Summarizing (${meetingRef(result, meetingId)})`);
    });

  program
    .command("meeting-settings")
    .description("Show the meeting settings, or change them.")
    .option("--transcriber <name>", "Final transcriber for new meetings: apple, groq, or groq:<model>. The live text while recording is always Apple")
    .option("--calendar-sync <on|off>", "Read upcoming events from the connected Google Calendar into planned meetings")
    .option("--briefings <on|off>", "Write a briefing before planned meetings that have attendees")
    .option("--brief-auto <on|off>", "Write each briefing by itself. Off (the default): the dock offers it before the meeting, and meeting-brief writes one now")
    .option("--brief-lead <duration>", "How long before the start a briefing arrives (or, with --brief-auto off, is offered), 1 to 120 minutes, such as 10m or 1h")
    .option("--brief-instructions <text>", "What every briefing should look into or look like, in the user's words (an empty text \"\" clears it). With it, every briefing is gathered by a Task")
    .option("--detect-calls <on|off>", "The app asks whether to record when a call app starts using the microphone")
    .option("--live-candidates <on|off>", "While recording, look for promises in the live transcript about every two minutes")
    .option("--json", "Emit { schemaVersion: 1, settings } to stdout")
    .action(async (options: MeetingSettingsOptions & { json?: boolean }) => {
      await exec(options.json, () => buildMeetingSettingsCommand(options), (result) => describeSettings(result.settings));
    });
}

/** One setting per line, as the flags of `meeting-settings` name them. */
export function describeSettings(settings: MeetingSettings | undefined): string {
  if (!settings) return "transcriber: ?";
  const onOff = (value: boolean): string => (value ? "on" : "off");
  return [
    `transcriber: ${settings.transcriber}`,
    `calendar-sync: ${onOff(settings.calendarSync)}`,
    `briefings: ${onOff(settings.briefings)}`,
    `brief-auto: ${onOff(settings.briefingAuto)}`,
    `brief-lead: ${settings.briefingLeadMinutes}m`,
    `brief-instructions: ${settings.briefingInstructions.trim() === "" ? "(none)" : settings.briefingInstructions.trim()}`,
    `detect-calls: ${onOff(settings.detectCalls)}`,
    `live-candidates: ${onOff(settings.liveCandidates)}`,
  ].join("\n");
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** `YYYY-MM-DD` is the start of that day here; anything else is a meeting time. */
function parseCalendarBound(value: string, now: Date, flag: string): Date {
  const match = DATE_ONLY.exec(value.trim());
  if (!match) return parseMeetingTime(value, now, flag);
  const day = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (day.getFullYear() !== Number(match[1]) || day.getMonth() !== Number(match[2]) - 1 || day.getDate() !== Number(match[3])) {
    throw new MeetingCliInputError(`${flag}: no such day "${value}"`);
  }
  return day;
}

/** `meeting-calendar`: from the start of today for a week unless `--from`/`--to` say otherwise; `--to` alone counts back a week. */
export function buildMeetingCalendarCommand(options: { from?: string; to?: string }, now: Date): MeetingFrame {
  const week = 7 * 24 * 60 * 60_000;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const from = options.from !== undefined ? parseCalendarBound(options.from, now, "--from")
    : options.to !== undefined ? new Date(parseCalendarBound(options.to, now, "--to").getTime() - week) : today;
  const to = options.to !== undefined ? parseCalendarBound(options.to, now, "--to") : new Date(from.getTime() + week);
  if (to <= from) throw new MeetingCliInputError("--to must be after --from");
  if (to.getTime() - from.getTime() > 62 * 24 * 60 * 60_000) throw new MeetingCliInputError("The range can span at most 62 days");
  return { type: "listCalendarEvents", from: from.toISOString(), to: to.toISOString() };
}

/** One line per event: its time, title, and who is coming. */
export function describeCalendarEvents(listing: MeetingCommandResult["calendarEvents"]): string {
  if (!listing || listing.state === "notConnected") return "No Google calendar is connected (connect it in Hub > Integrations)";
  if (listing.events.length === 0) return "No events in this range";
  return listing.events.map((event) => {
    const start = new Date(event.start);
    const day = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}-${String(start.getDate()).padStart(2, "0")}`;
    const when = event.allDay ? `${day} (all day)` : formatAlarmTime(event.start, new Date(0));
    const guests = event.attendees.filter((attendee) => attendee.self !== true).map((attendee) => attendee.name);
    return [
      event.ref, when, event.title || "(no title)",
      ...(guests.length > 0 ? [`with ${guests.slice(0, 5).join(", ")}${guests.length > 5 ? ` +${guests.length - 5}` : ""}`] : []),
      ...(event.seriesRef !== undefined ? [`series ${event.seriesRef}${event.seriesExcluded ? " [excluded]" : ""}`] : []),
    ].join("  ");
  }).join("\n");
}

/** What `meeting-sync` printed for one calendar sync. */
function describeCalendarSync(calendar: MeetingCommandResult["calendar"]): string {
  if (!calendar) return "Calendar synced";
  if (calendar.state === "off") return "Calendar sync is off (picky meeting-settings --calendar-sync on)";
  if (calendar.state === "notConnected") return "No calendar is connected, so nothing changed";
  return `Calendar synced: ${calendar.created} planned, ${calendar.updated} updated, ${calendar.cancelled} cancelled`;
}

function registerPlanningCommands({ program, exec, caller }: MeetingCliKit): void {
  program
    .command("meeting-calendar")
    .description("List the events of the connected Google Calendar, meetings or not, as the Hub calendar shows them (without cancelled or declined ones). Nothing is saved; use meeting-plan to make one a planned meeting.")
    .option("--from <time>", `Start of the range (default: today): YYYY-MM-DD or ${EVENT_TIME_HELP}`)
    .option("--to <time>", "End of the range (default: a week after --from; at most 62 days)")
    .option("--json", "Emit { schemaVersion: 1, calendarEvents } to stdout")
    .action(async (options: { from?: string; to?: string; json?: boolean }) => {
      await exec(options.json, () => buildMeetingCalendarCommand(options, new Date()), (result) => describeCalendarEvents(result.calendarEvents));
    });

  program
    .command("meeting-sync")
    .description("Read the connected Google Calendar now (the next day and a half) and plan, update, or cancel the upcoming meetings to match. Picky also does this every 15 minutes. With no calendar connected nothing changes.")
    .option("--json", "Emit { schemaVersion: 1, meetings, calendar } to stdout")
    .action(async (options: { json?: boolean }) => {
      await exec(options.json, () => ({ type: "syncMeetingCalendar" }), (result) => {
        const upcoming = result.meetings ?? [];
        return [describeCalendarSync(result.calendar), ...upcoming.map(describeMeeting)].join("\n");
      });
    });

  program
    .command("meeting-brief <meeting>")
    .description("Write the briefing of a planned meeting now, from the earlier meetings with the same people or title. When the meeting has a memo or context, the settings hold briefing instructions, or --note is given, a Task gathers for it first: it opens the links the user left there (a Notion page, a Slack thread) with the user's own tools, which takes a few minutes. Returns once it has started (meeting-show says \"briefing: being written\" until it is done, and why if it failed); --wait returns when it is posted. It arrives in the inbox before the meeting; writing again replaces one that has not arrived yet.")
    .option("--at <time>", `When it arrives (default: the briefing lead before the start; now if that has passed): ${EVENT_TIME_HELP}`)
    .option("--note <text>", "What the user asks of this briefing, such as another thread to read or a shorter form. It goes to the Task that gathered for this meeting before, which still has what it read")
    .option("--wait", "Return when the briefing is posted (up to 12 minutes) instead of as soon as it starts")
    .option("--json", "Emit { schemaVersion: 1, meeting } to stdout")
    .action(async (meetingId: string, options: { at?: string; note?: string; wait?: boolean; json?: boolean }) => {
      await exec(options.json, () => buildMeetingBriefCommand(meetingId, options, new Date()), (result) =>
        describeMeetingBriefResult(result.meeting, meetingRef(result, meetingId), options.wait === true));
    });

  program
    .command("meeting-auto-record <meeting> <state>")
    .description("Record a planned meeting on its own when it starts (<state> is on or off). Needs the Picky app open at the start. Turning it on is refused when it was asked for from the phone.")
    .option("--json", "Emit { schemaVersion: 1, meeting } to stdout")
    .action(async (meetingId: string, state: string, options: { json?: boolean }) => {
      await exec(options.json, () => buildMeetingAutoRecordCommand(meetingId, state, { cwd: process.cwd(), now: new Date(), ...caller() }), (result) =>
        `${result.meeting?.autoRecord ? "Will record on its own when it starts" : "Will not record on its own"} (${meetingRef(result, meetingId)})`);
    });

  program
    .command("meeting-series")
    .description("List the recurring events that are excluded from meetings: no planned meeting, briefing, or offer to record is made for them.")
    .option("--json", "Emit { schemaVersion: 1, excludedSeries } to stdout")
    .action(async (options: { json?: boolean }) => {
      await exec(options.json, () => ({ type: "listExcludedMeetingSeries" }), (result) => describeExcludedSeries(result.excludedSeries));
    });

  program
    .command("meeting-series-exclude [meeting]")
    .description("Exclude a recurring event from meetings: its planned meetings are removed with their briefings, and none is planned for later occurrences. The event stays in the calendar, and one occurrence can still be planned with meeting-plan. Name it by one of its planned meetings, or with --series. --undo takes it back; its occurrences are planned again at the next calendar sync.")
    .option("--series <ref>", "The recurring event as meeting-calendar and meeting-series print it (google:<id>)")
    .option("--undo", "Plan meetings for this recurring event again")
    .option("--json", "Emit { schemaVersion: 1, excludedSeries } to stdout")
    .action(async (meetingId: string | undefined, options: { series?: string; undo?: boolean; json?: boolean }) => {
      await exec(options.json, () => buildMeetingSeriesCommand(meetingId, options), (result) =>
        `${options.undo ? "Meetings are planned for this recurring event again" : "Excluded: no meeting is planned for this recurring event"}\n${describeExcludedSeries(result.excludedSeries)}`);
    });
}

function registerActionCommands({ program, exec, caller }: MeetingCliKit): void {
  program
    .command("meeting-actions <meeting>")
    .description("List a meeting's actions as `#number status owner title`. Statuses: open, handing, running, done. Owner: me, unknown, other, or the other person's name.")
    .option("--json", "Emit { schemaVersion: 1, actions } to stdout")
    .action(async (meetingId: string, options: { json?: boolean }) => {
      await exec(options.json, () => ({ type: "listMeetingActions", meetingId }), (result) => {
        const actions = result.actions ?? [];
        return actions.length === 0 ? "(no actions)" : actions.map(describeMeetingAction).join("\n");
      });
    });

  program
    .command("meeting-action-add <meeting> <action>")
    .description("Add an action the summary missed.")
    .option("--at <mm:ss>", "Where in the recording it was said, such as 04:12")
    .option("--owner <who>", "Who does it: me (the default), unknown, other, or the person's name")
    .addOption(program.createOption("--kind <kind>").hideHelp())
    .option("--json", "Emit { schemaVersion: 1, actions } to stdout")
    .action(async (meetingId: string, title: string, options: { at?: string; owner?: string; kind?: string; json?: boolean }) => {
      await exec(options.json, () => buildMeetingActionAddCommand(meetingId, title, options), (result) => `Action added (${meetingRef(result, meetingId)})`);
    });

  program
    .command("meeting-action-edit <meeting> <number>")
    .description("Change an action's title or who does it.")
    .option("--title <title>", "New title")
    .option("--owner <who>", "me, unknown, other, or the person's name")
    .addOption(program.createOption("--kind <kind>").hideHelp())
    .option("--json", "Emit { schemaVersion: 1, actions } to stdout")
    .action(async (meetingId: string, number: string, options: { title?: string; owner?: string; kind?: string; json?: boolean }) => {
      await exec(options.json, () => buildMeetingActionEditCommand(meetingId, number, options), () => `Action #${number} updated (${meetingId})`);
    });

  program
    .command("meeting-action-done <meeting> <number>")
    .description("Mark an action done, or with --undo put it back among the open ones.")
    .option("--undo", "Mark it not done")
    .option("--json", "Emit { schemaVersion: 1, actions } to stdout")
    .action(async (meetingId: string, number: string, options: { undo?: boolean; json?: boolean }) => {
      await exec(options.json, () => ({ type: "setMeetingActionDone", meetingId, number: parseActionNumber(number), done: options.undo !== true }), () => `Action #${number} ${options.undo ? "marked open again" : "marked done"} (${meetingId})`);
    });

  program
    .command("meeting-action-remove <meeting> <number>")
    .description("Remove an action from the meeting's list for good; writing the notes again does not bring it back. Use it for an action that is not one, and meeting-action-done for one that was done. Refused while a Pickle works on it.")
    .option("--json", "Emit { schemaVersion: 1, actions } to stdout")
    .action(async (meetingId: string, number: string, options: { json?: boolean }) => {
      await exec(options.json, () => ({ type: "removeMeetingAction", meetingId, number: parseActionNumber(number) }), () => `Action #${number} removed (${meetingId})`);
    });

  program
    .command("meeting-handoff <meeting> <numbers...>")
    .description("Hand open actions to Pickles: one Pickle per action (--each, the default) or one for all of them (--group). Draft actions leave a Gmail draft and send nothing.")
    .option("--each", "One Pickle per action (default)")
    .option("--group", "One Pickle for all the actions")
    .option("--cwd <folder>", "Folder the Pickles work in (default: the Host's default)")
    .option("--json", "Emit { schemaVersion: 1, pickles } to stdout")
    .addHelpText("after", `
Examples:
  $ picky meeting-handoff latest 1 3 --group --cwd ~/Documents/partner
`)
    .action(async (meetingId: string, numbers: string[], options: { each?: boolean; group?: boolean; cwd?: string; json?: boolean }) => {
      await exec(options.json, () => buildMeetingHandoffCommand(meetingId, numbers, options, { cwd: process.cwd(), now: new Date(), ...caller() }), (result) => {
        const pickles = result.pickles ?? [];
        return pickles.length === 0
          ? "No Pickle started"
          : pickles.map((pickle) => `Action ${pickle.numbers.map((number) => `#${number}`).join(", ")} handed to Pickle ${pickle.sessionId}`).join("\n");
      });
    });

  program
    .command("meeting-delete <meeting>")
    .description("Delete a meeting with its audio, transcripts, notes, and actions. Cannot be undone; refused while it is recording.")
    .option("--yes", "Confirm. Use only when the user asked to delete it")
    .action(async (meetingId: string, options: { yes?: boolean }) => {
      await exec(false, () => buildMeetingDeleteCommand("deleteMeeting", meetingId, options), () => `Meeting deleted (${meetingId})`);
    });

  program
    .command("meeting-audio-delete <meeting>")
    .description("Delete a meeting's audio files and keep its transcripts, notes, and actions. Cannot be undone.")
    .option("--yes", "Confirm. Use only when the user asked to delete the audio")
    .action(async (meetingId: string, options: { yes?: boolean }) => {
      await exec(false, () => buildMeetingDeleteCommand("deleteMeetingAudio", meetingId, options), () => `Meeting audio deleted (${meetingId})`);
    });
}
