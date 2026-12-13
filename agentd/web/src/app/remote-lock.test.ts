/**
 * A locked phone asks the gateway again until the Mac turns remote access back on (main.tsx), through the real transport:
 * `fetch` answers 423 as the gateway does while locked, then 200 once it is back on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GatewayTransport, RECONNECT_MAX_MS, RECONNECT_MIN_MS } from "./gateway-transport";
import { askMe, type MeAnswer } from "./me-answer";
import { watchRemoteLock } from "./remote-lock";

let answers: Array<{ status: number; body: unknown }>;
let asked: number[];

beforeEach(() => {
  vi.useFakeTimers();
  answers = [];
  asked = [];
  vi.stubGlobal("fetch", vi.fn(async () => {
    asked.push(Date.now());
    const next = answers.shift() ?? { status: 423, body: { error: { code: "remoteLocked", message: "" } } };
    return new Response(JSON.stringify(next.body), { status: next.status, headers: { "content-type": "application/json" } });
  }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function watch(onUnlocked: (answer: Extract<MeAnswer, { kind: "me" }>) => void): { ask(now?: boolean): void; locked: { value: boolean } } {
  const transport = new GatewayTransport({ locale: "ko", isVisible: () => true, onRevoked: () => {} });
  const locked = { value: true };
  const watcher = watchRemoteLock({
    ask: () => askMe(transport),
    locked: () => locked.value,
    unlocked: (answer) => {
      locked.value = false;
      onUnlocked(answer);
    },
    minMs: RECONNECT_MIN_MS,
    maxMs: RECONNECT_MAX_MS,
  });
  return { ...watcher, locked };
}

describe("a locked phone", () => {
  it("asks again on the reconnect schedule while the gateway answers locked, and carries on with the first answer that is not", async () => {
    const unlocked: MeAnswer[] = [];
    const watcher = watch((answer) => unlocked.push(answer));
    answers = [
      { status: 423, body: { error: { code: "remoteLocked", message: "" } } },
      { status: 423, body: { error: { code: "remoteLocked", message: "" } } },
      { status: 200, body: { paired: true, device: { id: "dev_1", name: "Fold" }, insecure: false } },
    ];
    const start = Date.now();
    watcher.ask();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(asked.map((at) => at - start)).toEqual([500, 1500, 3500]);
    expect(unlocked).toEqual([{ kind: "me", me: { paired: true, device: { id: "dev_1", name: "Fold" }, insecure: false } }]);
    // Once it carried on, nothing is asked again.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).toHaveLength(3);
  });

  it("never waits more than the reconnect limit, keeps asking while the Mac is out of reach, and asks at once in the foreground", async () => {
    const watcher = watch(() => {});
    answers = Array.from({ length: 8 }, () => ({ status: 503, body: {} }));
    const start = Date.now();
    watcher.ask();
    await vi.advanceTimersByTimeAsync(80_000);
    const gaps = asked.map((at, index) => at - (index === 0 ? start : asked[index - 1]!));
    expect(Math.max(...gaps)).toBe(RECONNECT_MAX_MS);
    const before = asked.length;
    watcher.ask(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toHaveLength(before + 1);
  });
});
