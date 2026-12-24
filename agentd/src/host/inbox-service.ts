import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readdir, rm, stat } from "node:fs/promises";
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
import { renameWithRetry } from "../platform/atomic-file.js";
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
  /**
   * One post that may be sent again because its answer was lost (the phone's quick capture after a dropped link or a wait that
   * ran out). A post with a key seen in the last `INBOX_REQUEST_KEY_TTL_MS` from the same source adds nothing and gets the first
   * post's answer, even while that one is still copying its files. Unlike `key`, which gathers posts on one topic, it names one
   * attempt. Kept in memory only: a retry across a Host restart is a new post.
   */
  requestKey?: string;
  source: InboxSource;
}

export interface InboxPostResult {
  item: InboxItem;
  /** True when the post replaced an item with the same key from the same source that had not arrived yet. */
  replaced: boolean;
  /** A replay has no new arrival to suppress on the posting device. */
  repeated?: boolean;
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

/**
 * A connection that only listens for live arrivals (the gateway, which forwards them to a messenger). It gets no snapshot and no
 * replay, and it does not count as an attached client: arrivals still wait for the app while only observers listen.
 */
export interface InboxArrivalObserver {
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
  /** Moves a folder; the file system's own unless a test makes a move fail. */
  moveFolder?: (from: string, to: string) => Promise<void>;
}

/** The phone's 30-minute RETRY_WINDOW_MS plus 30 minutes for clock differences and slow delivery. */
export const INBOX_REQUEST_KEY_TTL_MS = 60 * 60_000;
/** At most this many `requestKey`s are remembered; the oldest go first. Each answer retains the original body and attachment metadata, not the files. */
const MAX_REQUEST_KEYS = 500;

/** How many arrivals are kept for the next client when none is attached; the oldest are dropped first. */
const MAX_PENDING_ARRIVALS = 20;

/** Files copied into a temporary folder for an item, not yet in place. `install` puts them where the item's files go. */
interface StagedAttachments {
  attachments: InboxAttachment[];
  install(): Promise<InstalledAttachments>;
}

/** The new files are in place and the item's earlier ones are set aside: `finish` drops the old, `rollback` brings them back. */
interface InstalledAttachments {
  finish(): Promise<void>;
  rollback(): Promise<void>;
}

/** What a post that stopped half way leaves beside the item folders: files being copied (`.tmp-`), or the earlier files set aside (`.old-`). */
const LEFTOVER_FOLDER = /\.(tmp|old)-[0-9a-f]{8}$/;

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
  private readonly observers = new Set<InboxArrivalObserver>();
  /** Items that arrived while no client was attached (the Mac app was quit), announced to the next one. */
  private pendingArrivals: string[] = [];
  private tail: Promise<unknown> = Promise.resolve();
  /** The first answer of each recent post that named a `requestKey`, by source and key, oldest first. */
  private readonly requestKeys = new Map<string, { result: Promise<InboxPostResult>; at: number }>();
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;
  private readonly now: () => number;
  private readonly idFactory: () => string;
  private readonly checkIntervalMs: number;
  private readonly moveFolder: (from: string, to: string) => Promise<void>;

  constructor(private readonly options: InboxServiceOptions) {
    this.now = options.now ?? Date.now;
    this.idFactory = options.idFactory ?? (() => `inbox-${randomUUID().slice(0, 12)}`);
    this.checkIntervalMs = options.checkIntervalMs ?? 15_000;
    this.moveFolder = options.moveFolder ?? ((from, to) => renameWithRetry(from, to));
  }

  /** Delivers what came due while the Host was not running, then keeps the clock going. */
  start(): void {
    this.stopped = false;
    void this.serialize(async () => {
      this.releaseDue();
      await this.removeLeftoverFolders();
    });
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
    this.replayPendingArrivals(client);
  }

  detach(client: InboxClient): void {
    this.clients.delete(client);
  }

  /** Starts telling `observer` about arrivals from now on; what arrived before is not replayed to it. */
  observe(observer: InboxArrivalObserver): void {
    this.observers.add(observer);
  }

