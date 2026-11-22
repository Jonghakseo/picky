import { z } from "zod";
import { MEETING_MATERIAL_TEXT_MAX_CHARS, MEETING_MATERIAL_TITLE_MAX_CHARS } from "../domain/meeting-material.js";
import { MEETING_MEMO_MAX_CHARS } from "../domain/meeting-memo.js";
import { CommandBaseSchema, EventBaseSchema, isoTimestamp, PickyCliCallerContextSchema } from "../protocol-base.js";
import {
  MEETING_BRIEFING_INSTRUCTIONS_MAX_CHARS,
  MEETING_SPEAKER_COUNT_MAX,
  CalendarEventSchema,
  GoogleMeetingEventSchema,
  MeetingActionOwnerNameSchema,
  MeetingActionOwnerSchema,
  MeetingActionSchema,
  MeetingAttendeeSchema,
  MeetingAudioFileSchema,
  MeetingDetailSchema,
  MeetingExcludedSeriesSchema,
  MeetingIdSchema,
  MeetingPersonaInputSchema,
  MeetingPersonaSchema,
  MeetingSearchHitSchema,
  MeetingSegmentSchema,
  MeetingSettingsSchema,
  MeetingSummarySchema,
  MeetingTalkModeSchema,
  MeetingTranscriberSchema,
  MeetingVoiceNameSchema,
} from "../domain/meeting.js";

/**
 * The meeting messages of the Host's session endpoint (docs/meeting-mode-implementation.md). The Host answers them itself and never
 * forwards them. Buttons and `picky meeting-*` send the same commands (plan 4.6), so every user-facing change has one path.
 *
 * Any client may send the user commands; each is answered with `meetingCommandResult` and then the `ack`. A client that names
 * `meetings` in `registerAppCapabilities` also gets `meetingsSnapshot` when it registers and after every change. The desktop app also
 * names `meetingWorker`: the Host sends it the capture and transcription work (`meetingCaptureRequested`,
 * `meetingTranscriptionRequested`, `meetingTranscriptionCancelled`, `meetingRecoveryRequested`), and it answers with the worker commands. At most one client is the
 * worker; a second registration replaces the first.
 */

export const MEETINGS_CAPABILITY = "meetings";
export const MEETING_WORKER_CAPABILITY = "meetingWorker";

const Number1 = z.number().int().positive();

