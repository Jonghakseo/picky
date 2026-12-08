import { describe, expect, it, vi } from "vitest";
import { drainWriteChains } from "./write-barrier.js";

describe("drainWriteChains", () => {
  it("is quiet at once when nothing is in flight", async () => {
    expect(await drainWriteChains([() => []], 1_000)).toBe(true);
  });

  it("waits for work that one chain queues on another while it finishes", async () => {
    const order: string[] = [];
    let second: Promise<void> | undefined;
    const first = (async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      order.push("first");
      second = new Promise((resolve) => setTimeout(resolve, 10)).then(() => { order.push("second"); });
    })();
    expect(await drainWriteChains([() => [first], () => (second ? [second] : [])], 1_000)).toBe(true);
    expect(order).toEqual(["first", "second"]);
  });

  it("does not care that a write failed: it only waits for it to be over", async () => {
    const failed = Promise.reject(new Error("disk full"));
    expect(await drainWriteChains([() => [failed]], 1_000)).toBe(true);
  });

  it("gives up on a write that never finishes", async () => {
    vi.useFakeTimers();
    try {
      const stuck = new Promise<void>(() => {});
      let settled = false;
      const result = drainWriteChains([() => [stuck]], 40);
      void result.then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(39);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await result).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
