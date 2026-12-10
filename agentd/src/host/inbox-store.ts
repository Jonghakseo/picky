import { createHash } from "node:crypto";
import type { PickyDatabase } from "./picky-db.js";
import { inboxItemState } from "./inbox-policy.js";
import type { InboxAttachment, InboxItem, InboxItemState, InboxItemSummary, InboxSource } from "./inbox-protocol.js";

/** One row, with times as epoch milliseconds. */
export interface InboxRecord {
  id: string;
  title: string;
  body: string;
  attachments: InboxAttachment[];
  attachmentBytes: number;
  source: InboxSource;
  sourceKey: string;
  dedupeKey?: string;
  createdAt: number;
  updatedAt: number;
  deliverAt?: number;
  deliveredAt?: number;
  /** When the item first arrived. Kept when "remind me again" sends it back to the schedule; the store fills it in on save. */
  firstDeliveredAt?: number;
  openedAt?: number;
  doneAt?: number;
  updates: number;
}

type SqlRow = Record<string, unknown>;

const text = (row: SqlRow, column: string): string => {
  const value = row[column];
  if (typeof value !== "string") throw new Error(`inbox_items.${column} is not text`);
  return value;
};
const optionalText = (row: SqlRow, column: string): string | undefined => {
  const value = row[column];
  return typeof value === "string" ? value : undefined;
};
const integer = (row: SqlRow, column: string): number => {
  const value = row[column];
  if (typeof value !== "number") throw new Error(`inbox_items.${column} is not a number`);
  return value;
};
const optionalInteger = (row: SqlRow, column: string): number | undefined => {
  const value = row[column];
  return typeof value === "number" ? value : undefined;
};

const SUMMARY_COLUMNS = "id, title, '' AS body, attachments, attachment_bytes, source_kind, source_label, source_session_id, source_task_id, source_cron_job_id, source_meeting_id, source_key, dedupe_key, created_at, updated_at, deliver_at, delivered_at, first_delivered_at, opened_at, done_at, updates";

/** Reads one row of `inbox_items`. The table is the Host's own, so a column of the wrong type is a bug, not input to tolerate. */
function fromRow(row: SqlRow): InboxRecord {
  const source: InboxSource = { kind: text(row, "source_kind") as InboxSource["kind"] };
  const label = optionalText(row, "source_label");
  if (label !== undefined) source.label = label;
  const sessionId = optionalText(row, "source_session_id");
  if (sessionId !== undefined) source.sessionId = sessionId;
  const taskId = optionalText(row, "source_task_id");
  if (taskId !== undefined) source.taskId = taskId;
  const cronJobId = optionalText(row, "source_cron_job_id");
  if (cronJobId !== undefined) source.cronJobId = cronJobId;
  const meetingId = optionalText(row, "source_meeting_id");
  if (meetingId !== undefined) source.meetingId = meetingId;
  const record: InboxRecord = {
    id: text(row, "id"),
    title: text(row, "title"),
    body: text(row, "body"),
    attachments: JSON.parse(text(row, "attachments")) as InboxAttachment[],
    attachmentBytes: integer(row, "attachment_bytes"),
    source,
    sourceKey: text(row, "source_key"),
    createdAt: integer(row, "created_at"),
    updatedAt: integer(row, "updated_at"),
    updates: integer(row, "updates"),
  };
  const dedupeKey = optionalText(row, "dedupe_key");
  if (dedupeKey !== undefined) record.dedupeKey = dedupeKey;
  const deliverAt = optionalInteger(row, "deliver_at");
  if (deliverAt !== undefined) record.deliverAt = deliverAt;
  const deliveredAt = optionalInteger(row, "delivered_at");
  if (deliveredAt !== undefined) record.deliveredAt = deliveredAt;
  const firstDeliveredAt = optionalInteger(row, "first_delivered_at");
  if (firstDeliveredAt !== undefined) record.firstDeliveredAt = firstDeliveredAt;
  const openedAt = optionalInteger(row, "opened_at");
  if (openedAt !== undefined) record.openedAt = openedAt;
  const doneAt = optionalInteger(row, "done_at");
  if (doneAt !== undefined) record.doneAt = doneAt;
  return record;
}

const iso = (ms: number): string => new Date(ms).toISOString();

