/**
 * Reads the gateway's audit log (`Remote/audit.jsonl`, rotated to `.1` to `.3`), newest first, for the page's recent activity. A port of
 * `Picky/Remote/PickyRemoteActivityLog.swift`; `scripts/remote-access-fixture` records the Swift reader's pages. The files are read here
 * and not asked of the gateway, so the list works while remote access is off.
 *
 * Reading goes backwards in fixed chunks and stops after a bounded number of bytes, so a page never reads all 20 MB; the cursor goes on
 * from there, across the rotated files.
 */
import { open, stat } from "node:fs/promises";
import { join } from "node:path";
import { AUDIT_KEPT_FILES } from "../../gateway/audit.js";

export interface ActivityEntry {
  /** File and byte offset: unique while the files do not rotate under the list. */
  id: string;
  /** Milliseconds since 1970. */
  at: number;
  action: string;
  /** The line as the gateway wrote it. Message texts, file contents, codes and tokens are never in it. */
  fields: Record<string, unknown>;
}

/** Where the next page starts: a file (0 is `audit.jsonl`) and the offset before which everything is still unread. */
export interface ActivityCursor {
  file: number;
  offset: number;
}

export interface ActivityPage {
  entries: ActivityEntry[];
  /** Undefined when every file has been read to its start. */
  next?: ActivityCursor;
}

const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/;

