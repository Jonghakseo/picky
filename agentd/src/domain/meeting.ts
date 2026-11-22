import { z } from "zod";
import { isoTimestamp } from "../protocol-base.js";
import { MeetingBriefingSourceSchema, MeetingMaterialSchema, type MeetingPromptMaterial } from "./meeting-material.js";

/**
 * Meeting records as every side reads them (docs/meeting-mode-plan.md, docs/meeting-mode-implementation.md). The Host keeps them in
 * `picky.db` and the meeting folder (`host/meeting-*`); the CLI and the app read and change them only through the Host's session
 * endpoint (`host/meeting-protocol.ts`). The app records and transcribes (ScreenCaptureKit, Apple Speech, Groq) for the Host; the
 * primary daemon writes the summary (`MeetingSummarizer`).
 */

export const MeetingIdSchema = z.string().min(1).max(128);

/** The longest standing briefing instructions (the `briefingInstructions` setting) and the longest note to one briefing (`meeting-brief --note`). */
export const MEETING_BRIEFING_INSTRUCTIONS_MAX_CHARS = 2000;

/**
 * `planned`: an upcoming meeting with no audio yet. `recording`/`paused`: the app is capturing it. `transcribing`: the app is turning
 * its audio into text. `waitingApp`: transcription needs the app, which is not connected. `summarizing`: the primary is writing the
 * notes. `ready`: notes and actions exist. `failed`: the last step failed; `failure` says why and the CLI or a button retries it.
 */
export const MeetingStatusSchema = z.enum(["planned", "recording", "paused", "transcribing", "waitingApp", "summarizing", "ready", "failed"]);
export type MeetingStatus = z.infer<typeof MeetingStatusSchema>;

/**
 * `virtual`: a spoken conversation with Picky wearing a persona (docs/virtual-meeting-plan.md). It records like a `recorded` meeting
 * (`recording`/`paused`), its transcript is written while it runs, and it goes from the end of the capture straight to `summarizing`.
 */
export const MeetingSourceSchema = z.enum(["recorded", "imported", "planned", "virtual"]);
export type MeetingSource = z.infer<typeof MeetingSourceSchema>;

/** `apple` (on-device) or `groq:<model>`. */
export const MeetingTranscriberSchema = z.string().regex(/^(apple|groq:[a-z0-9.\-]+)$/);

/** Who made a transcript run: a transcriber, or `file` for a transcript the user imported as text (txt, md, srt, vtt). */
export const MeetingRunTranscriberSchema = z.union([MeetingTranscriberSchema, z.literal("file"), z.literal("virtual")]);

// ---- Virtual meetings (docs/virtual-meeting-plan.md, docs/virtual-meeting-implementation.md) ----

/** How the user talks in a virtual meeting: holding the voice shortcut, or just speaking (the app finds the end of speech). */
export const MeetingTalkModeSchema = z.enum(["pushToTalk", "handsFree"]);
export type MeetingTalkMode = z.infer<typeof MeetingTalkModeSchema>;

export const MEETING_PERSONA_NAME_MAX_CHARS = 60;
export const MEETING_PERSONA_DESCRIPTION_MAX_CHARS = 2000;
export const MEETING_PERSONA_FEEDBACK_MAX_CHARS = 1000;
/** The name a virtual meeting's other side has when the user chose no persona: Picky talks as itself. */
export const MEETING_NO_PERSONA_NAME = "Picky";

/** Who opens the conversation: the persona (it hears the agenda and asks first) or the user. */
export const MeetingPersonaOpensSchema = z.enum(["persona", "me"]);