export const MeetingCommandSchema = z.discriminatedUnion("type", [
  // Reading.
  CommandBaseSchema.extend({
    type: z.literal("listMeetings"),
    /** Only meetings that started (or were planned) after this time. */
    since: isoTimestamp.optional(),
    upcoming: z.boolean().optional(),
    imported: z.boolean().optional(),
    limit: z.number().int().positive().max(500).optional(),
  }),
  /** `meetingId` may be `latest`: the most recently started recorded or imported meeting. */
  CommandBaseSchema.extend({ type: z.literal("getMeeting"), meetingId: MeetingIdSchema }),
  CommandBaseSchema.extend({
    type: z.literal("getMeetingTranscript"),
    meetingId: MeetingIdSchema,
    runId: z.string().optional(),
    fromMs: z.number().int().nonnegative().optional(),
    toMs: z.number().int().nonnegative().optional(),
  }),
  /** Trigram full-text search; queries under three characters fall back to a substring scan (plan 5.2). */
  CommandBaseSchema.extend({ type: z.literal("searchMeetings"), query: z.string().min(1).max(200), meetingId: MeetingIdSchema.optional() }),

  // Recording. `callerContext` says which session asked (for the remote-origin refusal and the reply), as in `addInboxItem`.
  CommandBaseSchema.extend({
    type: z.literal("startMeetingRecording"),
    /** Record a planned meeting. Without it a new meeting is made. */
    meetingId: MeetingIdSchema.optional(),
    title: z.string().min(1).max(300).optional(),
    event: GoogleMeetingEventSchema.optional(),
    /** A recording is already running: finish it and hand it to transcription first (plan 4.7). Without this the command fails. */
    switchRecording: z.boolean().optional(),
    callerContext: PickyCliCallerContextSchema.optional(),
  }),
  // Only a resume is verified against the caller's origin (it captures the Mac's audio again); pause and stop stay allowed from the phone.
  CommandBaseSchema.extend({
    type: z.literal("pauseMeetingRecording"),
    meetingId: MeetingIdSchema.optional(),
    /** A virtual meeting pauses itself after a long silence in hands-free: the meeting then shows `virtual.pausedBySilence`. */
    reason: z.literal("silence").optional(),
    callerContext: PickyCliCallerContextSchema.optional(),
  }),
  CommandBaseSchema.extend({ type: z.literal("resumeMeetingRecording"), meetingId: MeetingIdSchema.optional(), callerContext: PickyCliCallerContextSchema.optional() }),
  CommandBaseSchema.extend({ type: z.literal("stopMeetingRecording"), meetingId: MeetingIdSchema.optional(), callerContext: PickyCliCallerContextSchema.optional() }),

  // Virtual meetings (docs/virtual-meeting-plan.md): a spoken conversation with a persona. They use the recording commands above
  // to pause, resume, and end, and the same rule: one meeting at a time uses the microphone.
  /**
   * Starts a virtual meeting now. `title` is the agenda. The other side is a saved persona (`personaId`), a one-time persona
   * (`persona`; `savePersona` also adds it to the list), or with neither Picky as itself. `contextText` becomes the meeting's context,
   * and a link in it a material, as with any meeting; each of `materials` is added like `addMeetingMaterial`. Refused for a turn that
   * began on the phone (`meetingRemoteRefused`), without the worker (`meetingNoWorker`), and while another meeting records
   * (`meetingRecordingBusy`; there is no switch).
   */
  CommandBaseSchema.extend({
    type: z.literal("startVirtualMeeting"),
    title: z.string().min(1).max(300),
    personaId: z.string().min(1).max(64).optional(),
    persona: MeetingPersonaInputSchema.partial({ name: true }).optional(),
    savePersona: z.boolean().optional(),
    /** Not `context`: the app's envelope carries its context packet under that key. */
    contextText: z.string().max(4000).optional(),
    materials: z.array(z.string().min(1).max(MEETING_MATERIAL_TEXT_MAX_CHARS)).max(10).optional(),
    mode: MeetingTalkModeSchema,
    callerContext: PickyCliCallerContextSchema.optional(),
  }),
  /**
   * Opens a finished virtual meeting again (`ready` or `failed`): it records again as a new generation, the conversation goes on
   * from its transcript, and ending it writes the notes again. Refused like `startVirtualMeeting`.
   */
  CommandBaseSchema.extend({
    type: z.literal("continueVirtualMeeting"),
    meetingId: MeetingIdSchema,
    /** Absent: the mode the meeting had. */
    mode: MeetingTalkModeSchema.optional(),
    callerContext: PickyCliCallerContextSchema.optional(),
  }),
  CommandBaseSchema.extend({ type: z.literal("listMeetingPersonas") }),
  /**
   * Adds a persona, or with `personaId` changes that one (`meetingPersonaNotFound` when it is not in the list). Meetings already held
   * keep the persona they had. The persona's id is not `id`: that is the command's own.
   */
  CommandBaseSchema.extend({ type: z.literal("saveMeetingPersona"), personaId: z.string().min(1).max(64).optional(), persona: MeetingPersonaInputSchema }),
  /** Deleting one that is already gone changes nothing. */
  CommandBaseSchema.extend({ type: z.literal("deleteMeetingPersona"), personaId: z.string().min(1).max(64) }),
  /**
   * The app's starting personas, in the user's language. The Host takes them once, the first time this is sent, and never again:
   * the list is the user's from then on. Later sends change nothing.
   */
  CommandBaseSchema.extend({ type: z.literal("seedMeetingPersonas"), personas: z.array(MeetingPersonaInputSchema).min(1).max(20) }),

  // Importing one file. The Host copies it into the meeting folder (the user's file is left alone); the same content imports once.
  // Audio and video are transcribed; a text transcript (txt, md, srt, vtt) is read as it is and goes straight to summarizing.
  CommandBaseSchema.extend({
    type: z.literal("importMeeting"),
    path: z.string().min(1),
    title: z.string().min(1).max(300).optional(),
    /** When it was recorded, if the caller knows better than the file's dates. */
    at: isoTimestamp.optional(),
    event: GoogleMeetingEventSchema.optional(),
    transcriber: MeetingTranscriberSchema.optional(),
    /** Which session asked; a text transcript is refused when that session's turn began on the phone (it reads a Mac file). */
    callerContext: PickyCliCallerContextSchema.optional(),
  }),

  // Event links and planned meetings: only events of the connected Google calendar.
  CommandBaseSchema.extend({ type: z.literal("linkMeetingEvent"), meetingId: MeetingIdSchema, event: GoogleMeetingEventSchema }),
  CommandBaseSchema.extend({ type: z.literal("unlinkMeetingEvent"), meetingId: MeetingIdSchema }),
  CommandBaseSchema.extend({ type: z.literal("planMeeting"), event: GoogleMeetingEventSchema }),
  CommandBaseSchema.extend({ type: z.literal("cancelPlannedMeeting"), meetingId: MeetingIdSchema }),
  CommandBaseSchema.extend({
    type: z.literal("editMeeting"),
    meetingId: MeetingIdSchema,
    title: z.string().min(1).max(300).optional(),
    /** The meeting's own attendee list; it replaces the linked event's from then on. */
    attendees: z.array(MeetingAttendeeSchema).max(100).optional(),
    /** The meeting's own place; it replaces the linked event's from then on. An empty text means no place. */
    location: z.string().max(500).optional(),
    /** When the meeting really started, for an import whose file dates were wrong. The length stays the recording's. */
    startedAt: isoTimestamp.optional(),
    /**
     * How many voices the diarizer finds, from the next transcription on (`retranscribeMeeting`; nothing runs by itself). `0` lets it
     * count them. Until this is sent the meeting follows its attendee list (`meetingSpeakerCount`).
     */
    speakerCount: z.number().int().min(0).max(MEETING_SPEAKER_COUNT_MAX).optional(),
  }),

  // Transcripts and notes.
  CommandBaseSchema.extend({ type: z.literal("retranscribeMeeting"), meetingId: MeetingIdSchema, transcriber: MeetingTranscriberSchema }),
  CommandBaseSchema.extend({ type: z.literal("useMeetingTranscript"), meetingId: MeetingIdSchema, runId: z.string().min(1) }),
  /**
   * What the user tells about the meeting for its transcript and notes: who is who, products and names, what it was for. Empty text clears
   * it. It takes effect at the next transcription (`retranscribeMeeting`) and the next summary (`summarizeMeeting`); nothing runs by itself.
   */
  CommandBaseSchema.extend({ type: z.literal("setMeetingContext"), meetingId: MeetingIdSchema, text: z.string().max(4000) }),
  /** The user opened the finished notes in the app (the card or the Hub's meeting page): `notesUnread` turns off. */
  CommandBaseSchema.extend({ type: z.literal("markMeetingNotesRead"), meetingId: MeetingIdSchema }),
  /**
   * Adds one line to the meeting's memo (`- mm:ss text`, or `- text` without a time). `atMs` defaults to the elapsed time while it
   * records or is paused, nothing after. Allowed in every state, a planned meeting included.
   */
  CommandBaseSchema.extend({ type: z.literal("addMeetingMemo"), meetingId: MeetingIdSchema, text: z.string().min(1).max(4000), atMs: z.number().int().nonnegative().optional() }),
  /**
   * Replaces the meeting's memo (Markdown; empty text clears it). The Hub sends the memo it opened as `base`: if only lines were added
   * since (the card, while recording), they stay after the saved text; if anything else changed it, the command fails with
   * `meetingMemoChanged` and the editor loads the memo again. Without `base` (CLI, main agent) it just replaces. Nothing reruns,
   * except that a planned meeting's briefing, once written, is written again about a minute after its memo or context changes.
   */
  CommandBaseSchema.extend({ type: z.literal("setMeetingMemo"), meetingId: MeetingIdSchema, text: z.string().max(MEETING_MEMO_MAX_CHARS), base: z.string().max(MEETING_MEMO_MAX_CHARS).optional() }),
  /**
   * Adds a material to the meeting (자료). `content` that is one link and nothing else becomes a link material a Task in the primary
   * reads (the answer comes at once, with the material `reading`); any other text is kept as written, named by `title` or its first line.
   */
  CommandBaseSchema.extend({
    type: z.literal("addMeetingMaterial"),
    meetingId: MeetingIdSchema,
    content: z.string().min(1).max(MEETING_MATERIAL_TEXT_MAX_CHARS),
    title: z.string().min(1).max(MEETING_MATERIAL_TITLE_MAX_CHARS).optional(),
  }),
  /** Removes a material the user added or the briefing found. One that is a link in the memo or the context leaves when the link is deleted there. */
  CommandBaseSchema.extend({ type: z.literal("removeMeetingMaterial"), meetingId: MeetingIdSchema, materialId: z.string().min(1).max(64) }),
  /** Reads a link material again, replacing what Picky kept of it. Refused for one whose text the user wrote. */
  CommandBaseSchema.extend({ type: z.literal("rereadMeetingMaterial"), meetingId: MeetingIdSchema, materialId: z.string().min(1).max(64) }),
  /** The user writes a material's text themselves: an edit of their own text, or the content of a link Picky could not read. */
  CommandBaseSchema.extend({
    type: z.literal("setMeetingMaterialText"),
    meetingId: MeetingIdSchema,
    materialId: z.string().min(1).max(64),
    text: z.string().min(1).max(MEETING_MATERIAL_TEXT_MAX_CHARS),
    title: z.string().min(1).max(MEETING_MATERIAL_TITLE_MAX_CHARS).optional(),
  }),
  /**
   * The Groq run waits for the next share (`wait.groqBudget`): finish it now, keeping what Groq already transcribed and doing the
   * rest with Apple. The Host asks the worker again for the same run with `remainder: "apple"`.
   */
  CommandBaseSchema.extend({ type: z.literal("finishMeetingTranscriptWithApple"), meetingId: MeetingIdSchema }),
  /**
   * Says who a diarized voice (`speaker-N`) of a transcript run is: the user (`me`), a name, or, with neither, nobody known. `runId`
   * defaults to the transcript the meeting shows. One voice at most is the user: naming another one `me` takes it from the first. When
   * the run is the one the notes come from, the notes are written again with the names (only open actions are replaced) on the next
   * `summarizeMeeting`: the one with `scheduledOnly` the app sends when the user leaves the transcript, or a plain one.
   */
  CommandBaseSchema.extend({
    type: z.literal("setMeetingVoiceName"),
    meetingId: MeetingIdSchema,
    runId: z.string().min(1).optional(),
    voice: z.number().int().min(1).max(99),
    name: z.string().max(100).optional(),
    me: z.boolean().optional(),
  }),
  /**
   * Summarize again from the visible transcript. Only open actions are replaced (plan 4.7). With `scheduledOnly`, the summary runs only when
   * a voice naming (`setMeetingVoiceName`) left the notes waiting for one; otherwise nothing runs. The app sends it when the user
   * leaves the transcript.
   */
  CommandBaseSchema.extend({ type: z.literal("summarizeMeeting"), meetingId: MeetingIdSchema, scheduledOnly: z.boolean().optional() }),

  // Actions.
  CommandBaseSchema.extend({ type: z.literal("listMeetingActions"), meetingId: MeetingIdSchema }),
  CommandBaseSchema.extend({
    type: z.literal("addMeetingAction"),
    meetingId: MeetingIdSchema,
    title: z.string().min(1).max(500),
    /** Absent: the user's own (`me`). `ownerName` counts only with `other`. */
    owner: MeetingActionOwnerSchema.optional(),
    ownerName: MeetingActionOwnerNameSchema.optional(),
    evidenceMs: z.number().int().nonnegative().optional(),
  }),
  CommandBaseSchema.extend({
    type: z.literal("editMeetingAction"),
    meetingId: MeetingIdSchema,
    number: Number1,
    title: z.string().min(1).max(500).optional(),
    /** Sets who does it; `ownerName` counts only with `other`, and any other owner clears the name. */
    owner: MeetingActionOwnerSchema.optional(),
    ownerName: MeetingActionOwnerNameSchema.optional(),
  }),
  CommandBaseSchema.extend({ type: z.literal("setMeetingActionDone"), meetingId: MeetingIdSchema, number: Number1, done: z.boolean() }),
  /**
   * Takes an action out of the meeting's list for good (its number is not used again). The Host remembers its title, so writing the
   * notes again does not bring it back. Refused with `meetingActionBusy` while it is being handed off or a Pickle works on it.
   */
  CommandBaseSchema.extend({ type: z.literal("removeMeetingAction"), meetingId: MeetingIdSchema, number: Number1 }),
  /**
   * Hands actions to Pickles: `each` makes one Pickle per action, `group` one Pickle for all. The Host claims the actions at once
   * (`handing`) and refuses any that are not `open`, so a second click or a CLI call at the same time cannot make a second Pickle.
   */
  CommandBaseSchema.extend({
    type: z.literal("handOffMeetingActions"),
    meetingId: MeetingIdSchema,
    numbers: z.array(Number1).min(1).max(50),
    mode: z.enum(["each", "group"]),
    cwd: z.string().min(1).optional(),
    callerContext: PickyCliCallerContextSchema.optional(),
  }),

  // Deleting. Refused while the meeting is recording or paused.
  CommandBaseSchema.extend({ type: z.literal("deleteMeeting"), meetingId: MeetingIdSchema }),
  /** Deletes the audio but keeps the transcripts, notes, and actions. */
  CommandBaseSchema.extend({ type: z.literal("deleteMeetingAudio"), meetingId: MeetingIdSchema }),

  // Settings.
  CommandBaseSchema.extend({ type: z.literal("getMeetingSettings") }),
  CommandBaseSchema.extend({
    type: z.literal("setMeetingSettings"),
    transcriber: MeetingTranscriberSchema.optional(),
    calendarSync: z.boolean().optional(),
    briefings: z.boolean().optional(),
    /** Write each briefing by itself; off, a briefing is written only when the user asks. */
    briefingAuto: z.boolean().optional(),
    briefingLeadMinutes: z.number().int().min(1).max(120).optional(),
    /** Replaces the standing briefing instructions; empty text clears them. */
    briefingInstructions: z.string().max(MEETING_BRIEFING_INSTRUCTIONS_MAX_CHARS).optional(),
    detectCalls: z.boolean().optional(),
    liveCandidates: z.boolean().optional(),
  }),

  // Step 2: planned meetings from the calendar, briefings, auto-record.
  /** Read the calendar now instead of waiting for the next sync. */
  CommandBaseSchema.extend({ type: z.literal("syncMeetingCalendar") }),
  /**
   * The connected Google calendar's events between two times (at most 62 days), for the Hub calendar: every event, meeting or not, without
   * cancelled or declined ones. Nothing is stored; planned meetings stay what `syncMeetingCalendar` makes.
   */
  CommandBaseSchema.extend({ type: z.literal("listCalendarEvents"), from: isoTimestamp, to: isoTimestamp }),
  /**
   * Write (or rewrite) the briefing of a planned meeting. Without `deliverAt` it arrives `briefingLeadMinutes` before the start. `note`
   * is what the user asks of this briefing ("also read this thread", "shorter"); it goes to the same Task that gathered for it before.
   * The answer comes once the run has started (the meeting shows `briefingWriting`), because a run with a Task takes minutes; with
   * `wait` it comes when the briefing is posted, or as the run's error.
   */
  CommandBaseSchema.extend({
    type: z.literal("writeMeetingBriefing"),
    meetingId: MeetingIdSchema,
    deliverAt: isoTimestamp.optional(),
    wait: z.boolean().optional(),
    note: z.string().min(1).max(MEETING_BRIEFING_INSTRUCTIONS_MAX_CHARS).optional(),
  }),
  /** Record a planned meeting on its own when it starts. Refused for remote callers like `startMeetingRecording`. */
  CommandBaseSchema.extend({ type: z.literal("setMeetingAutoRecord"), meetingId: MeetingIdSchema, on: z.boolean(), callerContext: PickyCliCallerContextSchema.optional() }),
  /**
   * Takes a recurring event out of meeting mode, or back in (2026-11-17). Excluded: the calendar sync plans no meeting for its
   * occurrences, so no briefing is written, and the planned meetings it already has are removed with their briefings. The event stays in
   * the calendar; one occurrence can still be planned with `planMeeting`. Taken back: the next sync plans its occurrences again. Names the
   * series by `seriesRef`, or by `meetingId`: a meeting whose event is an occurrence of it (`event.seriesRef`). Answers with every
   * excluded series.
   */
  CommandBaseSchema.extend({
    type: z.literal("setMeetingSeriesExcluded"),
    seriesRef: z.string().regex(/^google:\S+$/).max(300).optional(),
    meetingId: MeetingIdSchema.optional(),
    excluded: z.boolean(),
    /** The event's title, for lists. With `meetingId` the meeting's event names it. */
    title: z.string().max(300).optional(),
  }),
  CommandBaseSchema.extend({ type: z.literal("listExcludedMeetingSeries") }),

  // Worker (the app). Each names the meeting's `generation`; the Host drops reports for an older one (a deleted or restarted meeting).
  CommandBaseSchema.extend({
    type: z.literal("reportMeetingCapture"),
    meetingId: MeetingIdSchema,
    generation: z.number().int().nonnegative(),
    state: z.enum(["started", "paused", "resumed", "finished", "failed"]),
    /** `finished`: the archived tracks (m4a). */
    files: z.array(MeetingAudioFileSchema).optional(),
    /** `finished` after a crash or quit: recovered from the ADTS tracks. */
    interrupted: z.boolean().optional(),
    startedAt: isoTimestamp.optional(),
    endedAt: isoTimestamp.optional(),
    error: z.string().optional(),
  }),
  CommandBaseSchema.extend({
    type: z.literal("submitMeetingTranscript"),
    meetingId: MeetingIdSchema,
    generation: z.number().int().nonnegative(),
    runId: z.string().min(1),
    durationMs: z.number().int().nonnegative(),
    sentSeconds: z.number().nonnegative().optional(),
    segments: z.array(MeetingSegmentSchema),
  }),
  /** About every two minutes while recording (when `liveCandidates` is on): the live lines since the last report. */
  CommandBaseSchema.extend({
    type: z.literal("reportMeetingLiveText"),
    meetingId: MeetingIdSchema,
    generation: z.number().int().nonnegative(),
    lines: z.array(z.object({ atMs: z.number().int().nonnegative(), speaker: z.enum(["me", "them"]).optional(), text: z.string().max(2000) })).max(400),
  }),
  // Worker, virtual meetings. The app owns the turn counter: each utterance of the user is a turn, numbered from 1 and going on
  // across pauses and continues, and the persona's reply to it carries the same number (the opening reply is turn 0).
  // tools/virtual-meeting/tla/VirtualTalk.tla is the model of these rules.
  /**
   * The user said (or typed) something. The Host writes it to the transcript whenever the meeting is still live, a paused or ending
   * one included, since the words are in the recording. While the meeting records it also cancels the reply being written and starts
   * the reply to this turn.
   */
  CommandBaseSchema.extend({
    type: z.literal("submitMeetingUtterance"),
    meetingId: MeetingIdSchema,
    generation: z.number().int().nonnegative(),
    turn: z.number().int().positive(),
    text: z.string().min(1).max(8000),
    /** Where in the meeting's recording it was said. A typed line has the moment it was sent as both. */
    startMs: z.number().int().nonnegative(),
    endMs: z.number().int().nonnegative(),
    typed: z.boolean().optional(),
  }),
  /**
   * One sentence of the persona the user heard, to its end or until it was cut (`interrupted`). The Host writes each to the
   * transcript as it comes, until the capture is reported finished: what the transcript holds is what the recording holds.
   */
  CommandBaseSchema.extend({
    type: z.literal("reportMeetingSpoken"),
    meetingId: MeetingIdSchema,
    generation: z.number().int().nonnegative(),
    turn: z.number().int().nonnegative(),
    text: z.string().min(1).max(4000),
    startMs: z.number().int().nonnegative(),
    endMs: z.number().int().nonnegative(),
    interrupted: z.boolean().optional(),
  }),
  /** The user talked over the reply to `turn`: the Host stops writing it. Nothing is sent back. */
  CommandBaseSchema.extend({
    type: z.literal("cancelMeetingReply"),
    meetingId: MeetingIdSchema,
    generation: z.number().int().nonnegative(),
    turn: z.number().int().nonnegative(),
  }),
  CommandBaseSchema.extend({
    type: z.literal("failMeetingTranscript"),
    meetingId: MeetingIdSchema,
    generation: z.number().int().nonnegative(),
    runId: z.string().min(1),
    error: z.string(),
    /** Groq's share is used up: the Host shows `wait.groqBudget` and asks again at this time. */
    retryAt: isoTimestamp.optional(),
  }),
]);
export type MeetingCommand = z.infer<typeof MeetingCommandSchema>;

