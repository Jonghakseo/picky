import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema, isoTimestamp } from "../../protocol-base.js";
import {
  MEETING_MATERIAL_TEXT_MAX_CHARS, MEETING_MATERIAL_TITLE_MAX_CHARS, MEETING_MATERIALS_MAX, MeetingMaterialReadResultSchema,
} from "../../domain/meeting-material.js";
import {
  CalendarEventSchema, MEETING_BRIEFING_INSTRUCTIONS_MAX_CHARS, MEETING_PERSONA_DESCRIPTION_MAX_CHARS, MEETING_PERSONA_FEEDBACK_MAX_CHARS, MEETING_PERSONA_NAME_MAX_CHARS, MeetingBriefingResultSchema, MeetingCandidateResultSchema, MeetingIdSchema, MeetingSummaryResultSchema, MeetingVoiceNameSchema,
} from "../../domain/meeting.js";

const PromptMaterialSchema = z.object({
  title: z.string().max(MEETING_MATERIAL_TITLE_MAX_CHARS),
  url: z.string().max(2000).optional(),
  text: z.string().max(MEETING_MATERIAL_TEXT_MAX_CHARS).optional(),
});

/**
 * The Host asks the primary to turn a meeting transcript into notes (docs/meeting-mode-implementation.md, unit T3).
 * Only the Host's core link sends it; the answer goes to the asking connection alone.
 */
export const meetingNotesCommandSchemas = [
  CommandBaseSchema.extend({
    type: z.literal("summarizeMeetingTranscript"),
    meetingId: MeetingIdSchema,
    title: z.string(),
    attendees: z.array(z.string()).max(100),
    /** The user's name or address, when the calendar event marks them. */
    user: z.string().max(320).optional(),
    /** Who the transcript's `speaker-N` voices are, as the user set them. */
    voiceNames: z.array(MeetingVoiceNameSchema).max(99).optional(),
    transcript: z.string(),
    keptActions: z.array(z.string()),
    /** The user's own memo on the meeting, as written (Markdown; a line that starts with `mm:ss` was written at that time of the recording). */
    memo: z.string().max(20_000).optional(),
    /** What the user told about the meeting (who is who, names, products, its purpose). */
    context: z.string().max(4000).optional(),
    /** The meeting's materials that have a text. */
    materials: z.array(PromptMaterialSchema).max(MEETING_MATERIALS_MAX).optional(),
    /** A virtual meeting: the user talked with this persona (`speaker-1`), and the notes carry feedback written as `feedback` asks. */
    virtual: z.object({
      personaName: z.string().min(1).max(MEETING_PERSONA_NAME_MAX_CHARS),
      description: z.string().max(MEETING_PERSONA_DESCRIPTION_MAX_CHARS),
      feedback: z.string().max(MEETING_PERSONA_FEEDBACK_MAX_CHARS),
    }).optional(),
  }),
  /** Meeting mode step 2: the Host asks for the user's primary calendar between two instants (the Google connector, not a model tool). */
  CommandBaseSchema.extend({
    type: z.literal("listMeetingCalendarEvents"),
    from: isoTimestamp,
    to: isoTimestamp,
  }),
  /** The Host asks for the briefing note of an upcoming meeting. */
  CommandBaseSchema.extend({
    type: z.literal("composeMeetingBriefing"),
    meetingId: MeetingIdSchema,
    title: z.string(),
    start: isoTimestamp,
    attendees: z.array(z.string()).max(200),
    description: z.string().optional(),
    location: z.string().optional(),
    conferenceUrl: z.string().optional(),
    pastMeetings: z.array(z.object({
      title: z.string(),
      date: z.string(),
      summary: z.string(),
      openActions: z.array(z.string()),
    })).max(20),
    /** The user's own documents on the meeting, and what they asked of briefings: with any of them the primary gathers before it writes. */
    context: z.string().max(4000).optional(),
    memo: z.string().max(20_000).optional(),
    instructions: z.string().max(MEETING_BRIEFING_INSTRUCTIONS_MAX_CHARS).optional(),
    note: z.string().max(MEETING_BRIEFING_INSTRUCTIONS_MAX_CHARS).optional(),
    /** The meeting's materials: read ones with their text, links not read yet without one. */
    materials: z.array(PromptMaterialSchema).max(MEETING_MATERIALS_MAX).optional(),
  }),
  /** The Host asks for one link of a meeting's materials to be read and boiled down (a Task worker opens it with the user's tools). */
  CommandBaseSchema.extend({
    type: z.literal("readMeetingMaterial"),
    meetingId: MeetingIdSchema,
    url: z.string().min(1).max(2000),
    title: z.string(),
    attendees: z.array(z.string()).max(200),
  }),
  /** The Host asks for promises in a stretch of live transcript. */
  CommandBaseSchema.extend({
    type: z.literal("findMeetingActionCandidates"),
    meetingId: MeetingIdSchema,
    title: z.string(),
    attendees: z.array(z.string()).max(200),
    recent: z.string(),
    known: z.array(z.string()).max(100),
  }),
] as const;

export const meetingNotesEventSchemas = [
  EventBaseSchema.extend({
    type: z.literal("meetingSummaryResult"),
    commandId: z.string().min(1),
    ok: z.boolean(),
    result: MeetingSummaryResultSchema.optional(),
    error: z.string().optional(),
  }),
  // Meeting mode step 2. The primary answers these to the asking connection alone (the Host's client link).
  EventBaseSchema.extend({
    type: z.literal("meetingCalendarEventsResult"),
    commandId: z.string().min(1),
    ok: z.boolean(),
    /** False when Google or its calendar permission is not connected; `events` is then empty. */
    connected: z.boolean().optional(),
    events: z.array(CalendarEventSchema).optional(),
    error: z.string().optional(),
  }),
  EventBaseSchema.extend({
    type: z.literal("meetingBriefingResult"),
    commandId: z.string().min(1),
    ok: z.boolean(),
    result: MeetingBriefingResultSchema.optional(),
    error: z.string().optional(),
  }),
  /** `ok: true` also for a link that could not be read: `result.failure` says why. `ok: false` when the request itself failed. */
  EventBaseSchema.extend({
    type: z.literal("meetingMaterialResult"),
    commandId: z.string().min(1),
    ok: z.boolean(),
    result: MeetingMaterialReadResultSchema.optional(),
    error: z.string().optional(),
  }),
  EventBaseSchema.extend({
    type: z.literal("meetingCandidatesResult"),
    commandId: z.string().min(1),
    ok: z.boolean(),
    result: MeetingCandidateResultSchema.optional(),
    error: z.string().optional(),
  }),
] as const;
