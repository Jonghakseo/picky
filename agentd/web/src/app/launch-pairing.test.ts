/**
 * Which screen a launch opens from `/api/me` (main.tsx `apply`), what the phone remembers about having been paired, and
 * how the "can't reach your Mac" screen asks again through the real transport. The case reported from an iPhone: Safari
 * could not reach the gateway (iCloud Private Relay and `*.ts.net`), and a phone never paired was shown the room list,
 * stuck on "reconnecting", with no way to pair.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GatewayTransport, ME_TIMEOUT_MS, RECONNECT_MIN_MS, RECONNECT_MAX_MS } from "./gateway-transport";
import { launchVerdict, rememberedPaired, watchReach, type LaunchFacts } from "./launch-pairing";
import { askMe, type MeAnswer } from "./me-answer";
import { AppStore } from "./store";
import type { Transport, TransportHandlers } from "./transport";

const unreachable: MeAnswer = { kind: "unreachable" };
const paired: MeAnswer = { kind: "me", me: { paired: true, device: { id: "dev_1", name: "iPhone" }, insecure: false } };
const unpaired: MeAnswer = { kind: "me", me: { paired: false, insecure: false } };
const launch = (facts: Partial<LaunchFacts> = {}): LaunchFacts => ({ pairedBefore: false, afterLockout: false, pairing: "unknown", ...facts });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a launch's screen", () => {
  it("is the can't-reach screen, not the rooms, when a phone never paired here gets no answer", () => {
    expect(launchVerdict(unreachable, launch())).toEqual({ kind: "unreachable" });
  });

  it("is the rooms with the reconnecting banner when a phone paired here gets no answer", () => {
    expect(launchVerdict(unreachable, launch({ pairedBefore: true }))).toEqual({ kind: "offlinePaired" });
  });

  it("follows the gateway's answer whatever the phone remembers", () => {
    for (const pairedBefore of [false, true]) {
      expect(launchVerdict(paired, launch({ pairedBefore }))).toEqual({ kind: "paired" });
      expect(launchVerdict(unpaired, launch({ pairedBefore }))).toEqual({ kind: "unpaired" });
    }
    expect(launchVerdict({ kind: "remoteLocked" }, launch())).toEqual({ kind: "remoteLocked" });
    expect(launchVerdict({ kind: "locked", retryAfterSeconds: 90 }, launch())).toEqual({ kind: "lockedOut", retryAfterSeconds: 90 });
  });

  it("keeps the pairing screen after a lockout when nothing answers, and ignores the answer once the phone paired meanwhile", () => {
    expect(launchVerdict(unreachable, launch({ afterLockout: true, pairing: "unpaired" }))).toEqual({ kind: "keepPairScreen" });
    expect(launchVerdict(unreachable, launch({ afterLockout: true, pairing: "unpaired", pairedBefore: true }))).toEqual({ kind: "offlinePaired" });
    expect(launchVerdict(unpaired, launch({ afterLockout: true, pairing: "paired" }))).toEqual({ kind: "stale" });
  });
});

describe("the phone's memory of being paired", () => {
  function storage(): Map<string, string> {
    const saved = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
      removeItem: (key: string) => saved.delete(key),
    });
    return saved;
  }

  function connectedStore(): { store: AppStore; handlers: TransportHandlers } {
    let handlers!: TransportHandlers;
    const transport = { start: (value: TransportHandlers) => void (handlers = value), stop: vi.fn(), send: vi.fn() } as unknown as Transport;
    const store = new AppStore(transport);
    store.start();
    return { store, handlers };
  }

  it("is kept from the gateway's welcome and forgotten once the phone is revoked or disconnected", () => {
    storage();
    expect(rememberedPaired()).toBe(false);
    const { store, handlers } = connectedStore();
    handlers.message({ type: "welcome", protocolVersion: 1, device: { id: "dev_1", name: "iPhone" }, mac: { connected: true, dictation: { available: true } }, serverTime: "2026-12-18T00:00:00Z" });
    expect(rememberedPaired()).toBe(true);
    // The next launch with no answer then opens the rooms.
    expect(launchVerdict(unreachable, launch({ pairedBefore: rememberedPaired() }))).toEqual({ kind: "offlinePaired" });

    store.markRevoked();
    expect(rememberedPaired()).toBe(false);
    expect(launchVerdict(unreachable, launch({ pairedBefore: rememberedPaired() }))).toEqual({ kind: "unreachable" });
  });

  it("reads as never paired when the browser blocks storage", () => {
    vi.stubGlobal("localStorage", { getItem: () => { throw new DOMException("Blocked", "SecurityError"); } });
    expect(rememberedPaired()).toBe(false);
  });
});

describe("the can't-reach screen", () => {
  let answers: Array<{ status: number; body: unknown } | "network">;
  let asked: number[];

  beforeEach(() => {
    vi.useFakeTimers();
    answers = [];
    asked = [];
    vi.stubGlobal("fetch", vi.fn(async () => {
      asked.push(Date.now());
      const next = answers.shift() ?? "network";
      // Safari's "can't find the server" reaches the page as a failed fetch.
      if (next === "network") throw new TypeError("Load failed");
      return new Response(JSON.stringify(next.body), { status: next.status, headers: { "content-type": "application/json" } });
    }));
  });

  function watch(): { ask(now?: boolean): void; reached: MeAnswer[]; checking: boolean[] } {
    const transport = new GatewayTransport({ locale: "ko", isVisible: () => true, onRevoked: () => {} });
    const reached: MeAnswer[] = [];
    const checking: boolean[] = [];
    const watcher = watchReach({
      ask: () => askMe(transport),
      waiting: () => reached.length === 0,
      reached: (answer) => void reached.push(answer),
      checking: (on) => void checking.push(on),
      minMs: RECONNECT_MIN_MS,
      maxMs: RECONNECT_MAX_MS,
    });
    return { ...watcher, reached, checking };
  }

  it("asks again on the reconnect schedule and moves on with the first answer, so an unpaired phone gets the pairing screen", async () => {
    const watcher = watch();
    answers = ["network", "network", { status: 200, body: { paired: false, insecure: false } }];
    const start = Date.now();
    watcher.ask();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(asked.map((at) => at - start)).toEqual([500, 1500, 3500]);
    expect(watcher.reached).toEqual([unpaired]);
    expect(watcher.checking).toEqual([true, false, true, false, true, false]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).toHaveLength(3);
  });

  it("gives up on a check the Mac never answers, so the next one and Retry are not held back", async () => {
    // A Mac asleep behind Tailscale drops the packets: the request hangs until its signal aborts it. The browser's timer
    // behind `AbortSignal.timeout` is stood in for by one the test clock moves.
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException("timed out", "TimeoutError")), ms);
      return controller.signal;
    });
    vi.stubGlobal("fetch", vi.fn((_path: string, init: RequestInit) => {
      asked.push(Date.now());
      return new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason)));
    }));
    const watcher = watch();
    const start = Date.now();
    watcher.ask();
    await vi.advanceTimersByTimeAsync(RECONNECT_MIN_MS + ME_TIMEOUT_MS + 2 * RECONNECT_MIN_MS);
    expect(asked.map((at) => at - start)).toEqual([RECONNECT_MIN_MS, RECONNECT_MIN_MS + ME_TIMEOUT_MS + 2 * RECONNECT_MIN_MS]);
    expect(watcher.checking.at(-1)).toBe(true);
    await vi.advanceTimersByTimeAsync(ME_TIMEOUT_MS);
    watcher.ask(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toHaveLength(3);
    expect(watcher.reached).toEqual([]);
  });

  it("asks at once on Retry, once however often it is tapped", async () => {
    const watcher = watch();
    watcher.ask();
    await vi.advanceTimersByTimeAsync(5_000);
    const before = asked.length;
    watcher.ask(true);
    watcher.ask(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toHaveLength(before + 1);
  });
});