/** What the user writes of a persona. */
export const MeetingPersonaInputSchema = z.object({
  name: z.string().min(1).max(MEETING_PERSONA_NAME_MAX_CHARS),
  /** Character, way of speaking, what it presses on. It becomes part of the conversation's system prompt. */
  description: z.string().min(1).max(MEETING_PERSONA_DESCRIPTION_MAX_CHARS),
  opens: MeetingPersonaOpensSchema.default("persona"),
  /** What the feedback in the notes looks at. Empty: the notes of its meetings carry no feedback. */
  feedback: z.string().max(MEETING_PERSONA_FEEDBACK_MAX_CHARS).default(""),
});
export type MeetingPersonaInput = z.infer<typeof MeetingPersonaInputSchema>;

/**
 * A persona the user can talk with. The six the list starts with are only seeded once (`seedMeetingPersonas`): from then on every
 * persona is the user's own to edit or delete, and a deleted one does not come back.
 */
export const MeetingPersonaSchema = MeetingPersonaInputSchema.extend({
  id: z.string().min(1).max(64),
  createdAt: isoTimestamp,
  updatedAt: isoTimestamp,
});
export type MeetingPersona = z.infer<typeof MeetingPersonaSchema>;

/** What lists show of a virtual meeting. */
export const MeetingVirtualSchema = z.object({
  /** The persona's name as it was when the meeting started, or `MEETING_NO_PERSONA_NAME`. Transcripts name the other side by it. */
  personaName: z.string().min(1).max(MEETING_PERSONA_NAME_MAX_CHARS),
  mode: MeetingTalkModeSchema,
  /** The meeting is paused because nobody spoke for a while (hands-free), not because the user paused it. */
  pausedBySilence: z.boolean().optional(),
});
export type MeetingVirtual = z.infer<typeof MeetingVirtualSchema>;

/**
 * The persona of one virtual meeting, copied when the meeting started: editing or deleting the persona later leaves the meeting as it
 * was. `description` is empty when the user chose no persona.
 */
export const MeetingVirtualPersonaSchema = z.object({
  /** The persona it was copied from; absent for a one-time persona and for no persona. */
  id: z.string().max(64).optional(),
  description: z.string().max(MEETING_PERSONA_DESCRIPTION_MAX_CHARS),
  opens: MeetingPersonaOpensSchema,
  feedback: z.string().max(MEETING_PERSONA_FEEDBACK_MAX_CHARS),
});
export type MeetingVirtualPersona = z.infer<typeof MeetingVirtualPersonaSchema>;

/**
 * A virtual meeting's transcript, by the fields a recorded meeting's has: the user's lines have `speaker: "me"`, the persona's have
 * `voice: MEETING_PERSONA_VOICE`, and the run names that voice after the persona (`voiceNames`).
 */
export const MEETING_PERSONA_VOICE = 1;

/** `self`: the user, as the calendar marks them on their own events. The Hub shows them as 나 and the summary knows the user by them. */
export const MeetingAttendeeSchema = z.object({ name: z.string().min(1).max(200), email: z.string().max(320).optional(), self: z.boolean().optional() });
export type MeetingAttendee = z.infer<typeof MeetingAttendeeSchema>;

/** The attendees other than the user: who the briefing is about, and whom a meeting shares with another. */
export function otherAttendees<T extends { self?: boolean | undefined }>(attendees: readonly T[]): T[] {
  return attendees.filter((attendee) => attendee.self !== true);
}

/**
 * The event a meeting belongs to: Picky's own record (plan 4.6). `origin` says where the values came from; `ref` links an external
 * event (`google:<eventId>`) when there is one. Without a calendar connection it is `manual` or `screen` and has no `ref`.
 */
export const MeetingEventSchema = z.object({
  title: z.string().min(1).max(300),
  start: isoTimestamp,
  end: isoTimestamp.optional(),
  attendees: z.array(MeetingAttendeeSchema).max(100).default([]),
  origin: z.enum(["manual", "screen", "google"]),
  ref: z.string().max(300).optional(),
  /** The calendar event's place, when it has one. */
  location: z.string().max(500).optional(),
  /** The recurring event this one is an occurrence of (`google:<recurringEventId>`). Absent for an event that happens once. */
  seriesRef: z.string().regex(/^google:\S+$/).max(300).optional(),
});
export type MeetingEvent = z.infer<typeof MeetingEventSchema>;

