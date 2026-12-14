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
 * A client that names `inboxArrivals` instead (the gateway, which forwards arrivals to a messenger) is sent only `inboxItemArrived`
 * for items that arrive while it is registered: no snapshot, and no replay of what arrived while the app was away, which stays for
 * the app. It does not count as the app for holding arrivals.
 *
 * Agents do not use these commands: their tools run inside the daemon that owns the session and reach the Host over its own link
 * (`inboxRequested`, see `completion-links.ts`), so their source needs no proof.
 */

export const INBOX_CAPABILITY = "inbox";
export const INBOX_ARRIVALS_CAPABILITY = "inboxArrivals";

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
   * `picky inbox-add`. With `callerContext` the daemon that owns that session vouches for it and the item's source is that session;
   * without one the source is external (`cli`) and `sourceLabel` is only a name the caller chose. The gateway relaying a phone's
   * `inbox.add` says `sourceKind: "remote"` with the device's name as `sourceLabel`: like the label, a kind only for showing
   * where the item came from, never a proof of it.
   */
  CommandBaseSchema.extend({
    type: z.literal("addInboxItem"),
    title: z.string(),
    body: z.string().optional(),
    deliverAt: isoTimestamp.optional(),
    attachments: z.array(z.string()).optional(),
    key: z.string().min(1).max(200).optional(),
    /** One attempt that may be sent again after its answer was lost: a repeat gets the first answer (`InboxPostRequest.requestKey`). */
    requestKey: z.string().min(1).max(512).optional(),
    sourceLabel: z.string().min(1).max(80).optional(),
    sourceKind: z.enum(["cli", "remote"]).optional(),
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
  /** `addInboxItem`: the post replaced an item with the same key that had not arrived yet. */
  replaced: z.boolean().optional(),
  /** No new arrival accompanies a replay of a previous add. */
  repeated: z.boolean().optional(),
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