export const MEETING_COMMAND_TYPES: ReadonlySet<string> = new Set(
  MeetingCommandSchema.options.map((option) => option.shape.type.value as string),
);
/** The commands only the registered worker may send. */
export const MEETING_WORKER_COMMAND_TYPES: ReadonlySet<string> = new Set([
  "reportMeetingCapture", "submitMeetingTranscript", "failMeetingTranscript", "reportMeetingLiveText",
  "submitMeetingUtterance", "reportMeetingSpoken", "cancelMeetingReply",
]);

/** The answer to one command, sent to the client that asked and followed by its `ack`. */
export const MeetingCommandResultEventSchema = EventBaseSchema.extend({
  type: z.literal("meetingCommandResult"),
  commandId: z.string(),
  meeting: MeetingDetailSchema.optional(),
  meetings: z.array(MeetingSummarySchema).optional(),
  segments: z.array(MeetingSegmentSchema).optional(),
  /** `getMeetingTranscript`: who the run's voices are, when the user named any. */
  voiceNames: z.array(MeetingVoiceNameSchema).optional(),
  hits: z.array(MeetingSearchHitSchema).optional(),
  actions: z.array(MeetingActionSchema).optional(),
  settings: MeetingSettingsSchema.optional(),
  /** `handOffMeetingActions`: the Pickles started, by action number. */
  pickles: z.array(z.object({ numbers: z.array(Number1), sessionId: z.string() })).optional(),
  /** `importMeeting`: the same file was imported before; `meeting` is that one. */
  duplicate: z.boolean().optional(),
  /**
   * `syncMeetingCalendar`: what the sync did. `off`: the setting is off. `notConnected`: no calendar is connected, so nothing changed.
   * `unavailable` is never sent as an answer (the command fails with the reason instead); it is the state a background sync ends in.
   */
  calendar: z.object({
    state: z.enum(["synced", "off", "notConnected", "unavailable"]),
    created: z.number().int().nonnegative(),
    updated: z.number().int().nonnegative(),
    cancelled: z.number().int().nonnegative(),
  }).optional(),
  /**
   * `listCalendarEvents`: `notConnected` when no Google calendar is connected (`events` is then empty). `seriesExcluded` marks an
   * occurrence of a recurring event the user took out of meeting mode.
   */
  calendarEvents: z.object({
    state: z.enum(["listed", "notConnected"]),
    events: z.array(CalendarEventSchema.extend({ seriesExcluded: z.boolean().optional() })),
  }).optional(),
  /** `setMeetingSeriesExcluded`, `listExcludedMeetingSeries`: the recurring events out of meeting mode, newest first. */
  excludedSeries: z.array(MeetingExcludedSeriesSchema).optional(),
  /** `listMeetingPersonas`, `saveMeetingPersona`, `deleteMeetingPersona`, `seedMeetingPersonas`: every persona, in the list's order. */
  personas: z.array(MeetingPersonaSchema).optional(),
});

