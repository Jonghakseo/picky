import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

  describe("with a backlog allowance", () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    /** One write after another on a slow disk; `stuckAfter` makes the disk stop answering. */
    function slowDisk(writes: number, writeMs: number, stuckAfter = Infinity) {
      let queued = 0;
      const disk = {
        finished: 0,
        tail: Promise.resolve(),
        /** Nothing in flight once every write has finished. */
        pending: (): Promise<void>[] => (disk.finished < queued ? [disk.tail] : []),
      };
      const add = (): void => {
        queued += 1;
        disk.tail = disk.tail.then(async () => {
          if (disk.finished >= stuckAfter) await new Promise<void>(() => {});
          await new Promise((resolve) => setTimeout(resolve, writeMs));
          disk.finished += 1;
        });
      };
      for (let index = 0; index < writes; index += 1) add();
      return { disk, add };
    }

    async function timed(result: Promise<boolean>): Promise<{ drained: boolean; ms: number }> {
      const startedAt = performance.now();
      const settled = result.then((drained) => ({ drained, ms: performance.now() - startedAt }));
      await vi.advanceTimersByTimeAsync(60_000);
      return await settled;
    }

    it("waits past its timeout for queued writes that keep finishing", async () => {
      const { disk } = slowDisk(300, 10);
      expect(await timed(drainWriteChains([disk.pending], 1_000, { finishedWrites: () => disk.finished, stallMs: 1_000, maxMs: 7_000 }))).toEqual({ drained: true, ms: 3_000 });
      expect(disk.finished).toBe(300);
    });

    it("counts a source that keeps its settled tail as finished", async () => {
      const { disk } = slowDisk(150, 10);
      const settled = Promise.resolve();
      expect(await timed(drainWriteChains([() => [settled], disk.pending], 1_000, { finishedWrites: () => disk.finished, stallMs: 1_000, maxMs: 7_000 }))).toEqual({ drained: true, ms: 1_500 });
    });

    it("gives up at its timeout when no write finished", async () => {
      const { disk } = slowDisk(300, 10, 0);
      expect(await timed(drainWriteChains([disk.pending], 1_000, { finishedWrites: () => disk.finished, stallMs: 1_000, maxMs: 7_000 }))).toEqual({ drained: false, ms: 1_000 });
    });

    it("gives up once the disk stops finishing writes", async () => {
      const { disk } = slowDisk(300, 10, 150);
      const { drained, ms } = await timed(drainWriteChains([disk.pending], 1_000, { finishedWrites: () => disk.finished, stallMs: 1_000, maxMs: 7_000 }));
      expect(drained).toBe(false);
      expect(ms).toBeLessThanOrEqual(3_500);
    });

    it("never waits longer than its maximum, even with progress", async () => {
      const { disk } = slowDisk(3_000, 10);
      expect(await timed(drainWriteChains([disk.pending], 1_000, { finishedWrites: () => disk.finished, stallMs: 1_000, maxMs: 7_000 }))).toEqual({ drained: false, ms: 8_000 });
    });

    it("gives up at its maximum when one chain is stuck while another keeps finishing writes", async () => {
      const { disk } = slowDisk(3_000, 10);
      const stuck = new Promise<void>(() => {});
      expect(await timed(drainWriteChains([() => [stuck], disk.pending], 1_000, { finishedWrites: () => disk.finished, stallMs: 1_000, maxMs: 7_000 }))).toEqual({ drained: false, ms: 8_000 });
    });

    it.each([["forward", 3_600_000], ["back", -3_600_000]])("keeps its maximum when the wall clock is set %s during the wait", async (_direction, shiftMs) => {
      const { disk } = slowDisk(3_000, 10);
      setTimeout(() => { vi.setSystemTime(Date.now() + shiftMs); }, 1_500);
      expect(await timed(drainWriteChains([disk.pending], 1_000, { finishedWrites: () => disk.finished, stallMs: 1_000, maxMs: 7_000 }))).toEqual({ drained: false, ms: 8_000 });
    });

    it("does not wait for writes that keep being queued after its timeout", async () => {
      const { disk, add } = slowDisk(5, 10);
      const producer = setInterval(add, 10);
      const { drained, ms } = await timed(drainWriteChains([disk.pending], 1_000, { finishedWrites: () => disk.finished, stallMs: 1_000, maxMs: 7_000 }));
      clearInterval(producer);
      expect(drained).toBe(false); // the later writes are left, and the caller can say so
      expect(ms).toBeLessThan(1_200);
    });
  });
});