  unobserve(observer: InboxArrivalObserver): void {
    this.observers.delete(observer);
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
    const requestKey = request.requestKey?.trim();
    if (!requestKey) return this.serialize(() => this.postNow(request));
    const now = this.now();
    for (const [key, entry] of this.requestKeys) {
      if (now - entry.at < INBOX_REQUEST_KEY_TTL_MS) break;
      this.requestKeys.delete(key);
    }
    const scoped = `${inboxSourceKey(request.source)}\n${requestKey}`;
    const known = this.requestKeys.get(scoped);
    if (known) return known.result.then((result) => ({ ...result, repeated: true }));
    if (this.requestKeys.size >= MAX_REQUEST_KEYS) this.requestKeys.delete(this.requestKeys.keys().next().value!);
    const entry = { result: this.serialize(() => this.postNow(request)), at: now };
    this.requestKeys.set(scoped, entry);
    // A post that failed added nothing: trying it again is a new attempt, not a repeat.
    entry.result.catch(() => {
      if (this.requestKeys.get(scoped) === entry) this.requestKeys.delete(scoped);
    });
    return entry.result;
  }

  /**
   * Posts unless the source already has an item with this key, in any state (scheduled, arrived, opened, handled). For a post that stands
   * for one event, such as a Pickle's completion kept while no app was connected: the same event reported again, even after a Host
   * restart, adds nothing. Resolves undefined when an item was already there. It is Picky's own post about the source, not the source's:
   * it does not count toward the source's hourly posting limit, so a Pickle that posted a lot still gets its completion kept.
   */
  postOnce(request: InboxPostRequest & { key: string }): Promise<InboxPostResult | undefined> {
    return this.serialize(async () => {
      const key = request.key.trim();
      if (key && this.options.store.hasKey(inboxSourceKey(request.source), key)) return undefined;
      return await this.postNow(request, { countsTowardLimit: false });
    });
  }

  private async postNow(request: InboxPostRequest, options: { countsTowardLimit: boolean } = { countsTowardLimit: true }): Promise<InboxPostResult> {
    const now = this.now();
    const title = this.policy(() => normalizeInboxTitle(request.title));
    const body = this.policy(() => validateInboxBody(request.body ?? ""));
    const deliverAt = this.policy(() => validateDeliverAt(request.deliverAt, now));
    const sourceKey = inboxSourceKey(request.source);
    const key = request.key?.trim() || undefined;
    // Only an item that never arrived is replaced; once one has, a post with its key is a new item on the same topic.
    const existing = key ? this.options.store.findReplaceable(sourceKey, key) : undefined;
    const files = await this.inspectAttachments(request.attachments ?? []);
    const attachmentBytes = files.reduce((sum, file) => sum + file.size, 0);
    const stored = this.options.store.counts(sourceKey, now - INBOX_LIMITS.postWindowMs, existing?.id);
    const counts = options.countsTowardLimit ? stored : { ...stored, recentPosts: 0 };
    this.policy(() => checkInboxPost(counts, { replacing: existing !== undefined, scheduled: deliverAt !== undefined, attachmentBytes }));

    const id = existing?.id ?? this.idFactory();
    const staged = await this.stageAttachments(id, files);
    const { attachments } = staged;
    // The files go in place before the record is saved, so a saved item never points at files that are not there; a failed save puts the earlier ones back.
    const installed = await staged.install();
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
    try {
      this.write(() => this.options.store.save(record, { countPost: existing === undefined && options.countsTowardLimit }));
    } catch (error) {
      await installed.rollback();
      throw error;
    }
    await installed.finish();
    this.options.log?.("inbox item posted", { itemId: id, source: request.source.kind, scheduled: deliverAt !== undefined, replaced: existing !== undefined });
    this.publish();
    if (record.deliveredAt !== undefined) this.announce(record);
    else this.scheduleCheck();
    return { item: toInboxItem(record), replaced: existing !== undefined };
  }