/**
 * An event a client may link to a meeting, plan, or import or record into: only an event of the connected Google calendar (2026-11-06).
 * Meetings linked to a `manual` or `screen` event before then keep reading as they are, which is why `MeetingEventSchema` still has them.
 */
export const GoogleMeetingEventSchema = MeetingEventSchema.extend({
  origin: z.literal("google"),
  ref: z.string().regex(/^google:\S+$/).max(300),
});

/**
 * Who was in a meeting: the user's own list when they set one, otherwise the linked event's. The meeting's list stays when the calendar
 * changes the event's, and survives unlinking or linking another event.
 */
/** The most voices the user can ask the diarizer for. */
export const MEETING_SPEAKER_COUNT_MAX = 20;
/** Above this many attendees the list stops being a guess at who spoke (an all-hands), and the diarizer counts the voices itself. */
const MEETING_ATTENDEE_SPEAKER_COUNT_MAX = 10;

/**
 * How many voices the diarizer is told to find at the meeting's next transcription. The user's choice wins (`0` is their choice to let
 * the diarizer count). Without one, the attendee list is the count when it names 2 to 10 people, the user included: the diarizer makes
 * exactly that many voices, so a list that says nothing about who spoke is left out. No `count` means the diarizer counts.
 */
export function meetingSpeakerCount(chosen: number | undefined, attendees: readonly unknown[]): { count?: number; fromAttendees: boolean } {
  if (chosen !== undefined) return chosen > 0 ? { count: chosen, fromAttendees: false } : { fromAttendees: false };
  if (attendees.length >= 2 && attendees.length <= MEETING_ATTENDEE_SPEAKER_COUNT_MAX) return { count: attendees.length, fromAttendees: true };
  return { fromAttendees: false };
}

export function meetingAttendees(own: readonly MeetingAttendee[] | undefined, event: { attendees: readonly MeetingAttendee[] } | undefined): MeetingAttendee[] {
  return [...(own ?? event?.attendees ?? [])];
}

/**
 * Where a meeting is held: the place the user wrote, otherwise the linked event's. An empty text is the user's choice of no place, so
 * the event's does not come back. Like the attendee list, the user's place stays when the calendar changes the event's.
 */
export function meetingLocation(own: string | undefined, event: { location?: string | undefined } | undefined): string | undefined {
  return (own ?? event?.location)?.trim() || undefined;
}

export const MeetingAudioRoleSchema = z.enum(["system", "mic", "original"]);
export type MeetingAudioRole = z.infer<typeof MeetingAudioRoleSchema>;

export const MeetingAudioFileSchema = z.object({
  role: MeetingAudioRoleSchema,
  /** Absolute path inside the meeting's folder. */
  path: z.string(),
  bytes: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative().optional(),
});

/** Why a meeting is waiting: the app is not connected, or Groq's share for this hour (or day) is used up until `resumeAt`. */
export const MeetingWaitSchema = z.object({
  reason: z.enum(["needsApp", "groqBudget"]),
  resumeAt: isoTimestamp.optional(),
});

/**
 * Who said they would do an action: the user (`me`), someone else (`other`, with `ownerName` when the notes know the name), or
 * nobody certain (`unknown`). How a Pickle carries it out is the Pickle's call; an email is always left as an unsent Gmail draft.
 */
export const MeetingActionOwnerSchema = z.enum(["me", "other", "unknown"]);
export type MeetingActionOwner = z.infer<typeof MeetingActionOwnerSchema>;
export const MeetingActionOwnerNameSchema = z.string().min(1).max(100);

/** An action as one line of a model's prompt: the title, and who does it when that is known. */
export function describeOwnedAction(action: { title: string; owner: MeetingActionOwner; ownerName?: string }): string {
  if (action.owner === "me") return `${action.title} (the user)`;
  if (action.owner === "other") return `${action.title} (${action.ownerName ?? "someone else"})`;
  return action.title;
}

