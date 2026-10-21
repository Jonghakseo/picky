import { describe, expect, it } from "vitest";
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
    const stuck = new Promise<void>(() => {});
    const startedAt = Date.now();
    expect(await drainWriteChains([() => [stuck]], 40)).toBe(false);
    expect(Date.now() - startedAt).toBeLessThan(500);
  });
});
