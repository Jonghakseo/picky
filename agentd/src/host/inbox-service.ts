import { randomUUID } from "node:crypto";
import { copyFile, mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import type { LogField } from "../local-log.js";
import {
  checkInboxPost,
  inboxSourceKey,
  INBOX_LIMITS,
  InboxPolicyError,
  normalizeInboxTitle,
  validateDeliverAt,
  validateInboxBody,
} from "./inbox-policy.js";
import type { InboxAttachment, InboxErrorCode, InboxItem, InboxItemState, InboxItemSummary, InboxSource, InboxUsage } from "./inbox-protocol.js";
import { inboxRecordState, toInboxItem, toInboxSummary, type InboxRecord, type InboxStore } from "./inbox-store.js";

export function inboxAttachmentsDir(appSupportDir: string): string {
  return path.join(appSupportDir, "Host", "inbox-attachments");
}

export class InboxError extends Error {
  constructor(readonly code: InboxErrorCode, message: string) {
    super(message);
  }
}

export interface InboxPostRequest {
  title: string;
  body?: string;
  /** Epoch milliseconds. Absent: the item arrives now. */
  deliverAt?: number;
  /** Absolute paths of files to copy into the mailbox. */
  attachments?: string[];
  key?: string;
  source: InboxSource;
}

export interface InboxPostResult {
  item: InboxItem;
  /** True when the post replaced an earlier item with the same key from the same source. */
  replaced: boolean;
}

export interface InboxSnapshot {
  revision: number;
  items: InboxItemSummary[];
  usage: InboxUsage;
}

/** One session connection that registered `inbox`. */
export interface InboxClient {
  sendInboxSnapshot(snapshot: InboxSnapshot): void;
  sendInboxArrival(item: InboxItemSummary): void;
}

export interface InboxServiceOptions {
  store: InboxStore;
  attachmentsDir: string;
  now?: () => number;
  idFactory?: () => string;
  /**
   * Longest wait between clock checks. Node timers stop while the Mac sleeps, so one long timeout would deliver late by the time
   * slept; short checks against the wall clock do not (the same reason as `AlarmService`).
   */
  checkIntervalMs?: number;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

/** Scheduled items first, the next to arrive on top; then delivered ones, newest first. */
function compareSummaries(a: InboxRecord, b: InboxRecord): number {
  const aScheduled = a.deliveredAt === undefined;
  const bScheduled = b.deliveredAt === undefined;
  if (aScheduled !== bScheduled) return aScheduled ? -1 : 1;
  if (aScheduled) return (a.deliverAt ?? 0) - (b.deliverAt ?? 0);
  return (b.deliveredAt ?? 0) - (a.deliveredAt ?? 0) || b.updatedAt - a.updatedAt;
}

/**
 * The Host's mailbox (docs/inbox-plan.md): the single writer of the inbox rows in `picky.db`. It applies the commands of clients,
 * the CLI, and agents' tools, delivers scheduled items on its own clock (no model turn), and publishes every change to the clients
 * that registered `inbox`. Changes run one at a time, each published before the next starts.
 */
export class InboxService {
  private readonly clients = new Set<InboxClient>();
  private tail: Promise<unknown> = Promise.resolve();
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;
  private readonly now: () => number;
  private readonly idFactory: () => string;
  private readonly checkIntervalMs: number;

  constructor(private readonly options: InboxServiceOptions) {
    this.now = options.now ?? Date.now;
    this.idFactory = options.idFactory ?? (() => `inbox-${randomUUID().slice(0, 12)}`);
    this.checkIntervalMs = options.checkIntervalMs ?? 15_000;
  }

  /** Delivers what came due while the Host was not running, then keeps the clock going. */
  start(): void {
    this.stopped = false;
    void this.serialize(async () => this.releaseDue());
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  attach(client: InboxClient): void {
    if (this.clients.has(client)) return;
    this.clients.add(client);
    client.sendInboxSnapshot(this.snapshot());
  }

  detach(client: InboxClient): void {
    this.clients.delete(client);
  }

  snapshot(): InboxSnapshot {
    const { store } = this.options;
    const usage = store.usage();
    return {
      revision: store.revision(),
      items: store.listSummaries().sort(compareSummaries).map(toInboxSummary),
      usage: { ...usage, maxItems: INBOX_LIMITS.maxItems, maxAttachmentBytes: INBOX_LIMITS.maxAttachmentBytes },
    };
  }

  /** Reads wait for the changes queued before them, so a client that sends a change and then a read sees its own change. */
  list(state?: InboxItemState): Promise<InboxItemSummary[]> {
    return this.serialize(async () => this.options.store.listSummaries()
      .filter((record) => state === undefined || inboxRecordState(record) === state)
      .sort(compareSummaries)
      .map(toInboxSummary));
  }

  get(id: string): Promise<InboxItem> {
    return this.serialize(async () => toInboxItem(this.require(id)));
  }

  post(request: InboxPostRequest): Promise<InboxPostResult> {
    return this.serialize(async () => {
      const now = this.now();
      const title = this.policy(() => normalizeInboxTitle(request.title));
      const body = this.policy(() => validateInboxBody(request.body ?? ""));
      const deliverAt = this.policy(() => validateDeliverAt(request.deliverAt, now));
      const sourceKey = inboxSourceKey(request.source);
      const key = request.key?.trim() || undefined;
      const existing = key ? this.options.store.findByKey(sourceKey, key) : undefined;
      const files = await this.inspectAttachments(request.attachments ?? []);
      const attachmentBytes = files.reduce((sum, file) => sum + file.size, 0);
      const counts = this.options.store.counts(sourceKey, now - INBOX_LIMITS.postWindowMs, existing?.id);
      this.policy(() => checkInboxPost(counts, { replacing: existing !== undefined, scheduled: deliverAt !== undefined, attachmentBytes }));

      const id = existing?.id ?? this.idFactory();
      const attachments = await this.storeAttachments(id, files);
      const record: InboxRecord = {
        id,
        title,
        body,
        attachments,
        attachmentBytes,
        source: request.source,
        sourceKey,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        updates: existing ? existing.updates + 1 : 0,
        ...(key ? { dedupeKey: key } : {}),
        ...(deliverAt !== undefined ? { deliverAt } : { deliveredAt: now }),
      };
      this.write(() => this.options.store.save(record, { countPost: existing === undefined }));
      this.options.log?.("inbox item posted", { itemId: id, source: request.source.kind, scheduled: deliverAt !== undefined, replaced: existing !== undefined });
      this.publish();
      if (record.deliveredAt !== undefined) this.announce(record);
      else this.scheduleCheck();
      return { item: toInboxItem(record), replaced: existing !== undefined };
    });
  }

  markOpened(id: string): Promise<InboxItem> {
    return this.change(id, (record) => (record.deliveredAt === undefined || record.openedAt !== undefined ? undefined : { ...record, openedAt: this.now() }));
  }

  setDone(id: string, done: boolean): Promise<InboxItem> {
    return this.change(id, (record) => {
      if (record.deliveredAt === undefined) throw new InboxError("inboxInvalid", "A scheduled item has not arrived yet.");
      if (done === (record.doneAt !== undefined)) return undefined;
      const next: InboxRecord = { ...record, openedAt: record.openedAt ?? this.now() };
      if (done) next.doneAt = this.now();
      else delete next.doneAt;
      return next;
    });
  }

  /** A new arrival time, or `now`. A delivered item given a time goes back to the schedule as if never opened. */
  reschedule(id: string, target: { deliverAt?: number; now?: boolean }): Promise<InboxItem> {
    return this.serialize(async () => {
      const record = this.require(id);
      const now = this.now();
      let next: InboxRecord;
      if (target.now) {
        if (record.deliveredAt !== undefined) return toInboxItem(record);
        next = { ...record, deliveredAt: now, updatedAt: now };
      } else {
        const deliverAt = this.policy(() => validateDeliverAt(target.deliverAt ?? Number.NaN, now));
        if (record.deliveredAt !== undefined) {
          const counts = this.options.store.counts(record.sourceKey, now - INBOX_LIMITS.postWindowMs, record.id);
          this.policy(() => checkInboxPost(counts, { replacing: true, scheduled: true, attachmentBytes: record.attachmentBytes }));
        }
        next = { ...record, deliverAt: deliverAt as number, updatedAt: now };
        delete next.deliveredAt;
        delete next.openedAt;
        delete next.doneAt;
      }
      this.write(() => this.options.store.save(next, { countPost: false }));
      this.publish();
      if (next.deliveredAt !== undefined) this.announce(next);
      else this.scheduleCheck();
      return toInboxItem(next);
    });
  }

  remove(id: string): Promise<void> {
    return this.serialize(async () => {
      this.require(id);
      this.write(() => this.options.store.remove(id));
      await rm(path.join(this.options.attachmentsDir, id), { recursive: true, force: true });
      this.publish();
    });
  }

  // MARK: Clock

  private scheduleCheck(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    const next = this.options.store.nextDeliverAt();
    const wait = next === undefined ? this.checkIntervalMs : Math.min(this.checkIntervalMs, Math.max(0, next - this.now()));
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.serialize(async () => this.releaseDue());
    }, wait);
    this.timer.unref?.();
  }

  private releaseDue(): void {
    if (this.stopped) return;
    const now = this.now();
    const due = this.options.store.due(now);
    for (const record of due) {
      const delivered: InboxRecord = { ...record, deliveredAt: now };
      this.write(() => this.options.store.save(delivered, { countPost: false }));
      this.options.log?.("inbox item delivered", { itemId: record.id, lateMs: now - (record.deliverAt ?? now) });
    }
    this.options.store.prunePosts(now - INBOX_LIMITS.postWindowMs);
    if (due.length > 0) {
      this.publish();
      for (const record of due) this.announce({ ...record, deliveredAt: now });
    }
    this.scheduleCheck();
  }

  // MARK: Helpers

  private change(id: string, update: (record: InboxRecord) => InboxRecord | undefined): Promise<InboxItem> {
    return this.serialize(async () => {
      const record = this.require(id);
      const next = update(record);
      if (!next) return toInboxItem(record);
      const saved = { ...next, updatedAt: this.now() };
      this.write(() => this.options.store.save(saved, { countPost: false }));
      this.publish();
      return toInboxItem(saved);
    });
  }

  private require(id: string): InboxRecord {
    const record = this.options.store.get(id);
    if (!record) throw new InboxError("inboxNotFound", `Inbox item not found: ${id}`);
    return record;
  }

  private policy<T>(check: () => T): T {
    try {
      return check();
    } catch (error) {
      if (error instanceof InboxPolicyError) throw new InboxError(error.code, error.message);
      throw error;
    }
  }

  private write(work: () => unknown): void {
    try {
      work();
    } catch (error) {
      this.options.log?.("inbox write failed", { error: error instanceof Error ? error.message : String(error) });
      throw new InboxError("inboxWriteFailed", "The inbox could not be saved.");
    }
  }

  private async inspectAttachments(paths: string[]): Promise<Array<{ source: string; name: string; size: number }>> {
    if (paths.length > INBOX_LIMITS.maxAttachments) {
      throw new InboxError("inboxAttachmentInvalid", `An item can carry at most ${INBOX_LIMITS.maxAttachments} files.`);
    }
    const files: Array<{ source: string; name: string; size: number }> = [];
    const names = new Set<string>();
    for (const file of paths) {
      if (!path.isAbsolute(file)) throw new InboxError("inboxAttachmentInvalid", `Attachment paths must be absolute: ${file}`);
      let info;
      try {
        info = await stat(file);
      } catch {
        throw new InboxError("inboxAttachmentInvalid", `Attachment not found: ${file}`);
      }
      if (!info.isFile()) throw new InboxError("inboxAttachmentInvalid", `Attachment is not a file: ${file}`);
      if (info.size > INBOX_LIMITS.attachmentMaxBytes) {
        throw new InboxError("inboxAttachmentInvalid", `Attachment is larger than ${INBOX_LIMITS.attachmentMaxBytes / 1024 / 1024}MB: ${file}`);
      }
      const parsed = path.parse(path.basename(file));
      let name = parsed.base;
      for (let n = 2; names.has(name); n += 1) name = `${parsed.name}-${n}${parsed.ext}`;
      names.add(name);
      files.push({ source: file, name, size: info.size });
    }
    if (files.reduce((sum, file) => sum + file.size, 0) > INBOX_LIMITS.itemAttachmentsMaxBytes) {
      throw new InboxError("inboxAttachmentInvalid", `An item's files can total at most ${INBOX_LIMITS.itemAttachmentsMaxBytes / 1024 / 1024}MB.`);
    }
    return files;
  }

  /** Copies the files into the item's folder, replacing what an earlier post with the same key left there. */
  private async storeAttachments(id: string, files: Array<{ source: string; name: string; size: number }>): Promise<InboxAttachment[]> {
    const dir = path.join(this.options.attachmentsDir, id);
    await rm(dir, { recursive: true, force: true });
    if (files.length === 0) return [];
    await mkdir(dir, { recursive: true });
    const stored: InboxAttachment[] = [];
    for (const file of files) {
      const target = path.join(dir, file.name);
      try {
        await copyFile(file.source, target);
      } catch (error) {
        await rm(dir, { recursive: true, force: true });
        throw new InboxError("inboxAttachmentInvalid", `Attachment could not be copied: ${file.source} (${error instanceof Error ? error.message : String(error)})`);
      }
      stored.push({ name: file.name, path: target, size: file.size });
    }
    return stored;
  }

  private publish(): void {
    if (this.clients.size === 0) return;
    const snapshot = this.snapshot();
    for (const client of [...this.clients]) client.sendInboxSnapshot(snapshot);
  }

  private announce(record: InboxRecord): void {
    const summary = toInboxSummary(record);
    for (const client of [...this.clients]) client.sendInboxArrival(summary);
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work);
    this.tail = run.catch(() => undefined);
    return run;
  }
}
