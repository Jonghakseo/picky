import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema } from "../../protocol-base.js";
import { MEETING_MATERIAL_TEXT_MAX_CHARS, MEETING_MATERIAL_TITLE_MAX_CHARS, MEETING_MATERIALS_MAX } from "../../domain/meeting-material.js";
import { MEETING_PERSONA_DESCRIPTION_MAX_CHARS, MEETING_PERSONA_NAME_MAX_CHARS, MeetingIdSchema, MeetingTalkModeSchema } from "../../domain/meeting.js";

/** The longest conversation the Host sends in one request; the primary leaves out the oldest part past its own budget. */
export const VIRTUAL_MEETING_HISTORY_MAX_LINES = 5000;
/** One line of the history: consecutive lines of one side are joined, so a line can be several utterances long. */
export const VIRTUAL_MEETING_HISTORY_LINE_MAX_CHARS = 40_000;

/**
 * The Host asks the primary for a virtual meeting's next words (docs/virtual-meeting-implementation.md 6.2). Only the Host's client
 * link sends these; the answers go to the asking connection alone.
 */
export const virtualMeetingCommandSchemas = [
  /** `MeetingReplyRequest`. The primary answers with `virtualMeetingReplySentence` events and then one `virtualMeetingReplyResult`. */
  CommandBaseSchema.extend({
    type: z.literal("replyVirtualMeeting"),
    meetingId: MeetingIdSchema,
    title: z.string().max(300),
    persona: z.object({
      name: z.string().min(1).max(MEETING_PERSONA_NAME_MAX_CHARS),
      description: z.string().max(MEETING_PERSONA_DESCRIPTION_MAX_CHARS),
    }),
    mode: MeetingTalkModeSchema,
    context: z.string().max(4000).optional(),
    memo: z.string().max(20_000).optional(),
    materials: z.array(z.object({
      title: z.string().max(MEETING_MATERIAL_TITLE_MAX_CHARS),
      url: z.string().max(2000).optional(),
      text: z.string().max(MEETING_MATERIAL_TEXT_MAX_CHARS).optional(),
    })).max(MEETING_MATERIALS_MAX).optional(),
    history: z.array(z.object({
      speaker: z.enum(["me", "persona"]),
      text: z.string().max(VIRTUAL_MEETING_HISTORY_LINE_MAX_CHARS),
    })).max(VIRTUAL_MEETING_HISTORY_MAX_LINES),
    opening: z.boolean(),
  }),
  /**
   * Stops the reply that `replyVirtualMeeting` with this command id started on this connection: the model call ends, no more
   * sentences come, and its result says `cancelled`. An id with no reply running changes nothing.
   */
  CommandBaseSchema.extend({
    type: z.literal("cancelVirtualMeetingReply"),
    replyId: z.string().min(1),
  }),
] as const;

export const virtualMeetingEventSchemas = [
  /** One sentence of the reply to `commandId`, in order (`index` from 0). */
  EventBaseSchema.extend({
    type: z.literal("virtualMeetingReplySentence"),
    commandId: z.string().min(1),
    index: z.number().int().nonnegative(),
    text: z.string().min(1).max(4000),
  }),
  /** The end of the reply to `commandId`: every sentence was sent (`ok`), or why not. `cancelled` after `cancelVirtualMeetingReply`. */
  EventBaseSchema.extend({
    type: z.literal("virtualMeetingReplyResult"),
    commandId: z.string().min(1),
    ok: z.boolean(),
    sentences: z.number().int().nonnegative(),
    cancelled: z.boolean().optional(),
    error: z.string().optional(),
  }),
] as const;