/** Every meeting without transcripts, to clients that registered `meetings`. Recording first, then newest first. */
export const MeetingsSnapshotEventSchema = EventBaseSchema.extend({
  type: z.literal("meetingsSnapshot"),
  revision: z.number().int().nonnegative(),
  meetings: z.array(MeetingSummarySchema),
  settings: MeetingSettingsSchema,
  /** The personas a virtual meeting can be started with, oldest first. Absent from older Hosts. */
  personas: z.array(MeetingPersonaSchema).default([]),
});

/** Host → worker: start, pause, resume, or stop capture. `folder` is the meeting's folder; the app writes under `folder/recording/`. */
export const MeetingCaptureRequestedEventSchema = EventBaseSchema.extend({
  type: z.literal("meetingCaptureRequested"),
  meetingId: MeetingIdSchema,
  generation: z.number().int().nonnegative(),
  action: z.enum(["start", "pause", "resume", "stop"]),
  folder: z.string(),
  title: z.string(),
  /**
   * The meeting is a virtual one: the worker runs its conversation engine instead of capturing the system's sound, and reports with
   * `reportMeetingCapture` as for any capture. Sent with every action.
   */
  conversation: z.object({
    mode: MeetingTalkModeSchema,
    personaName: z.string(),
    /** The last turn the Host has an utterance for; the app counts on from it (`start` and `resume`). */
    turn: z.number().int().nonnegative(),
    /**
     * `start` and `resume`: a reply to `turn` is being written now, so the app waits for it instead of listening. True when the
     * persona opens a new meeting (`turn` 0), and when the transcript ends with an utterance nothing answered.
     */
    replyPending: z.boolean(),
    /** `start`: how long the meeting's recording already is (a continued meeting); the new recording and its times go on from there. */
    offsetMs: z.number().int().nonnegative(),
  }).optional(),
});