/**
 * Names the topic of items a source posted with the same key, so a client can show them together without learning how the Host
 * tells sources apart. Opaque and stable: the same source and key always give the same value.
 */
export function inboxTopic(sourceKey: string, dedupeKey: string): string {
  return createHash("sha256").update(sourceKey).update("\u0000").update(dedupeKey).digest("hex").slice(0, 16);
}

export function inboxRecordState(record: InboxRecord): InboxItemState {
  return inboxItemState(record);
}

export function toInboxSummary(record: InboxRecord): InboxItemSummary {
  return {
    id: record.id,
    title: record.title,
    source: record.source,
    state: inboxRecordState(record),
    createdAt: iso(record.createdAt),
    updatedAt: iso(record.updatedAt),
    ...(record.deliverAt !== undefined ? { deliverAt: iso(record.deliverAt) } : {}),
    ...(record.deliveredAt !== undefined ? { deliveredAt: iso(record.deliveredAt) } : {}),
    ...(record.openedAt !== undefined ? { openedAt: iso(record.openedAt) } : {}),
    ...(record.doneAt !== undefined ? { doneAt: iso(record.doneAt) } : {}),
    attachmentCount: record.attachments.length,
    updates: record.updates,
    ...(record.dedupeKey !== undefined ? { topic: inboxTopic(record.sourceKey, record.dedupeKey) } : {}),
  };
}

export function toInboxItem(record: InboxRecord): InboxItem {
  return { ...toInboxSummary(record), body: record.body, attachments: record.attachments };
}

/**
 * The mailbox rows in `picky.db`. Only the Host's `InboxService` holds one, so it is the single writer. Each method is one
 * short statement or one transaction; the service decides what the limits allow before it writes.
 */
export class InboxStore {
  constructor(private readonly database: PickyDatabase) {}

  get(id: string): InboxRecord | undefined {
    const row = this.database.db.prepare("SELECT * FROM inbox_items WHERE id = ?").get(id);
    return row ? fromRow(row) : undefined;
  }

  /**
   * The item a post with this key replaces: one of the source's that has never arrived. An item that arrived stays as it was; the
   * post becomes a new item on the same topic. There is at most one, because a post with the key replaces it instead of adding.
   */
  findReplaceable(sourceKey: string, dedupeKey: string): InboxRecord | undefined {
    const row = this.database.db
      .prepare("SELECT * FROM inbox_items WHERE source_key = ? AND dedupe_key = ? AND delivered_at IS NULL AND first_delivered_at IS NULL ORDER BY created_at DESC LIMIT 1")
      .get(sourceKey, dedupeKey);
    return row ? fromRow(row) : undefined;
  }

  /** Whether the source has an item with this key, in any state. */
  hasKey(sourceKey: string, dedupeKey: string): boolean {
    return this.database.db.prepare("SELECT 1 FROM inbox_items WHERE source_key = ? AND dedupe_key = ? LIMIT 1").get(sourceKey, dedupeKey) !== undefined;
  }