/**
 * `open`: not handed off. `handing`: the Host claimed it and is creating its Pickle (plan 4.7). `running`: a Pickle works on it.
 * `done`: finished (by the Pickle or marked by the user).
 */
export const MeetingActionStatusSchema = z.enum(["open", "handing", "running", "done"]);
export type MeetingActionStatus = z.infer<typeof MeetingActionStatusSchema>;

export const MeetingActionSchema = z.object({
  meetingId: MeetingIdSchema,
  /** 1-based, stable for the meeting. New actions get the next number; numbers are never reused. */
  number: z.number().int().positive(),
  title: z.string().min(1).max(500),
  owner: MeetingActionOwnerSchema,
  /** The other person's name, only with `owner: "other"`. */
  ownerName: MeetingActionOwnerNameSchema.optional(),
  status: MeetingActionStatusSchema,
  /** Where in the recording the promise was made, and the words. Absent for an action the user added without one. */
  evidenceMs: z.number().int().nonnegative().optional(),
  quote: z.string().max(500).optional(),
  pickleSessionId: z.string().optional(),
  /** Why the action went back to `open`: creation failed, or its Pickle was deleted. Cleared when it is handed off again. */
  reason: z.string().max(500).optional(),
  updatedAt: isoTimestamp,
});
export type MeetingAction = z.infer<typeof MeetingActionSchema>;

/** One meeting as lists show it. */
export const MeetingSummarySchema = z.object({
  id: MeetingIdSchema,
  title: z.string(),
  source: MeetingSourceSchema,
  status: MeetingStatusSchema,
  /** Recorded: when capture started and ended. Imported: the file's recording time if known. Planned: unset. */
  startedAt: isoTimestamp.optional(),
  endedAt: isoTimestamp.optional(),
  durationMs: z.number().int().nonnegative().optional(),
  event: MeetingEventSchema.optional(),
  /** Who was in the meeting: the list the user set, else the linked event's (`meetingAttendees`). */
  attendees: z.array(MeetingAttendeeSchema).max(100).default([]),
  /** Where the meeting is held: the place the user wrote, else the linked event's (`meetingLocation`). Absent: no place. */
  location: z.string().max(500).optional(),
  /** How many voices the next transcription's diarizer is told to find (`meetingSpeakerCount`). Absent: it counts them itself. */
  speakerCount: z.number().int().min(1).max(MEETING_SPEAKER_COUNT_MAX).optional(),
  /** `speakerCount` is the number of attendees, not a number the user chose. */
  speakerCountFromAttendees: z.boolean().optional(),
  /** The capture stopped without a clean finish (the app quit or crashed); the audio up to then was kept. */
  interrupted: z.boolean(),
  wait: MeetingWaitSchema.optional(),
  failure: z.string().optional(),
  /** The transcript run the meeting shows. */
  visibleRunId: z.string().optional(),
  transcriber: MeetingRunTranscriberSchema.optional(),
  /** Imported as a text transcript: there is no audio, so it cannot be transcribed again. */
  textOnly: z.boolean().optional(),
  actionCounts: z.object({
    total: z.number().int().nonnegative(),
    open: z.number().int().nonnegative(),
    handing: z.number().int().nonnegative(),
    running: z.number().int().nonnegative(),
    done: z.number().int().nonnegative(),
  }),
  /** Notes were written and the user has not opened them in the app yet; the Hub marks them and the menu bar counts them. */
  notesUnread: z.boolean().default(false),
  /**
   * Notes were written for this meeting before, from any transcript. A summary that runs while this is true writes them again (a
   * voice was named, the user asked, or the meeting was transcribed again); the dock and the notes banner show only the first one.
   */
  hasNotes: z.boolean().default(false),
  /** Start recording on its own when this planned meeting starts (the briefing's "시작하면 바로 기록하기"). */
  autoRecord: z.boolean().default(false),
  /** The briefing post (scheduled or arrived) for this planned meeting. */
  briefingItemId: z.string().optional(),
  /**
   * A planned meeting's briefing is being written now (by the clock or `meeting-brief`), since this time. A run with a Task takes minutes;
   * `briefingItemId` changes when it posts. Absent from older Hosts.
   */
  briefingWriting: z.object({ since: isoTimestamp }).optional(),
  /** The last briefing run for this planned meeting failed, and why; gone when the next one starts. Absent from older Hosts. */
  briefingFailure: z.object({ at: isoTimestamp, reason: z.string() }).optional(),
  /** Only on a `virtual` meeting: who the user talks with and how. */
  virtual: MeetingVirtualSchema.optional(),
  /** While recording: promises the live transcript suggests so far, newest last (at most 20). Cleared when the notes are written. */
  liveCandidates: z.array(z.object({ atMs: z.number().int().nonnegative(), title: z.string().min(1).max(300) })).max(20).default([]),
  bytes: z.number().int().nonnegative(),
  createdAt: isoTimestamp,
  updatedAt: isoTimestamp,
});
export type MeetingSummary = z.infer<typeof MeetingSummarySchema>;