/**
 * Host → worker: the persona's reply to `turn`, a sentence at a time in order (`index` from 0), then `done`, or `error` when the model
 * failed. The app plays only the sentences of its current turn and drops any other's.
 */
export const MeetingReplyChunkEventSchema = EventBaseSchema.extend({
  type: z.literal("meetingReplyChunk"),
  meetingId: MeetingIdSchema,
  generation: z.number().int().nonnegative(),
  turn: z.number().int().nonnegative(),
  index: z.number().int().nonnegative(),
  kind: z.enum(["text", "done", "error"]),
  /** `text`: the sentence. `error`: why, for the card. */
  text: z.string().max(4000).optional(),
});

/** Host → worker: transcribe these files with this transcriber and answer with `submitMeetingTranscript` or `failMeetingTranscript`. */
export const MeetingTranscriptionRequestedEventSchema = EventBaseSchema.extend({
  type: z.literal("meetingTranscriptionRequested"),
  meetingId: MeetingIdSchema,
  generation: z.number().int().nonnegative(),
  runId: z.string(),
  transcriber: MeetingTranscriberSchema,
  audio: z.array(MeetingAudioFileSchema),
  /** Attendee names (and the user's own terms), for Groq's prompt (plan 3.2). Never the meeting title: Whisper echoes prompt text where speech is unclear. */
  vocabulary: z.array(z.string()).max(60),
  /** Keep the part of this run Groq already finished and transcribe the rest with Apple (`finishMeetingTranscriptWithApple`). */
  remainder: z.literal("apple").optional(),
  /** How many voices the diarizer is to find (`meetingSpeakerCount`). Absent: it counts them itself. */
  speakerCount: z.number().int().min(1).max(MEETING_SPEAKER_COUNT_MAX).optional(),
});