  /**
   * Marks handled the source's arrived items whose key starts with `prefix` (a Pickle's completions kept while no app was connected,
   * once the user read that Pickle). Resolves how many changed.
   */
  async settleKeyPrefix(source: InboxSource, prefix: string): Promise<number> {
    const ids = await this.serialize(async () => this.options.store.openIdsWithKeyPrefix(inboxSourceKey(source), prefix));
    let changed = 0;
    for (const id of ids) {
      try {
        // Checked again when the change runs, not with `setDone`: that handles a scheduled item too, and one the user sent back to
        // the schedule after the ids were read must still arrive at its new time.
        await this.change(id, (record) => {
          if (record.deliveredAt === undefined || record.doneAt !== undefined) return undefined;
          changed += 1;
          const now = this.now();
          return { ...record, openedAt: record.openedAt ?? now, doneAt: now };
        });
      } catch {
        // Deleted meanwhile: nothing to settle.
      }
    }
    return changed;
  }

  markOpened(id: string): Promise<InboxItem> {
    return this.change(id, (record) => (record.deliveredAt === undefined || record.openedAt !== undefined ? undefined : { ...record, openedAt: this.now() }));
  }

  /**
   * Handles an item, or puts a handled one back. A scheduled item the user handles before its time (it is no longer needed)
   * comes in handled at once, without the arrival notice, so it waits in the Handled tab instead of arriving later.
   */
  setDone(id: string, done: boolean): Promise<InboxItem> {
    return this.change(id, (record) => {
      if (record.deliveredAt === undefined && !done) throw new InboxError("inboxInvalid", "A scheduled item has not arrived yet.");
      if (done === (record.doneAt !== undefined)) return undefined;
      const now = this.now();
      const next: InboxRecord = { ...record, deliveredAt: record.deliveredAt ?? now, openedAt: record.openedAt ?? now };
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

  /** Arms the clock for the next due item. After a failure it waits a full interval, so an item that cannot be saved is not retried in a tight loop. */
  private scheduleCheck(afterFailure = false): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    let wait = this.checkIntervalMs;
    if (!afterFailure) {
      try {
        const next = this.options.store.nextDeliverAt();
        if (next !== undefined) wait = Math.min(this.checkIntervalMs, Math.max(0, next - this.now()));
      } catch (error) {
        this.options.log?.("inbox clock could not read the next delivery", { error: error instanceof Error ? error.message : String(error) });
      }
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.serialize(async () => this.releaseDue());
    }, wait);
    this.timer.unref?.();
  }

  /** Delivers what is due. An item that cannot be saved is skipped (and tried again next interval); whatever fails, the clock is armed again. */
  private releaseDue(): void {
    if (this.stopped) return;
    let failed = false;
    try {
      const now = this.now();
      const delivered: InboxRecord[] = [];
      for (const record of this.options.store.due(now)) {
        const next: InboxRecord = { ...record, deliveredAt: now };
        try {
          this.write(() => this.options.store.save(next, { countPost: false }));
        } catch {
          failed = true;
          this.options.log?.("inbox item delivery skipped", { itemId: record.id });
          continue;
        }
        delivered.push(next);
        this.options.log?.("inbox item delivered", { itemId: record.id, lateMs: now - (record.deliverAt ?? now) });
      }
      if (delivered.length > 0) {
        this.publish();
        for (const record of delivered) this.announce(record);
      }
      this.options.store.prunePosts(now - INBOX_LIMITS.postWindowMs);
    } catch (error) {
      failed = true;
      this.options.log?.("inbox delivery check failed", { error: error instanceof Error ? error.message : String(error) });
    } finally {
      this.scheduleCheck(failed);
    }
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

  /** Copies the files into a temporary folder next to the item's own, which stays as it is until `install`. */
  private async stageAttachments(id: string, files: Array<{ source: string; name: string; size: number }>): Promise<StagedAttachments> {
    const dir = path.join(this.options.attachmentsDir, id);
    const suffix = randomUUID().slice(0, 8);
    const temporary = path.join(this.options.attachmentsDir, `${id}.tmp-${suffix}`);
    const aside = path.join(this.options.attachmentsDir, `${id}.old-${suffix}`);
    const discard = async (): Promise<void> => { await rm(temporary, { recursive: true, force: true }); };
    const invalid = (message: string, error: unknown): InboxError =>
      new InboxError("inboxAttachmentInvalid", `${message} (${error instanceof Error ? error.message : String(error)})`);
    const attachments: InboxAttachment[] = [];
    if (files.length > 0) {
      await mkdir(temporary, { recursive: true });
      for (const file of files) {
        try {
          await copyFile(file.source, path.join(temporary, file.name));
        } catch (error) {
          await discard();
          throw invalid(`Attachment could not be copied: ${file.source}`, error);
        }
        attachments.push({ name: file.name, path: path.join(dir, file.name), size: file.size });
      }
    }
    const install = async (): Promise<InstalledAttachments> => {
      let hadOld = true;
      try {
        await this.moveFolder(dir, aside);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          await discard();
          throw invalid("The item's earlier attachments could not be set aside", error);
        }
        hadOld = false;
      }
      const restoreOld = async (): Promise<void> => {
        if (!hadOld) return;
        try {
          await this.moveFolder(aside, dir);
        } catch (error) {
          this.options.log?.("inbox attachments could not be restored", { itemId: id, error: error instanceof Error ? error.message : String(error) });
        }
      };
      if (files.length > 0) {
        try {
          await this.moveFolder(temporary, dir);
        } catch (error) {
          await discard();
          await restoreOld();
          throw invalid("Attachments could not be put in place", error);
        }
      }
      return {
        finish: async () => {
          if (!hadOld) return;
          try {
            await rm(aside, { recursive: true, force: true });
          } catch (error) {
            this.options.log?.("inbox earlier attachments could not be removed", { itemId: id, error: error instanceof Error ? error.message : String(error) });
          }
        },
        rollback: async () => {
          if (files.length > 0) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
          await restoreOld();
        },
      };
    };
    return { attachments, install };
  }

  /** Clears what a crash in the middle of a post left behind. Only the temporary and set-aside folders; an item's own folder is never touched. */
  private async removeLeftoverFolders(): Promise<void> {
    try {
      for (const name of await readdir(this.options.attachmentsDir)) {
        if (LEFTOVER_FOLDER.test(name)) await rm(path.join(this.options.attachmentsDir, name), { recursive: true, force: true });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.options.log?.("inbox leftover attachment folders could not be cleared", { error: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  private publish(): void {
    if (this.clients.size === 0) return;
    const snapshot = this.snapshot();
    for (const client of [...this.clients]) client.sendInboxSnapshot(snapshot);
  }

  private announce(record: InboxRecord): void {
    const summary = toInboxSummary(record);
    for (const observer of [...this.observers]) observer.sendInboxArrival(summary);
    if (this.clients.size === 0) {
      // Nobody is listening (the app is quit, or the Host has not accepted a client yet): the next client to attach is told.
      this.pendingArrivals = [...this.pendingArrivals.filter((id) => id !== record.id), record.id].slice(-MAX_PENDING_ARRIVALS);
      return;
    }
    for (const client of [...this.clients]) client.sendInboxArrival(summary);
  }

  /** After the snapshot: announces what arrived while no client was attached, unless it has been handled, deleted, or sent back to the schedule since. */
  private replayPendingArrivals(client: InboxClient): void {
    const ids = this.pendingArrivals;
    this.pendingArrivals = [];
    for (const id of ids) {
      let record: InboxRecord | undefined;
      try {
        record = this.options.store.get(id);
      } catch {
        continue;
      }
      if (!record || record.deliveredAt === undefined || record.openedAt !== undefined || record.doneAt !== undefined) continue;
      client.sendInboxArrival(toInboxSummary(record));
    }
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work);
    this.tail = run.catch(() => undefined);
    return run;
  }
}