/** Undefined for anything that is not an audit line: a half-written last line, a stray byte. */
export function parseActivityLine(line: string, id: string): ActivityEntry | undefined {
  let fields: Record<string, unknown>;
  try {
    const value: unknown = JSON.parse(line);
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    fields = value as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const { action, at } = fields;
  if (typeof action !== "string" || typeof at !== "string" || !TIME.test(at)) return undefined;
  const time = Date.parse(at);
  return Number.isNaN(time) ? undefined : { id, at: time, action, fields };
}

export interface ActivityReaderOptions {
  chunkBytes?: number;
  /** One page reads at most this much, even when a device filter matched little. */
  maxScanBytes?: number;
}

export class ActivityReader {
  private readonly chunkBytes: number;
  private readonly maxScanBytes: number;

  /** `directory`: `<app support>/Remote`. */
  constructor(private readonly directory: string, options: ActivityReaderOptions = {}) {
    this.chunkBytes = options.chunkBytes ?? 64 * 1024;
    this.maxScanBytes = options.maxScanBytes ?? 1024 * 1024;
  }

  async page(from: ActivityCursor | undefined, limit: number, deviceId?: string): Promise<ActivityPage> {
    let position = from ?? { file: 0, offset: await this.size(0) };
    const entries: ActivityEntry[] = [];
    let scanned = 0;
    while (entries.length < limit) {
      if (position.offset === 0) {
        if (position.file >= AUDIT_KEPT_FILES) return { entries };
        position = { file: position.file + 1, offset: await this.size(position.file + 1) };
        continue;
      }
      if (scanned >= this.maxScanBytes) break;
      const read = await this.linesBefore(position);
      if (!read) {
        position = { ...position, offset: 0 };
        continue;
      }
      let consumedTo = position.offset;
      for (const { start, text } of read.lines.reverse()) {
        consumedTo = start;
        const entry = parseActivityLine(text, `${position.file}:${start}`);
        if (!entry || (deviceId !== undefined && entry.fields.deviceId !== deviceId)) continue;
        entries.push(entry);
        if (entries.length >= limit) break;
      }
      if (entries.length < limit) consumedTo = read.start;
      scanned += position.offset - consumedTo;
      position = { ...position, offset: consumedTo };
    }
    return (await this.hasMore(position)) ? { entries, next: position } : { entries };
  }

  private async hasMore({ file, offset }: ActivityCursor): Promise<boolean> {
    if (offset > 0) return true;
    for (let older = file + 1; older <= AUDIT_KEPT_FILES; older += 1) if ((await this.size(older)) > 0) return true;
    return false;
  }

  private path(file: number): string {
    return join(this.directory, file === 0 ? "audit.jsonl" : `audit.jsonl.${file}`);
  }

  private size(file: number): Promise<number> {
    return stat(this.path(file)).then((info) => info.size, () => 0);
  }

  /**
   * The whole lines that end at or before the position, read back until at least one starts in range, and where the first of them starts.
   * A line longer than a chunk is read whole.
   */
  private async linesBefore({ file, offset: end }: ActivityCursor): Promise<{ lines: { start: number; text: string }[]; start: number } | undefined> {
    const handle = await open(this.path(file), "r").catch(() => undefined);
    if (!handle) return undefined;
    let start = end;
    let buffer: Buffer = Buffer.alloc(0);
    try {
      while (start > 0) {
        const step = Math.min(this.chunkBytes, start);
        start -= step;
        const chunk = Buffer.alloc(step);
        const { bytesRead } = await handle.read(chunk, 0, step, start);
        buffer = Buffer.concat([chunk.subarray(0, bytesRead), buffer]);
        // A line starts after a newline; at the file's start the first line is whole too.
        if (buffer.subarray(0, -1).includes(0x0a)) break;
      }
    } catch {
      return undefined;
    } finally {
      await handle.close().catch(() => undefined);
    }
    const lines: { start: number; text: string }[] = [];
    let from = start === 0 ? 0 : buffer.indexOf(0x0a) + 1;
    if (start > 0 && from === 0) return { lines, start };
    while (from < buffer.length) {
      const newline = buffer.indexOf(0x0a, from);
      const to = newline === -1 ? buffer.length : newline;
      if (to > from) lines.push({ start: start + from, text: buffer.toString("utf8", from, to) });
      from = to + 1;
    }
    return { lines, start: lines[0]?.start ?? start };
  }
}

export const ACTIVITY_PAGE_SIZE = 40;

export interface ActivityList {
  entries: readonly ActivityEntry[];
  hasMore: boolean;
  isLoading: boolean;
  deviceFilter?: string;
}

/** One page's list (`PickyRemoteActivityModel`): 40 lines at a time, filtered by a device, a late page of an older request dropped. */
export class ActivityListModel {
  private entries: readonly ActivityEntry[] = [];
  private next?: ActivityCursor;
  private isLoading = false;
  private filter?: string;
  private generation = 0;

  constructor(private readonly reader: ActivityReader, private readonly onChange: () => void) {}

  list(): ActivityList {
    return { entries: this.entries, hasMore: this.next !== undefined, isLoading: this.isLoading, ...(this.filter === undefined ? {} : { deviceFilter: this.filter }) };
  }

  /** The list was asked for at least once: only then does news reload it. */
  get isOpen(): boolean {
    return this.generation > 0;
  }

  reload(): Promise<void> {
    this.entries = [];
    this.next = undefined;
    return this.load(undefined);
  }

  loadMore(): Promise<void> {
    return this.next && !this.isLoading ? this.load(this.next) : Promise.resolve();
  }

  setFilter(deviceId: string | undefined): Promise<void> {
    if (deviceId === this.filter) return Promise.resolve();
    this.filter = deviceId;
    return this.reload();
  }

  /** A device that was revoked leaves the filter, which then shows every device again. */
  noteDevices(ids: readonly string[]): void {
    if (this.filter !== undefined && !ids.includes(this.filter)) void this.setFilter(undefined);
  }

  private async load(from: ActivityCursor | undefined): Promise<void> {
    const generation = (this.generation += 1);
    this.isLoading = true;
    this.onChange();
    const page = await this.reader.page(from, ACTIVITY_PAGE_SIZE, this.filter).catch((): ActivityPage => ({ entries: [] }));
    if (generation !== this.generation) return;
    this.entries = [...this.entries, ...page.entries];
    this.next = page.next;
    this.isLoading = false;
    this.onChange();
  }
}