/**
 * Host → worker: stop transcribing. Sent when a meeting is deleted while a run is queued or running (no `runId`: every run of that
 * meeting), and when a newer transcription or a chosen transcript replaces a run that is still open (that `runId`). The worker cancels
 * the matching in-flight transcription and sends nothing back for it; a report that still arrives is dropped by the Host.
 */
export const MeetingTranscriptionCancelledEventSchema = EventBaseSchema.extend({
  type: z.literal("meetingTranscriptionCancelled"),
  meetingId: MeetingIdSchema,
  runId: z.string().optional(),
});

/**
 * Host → worker, right after it registers: meetings the Host still has as `recording` or `paused`. A worker that is not capturing
 * them (it crashed or quit) recovers their ADTS tracks and reports `finished` with `interrupted: true`.
 */
export const MeetingRecoveryRequestedEventSchema = EventBaseSchema.extend({
  type: z.literal("meetingRecoveryRequested"),
  meetings: z.array(z.object({ meetingId: MeetingIdSchema, generation: z.number().int().nonnegative(), folder: z.string() })),
});

export const MeetingErrorCodeSchema = z.enum([
  "meetingNotFound",
  "meetingInvalid",
  /** Another meeting is recording; resend with `switchRecording`. */
  "meetingRecordingBusy",
  /** The meeting is not in a state that allows this (for example deleting while recording). */
  "meetingWrongState",
  /** Recording needs the desktop app connected as the worker. */
  "meetingNoWorker",
  /** A turn that came from the phone may not start Mac capture (AGENTS.md). */
  "meetingRemoteRefused",
  /** An action was not `open` when handed off. */
  "meetingActionBusy",
  /** `setMeetingMemo` carried a `base` that is no longer the memo: it changed elsewhere while the editor was open. */
  "meetingMemoChanged",
  "meetingImportInvalid",
  /** `startVirtualMeeting` or `saveMeetingPersona` named a persona that is not in the list. */
  "meetingPersonaNotFound",
  "meetingCallerRejected",
  "meetingWriteFailed",
  "meetingsUnavailable",
]);
export type MeetingErrorCode = z.infer<typeof MeetingErrorCodeSchema>;
