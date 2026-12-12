/**
 * The phone's half of "Connection diagnostics": what the transport records from a real socket's frames, and the text
 * settings copies.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteGatewayDiagnostics } from "../../../src/remote/protocol";
import { formatDiagnostics, PhoneDiagnostics, utf8Length } from "./diagnostics";
import { GatewayTransport } from "./gateway-transport";

/** A browser WebSocket the test drives. */
class FakeSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static all: FakeSocket[] = [];
  readyState = FakeSocket.CONNECTING;
  constructor(readonly url: URL) {
    super();
    FakeSocket.all.push(this);
  }
  send(): void {}
  close(): void {
    this.readyState = FakeSocket.CLOSED;
    this.dispatchEvent(new CloseEvent("close", { code: 1006 }));
  }
  serverOpens(): void {
    this.readyState = FakeSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }
  serverSays(data: string): void {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
}

describe("utf8Length", () => {
  it("matches the encoder for ASCII, Korean and emoji", () => {
    for (const text of ["", "plain", "피클 방 제목", "a😀b", JSON.stringify({ text: "줄\n바꿈 ✓" })]) {
      expect(utf8Length(text)).toBe(new TextEncoder().encode(text).byteLength);
    }
  });
});

describe("what the transport records", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.all = [];
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.stubGlobal("location", new URL("https://mac.example/"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("counts frames by kind and size, the round trip of a pong, the snapshot, and each new socket", () => {
    let now = 0;
    const diagnostics = new PhoneDiagnostics(() => now);
    const gateway = new GatewayTransport({ locale: "ko", isVisible: () => true, onRevoked: () => {}, connectivity: new EventTarget(), diagnostics });
    gateway.start({ message: () => {}, status: () => {} });
    now = 700;
    FakeSocket.all[0].serverOpens();

    const rooms = JSON.stringify({ type: "rooms", rooms: [{ id: "a", title: "릴리즈 노트" }], groups: [], folders: { pinned: [], recent: [] } });
    const alarms = JSON.stringify({ type: "alarms", alarms: [{ id: "x", message: "회의" }] });
    const snapshot = JSON.stringify({ type: "session.snapshot", sessionId: "a", epoch: "e", revision: 1, complete: true, omittedFields: [], projection: { id: "a" } });
    now = 820;
    FakeSocket.all[0].serverSays(rooms);
    FakeSocket.all[0].serverSays(snapshot);
    FakeSocket.all[0].serverSays(alarms);
    FakeSocket.all[0].serverSays(JSON.stringify({ type: "pong", t: Date.now() - 84 }));

    // The network drops; the next socket is a reconnect and not part of the cold start.
    FakeSocket.all[0].close();
    vi.advanceTimersByTime(1_000);
    now = 5_000;
    FakeSocket.all[1].serverOpens();

    const report = diagnostics.report({ responseEnd: 120.4 });
    expect(report.connections).toBe(2);
    expect(report.rtt).toEqual({ lastMs: 84, averageMs: 84, maxMs: 84, samples: 1 });
    expect(report.received.rooms).toEqual({ count: 1, bytes: utf8Length(rooms) });
    expect(report.received["session.snapshot"]).toEqual({ count: 1, bytes: utf8Length(snapshot) });
    // A small kind is counted in characters: no pass over its text.
    expect(report.received.alarms).toEqual({ count: 1, bytes: alarms.length });
    expect(report.lastSnapshot?.bytes).toBe(utf8Length(snapshot));
    expect(report.coldStart).toEqual({ html: 120, socketOpen: 700, firstRooms: 820 });
    gateway.stop();
  });
});

describe("formatDiagnostics", () => {
  const phone = new PhoneDiagnostics(() => 0).report({});

  it("says the gateway could not be asked", () => {
    const text = formatDiagnostics(phone, { buildId: "abc12345", at: "2026-12-13T00:00:00.000Z", gateway: "unavailable" });
    expect(text).toContain("web build: abc12345");
    expect(text.split("[gateway]")[1].trim()).toBe("unavailable");
  });

  it("lists the gateway's counters and marks this device's connection", () => {
    const gateway: RemoteGatewayDiagnostics = {
      uptimeSeconds: 60,
      memory: { rssBytes: 100 * 1024 * 1024, heapUsedBytes: 40 * 1024 * 1024 },
      projections: 3,
      rooms: 4,
      transactions: { total: 10, logOnly: 4, perSecondLast10s: 1, perSecondLast60s: 0.5, peakPerSecond: 3 },
      roomRebuilds: { count: 6, totalMs: 3, lastMs: 0.5, maxMs: 1 },
      snapshots: { count: 1, lastBytes: 2048, maxBytes: 2048 },
      fileReferenceIndexes: 2,
      connections: [
        { self: true, connectedSeconds: 30, maxBufferedBytes: 0, sent: { rooms: { count: 1, bytes: 1024, lastBytes: 1024, maxBytes: 1024 } } },
        { self: false, connectedSeconds: 5, maxBufferedBytes: 4096, sent: {} },
      ],
      sent: { rooms: { count: 2, bytes: 2048, lastBytes: 1024, maxBytes: 1024 } },
    };
    const text = formatDiagnostics(phone, { buildId: "abc12345", at: "2026-12-13T00:00:00.000Z", gateway });
    expect(text).toContain("host frames: 10 (log only 4)");
    expect(text).toContain("  this device: 30 s, max buffered 0.0 KB, sent 1 / 1.0 KB");
    expect(text).toContain("  another: 5 s, max buffered 4.0 KB");
    expect(text).toContain("snapshots sent: 1, last 2.0 KB, max 2.0 KB");
  });
});
