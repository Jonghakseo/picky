import { z } from "zod";
import { isoTimestamp } from "../protocol-base.js";

/**
 * The mailbox's items as every side reads them (docs/inbox-plan.md): the Host keeps them (`host/inbox-*`), the CLI and the app read
 * them through the Host's session endpoint, and agents' tools read them through their daemon's link to the Host. The agent request
 * shapes at the end travel on that link (`inboxRequested`, `completeInboxRequest`).
 */

/** The main agent's session id, the one the daemon gives its runtime handle. */
export const MAIN_AGENT_SESSION_ID = "picky";

/**
 * `meeting`: the Host's meeting service (summaries and briefings); `meetingId` names the meeting the item opens. `remote`: the
 * user put it in from a paired phone or browser (the gateway's `inbox.add`); `label` is that device's name.
 */
export const InboxSourceKindSchema = z.enum(["main", "task", "pickle", "cron", "cli", "meeting", "remote"]);
export type InboxSourceKind = z.infer<typeof InboxSourceKindSchema>;

export const InboxSourceSchema = z.object({
  kind: InboxSourceKindSchema,
  /** A name people read: the Pickle's or Task's title, the cron job, or the label an external caller gave. */
  label: z.string().optional(),
  sessionId: z.string().optional(),
  taskId: z.string().optional(),
  cronJobId: z.string().optional(),
  meetingId: z.string().optional(),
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
  /** How many times a post with the same key replaced this item before it arrived. */
  updates: z.number().int().nonnegative(),
  /**
   * Items a source posted with the same key share this value; the app shows them together as one topic. Opaque. Absent for an
   * item posted without a key.
   */
  topic: z.string().optional(),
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

/** Agents use these, not the session endpoint's commands: the daemon names the session, so the Host needs no proof of the caller. */
export const InboxAgentOperationSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("post"),
    title: z.string(),
    body: z.string().optional(),
    deliverAt: isoTimestamp.optional(),
    attachments: z.array(z.string()).optional(),
    key: z.string().min(1).max(200).optional(),
    /** The session's name for people: the main agent's display name or the Pickle's title. */
    sessionLabel: z.string().optional(),
    /** Main agent only: the item reports on this Task, named `taskLabel`. The daemon checked the Task is the main agent's. */
    taskId: z.string().min(1).optional(),
    taskLabel: z.string().optional(),
    /**
     * Primary only: the item comes from a run of this scheduled job (`source.kind: "cron"`). The primary checked that the caller is
     * the Task worker of that job's run in flight (`runtime/task/inbox-calls.ts`). A Pickle's daemon may not send it.
     */
    cronJobId: z.string().min(1).max(200).optional(),
  }),
  z.object({ op: z.literal("list"), state: InboxItemStateSchema.optional() }),
  z.object({ op: z.literal("read"), itemId: z.string().min(1) }),
  z.object({ op: z.literal("markDone"), itemId: z.string().min(1) }),
]);
export type InboxAgentOperation = z.infer<typeof InboxAgentOperationSchema>;

export const InboxAgentResultSchema = z.object({
  item: InboxItemSchema.optional(),
  items: z.array(InboxItemSummarySchema).optional(),
  replaced: z.boolean().optional(),
});
export type InboxAgentResult = z.infer<typeof InboxAgentResultSchema>;

/** What an agent's post carries before the daemon adds the session's name. */
export interface InboxPostInput {
  title: string;
  body?: string;
  /** ISO time with an offset. Absent: the item arrives now. */
  deliverAt?: string;
  attachments?: string[];
  key?: string;
  /** Main agent only: the Task the item reports on. */
  taskId?: string;
}

/** The mailbox as an agent's tools see it. The daemon implements it over its link to the Host; tests fake it. */
export interface InboxAccess {
  post(sessionId: string, input: InboxPostInput): Promise<{ item: InboxItem; replaced: boolean }>;
  list(sessionId: string, state?: InboxItemState): Promise<InboxItemSummary[]>;
  read(sessionId: string, itemId: string): Promise<InboxItem>;
  markDone(sessionId: string, itemId: string): Promise<InboxItem>;
}
