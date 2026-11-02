import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema, isoTimestamp, PickyCliCallerContextSchema } from "../protocol-base.js";

/**
 * The mailbox messages of the Host's session endpoint (docs/inbox-plan.md). The Host answers them itself and never forwards them.
 *
 * Any client may send the commands: `picky inbox-*` connects once without registering, like `picky pickle-group-*`. A client that
 * names `inbox` in `registerAppCapabilities` is also sent `inboxSnapshot` (the whole list, without bodies) when it registers and
 * after every change, and `inboxItemArrived` when an item reaches the mailbox. The Host removes the capability name before it passes
 * the registration on.
 *
 * Agents do not use these commands: their tools run inside the daemon that owns the session and reach the Host over its own link
 * (`inboxRequested`, see `completion-links.ts`), so their source needs no proof.
 */

export const INBOX_CAPABILITY = "inbox";

export const InboxSourceKindSchema = z.enum(["main", "task", "pickle", "cron", "cli"]);
export type InboxSourceKind = z.infer<typeof InboxSourceKindSchema>;

export const InboxSourceSchema = z.object({
  kind: InboxSourceKindSchema,
  /** A name people read: the Pickle's or Task's title, the cron job, or the label an external caller gave. */
  label: z.string().optional(),
  sessionId: z.string().optional(),
  taskId: z.string().optional(),
  cronJobId: z.string().optional(),
});
export type InboxSource = z.infer<typeof InboxSourceSchema>;

export const InboxAttachmentSchema = z.object({
  name: z.string(),
  /** The Host's copy, under `<appSupportDir>/Host/inbox-attachments/<item id>/`. */
  path: z.string(),
  size: z.number().int().nonnegative(),
});
export type InboxAttachment = z.infer<typeof InboxAttachmentSchema>;

export const InboxItemStateSchema = z.enum(["scheduled", "new", "pending", "done"]);
export type InboxItemState = z.infer<typeof InboxItemStateSchema>;

/** One item as the list shows it: no body. */
export const InboxItemSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  source: InboxSourceSchema,
  state: InboxItemStateSchema,
  createdAt: isoTimestamp,
  updatedAt: isoTimestamp,
  /** When a scheduled item arrives, or was meant to arrive. Absent for an item posted to arrive at once. */
  deliverAt: isoTimestamp.optional(),
  deliveredAt: isoTimestamp.optional(),
  openedAt: isoTimestamp.optional(),
  doneAt: isoTimestamp.optional(),
  attachmentCount: z.number().int().nonnegative(),
  /** How many times a post with the same key replaced this item. */
  updates: z.number().int().nonnegative(),
});
export type InboxItemSummary = z.infer<typeof InboxItemSummarySchema>;

export const InboxItemSchema = InboxItemSummarySchema.extend({
  body: z.string(),
  attachments: z.array(InboxAttachmentSchema),
});
export type InboxItem = z.infer<typeof InboxItemSchema>;

export const InboxUsageSchema = z.object({
  items: z.number().int().nonnegative(),
  maxItems: z.number().int().positive(),
  attachmentBytes: z.number().int().nonnegative(),
  maxAttachmentBytes: z.number().int().positive(),
});
export type InboxUsage = z.infer<typeof InboxUsageSchema>;

const ItemIdSchema = z.string().min(1).max(128);

export const InboxCommandSchema = z.discriminatedUnion("type", [
  /**
   * `picky inbox-add`. With `callerContext` the daemon that owns that session vouches for it and the item's source is that session;
   * without one the source is external (`cli`) and `sourceLabel` is only a name the caller chose.
   */
  CommandBaseSchema.extend({
    type: z.literal("addInboxItem"),
    title: z.string(),
    body: z.string().optional(),
    deliverAt: isoTimestamp.optional(),
    attachments: z.array(z.string()).optional(),
    key: z.string().min(1).max(200).optional(),
    sourceLabel: z.string().min(1).max(80).optional(),
    callerContext: PickyCliCallerContextSchema.optional(),
  }),
  CommandBaseSchema.extend({ type: z.literal("listInboxItems"), state: InboxItemStateSchema.optional() }),
  CommandBaseSchema.extend({ type: z.literal("getInboxItem"), itemId: ItemIdSchema }),
  /** The user opened the item: a new item becomes one still to handle. Opening a scheduled or handled item changes nothing. */
  CommandBaseSchema.extend({ type: z.literal("markInboxItemOpened"), itemId: ItemIdSchema }),
  CommandBaseSchema.extend({ type: z.literal("setInboxItemDone"), itemId: ItemIdSchema, done: z.boolean() }),
  /** A new arrival time; `now: true` brings a scheduled item in at once. A delivered item given a time goes back to the schedule. */
  CommandBaseSchema.extend({ type: z.literal("rescheduleInboxItem"), itemId: ItemIdSchema, deliverAt: isoTimestamp.optional(), now: z.literal(true).optional() }),
  CommandBaseSchema.extend({ type: z.literal("removeInboxItem"), itemId: ItemIdSchema }),
]);
export type InboxCommand = z.infer<typeof InboxCommandSchema>;

export const INBOX_COMMAND_TYPES: ReadonlySet<string> = new Set(
  InboxCommandSchema.options.map((option) => option.shape.type.value as string),
);

/** The answer to one command, sent to the client that asked and followed by its `ack`. */
export const InboxCommandResultEventSchema = EventBaseSchema.extend({
  type: z.literal("inboxCommandResult"),
  commandId: z.string(),
  item: InboxItemSchema.optional(),
  items: z.array(InboxItemSummarySchema).optional(),
});

/** The whole mailbox without bodies, to every client that registered `inbox`. Scheduled items first by arrival, then newest first. */
export const InboxSnapshotEventSchema = EventBaseSchema.extend({
  type: z.literal("inboxSnapshot"),
  revision: z.number().int().nonnegative(),
  items: z.array(InboxItemSummarySchema),
  usage: InboxUsageSchema,
});

/** An item reached the mailbox (posted to arrive at once, or its scheduled time came). The dock shows it for a moment. */
export const InboxItemArrivedEventSchema = EventBaseSchema.extend({
  type: z.literal("inboxItemArrived"),
  item: InboxItemSummarySchema,
});

export const InboxErrorCodeSchema = z.enum([
  "inboxNotFound",
  "inboxInvalid",
  "inboxRateLimited",
  "inboxFull",
  "inboxAttachmentInvalid",
  "inboxCallerRejected",
  "inboxWriteFailed",
]);
export type InboxErrorCode = z.infer<typeof InboxErrorCodeSchema>;
