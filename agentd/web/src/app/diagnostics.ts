/**
 * The phone's side of "Connection diagnostics" in settings (docs/remote-pwa-implementation.md 4).
 *
 * Measured on this device for this page's life and never sent anywhere: the round trip of the liveness ping, how often
 * the socket had to connect again, what arrived per kind of message, the last session snapshot's size and the time to
 * parse and apply it, and when each step of a cold start finished. Together with the gateway's own counters
 * (`RemoteGatewayDiagnostics`) they are what decides whether a reconnect should resume instead of resending whole
 * rooms, and whether long rooms should load in parts. Only counts, sizes and times: no room, path or message text.
 * The text `formatDiagnostics` builds leaves the phone only when the user copies it.
 */
import type { RemoteGatewayDiagnostics, RemoteSentTally } from "../../../src/remote/protocol";

/** Cold start steps, in the order they happen. */
export type ColdStartStep = "script" | "me" | "socketOpen" | "firstRooms";

const RTT_SAMPLES = 20;

export interface PhoneDiagnosticsReport {
  rtt: { lastMs?: number; averageMs?: number; maxMs?: number; samples: number };
  connections: number;
  received: Record<string, { count: number; bytes: number }>;
  lastSnapshot?: { bytes: number; parseMs: number; applyMs: number };
  maxSnapshotBytes: number;
  /** Milliseconds from the start of navigation; `html` is when the page's HTML finished arriving. */
  coldStart: Partial<Record<ColdStartStep | "html", number>>;
}

/**
 * Kinds whose size is measured exactly (UTF-8 bytes, one pass over the text): the large ones whose size decides the
 * deferred work. Every other frame counts its length in characters, which costs nothing and is close for JSON that is
 * mostly ASCII; the copied text says so.
 */
export const EXACT_SIZE_TYPES: ReadonlySet<string> = new Set(["session.snapshot", "rooms"]);

/** UTF-8 length of a frame without copying it. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      bytes += 4;
      index += 1;
    } else bytes += 3;
  }
  return bytes;
}

export class PhoneDiagnostics {
  private readonly rttSamples: number[] = [];
  private lastRttMs?: number;
  private maxRttMs?: number;
  private opens = 0;
  private readonly received = new Map<string, { count: number; bytes: number }>();
  private lastSnapshot?: { bytes: number; parseMs: number; applyMs: number };
  private maxSnapshotBytes = 0;
  private readonly coldStart: Partial<Record<ColdStartStep, number>> = {};

  constructor(private readonly clock: () => number = () => globalThis.performance?.now() ?? Date.now()) {}

  /** The first time a cold start step finishes; later ones (a reconnect's socket) are not cold. */
  mark(step: ColdStartStep): void {
    if (this.coldStart[step] === undefined) this.coldStart[step] = Math.round(this.clock());
  }

  socketOpened(): void {
    this.opens += 1;
    this.mark("socketOpen");
  }

  roundTrip(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    this.lastRttMs = ms;
    this.maxRttMs = Math.max(this.maxRttMs ?? 0, ms);
    this.rttSamples.push(ms);
    if (this.rttSamples.length > RTT_SAMPLES) this.rttSamples.shift();
  }

  /** One frame from the gateway: its kind, its text, and the time spent parsing it and handing it to the store. */
  receivedMessage(type: string, frame: string, parseMs: number, applyMs: number): void {
    const bytes = EXACT_SIZE_TYPES.has(type) ? utf8Length(frame) : frame.length;
    const tally = this.received.get(type) ?? { count: 0, bytes: 0 };
    tally.count += 1;
    tally.bytes += bytes;
    this.received.set(type, tally);
    if (type === "session.snapshot") {
      this.lastSnapshot = { bytes, parseMs: round(parseMs), applyMs: round(applyMs) };
      this.maxSnapshotBytes = Math.max(this.maxSnapshotBytes, bytes);
    }
    if (type === "rooms") this.mark("firstRooms");
  }

  report(navigation: { responseEnd?: number } | undefined = navigationEntry()): PhoneDiagnosticsReport {
    const samples = this.rttSamples.length;
    return {
      rtt: {
        ...(this.lastRttMs !== undefined ? { lastMs: this.lastRttMs } : {}),
        ...(samples > 0 ? { averageMs: Math.round(this.rttSamples.reduce((sum, value) => sum + value, 0) / samples) } : {}),
        ...(this.maxRttMs !== undefined ? { maxMs: this.maxRttMs } : {}),
        samples,
      },
      connections: this.opens,
      received: Object.fromEntries([...this.received].sort(([a], [b]) => a.localeCompare(b)).map(([type, tally]) => [type, { ...tally }])),
      ...(this.lastSnapshot ? { lastSnapshot: { ...this.lastSnapshot } } : {}),
      maxSnapshotBytes: this.maxSnapshotBytes,
      coldStart: {
        ...(navigation?.responseEnd ? { html: Math.round(navigation.responseEnd) } : {}),
        ...this.coldStart,
      },
    };
  }
}

