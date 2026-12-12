/**
 * The gateway's own counters for the phone's "Connection diagnostics"
 * (docs/remote-pwa-implementation.md 4, `RemoteGatewayDiagnostics`).
 *
 * They exist to decide later work by measurement (resuming a room from where a
 * reconnect left off, batching frames, loading long conversations in parts), so
 * they count what those would change: bytes and messages per kind and per
 * connection, snapshot sizes, the rate of Host frames, room list rebuilds, and
 * how far a slow socket falls behind. Nothing here holds a room title, a path, a
 * device name or message text, and nothing leaves the Mac unless the user copies
 * it from the phone.
 *
 * Cheap on the send path: one `Map` lookup and a few additions per message.
 * Memory is bounded by the protocol's message kinds and the open connections; a
 * closed connection's numbers stay only in the totals.
 */
import type { RemoteGatewayDiagnostics, RemoteSentTally } from "../remote/protocol.js";

const RATE_WINDOW_SECONDS = 60;

function emptyTally(): RemoteSentTally {
  return { count: 0, bytes: 0, lastBytes: 0, maxBytes: 0 };
}

function addTo(tallies: Map<string, RemoteSentTally>, type: string, bytes: number): void {
  let tally = tallies.get(type);
  if (!tally) {
    tally = emptyTally();
    tallies.set(type, tally);
  }
  tally.count += 1;
  tally.bytes += bytes;
  tally.lastBytes = bytes;
  if (bytes > tally.maxBytes) tally.maxBytes = bytes;
}

function tallyRecord(tallies: ReadonlyMap<string, RemoteSentTally>): Record<string, RemoteSentTally> {
  const record: Record<string, RemoteSentTally> = {};
  for (const [type, tally] of [...tallies].sort(([a], [b]) => a.localeCompare(b))) record[type] = { ...tally };
  return record;
}

/** One phone connection's numbers, held by its `ClientConnection`. */
export class ConnectionTally {
  readonly sent = new Map<string, RemoteSentTally>();
  maxBufferedBytes = 0;

  constructor(readonly openedAt: number) {}
}

/** Events per second over the last minute, in one-second buckets. */
class PerSecondCounter {
  private readonly counts = new Array<number>(RATE_WINDOW_SECONDS).fill(0);
  private readonly seconds = new Array<number>(RATE_WINDOW_SECONDS).fill(-1);
  total = 0;
  peak = 0;

  add(nowMs: number): void {
    const second = Math.floor(nowMs / 1000);
    const slot = second % RATE_WINDOW_SECONDS;
    if (this.seconds[slot] !== second) {
      this.seconds[slot] = second;
      this.counts[slot] = 0;
    }
    this.counts[slot] += 1;
    this.total += 1;
    if (this.counts[slot] > this.peak) this.peak = this.counts[slot];
  }

  /** Average per second over the last `windowSeconds` whole seconds, the current one included. */
  rate(nowMs: number, windowSeconds: number): number {
    const second = Math.floor(nowMs / 1000);
    let sum = 0;
    for (let slot = 0; slot < RATE_WINDOW_SECONDS; slot += 1) {
      const at = this.seconds[slot];
      if (at > second - windowSeconds && at <= second) sum += this.counts[slot];
    }
    return Math.round((sum / windowSeconds) * 100) / 100;
  }
}

export interface GatewayDiagnosticsFacts {
  projections: number;
  rooms: number;
  fileReferenceIndexes: number;
}

export class GatewayDiagnostics {
  private readonly startedAt: number;
  private readonly open = new Set<ConnectionTally>();
  private readonly totals = new Map<string, RemoteSentTally>();
  private readonly transactions = new PerSecondCounter();
  private logOnlyTransactions = 0;
  private readonly rebuilds = { count: 0, totalMs: 0, lastMs: 0, maxMs: 0 };

  constructor(private readonly now: () => number = Date.now) {
    this.startedAt = now();
  }

  openConnection(): ConnectionTally {
    const tally = new ConnectionTally(this.now());
    this.open.add(tally);
    return tally;
  }

  closeConnection(tally: ConnectionTally): void {
    this.open.delete(tally);
  }

  /** A message went to a phone: `bytes` of JSON text, and the socket's `bufferedAmount` right after. */
  recordSent(connection: ConnectionTally, type: string, bytes: number, bufferedBytes: number): void {
    addTo(connection.sent, type, bytes);
    addTo(this.totals, type, bytes);
    if (bufferedBytes > connection.maxBufferedBytes) connection.maxBufferedBytes = bufferedBytes;
  }

  recordTransaction(logOnly: boolean): void {
    this.transactions.add(this.now());
    if (logOnly) this.logOnlyTransactions += 1;
  }

  recordRoomRebuild(durationMs: number): void {
    const ms = Math.round(durationMs * 100) / 100;
    this.rebuilds.count += 1;
    this.rebuilds.totalMs = Math.round((this.rebuilds.totalMs + ms) * 100) / 100;
    this.rebuilds.lastMs = ms;
    if (ms > this.rebuilds.maxMs) this.rebuilds.maxMs = ms;
  }

  get roomRebuildCount(): number {
    return this.rebuilds.count;
  }

  report(self: ConnectionTally | undefined, facts: GatewayDiagnosticsFacts): RemoteGatewayDiagnostics {
    const now = this.now();
    const memory = process.memoryUsage();
    const snapshots = this.totals.get("session.snapshot") ?? emptyTally();
    return {
      uptimeSeconds: Math.round((now - this.startedAt) / 1000),
      memory: { rssBytes: memory.rss, heapUsedBytes: memory.heapUsed },
      projections: facts.projections,
      rooms: facts.rooms,
      transactions: {
        total: this.transactions.total,
        logOnly: this.logOnlyTransactions,
        perSecondLast10s: this.transactions.rate(now, 10),
        perSecondLast60s: this.transactions.rate(now, RATE_WINDOW_SECONDS),
        peakPerSecond: this.transactions.peak,
      },
      roomRebuilds: { ...this.rebuilds },
      snapshots: { count: snapshots.count, lastBytes: snapshots.lastBytes, maxBytes: snapshots.maxBytes },
      fileReferenceIndexes: facts.fileReferenceIndexes,
      connections: [...this.open].map((connection) => ({
        self: connection === self,
        connectedSeconds: Math.round((now - connection.openedAt) / 1000),
        maxBufferedBytes: connection.maxBufferedBytes,
        sent: tallyRecord(connection.sent),
      })),
      sent: tallyRecord(this.totals),
    };
  }

  /** The line `runMaintenance` writes to the gateway's local log: scalars only. */
  summary(facts: GatewayDiagnosticsFacts): Record<string, number> {
    let bytes = 0;
    let messages = 0;
    for (const tally of this.totals.values()) {
      bytes += tally.bytes;
      messages += tally.count;
    }
    return {
      connections: this.open.size,
      sentMessages: messages,
      sentBytes: bytes,
      transactions: this.transactions.total,
      logOnlyTransactions: this.logOnlyTransactions,
      roomRebuilds: this.rebuilds.count,
      roomRebuildMaxMs: this.rebuilds.maxMs,
      projections: facts.projections,
      rssBytes: process.memoryUsage.rss(),
    };
  }
}
