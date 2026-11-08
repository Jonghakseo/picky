import type { InboxItemState, InboxSource } from "./inbox-protocol.js";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const MB = 1024 * 1024;

/**
 * The mailbox's limits (docs/inbox-plan.md 4.1, 4.2, 5). Agents and scripts are held to the posting limits; nothing is ever
 * deleted to make room, so a full mailbox refuses new mail and says why.
 */
export const INBOX_LIMITS = {
  titleMaxChars: 120,
  bodyMaxBytes: 256 * 1024,
  maxScheduleLeadMs: 90 * DAY_MS,
  maxAttachments: 10,
  attachmentMaxBytes: 20 * MB,
  itemAttachmentsMaxBytes: 50 * MB,
  maxItems: 8_000,
  maxAttachmentBytes: 2 * 1024 * MB,
  /** New items one source may post in an hour. Replacing a scheduled item through its key does not count. */
  postsPerSourcePerHour: 60,
  postWindowMs: HOUR_MS,
  /** Items one source may have waiting for their time. */
  scheduledPerSource: 20,
} as const;

export class InboxPolicyError extends Error {
  constructor(readonly code: "reminderInvalid" | "reminderRateLimited" | "remindersFull" | "reminderAttachmentInvalid", message: string) {
    super(message);
  }
}

/**
 * What a source is for the limits and for key merging: two posts from the same Pickle share it, whichever process sent them. A
 * Task posts through the main agent, so its posts count with the main session's.
 */
export function inboxSourceKey(source: InboxSource): string {
  switch (source.kind) {
    case "main":
    case "task":
    case "pickle":
      return `session:${source.sessionId ?? source.kind}`;
    case "cron":
      return `cron:${source.cronJobId ?? source.label ?? ""}`;
    case "cli":
      return `cli:${source.label ?? ""}`;
    case "meeting":
      // One source per meeting: its summary and briefing posts are counted and keyed together.
      return `meeting:${source.meetingId ?? ""}`;
  }
}

export interface InboxTimes {
  deliverAt?: number;
  deliveredAt?: number;
  openedAt?: number;
  doneAt?: number;
}

/** Scheduled until delivered, then new until opened, then pending until the user marks it handled. */
export function inboxItemState(times: InboxTimes): InboxItemState {
  if (times.deliveredAt === undefined) return "scheduled";
  if (times.doneAt !== undefined) return "done";
  if (times.openedAt === undefined) return "new";
  return "pending";
}

/** A title on one line, trimmed, within the limit. */
export function normalizeInboxTitle(title: string): string {
  const flat = title.replace(/\s+/g, " ").trim();
  if (!flat) throw new InboxPolicyError("reminderInvalid", "A reminder needs a title.");
  if ([...flat].length > INBOX_LIMITS.titleMaxChars) {
    throw new InboxPolicyError("reminderInvalid", `The title is longer than ${INBOX_LIMITS.titleMaxChars} characters.`);
  }
  return flat;
}

export function validateInboxBody(body: string): string {
  if (Buffer.byteLength(body, "utf8") > INBOX_LIMITS.bodyMaxBytes) {
    throw new InboxPolicyError("reminderInvalid", `The body is larger than ${INBOX_LIMITS.bodyMaxBytes / 1024}KB. Attach the full result as a file instead.`);
  }
  return body;
}

/** A schedule in the future and within the limit. Undefined means "arrive now". */
export function validateDeliverAt(deliverAt: number | undefined, now: number): number | undefined {
  if (deliverAt === undefined) return undefined;
  if (!Number.isFinite(deliverAt)) throw new InboxPolicyError("reminderInvalid", "The due time is not a valid time.");
  if (deliverAt <= now) throw new InboxPolicyError("reminderInvalid", "The due time has already passed.");
  if (deliverAt - now > INBOX_LIMITS.maxScheduleLeadMs) {
    throw new InboxPolicyError("reminderInvalid", "A reminder can be scheduled at most 90 days ahead.");
  }
  return deliverAt;
}

export interface InboxPostCounts {
  /** New items this source posted within `postWindowMs`. */
  recentPosts: number;
  /** Items of this source still waiting for their time, not counting the one a key would replace. */
  scheduled: number;
  /** Every item in the mailbox, not counting the one a key would replace. */
  items: number;
  /** Bytes of every stored attachment, not counting the replaced item's. */
  attachmentBytes: number;
}

/** Refuses a post the limits do not allow. `replacing` is true when the post replaces a scheduled item through its key. */
export function checkInboxPost(counts: InboxPostCounts, post: { replacing: boolean; scheduled: boolean; attachmentBytes: number }): void {
  if (!post.replacing && counts.recentPosts >= INBOX_LIMITS.postsPerSourcePerHour) {
    throw new InboxPolicyError(
      "reminderRateLimited",
      `This source already added ${INBOX_LIMITS.postsPerSourcePerHour} reminders in the last hour. To change a reminder that has not come due yet, add it again with its key.`,
    );
  }
  if (post.scheduled && counts.scheduled >= INBOX_LIMITS.scheduledPerSource) {
    throw new InboxPolicyError("reminderRateLimited", `This source already has ${INBOX_LIMITS.scheduledPerSource} scheduled reminders waiting.`);
  }
  if (!post.replacing && counts.items >= INBOX_LIMITS.maxItems) {
    throw new InboxPolicyError("remindersFull", `Picky holds at most ${INBOX_LIMITS.maxItems} reminders, and it has that many. Ask the user to delete handled reminders.`);
  }
  if (counts.attachmentBytes + post.attachmentBytes > INBOX_LIMITS.maxAttachmentBytes) {
    throw new InboxPolicyError("remindersFull", "Reminder attachments reached their total size limit. Ask the user to delete reminders with large files.");
  }
}