function round(ms: number): number {
  return Math.round(ms * 10) / 10;
}

function navigationEntry(): { responseEnd?: number } | undefined {
  try {
    return globalThis.performance?.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
  } catch {
    return undefined;
  }
}

/** The page's one instance: the transport writes to it, settings reads it. */
export const phoneDiagnostics = new PhoneDiagnostics();

/* ---- the text settings shows and copies -------------------------------- */

function kb(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function mb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function ms(value: number | undefined): string {
  return value === undefined ? "-" : `${value} ms`;
}

function tallyLines(tallies: Record<string, RemoteSentTally>, indent: string): string[] {
  return Object.entries(tallies).map(([type, tally]) =>
    `${indent}${type}: ${tally.count} / ${kb(tally.bytes)} (last ${kb(tally.lastBytes)}, max ${kb(tally.maxBytes)})`);
}

function sum(tallies: Record<string, { count: number; bytes: number }>): { count: number; bytes: number } {
  return Object.values(tallies).reduce((total, tally) => ({ count: total.count + tally.count, bytes: total.bytes + tally.bytes }), { count: 0, bytes: 0 });
}

export interface DiagnosticsContext {
  buildId: string;
  /** ISO time the text was made. */
  at: string;
  /** The gateway's counters, `unavailable` when it could not be asked (offline, an older gateway). */
  gateway: RemoteGatewayDiagnostics | "unavailable";
}

/**
 * Plain text for a bug report: English keys on purpose, so it reads the same whoever pastes it. Holds only what the
 * two reports hold: counts, sizes and times.
 */
export function formatDiagnostics(phone: PhoneDiagnosticsReport, context: DiagnosticsContext): string {
  const received = sum(phone.received);
  const lines = [
    "Picky connection diagnostics",
    `web build: ${context.buildId}`,
    `at: ${context.at}`,
    "sizes: message JSON before WebSocket compression; times from the start of the page load",
    "",
    "[this device]",
    `round trip: last ${ms(phone.rtt.lastMs)}, average ${ms(phone.rtt.averageMs)}, max ${ms(phone.rtt.maxMs)} (${phone.rtt.samples} pings)`,
    `connections: ${phone.connections} (reconnects ${Math.max(0, phone.connections - 1)})`,
    `received: ${received.count} messages / ~${kb(received.bytes)} (~ counts characters, not bytes)`,
    ...Object.entries(phone.received).map(([type, tally]) => `  ${type}: ${tally.count} / ${EXACT_SIZE_TYPES.has(type) ? "" : "~"}${kb(tally.bytes)}`),
    phone.lastSnapshot
      ? `last snapshot: ${kb(phone.lastSnapshot.bytes)}, parse ${phone.lastSnapshot.parseMs} ms, apply ${phone.lastSnapshot.applyMs} ms (largest ${kb(phone.maxSnapshotBytes)})`
      : "last snapshot: -",
    `cold start: html ${ms(phone.coldStart.html)}, script ${ms(phone.coldStart.script)}, /api/me ${ms(phone.coldStart.me)}, socket open ${ms(phone.coldStart.socketOpen)}, first room list ${ms(phone.coldStart.firstRooms)}`,
    "",
    "[gateway]",
  ];
  const gateway = context.gateway;
  if (gateway === "unavailable") {
    lines.push("unavailable");
    return lines.join("\n");
  }
  const sent = sum(gateway.sent);
  lines.push(
    `uptime: ${gateway.uptimeSeconds} s`,
    `memory: rss ${mb(gateway.memory.rssBytes)}, heap ${mb(gateway.memory.heapUsedBytes)}`,
    `projections: ${gateway.projections}, rooms: ${gateway.rooms}`,
    `host frames: ${gateway.transactions.total} (log only ${gateway.transactions.logOnly}), ${gateway.transactions.perSecondLast10s}/s last 10 s, ${gateway.transactions.perSecondLast60s}/s last 60 s, peak ${gateway.transactions.peakPerSecond}/s`,
    `room list rebuilds: ${gateway.roomRebuilds.count}, last ${gateway.roomRebuilds.lastMs} ms, max ${gateway.roomRebuilds.maxMs} ms, total ${gateway.roomRebuilds.totalMs} ms`,
    `snapshots sent: ${gateway.snapshots.count}, last ${kb(gateway.snapshots.lastBytes)}, max ${kb(gateway.snapshots.maxBytes)}`,
    `file reference lists built: ${gateway.fileReferenceIndexes}`,
    `open connections: ${gateway.connections.length}`,
  );
  for (const connection of gateway.connections) {
    const total = sum(connection.sent);
    lines.push(
      `  ${connection.self ? "this device" : "another"}: ${connection.connectedSeconds} s, max buffered ${kb(connection.maxBufferedBytes)}, sent ${total.count} / ${kb(total.bytes)}`,
      ...tallyLines(connection.sent, "    "),
    );
  }
  lines.push(`sent since start: ${sent.count} / ${kb(sent.bytes)}`, ...tallyLines(gateway.sent, "  "));
  return lines.join("\n");
}