export const MeetingNotesSchema = z.object({
  /** Markdown: a short summary, then what was decided. */
  summary: z.string(),
  decisions: z.array(z.string()),
  /** Markdown, only for a virtual meeting: how the user did, as the persona's feedback instructions ask. */
  feedback: z.string().optional(),
  runId: z.string(),
  createdAt: isoTimestamp,
});

/**
 * Who a diarized voice of a run is, as the user said in the 전사 tab or `meeting-speaker`: the user (`me`) or a name. At most one voice of
 * a run is the user. Voice numbers belong to their run, so a new transcript starts with none.
 */
export const MeetingVoiceNameSchema = z.object({
  voice: z.number().int().min(1).max(99),
  name: z.string().min(1).max(100).optional(),
  me: z.literal(true).optional(),
}).refine((entry) => (entry.name !== undefined) !== (entry.me === true), { message: "A voice is either the user (me) or has a name." });
export type MeetingVoiceName = z.infer<typeof MeetingVoiceNameSchema>;

export const MeetingTranscriptRunSchema = z.object({
  id: z.string(),
  meetingId: MeetingIdSchema,
  transcriber: MeetingRunTranscriberSchema,
  state: z.enum(["queued", "running", "done", "failed"]),
  createdAt: isoTimestamp,
  finishedAt: isoTimestamp.optional(),
  /** Audio seconds sent to a remote transcriber (Groq usage). */
  sentSeconds: z.number().nonnegative().optional(),
  error: z.string().optional(),
  /** Names the user gave the run's voices, by voice number. Absent when none. */
  voiceNames: z.array(MeetingVoiceNameSchema).max(99).optional(),
});
export type MeetingTranscriptRun = z.infer<typeof MeetingTranscriptRunSchema>;

export const MeetingSegmentSchema = z.object({
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().nonnegative(),
  /** From which recorded track was louder; absent for an imported single file. */
  speaker: z.enum(["me", "them"]).optional(),
  /**
   * The speaker-diarization voice of the line, numbered 1, 2, ... in the order the voices are first heard in this run: the same number is
   * the same person throughout the run. Absent when diarization did not run, and for the user's own voice once it is told apart from the
   * others (then `speaker` is `me`).
   */
  voice: z.number().int().min(1).max(99).optional(),
  text: z.string(),
  /** Whisper's no-speech probability was high: maybe a hallucination. */
  suspect: z.boolean().optional(),
});
export type MeetingSegment = z.infer<typeof MeetingSegmentSchema>;

/**
 * Who speaks a line, as the summarizer and `meeting-transcript` print it: `speaker-2` for a diarized voice, else `me` or `them`, else
 * nothing. One token without spaces, so a `[mm:ss] label: ` prefix stays easy to strip.
 */
