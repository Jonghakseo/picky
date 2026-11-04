import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema } from "../../protocol-base.js";
import { MeetingIdSchema, MeetingSummaryResultSchema } from "../../domain/meeting.js";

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
    transcript: z.string(),
    keptActions: z.array(z.string()),
    /** The user's own notes on the meeting, `[mm:ss] text` or plain text, oldest first. */
    memos: z.array(z.string()).max(500).optional(),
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
] as const;
