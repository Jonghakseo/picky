import { describe, expect, it } from "vitest";
import { LOCKOUT_DURATION_MS, LOCKOUT_THRESHOLD, LOCKOUT_WINDOW_MS, LockoutTracker } from "./lockout.js";

describe("per-IP lockout", () => {
  it("blocks after five failures inside the window", () => {
    let now = 0;
    const tracker = new LockoutTracker(() => now);
    for (let attempt = 1; attempt < LOCKOUT_THRESHOLD; attempt += 1) {
      expect(tracker.recordFailure("203.0.113.5")).toBeUndefined();
      expect(tracker.isBlocked("203.0.113.5")).toBe(false);
    }
    expect(tracker.recordFailure("203.0.113.5")).toBe(LOCKOUT_DURATION_MS);
    expect(tracker.isBlocked("203.0.113.5")).toBe(true);
  });

  it("forgets failures older than the window", () => {
    let now = 0;
    const tracker = new LockoutTracker(() => now);
    for (let attempt = 1; attempt < LOCKOUT_THRESHOLD; attempt += 1) tracker.recordFailure("198.51.100.9");
    now = LOCKOUT_WINDOW_MS + 1;
    expect(tracker.recordFailure("198.51.100.9")).toBeUndefined();
    expect(tracker.isBlocked("198.51.100.9")).toBe(false);
  });

  it("lifts the block after fifteen minutes", () => {
    let now = 0;
    const tracker = new LockoutTracker(() => now);
    for (let attempt = 0; attempt < LOCKOUT_THRESHOLD; attempt += 1) tracker.recordFailure("203.0.113.5");
    now = LOCKOUT_DURATION_MS - 1;
    expect(tracker.isBlocked("203.0.113.5")).toBe(true);
    now = LOCKOUT_DURATION_MS;
    expect(tracker.isBlocked("203.0.113.5")).toBe(false);
  });

  it("counts the same key once per window, and different keys each time", () => {
    let now = 0;
    const tracker = new LockoutTracker(() => now);
    for (let attempt = 0; attempt < LOCKOUT_THRESHOLD * 2; attempt += 1) tracker.recordFailure("203.0.113.5", "stale");
    expect(tracker.isBlocked("203.0.113.5")).toBe(false);
    for (let attempt = 1; attempt < LOCKOUT_THRESHOLD - 1; attempt += 1) tracker.recordFailure("203.0.113.5", `guess-${attempt}`);
    expect(tracker.isBlocked("203.0.113.5")).toBe(false);
    expect(tracker.recordFailure("203.0.113.5")).toBe(LOCKOUT_DURATION_MS);
    // Once the window passes, the same key counts again.
    now = LOCKOUT_DURATION_MS + LOCKOUT_WINDOW_MS;
    tracker.recordFailure("198.51.100.9", "stale");
    now += LOCKOUT_WINDOW_MS;
    for (let attempt = 0; attempt < LOCKOUT_THRESHOLD - 1; attempt += 1) tracker.recordFailure("198.51.100.9", `other-${attempt}`);
    expect(tracker.recordFailure("198.51.100.9", "stale")).toBeDefined();
  });

  it("reports the seconds left on a block, rounded up", () => {
    let now = 0;
    const tracker = new LockoutTracker(() => now);
    expect(tracker.retryAfterSeconds("203.0.113.5")).toBeUndefined();
    for (let attempt = 0; attempt < LOCKOUT_THRESHOLD; attempt += 1) tracker.recordFailure("203.0.113.5");
    expect(tracker.retryAfterSeconds("203.0.113.5")).toBe(LOCKOUT_DURATION_MS / 1000);
    now = LOCKOUT_DURATION_MS - 1500;
    expect(tracker.retryAfterSeconds("203.0.113.5")).toBe(2);
  });

  it("forgets every block when cleared", () => {
    const tracker = new LockoutTracker(() => 0);
    for (let attempt = 0; attempt < LOCKOUT_THRESHOLD; attempt += 1) tracker.recordFailure("203.0.113.5");
    tracker.clear();
    expect(tracker.isBlocked("203.0.113.5")).toBe(false);
  });

  it("tracks each IP separately and clears on success", () => {
    const tracker = new LockoutTracker(() => 0);
    for (let attempt = 0; attempt < LOCKOUT_THRESHOLD; attempt += 1) tracker.recordFailure("203.0.113.5");
    expect(tracker.isBlocked("198.51.100.9")).toBe(false);
    tracker.recordSuccess("203.0.113.5");
    expect(tracker.isBlocked("203.0.113.5")).toBe(false);
  });
});