export function meetingSegmentSpeakerLabel(segment: Pick<MeetingSegment, "speaker" | "voice">): string | undefined {
  if (segment.voice !== undefined) return `speaker-${segment.voice}`;
  return segment.speaker;
}

/** A meeting in full, for its page and `meeting-show`. */
export const MeetingDetailSchema = MeetingSummarySchema.extend({
  audio: z.array(MeetingAudioFileSchema),
  folder: z.string(),
  notes: MeetingNotesSchema.optional(),
  actions: z.array(MeetingActionSchema),
  runs: z.array(MeetingTranscriptRunSchema),
  /**
   * What the user wrote about the meeting (Markdown), before, during (the card adds timed `- mm:ss text` lines), or after it. The summary
   * reads it. Absent when empty.
   */
  memo: z.string().optional(),
  /** What the user told about the meeting (names, roles, products, its purpose): it joins the transcriber's vocabulary and the summary. */
  context: z.string().optional(),
  /** The meeting's materials (자료), oldest first: links Picky read and texts the user wrote, for its briefing and its notes (`meeting-material.ts`). */
  materials: z.array(MeetingMaterialSchema).default([]),
  /** Only on a `virtual` meeting: the persona as the meeting has it. */
  persona: MeetingVirtualPersonaSchema.optional(),
});
export type MeetingDetail = z.infer<typeof MeetingDetailSchema>;

export const MeetingSearchHitSchema = z.object({
  meetingId: MeetingIdSchema,
  meetingTitle: z.string(),
  runId: z.string(),
  segment: MeetingSegmentSchema,
});
export type MeetingSearchHit = z.infer<typeof MeetingSearchHitSchema>;

/** Settings the Host keeps for meetings; the app and `meeting-settings` read and change them. */
export const MeetingSettingsSchema = z.object({
  /** Final transcription. The live view during recording is always Apple. */
  transcriber: MeetingTranscriberSchema,
  /** Read upcoming events from the connected Google Calendar into planned meetings. No effect without the connection. */
  calendarSync: z.boolean().default(true),
  /** Write a briefing post before planned meetings that have attendees. */
  briefings: z.boolean().default(true),
  /**
   * Write each briefing by itself (2026-11-20). Off, the default: nothing is written until the user asks, from the dock's upcoming row,
   * the meeting card, the Hub, or `meeting-brief`; a briefing the user asked for is still written again when the meeting's documents change.
   */
  briefingAuto: z.boolean().default(false),
  /** How long before the start the briefing arrives when written by itself, and the dock starts offering it when not. */
  briefingLeadMinutes: z.number().int().min(1).max(120).default(10),
  /** What the user wants every briefing to look into or look like, in their own words. Empty: nothing more than the default. */
  briefingInstructions: z.string().max(MEETING_BRIEFING_INSTRUCTIONS_MAX_CHARS).default(""),
  /** The app asks "기록할까요?" when a call app starts using the microphone. App-side behavior; the Host only keeps the value. */
  detectCalls: z.boolean().default(true),
  /** While recording, look for promises in the live transcript about every two minutes (uses the meeting notes model). */
  liveCandidates: z.boolean().default(true),
});
export type MeetingSettings = z.infer<typeof MeetingSettingsSchema>;

