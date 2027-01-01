/**
 * How the phone reads the gateway's pairing and lockout answers
 * (docs/remote-pwa-implementation.md 2.3), with `fetch` answering as the gateway does, and how it
 * notices a socket that died without closing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REMOTE_CLIENT_IDLE_TIMEOUT_MS, REMOTE_OPENING_MAX_URL_CHARS, REMOTE_PING_INTERVAL_MS } from "../../../src/remote/constants";
import { CONNECT_TIMEOUT_MS, FOREGROUND_CHECK_TIMEOUT_MS, GatewayTransport, openingAddress, RECONNECT_MIN_MS, VISIBLE_PING_INTERVAL_MS } from "./gateway-transport";
import { RemoteClientMessageSchema, type RemoteClientMessage } from "../../../src/remote/protocol";
import { openingCarried } from "../../../src/gateway/client-connection";
import { AppStore } from "./store";
import { connectionNotice } from "./connection-notice";
import { askMe } from "./me-answer";

function answer(status: number, body: unknown, headers: Record<string, string> = {}): void {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } })));
}

function transport(): GatewayTransport {
  return new GatewayTransport({ locale: "ko", isVisible: () => true, onRevoked: () => {} });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("reuses a preview URL only while the same path still has the same version", async () => {
  const gateway = transport();
  const path = "a & b.png";
  async function open(modifiedAt: string) {
    answer(200, { path, name: path, kind: "image", size: 42, modifiedAt });
    return gateway.fileUrl("room", path, await gateway.fileMeta("room", path));
  }
  const red = await open("2026-12-15T01:00:00.000Z");
  expect(await open("2026-12-15T01:00:00.000Z")).toBe(red);
  const blue = await open("2026-12-15T01:00:00.001Z");
  expect(blue).not.toBe(red);
  expect(Object.fromEntries(new URL(blue, "https://example.org").searchParams)).toMatchObject({ sessionId: "room", path });
});

describe("pairing answers", () => {
  it("tells a code another device entered first from one that is gone", async () => {
    answer(409, { error: { code: "rejected", message: "", reason: "codeTaken" } });
    expect(await transport().pair("K4M9TR2X", "iPhone")).toEqual({ ok: false, reason: "taken" });
  });

  it("reads a right code the Mac is asked to confirm, with no device yet", async () => {
    const approval = { ticket: "t".repeat(43), confirmCode: "47", expiresAt: "2026-12-13T05:05:00.000Z" };
    answer(202, { paired: false, approval });
    expect(await transport().pair("K4M9TR2X", "iPhone")).toEqual({ ok: false, reason: "pending", approval });
  });

  it("reads how long a lockout has left", async () => {
    answer(429, { error: { code: "rateLimited", message: "", retryAfterSeconds: 312 } }, { "retry-after": "312" });
    expect(await transport().pair("K4M9TR2X", "iPhone")).toEqual({ ok: false, reason: "locked", retryAfterSeconds: 312 });
  });

  it("falls back to Retry-After when the body does not say", async () => {
    answer(429, { error: { code: "rateLimited", message: "" } }, { "retry-after": "90" });
    expect(await transport().pair("K4M9TR2X", "iPhone")).toEqual({ ok: false, reason: "locked", retryAfterSeconds: 90 });
  });

  it("tells an expired or missing code from a wrong one", async () => {
    answer(409, { error: { code: "rejected", message: "", reason: "expired" } });
    expect(await transport().pair("K4M9TR2X", "iPhone")).toEqual({ ok: false, reason: "expired" });
    answer(409, { error: { code: "rejected", message: "", reason: "noCode" } });
    expect(await transport().pair("K4M9TR2X", "iPhone")).toEqual({ ok: false, reason: "expired" });
    answer(409, { error: { code: "rejected", message: "", reason: "exhausted" } });
    expect(await transport().pair("K4M9TR2X", "iPhone")).toEqual({ ok: false, reason: "exhausted" });
    answer(400, { error: { code: "invalid", message: "", reason: "wrong" } });
    expect(await transport().pair("K4M9TR2X", "iPhone")).toEqual({ ok: false, reason: "invalid" });
  });
});

describe("the launch question", () => {
  it("takes a 429 from /api/me as a lockout, not as a Mac it cannot reach", async () => {
    answer(429, { error: { code: "rateLimited", message: "", retryAfterSeconds: 600 } }, { "retry-after": "600" });
    expect(await askMe(transport())).toEqual({ kind: "locked", retryAfterSeconds: 600 });
  });

  it("takes a 423 from /api/me as remote access locked, not as a Mac it cannot reach", async () => {
    answer(423, { error: { code: "remoteLocked", message: "" } });
    expect(await askMe(transport())).toEqual({ kind: "remoteLocked" });
  });

  it("reads the gateway's answer to Lock: locked, or not while the Mac's app could not turn it back on", async () => {
    answer(423, { error: { code: "remoteLocked", message: "" } });
    expect(await transport().lockRemote()).toBe("locked");
    answer(423, { error: { code: "remoteLocked", message: "", reason: "notSaved" } });
    expect(await transport().lockRemote()).toBe("lockedUnsaved");
    answer(409, { error: { code: "rejected", message: "", reason: "lockUnavailable" } });
    expect(await transport().lockRemote()).toBe("unavailable");
    answer(404, { error: { code: "notFound", message: "" } });
    expect(await transport().lockRemote()).toBe("failed");
  });

  it("still takes a failed request as unreachable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("network down");
    }));
    expect(await askMe(transport())).toEqual({ kind: "unreachable" });
    answer(503, {});
    expect(await askMe(transport())).toEqual({ kind: "unreachable" });
  });
});

describe("requests that touch the device cookie", () => {
  it("waits for a launch check to finish before pairing, so its cookie clearing cannot land after the new cookie", async () => {
    const order: string[] = [];
    let finishMe: (() => void) | undefined;
    vi.stubGlobal("fetch", vi.fn(async (path: string) => {
      order.push(`start ${path}`);
      if (path === "/api/me") await new Promise<void>((resolve) => (finishMe = resolve));
      order.push(`end ${path}`);
      return new Response(JSON.stringify(path === "/api/me" ? { paired: false, insecure: false } : { paired: true }), { status: 200 });
    }));
    const gateway = transport();
    const checking = gateway.me();
    const pairing = gateway.pair("K4M9TR2X", "iPhone");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(order).toEqual(["start /api/me"]);
    finishMe?.();
    await Promise.all([checking, pairing]);
    expect(order).toEqual(["start /api/me", "end /api/me", "start /api/pair", "end /api/pair"]);
  });

  it("still pairs after a launch check that failed", async () => {
    let call = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      call += 1;
      if (call === 1) throw new TypeError("network down");
      return new Response("{}", { status: 200 });
    }));
    const gateway = transport();
    await expect(gateway.me()).rejects.toThrow();
    expect(await gateway.pair("K4M9TR2X", "iPhone")).toEqual({ ok: true });
  });
});

/** A browser WebSocket the test drives: it opens, speaks and closes when told to. */
class FakeSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static all: FakeSocket[] = [];
  readyState = FakeSocket.CONNECTING;
  readonly sent: Array<{ type: string }> = [];
  closeCalls = 0;
  constructor(readonly url: URL) {
    super();
    FakeSocket.all.push(this);
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data) as { type: string });
  }
  /** A dead network: the close handshake never finishes, so no `close` event follows. */
  close(): void {
    this.closeCalls += 1;
    this.readyState = FakeSocket.CLOSING;
  }
  serverOpens(): void {
    this.readyState = FakeSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }
  serverSays(message: object): void {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) }));
  }
  /** What every gateway sends first; `opened` when it read the page's first messages from the socket's address. */
  serverWelcomes(extra: { opened?: true } = {}): void {
    this.serverSays({ type: "welcome", protocolVersion: 1, device: { id: "D1", name: "phone" }, mac: { connected: true }, serverTime: "2026-12-18T00:00:00Z", ...extra });
  }
  pings(): number {
    return this.sent.filter((message) => message.type === "ping").length;
  }
}

