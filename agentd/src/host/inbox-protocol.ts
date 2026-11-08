import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema, isoTimestamp, PickyCliCallerContextSchema } from "../protocol-base.js";

/**
 * The reminder messages of the Host's session endpoint (docs/inbox-plan.md; reminders were called the inbox until 2026-11, and the
 * wire names changed with them). The Host answers them itself and never forwards them.
 *
 * Any client may send the commands: `picky reminder-*` connects once without registering, like `picky pickle-group-*`. A client that
 * names `reminders` in `registerAppCapabilities` is also sent `remindersSnapshot` (the whole list, without bodies) when it registers
 * and after every change, and `reminderDelivered` when a reminder comes due. The Host removes the capability name before it passes
 * the registration on.
 *
 * Agents do not use these commands: their tools run inside the daemon that owns the session and reach the Host over its own link
 * (`reminderRequested`, see `completion-links.ts`), so their source needs no proof.
 */

export const INBOX_CAPABILITY = "reminders";

export {
  InboxAttachmentSchema,
  InboxItemSchema,
  InboxItemStateSchema,
  InboxItemSummarySchema,
  InboxSourceKindSchema,
  InboxSourceSchema,
  InboxUsageSchema,
  type InboxAttachment,
  type InboxItem,
  type InboxItemState,
  type InboxItemSummary,
  type InboxSource,
  type InboxSourceKind,
  type InboxUsage,
} from "../domain/inbox.js";
import { InboxItemSchema, InboxItemStateSchema, InboxItemSummarySchema, InboxUsageSchema } from "../domain/inbox.js";

const ItemIdSchema = z.string().min(1).max(128);

export const InboxCommandSchema = z.discriminatedUnion("type", [
  /**
   * `picky reminder-add`. With `callerContext` the daemon that owns that session vouches for it and the item's source is that session;
   * without one the source is external (`cli`) and `sourceLabel` is only a name the caller chose.
   */
  CommandBaseSchema.extend({
    type: z.literal("addReminder"),
    title: z.string(),
    body: z.string().optional(),
    deliverAt: isoTimestamp.optional(),
    attachments: z.array(z.string()).optional(),
    key: z.string().min(1).max(200).optional(),
    sourceLabel: z.string().min(1).max(80).optional(),
    callerContext: PickyCliCallerContextSchema.optional(),
  }),
  CommandBaseSchema.extend({ type: z.literal("listReminders"), state: InboxItemStateSchema.optional() }),
  CommandBaseSchema.extend({ type: z.literal("getReminder"), itemId: ItemIdSchema }),
  /** The user opened the item: a new item becomes one still to handle. Opening a scheduled or handled item changes nothing. */
  CommandBaseSchema.extend({ type: z.literal("markReminderOpened"), itemId: ItemIdSchema }),
  CommandBaseSchema.extend({ type: z.literal("setReminderDone"), itemId: ItemIdSchema, done: z.boolean() }),
  /** A new arrival time; `now: true` brings a scheduled item in at once. A delivered item given a time goes back to the schedule. */
  CommandBaseSchema.extend({ type: z.literal("rescheduleReminder"), itemId: ItemIdSchema, deliverAt: isoTimestamp.optional(), now: z.literal(true).optional() }),
  CommandBaseSchema.extend({ type: z.literal("removeReminder"), itemId: ItemIdSchema }),
]);
export type InboxCommand = z.infer<typeof InboxCommandSchema>;

export const INBOX_COMMAND_TYPES: ReadonlySet<string> = new Set(
  InboxCommandSchema.options.map((option) => option.shape.type.value as string),
);

/** The answer to one command, sent to the client that asked and followed by its `ack`. */
export const InboxCommandResultEventSchema = EventBaseSchema.extend({
  type: z.literal("reminderCommandResult"),
  commandId: z.string(),
  item: InboxItemSchema.optional(),
  items: z.array(InboxItemSummarySchema).optional(),
  /** `addReminder`: the post replaced an item with the same key that had not arrived yet. */
  replaced: z.boolean().optional(),
});

/** Every reminder without bodies, to every client that registered `reminders`. Scheduled ones first by due time, then newest first. */
export const InboxSnapshotEventSchema = EventBaseSchema.extend({
  type: z.literal("remindersSnapshot"),
  revision: z.number().int().nonnegative(),
  items: z.array(InboxItemSummarySchema),
  usage: InboxUsageSchema,
});

/** A reminder came due (added to show at once, or its scheduled time came). The dock shows it for a moment. */
export const InboxItemArrivedEventSchema = EventBaseSchema.extend({
  type: z.literal("reminderDelivered"),
  item: InboxItemSummarySchema,
});

export const InboxErrorCodeSchema = z.enum([
  "reminderNotFound",
  "reminderInvalid",
  "reminderRateLimited",
  "remindersFull",
  "reminderAttachmentInvalid",
  "reminderCallerRejected",
  "reminderWriteFailed",
]);
export type InboxErrorCode = z.infer<typeof InboxErrorCodeSchema>;