/** What the Host gives the primary to summarize (`summarizeMeetingTranscript`). */
export interface MeetingSummaryRequest {
  meetingId: string;
  title: string;
  /** The attendees other than the user. */
  attendees: string[];
  /** The user's name (or address) from the calendar event, when the event marks them. */
  user?: string;
  /** Who the run's diarized voices are, as the user set them: `speaker-N` in the transcript is voice N. */
  voiceNames?: MeetingVoiceName[];
  /** Segments with `[mm:ss] speaker:` prefixes already joined, oldest first. */
  transcript: string;
  /** Actions already handed off or done: the summarizer must not repeat them. */
  keptActions: string[];
  /** The user's memo document as it is (Markdown; a line that starts with `mm:ss` was written at that time of the recording). */
  memo?: string;
  /** What the user told about the meeting (`setMeetingContext`). */
  context?: string;
  /** The meeting's materials that have a text: background the notes may connect to what was said. */
  materials?: MeetingPromptMaterial[];
  /**
   * A virtual meeting: the transcript is the user talking with this persona (`speaker-1`), and the result carries `feedback` written
   * as `feedback` asks (empty: no feedback is asked for or kept).
   */
  virtual?: { personaName: string; description: string; feedback: string };
}

export const MeetingSummaryActionSchema = z.object({
  title: z.string().min(1).max(500),
  owner: MeetingActionOwnerSchema,
  ownerName: MeetingActionOwnerNameSchema.optional(),
  evidenceMs: z.number().int().nonnegative().optional(),
  quote: z.string().max(500).optional(),
});

export const MeetingSummaryResultSchema = z.object({
  /** A better title than the event or file name, when the transcript makes one obvious. */
  suggestedTitle: z.string().max(200).optional(),
  summary: z.string(),
  decisions: z.array(z.string()),
  actions: z.array(MeetingSummaryActionSchema),
  /** Markdown feedback to the user; only asked of a virtual meeting's summary. */
  feedback: z.string().max(4000).optional(),
});
export type MeetingSummaryResult = z.infer<typeof MeetingSummaryResultSchema>;

/** The Host's way to the primary's summarizer (`host/meeting-summary-link.ts`). Rejects when the primary is not reachable. */
export interface MeetingSummarizer {
  summarize(request: MeetingSummaryRequest, signal?: AbortSignal): Promise<MeetingSummaryResult>;
}

/** What the Host gives the primary to write the persona's next words in a virtual meeting (`replyVirtualMeeting`). */
export interface MeetingReplyRequest {
  meetingId: string;
  /** The agenda. */
  title: string;
  persona: { name: string; description: string };
  mode: MeetingTalkMode;
  /** What the user told beforehand (`setMeetingContext`) and wrote down (`setMeetingMemo`). */
  context?: string;
  memo?: string;
  /** The meeting's materials that have a text. One read after the conversation began joins the next request. */
  materials?: MeetingPromptMaterial[];
  /** The conversation so far, oldest first. Consecutive lines of one side are already joined. */
  history: Array<{ speaker: "me" | "persona"; text: string }>;
  /** The persona speaks first: `history` is empty and there is no utterance to answer. */
  opening: boolean;
}

/**
 * The Host's way to the primary's conversation model (`host/meeting-reply-link.ts`). `onSentence` gets the reply a sentence at a time,
 * in order, as it is written; the promise resolves after the last one and rejects when the model fails or the primary is unreachable.
 * Aborting `signal` stops the reply: nothing more is delivered, and the promise rejects with the abort.
 */
export interface MeetingReplier {
  reply(request: MeetingReplyRequest, onSentence: (text: string) => void, signal?: AbortSignal): Promise<void>;
}

/** One event from the connected calendar, as the primary reads it (step 2 calendar sync). */
export const CalendarEventSchema = z.object({
  /** `google:<eventId>`; with a recurring event, the instance id. */
  ref: z.string().min(1).max(300),
  /** The recurring event this one is an occurrence of (`google:<recurringEventId>`); every occurrence of a series has the same one. */
  seriesRef: z.string().regex(/^google:\S+$/).max(300).optional(),
  title: z.string().max(300),
  start: isoTimestamp,
  end: isoTimestamp.optional(),
  allDay: z.boolean(),
  status: z.enum(["confirmed", "tentative", "cancelled"]),
  attendees: z.array(MeetingAttendeeSchema.extend({ response: z.string().optional() })).max(200),
  organizer: z.string().max(320).optional(),
  description: z.string().max(8000).optional(),
  location: z.string().max(500).optional(),
  conferenceUrl: z.string().max(1000).optional(),
});
export type CalendarEvent = z.infer<typeof CalendarEventSchema>;