describe("keeping the socket alive", () => {
  let connectivity: EventTarget;
  let statuses: string[];

  function connected(): { gateway: GatewayTransport; socket: FakeSocket } {
    const gateway = new GatewayTransport({ locale: "ko", isVisible: () => true, onRevoked: () => {}, connectivity });
    gateway.start({ message: () => {}, status: (status) => statuses.push(status) });
    const socket = FakeSocket.all.at(-1)!;
    socket.serverOpens();
    socket.serverWelcomes();
    return { gateway, socket };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.all = [];
    statuses = [];
    connectivity = new EventTarget();
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.stubGlobal("location", new URL("https://mac.example/"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("stops reconnecting and reports the lock when the gateway closes with the lock code", () => {
    let locked = 0;
    const gateway = new GatewayTransport({ locale: "ko", isVisible: () => true, onRevoked: () => {}, onRemoteLocked: () => (locked += 1), connectivity });
    gateway.start({ message: () => {}, status: (status) => statuses.push(status) });
    const socket = FakeSocket.all.at(-1)!;
    socket.serverOpens();
    socket.readyState = FakeSocket.CLOSED;
    socket.dispatchEvent(Object.assign(new Event("close"), { code: 4423 }));
    vi.advanceTimersByTime(60_000);
    expect(locked).toBe(1);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it("shows unreachable within 20s even just after a pong, before the replacement times out", () => {
    const store = new AppStore(transport());
    const notice = () => connectionNotice({ status: store.connection.value, deviceOnline: store.deviceOnline.value, failedAttempts: store.failedAttempts.value, macConnected: true });
    store.start();
    const socket = FakeSocket.all[0]!;
    socket.serverOpens();
    socket.serverWelcomes();
    vi.advanceTimersToNextTimer();
    expect(socket.pings()).toBe(1);
    socket.serverSays({ type: "pong", t: Date.now() });
    vi.advanceTimersByTime(10_000);
    expect(notice()).toBeUndefined();
    vi.advanceTimersByTime(10_000);
    expect(notice()).toBe("unreachable");
    const next = FakeSocket.all[1]!;
    next.serverOpens();
    next.serverWelcomes();
    expect(notice()).toBeUndefined();
    store.stop();
  });

  it("keeps a socket that answers its pings", () => {
    const { socket } = connected();
    for (let ping = 0; ping < 4; ping += 1) {
      vi.advanceTimersByTime(VISIBLE_PING_INTERVAL_MS);
      socket.serverSays({ type: "pong", t: Date.now() });
    }
    vi.advanceTimersByTime(VISIBLE_PING_INTERVAL_MS - 1);
    expect(socket.pings()).toBe(4);
    expect(FakeSocket.all).toHaveLength(1);
    expect(socket.closeCalls).toBe(0);
  });

  it("closes a socket that stops answering and connects again", () => {
    const { socket } = connected();
    vi.advanceTimersByTime(VISIBLE_PING_INTERVAL_MS);
    expect(socket.pings()).toBe(1);
    vi.advanceTimersToNextTimer();
    expect(socket.closeCalls).toBe(1);
    expect(FakeSocket.all).toHaveLength(2);
    expect(statuses.slice(-2)).toEqual(["offline", "connecting"]);
  });

  it("keeps background cadence and gives a returning tab a fresh check across the old deadline", () => {
    let visible = true;
    const gateway = new GatewayTransport({ locale: "ko", isVisible: () => visible, onRevoked: () => {}, connectivity });
    const store = new AppStore(gateway);
    store.start();
    const socket = FakeSocket.all[0]!;
    socket.serverOpens();
    socket.serverWelcomes();
    vi.advanceTimersByTime(VISIBLE_PING_INTERVAL_MS);
    visible = false;
    gateway.send({ type: "visibility", visible });
    vi.advanceTimersByTime(REMOTE_PING_INTERVAL_MS - 1);
    expect(socket.pings()).toBe(1);
    vi.advanceTimersByTime(1);
    expect(socket.pings()).toBe(2);
    vi.advanceTimersByTime(9_999);
    visible = true;
    gateway.send({ type: "visibility", visible });
    gateway.reconnectNow();
    vi.advanceTimersByTime(100);
    socket.serverSays({ type: "pong", t: Date.now() });
    vi.advanceTimersByTime(FOREGROUND_CHECK_TIMEOUT_MS);
    expect(socket.closeCalls).toBe(0);
    connectivity.dispatchEvent(new Event("online"));
    vi.advanceTimersByTime(2_000);
    gateway.reconnectNow();
    vi.advanceTimersByTime(1_000);
    expect(socket.closeCalls).toBe(1);
    expect(store.failedAttempts.value).toBe(0);
    store.stop();
  });

  it("replaces a dead socket at once when asked to reconnect now", () => {
    const { gateway, socket } = connected();
    gateway.reconnectNow();
    expect(socket.pings()).toBe(1);
    vi.advanceTimersByTime(FOREGROUND_CHECK_TIMEOUT_MS);
    expect(socket.closeCalls).toBe(1);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it("replaces a socket the gateway already dropped as soon as the app is back, without waiting on a ping", () => {
    const { gateway, socket } = connected();
    // Suspended in the background: no timer runs while the clock passes the gateway's idle limit.
    vi.setSystemTime(Date.now() + REMOTE_CLIENT_IDLE_TIMEOUT_MS + 1_000);
    gateway.send({ type: "visibility", visible: true });
    gateway.reconnectNow();
    expect(socket.sent.filter((message) => message.type === "ping" || message.type === "visibility")).toEqual([]);
    expect(socket.closeCalls).toBe(1);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it("connects again at once when an open socket drops, and waits only after a failed attempt", () => {
    const { socket } = connected();
    socket.readyState = FakeSocket.CLOSED;
    socket.dispatchEvent(new CloseEvent("close", { code: 1006 }));
    vi.advanceTimersByTime(0);
    expect(FakeSocket.all).toHaveLength(2);

    const failed = FakeSocket.all[1]!;
    failed.readyState = FakeSocket.CLOSED;
    failed.dispatchEvent(new CloseEvent("close", { code: 1006 }));
    vi.advanceTimersByTime(RECONNECT_MIN_MS - 1);
    expect(FakeSocket.all).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.all).toHaveLength(3);
  });

  it("keeps a live socket when asked to reconnect now", () => {
    const { gateway, socket } = connected();
    gateway.reconnectNow();
    socket.serverSays({ type: "pong", t: Date.now() });
    vi.advanceTimersByTime(FOREGROUND_CHECK_TIMEOUT_MS);
    expect(socket.closeCalls).toBe(0);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it("checks the socket when the browser comes back online", () => {
    const { socket } = connected();
    connectivity.dispatchEvent(new Event("online"));
    expect(socket.pings()).toBe(1);
    vi.advanceTimersByTime(FOREGROUND_CHECK_TIMEOUT_MS);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it("connects right away when the browser comes back online without a socket", () => {
    const { socket } = connected();
    socket.readyState = FakeSocket.CLOSED;
    socket.dispatchEvent(new CloseEvent("close", { code: 1006 }));
    expect(FakeSocket.all).toHaveLength(1);
    connectivity.dispatchEvent(new Event("online"));
    expect(FakeSocket.all).toHaveLength(2);
  });

  it("checks again when asked to reconnect after the last ping was already answered", () => {
    const { gateway, socket } = connected();
    vi.advanceTimersByTime(VISIBLE_PING_INTERVAL_MS);
    socket.serverSays({ type: "pong", t: Date.now() });
    vi.advanceTimersByTime(7_000);
    gateway.reconnectNow();
    vi.advanceTimersByTime(FOREGROUND_CHECK_TIMEOUT_MS);
    expect(socket.closeCalls).toBe(1);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it("gives up on an attempt that never opens and retries with the backoff", () => {
    const gateway = new GatewayTransport({ locale: "ko", isVisible: () => true, onRevoked: () => {}, connectivity });
    gateway.start({ message: () => {}, status: (status) => statuses.push(status) });
    const stuck = FakeSocket.all[0]!;
    vi.advanceTimersByTime(CONNECT_TIMEOUT_MS);
    expect(stuck.closeCalls).toBe(1);
    expect(statuses).toEqual(["connecting", "offline"]);
    vi.advanceTimersByTime(1_000);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it("keeps the new device when the old socket sends a late welcome or revoke", () => {
    const gateway = transport();
    const store = new AppStore(gateway);
    const welcome = (id: string) => ({ type: "welcome", device: { id, name: "phone" }, mac: { connected: true } });
    store.start();
    const old = FakeSocket.all[0]!;
    old.serverOpens();
    old.serverSays(welcome("D1"));
    gateway.reconnectNow();
    vi.advanceTimersByTime(FOREGROUND_CHECK_TIMEOUT_MS);
    const fresh = FakeSocket.all[1]!;
    fresh.serverOpens();
    fresh.serverSays(welcome("D2"));
    old.serverSays(welcome("D1"));
    old.serverSays({ type: "revoked" });
    expect(store.device.value?.id).toBe("D2");
    expect(store.pairing.value).toBe("paired");
    store.stop();
  });

  it("ignores a replaced socket that speaks or closes late", () => {
    const { gateway, socket: old } = connected();
    gateway.reconnectNow();
    vi.advanceTimersByTime(FOREGROUND_CHECK_TIMEOUT_MS);
    const fresh = FakeSocket.all[1]!;
    fresh.serverOpens();
    const statusesBefore = [...statuses];

    // The new socket's own check: only an answer on the new socket may keep it.
    gateway.reconnectNow();
    old.serverSays({ type: "pong", t: Date.now() });
    old.readyState = FakeSocket.CLOSED;
    old.dispatchEvent(new CloseEvent("close", { code: 1006 }));
    expect(statuses).toEqual(statusesBefore);

    vi.advanceTimersByTime(FOREGROUND_CHECK_TIMEOUT_MS);
    expect(fresh.closeCalls).toBe(1);
    expect(FakeSocket.all).toHaveLength(3);
  });
});

describe("the page's first messages, in the socket's address", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.all = [];
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.stubGlobal("location", new URL("https://mac.example/"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function page(isVisible: () => boolean = () => true) {
    const store = new AppStore(new GatewayTransport({ locale: "ko", isVisible, onRevoked: () => {}, connectivity: new EventTarget() }));
    return store;
  }

  it("carries its hello and the rooms it has open as the gateway reads them, and sends neither again when the gateway read them", () => {
    const store = page();
    store.openRoom("p1");
    store.start();
    const socket = FakeSocket.all[0]!;
    expect(openingCarried(socket.url)).toEqual([
      expect.objectContaining({ type: "hello", locale: "ko", visible: true, roomUpdates: true, kept: true }),
      { type: "room.open", roomId: "p1" },
    ]);
    socket.serverOpens();
    socket.serverWelcomes({ opened: true });
    expect(store.connection.value).toBe("open");
    expect(socket.sent).toEqual([]);
    // A room opened after that goes on the socket.
    store.openRoom("p2");
    expect(socket.sent).toEqual([{ type: "room.open", roomId: "p2" }]);
    store.stop();
  });

  it("sends its hello and opens its rooms on the socket when the gateway's welcome does not say it read them", () => {
    const store = page();
    store.openRoom("p1");
    store.start();
    const socket = FakeSocket.all[0]!;
    socket.serverOpens();
    expect(socket.sent).toEqual([]);
    expect(store.connection.value).toBe("connecting");
    socket.serverWelcomes();
    expect(socket.sent.map((sent) => sent.type)).toEqual(["hello", "room.open"]);
    expect(RemoteClientMessageSchema.parse(socket.sent[0])).toMatchObject({ type: "hello", roomUpdates: true, kept: true });
    expect(socket.sent[1]).toEqual({ type: "room.open", roomId: "p1" });
    store.stop();
  });

  it("writes nothing the store sends before the welcome, and then closes what the address opened and the page left", () => {
    const store = page();
    store.openRoom("p1");
    store.start();
    const socket = FakeSocket.all[0]!;
    socket.serverOpens();
    // While the welcome is on its way: another room opens, the first one closes.
    store.openRoom("p2");
    store.closeRoom("p1");
    expect(socket.sent).toEqual([]);
    socket.serverWelcomes({ opened: true });
    expect(socket.sent).toEqual([{ type: "room.close", roomId: "p1" }, { type: "room.open", roomId: "p2" }]);
    store.stop();
  });

  it("tells the gateway when the page went to the background while its socket opened", () => {
    let visible = true;
    const store = page(() => visible);
    store.start();
    const socket = FakeSocket.all[0]!;
    visible = false;
    socket.serverOpens();
    socket.serverWelcomes({ opened: true });
    expect(socket.sent).toEqual([{ type: "visibility", visible: false }]);
    store.stop();
  });

  it("leaves a room whose opening does not fit in the address to the socket", () => {
    const hello: RemoteClientMessage = { type: "hello", protocolVersion: 1, locale: "ko", visible: true, roomUpdates: true, kept: true };
    const long: RemoteClientMessage = {
      type: "room.open",
      roomId: "p-long",
      known: { count: 64_000, blocks: Array.from({ length: 2_000 }, (_, index) => `digest${index}`), fields: {} },
    };
    const { url, rooms } = openingAddress(new URL("wss://mac.example/api/ws"), hello, [long, { type: "room.open", roomId: "p2" }]);
    expect(rooms).toEqual(["p2"]);
    expect(url.href.length).toBeLessThanOrEqual(REMOTE_OPENING_MAX_URL_CHARS);
    expect(openingCarried(url)).toEqual([hello, { type: "room.open", roomId: "p2" }]);
  });
});