  /** Ids of the source's arrived items that are not handled yet and whose key starts with `prefix`. */
  openIdsWithKeyPrefix(sourceKey: string, prefix: string): string[] {
    const pattern = `${prefix.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
    return this.database.db
      .prepare("SELECT id FROM inbox_items WHERE source_key = ? AND dedupe_key LIKE ? ESCAPE '\\' AND delivered_at IS NOT NULL AND done_at IS NULL")
      .all(sourceKey, pattern)
      .map((row) => String((row as { id: unknown }).id));
  }

  /** Every item without its body. */
  listSummaries(): InboxRecord[] {
    return this.database.db.prepare(`SELECT ${SUMMARY_COLUMNS} FROM inbox_items`).all().map(fromRow);
  }

  /** Scheduled items whose time has come, earliest first. */
  due(now: number): InboxRecord[] {
    return this.database.db
      .prepare("SELECT * FROM inbox_items WHERE delivered_at IS NULL AND deliver_at <= ? ORDER BY deliver_at")
      .all(now)
      .map(fromRow);
  }

  /** The earliest time a scheduled item is waiting for, if any. */
  nextDeliverAt(): number | undefined {
    const row = this.database.db.prepare("SELECT MIN(deliver_at) AS next FROM inbox_items WHERE delivered_at IS NULL").get();
    return row ? optionalInteger(row, "next") : undefined;
  }

  counts(sourceKey: string, since: number, excludingId?: string): { recentPosts: number; scheduled: number; items: number; attachmentBytes: number } {
    const db = this.database.db;
    const exclude = excludingId ?? "";
    const recentPosts = (db.prepare("SELECT COUNT(*) AS n FROM inbox_posts WHERE source_key = ? AND posted_at > ?").get(sourceKey, since) as { n: number }).n;
    const scheduled = (db.prepare("SELECT COUNT(*) AS n FROM inbox_items WHERE source_key = ? AND delivered_at IS NULL AND id != ?").get(sourceKey, exclude) as { n: number }).n;
    const totals = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(attachment_bytes), 0) AS bytes FROM inbox_items WHERE id != ?").get(exclude) as { n: number; bytes: number };
    return { recentPosts, scheduled, items: totals.n, attachmentBytes: totals.bytes };
  }

  usage(): { items: number; attachmentBytes: number } {
    const totals = this.database.db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(attachment_bytes), 0) AS bytes FROM inbox_items").get() as { n: number; bytes: number };
    return { items: totals.n, attachmentBytes: totals.bytes };
  }

  revision(): number {
    const row = this.database.db.prepare("SELECT value FROM inbox_meta WHERE key = 'revision'").get() as { value: number } | undefined;
    return row?.value ?? 0;
  }

  /** Writes a new item (and the post that counts against its source's hour) or replaces one, and bumps the revision. */
  save(record: InboxRecord, options: { countPost: boolean }): number {
    return this.database.transaction(() => {
      const db = this.database.db;
      db.prepare(`
        INSERT INTO inbox_items (id, title, body, attachments, attachment_bytes, source_kind, source_label, source_session_id, source_task_id,
          source_cron_job_id, source_meeting_id, source_key, dedupe_key, created_at, updated_at, deliver_at, delivered_at, first_delivered_at, opened_at, done_at, updates)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET title = excluded.title, body = excluded.body, attachments = excluded.attachments,
          attachment_bytes = excluded.attachment_bytes, source_kind = excluded.source_kind, source_label = excluded.source_label,
          source_session_id = excluded.source_session_id, source_task_id = excluded.source_task_id, source_cron_job_id = excluded.source_cron_job_id,
          source_meeting_id = excluded.source_meeting_id, source_key = excluded.source_key, dedupe_key = excluded.dedupe_key, updated_at = excluded.updated_at, deliver_at = excluded.deliver_at,
          delivered_at = excluded.delivered_at, first_delivered_at = COALESCE(inbox_items.first_delivered_at, excluded.first_delivered_at),
          opened_at = excluded.opened_at, done_at = excluded.done_at, updates = excluded.updates
      `).run(
        record.id, record.title, record.body, JSON.stringify(record.attachments), record.attachmentBytes,
        record.source.kind, record.source.label ?? null, record.source.sessionId ?? null, record.source.taskId ?? null, record.source.cronJobId ?? null,
        record.source.meetingId ?? null, record.sourceKey, record.dedupeKey ?? null, record.createdAt, record.updatedAt,
        record.deliverAt ?? null, record.deliveredAt ?? null, record.firstDeliveredAt ?? record.deliveredAt ?? null,
        record.openedAt ?? null, record.doneAt ?? null, record.updates,
      );
      if (options.countPost) db.prepare("INSERT INTO inbox_posts (source_key, posted_at) VALUES (?, ?)").run(record.sourceKey, record.createdAt);
      return this.bumpRevision();
    });
  }

  remove(id: string): number {
    return this.database.transaction(() => {
      this.database.db.prepare("DELETE FROM inbox_items WHERE id = ?").run(id);
      return this.bumpRevision();
    });
  }

  /** Forgets posts older than the counting window; they no longer limit anything. */
  prunePosts(before: number): void {
    this.database.db.prepare("DELETE FROM inbox_posts WHERE posted_at <= ?").run(before);
  }

  private bumpRevision(): number {
    this.database.db.prepare("UPDATE inbox_meta SET value = value + 1 WHERE key = 'revision'").run();
    return this.revision();
  }
}