/**
 * A recurring event the user took out of meeting mode (2026-11-17): the calendar sync plans no meeting for its occurrences, so no
 * briefing is written and nothing offers to record them. The event stays in the calendar, where the user can take it back.
 */
export const MeetingExcludedSeriesSchema = z.object({
  ref: z.string().regex(/^google:\S+$/).max(300),
  /** The event's title when it was excluded, for lists. */
  title: z.string().max(300),
  excludedAt: isoTimestamp,
});
export type MeetingExcludedSeries = z.infer<typeof MeetingExcludedSeriesSchema>;

/** Rejects with a reason when no calendar is connected or the primary is unreachable; `connected: false` means no calendar. */
export interface MeetingCalendar {
  listEvents(input: { from: string; to: string }, signal?: AbortSignal): Promise<{ connected: boolean; events: CalendarEvent[] }>;
}

export interface MeetingBriefingRequest {
  meetingId: string;
  title: string;
  start: string;
  attendees: string[];
  description?: string;
  /** The place and the call link of the calendar event, when it has them. */
  location?: string;
  conferenceUrl?: string;
  /** Earlier meetings with the same attendees or title, newest first: title, date, summary, actions still open. */
  pastMeetings: Array<{ title: string; date: string; summary: string; openActions: string[] }>;
  /** The user's own documents on the meeting, as written (맥락 and 메모). A link in them is the user asking for it to be read. */
  context?: string;
  memo?: string;
  /** The user's standing instructions for every briefing (the `briefingInstructions` setting). */
  instructions?: string;
  /** What the user asked of this briefing just now (`meeting-brief --note`). */
  note?: string;
  /** The meeting's materials: read ones with their text, and links that could not be read yet without one. */
  materials?: MeetingPromptMaterial[];
}

/**
 * The user gave this briefing something to work from (a memo, context, materials, standing instructions, or a note), so the primary gathers
 * for it with a Task before it writes. Without any, the briefing is the one short model call it always was.
 */
export function briefingHasUserMaterial(request: Pick<MeetingBriefingRequest, "context" | "memo" | "instructions" | "note" | "materials">): boolean {
  return (request.materials?.length ?? 0) > 0 || [request.context, request.memo, request.instructions, request.note].some((text) => (text?.trim() ?? "") !== "");
}
export const MeetingBriefingResultSchema = z.object({
  body: z.string().min(1).max(8000),
  /** Documents the briefing's Task opened by itself: the Host keeps them as the meeting's materials, so the notes read them too. */
  sources: z.array(MeetingBriefingSourceSchema).max(8).optional(),
});
export type MeetingBriefingResult = z.infer<typeof MeetingBriefingResultSchema>;
/** Writes the briefing markdown in the primary (it may also read the user's memory there). */
export interface MeetingBriefer {
  brief(request: MeetingBriefingRequest, signal?: AbortSignal): Promise<MeetingBriefingResult>;
}

export interface MeetingCandidateRequest {
  meetingId: string;
  title: string;
  attendees: string[];
  /** New live lines since the last request, `[mm:ss] speaker: text`. */
  recent: string;
  /** Candidates already found, so they are not repeated. */
  known: string[];
}
export const MeetingCandidateResultSchema = z.object({
  candidates: z.array(z.object({ atMs: z.number().int().nonnegative(), title: z.string().min(1).max(300) })).max(10),
});
export type MeetingCandidateResult = z.infer<typeof MeetingCandidateResultSchema>;
/** Finds promises in a stretch of live transcript (the meeting notes model, small call). */
export interface MeetingCandidateFinder {
  find(request: MeetingCandidateRequest, signal?: AbortSignal): Promise<MeetingCandidateResult>;
}
