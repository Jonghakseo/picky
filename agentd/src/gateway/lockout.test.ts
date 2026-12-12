import { describe, expect, it } from "vitest";
import { LOCKOUT_DURATION_MS, LOCKOUT_THRESHOLD, LOCKOUT_WINDOW_MS, LockoutTracker, lockoutKey } from "./lockout.js";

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

describe("the lockout table's size", () => {
  const block = (tracker: LockoutTracker, ip: string) => {
    for (let attempt = 0; attempt < LOCKOUT_THRESHOLD; attempt += 1) tracker.recordFailure(ip);
  };

  it("stays within its cap under failures from many addresses, and keeps every block in force", () => {
    const now = 0;
    const cap = 50;
    const tracker = new LockoutTracker(() => now, cap);
    block(tracker, "203.0.113.5");
    block(tracker, "203.0.113.6");
    for (let index = 0; index < cap * 4; index += 1) tracker.recordFailure(`198.51.${Math.floor(index / 256)}.${index % 256}`);
    expect(tracker.size).toBeLessThanOrEqual(cap);
    expect(tracker.isBlocked("203.0.113.5")).toBe(true);
    expect(tracker.isBlocked("203.0.113.6")).toBe(true);
  });

  it("does not drop a block for a new address when every entry is a block", () => {
    const tracker = new LockoutTracker(() => 0, 2);
    block(tracker, "203.0.113.5");
    block(tracker, "203.0.113.6");
    tracker.recordFailure("198.51.100.1");
    expect(tracker.size).toBe(2);
    expect(tracker.isBlocked("203.0.113.5")).toBe(true);
    expect(tracker.isBlocked("203.0.113.6")).toBe(true);
  });

  it("sweeps addresses whose failures left the window, and keeps blocks and recent failures", () => {
    let now = 0;
    const tracker = new LockoutTracker(() => now);
    tracker.recordFailure("198.51.100.1");
    block(tracker, "203.0.113.5");
    now = LOCKOUT_WINDOW_MS;
    tracker.recordFailure("198.51.100.2");
    tracker.prune();
    expect(tracker.size).toBe(2);
    expect(tracker.isBlocked("203.0.113.5")).toBe(true);
  });

  it("counts the addresses of one IPv6 /64 as one", () => {
    const tracker = new LockoutTracker(() => 0);
    for (let host = 1; host < LOCKOUT_THRESHOLD; host += 1) tracker.recordFailure(`2001:db8:1:2::${host}`);
    expect(tracker.recordFailure("2001:0db8:0001:0002:ffff:0:0:9")).toBe(LOCKOUT_DURATION_MS);
    expect(tracker.isBlocked("2001:db8:1:2::abcd")).toBe(true);
    expect(tracker.isBlocked("2001:db8:1:3::1")).toBe(false);
    expect(tracker.size).toBe(1);
  });

  it("counts each Tailscale (private) IPv6 address on its own, so one tailnet device cannot lock out the rest", () => {
    const tracker = new LockoutTracker(() => 0);
    for (let attempt = 0; attempt < LOCKOUT_THRESHOLD; attempt += 1) tracker.recordFailure("fd7a:115c:a1e0::1");
    expect(tracker.isBlocked("fd7a:115c:a1e0::1")).toBe(true);
    expect(tracker.isBlocked("fd7a:115c:a1e0::2")).toBe(false);
  });

  it("keys IPv4, IPv4-mapped, and unparsable text as they are", () => {
    expect(lockoutKey("203.0.113.5")).toBe("203.0.113.5");
    expect(lockoutKey("::ffff:203.0.113.5")).toBe("203.0.113.5");
    expect(lockoutKey("[2001:db8::1]")).toBe("2001:db8:0:0::/64");
    expect(lockoutKey("fe80::1%en0")).toBe("fe80:0:0:0:0:0:0:1");
    expect(lockoutKey("unknown")).toBe("unknown");
    expect(lockoutKey("1:2:3")).toBe("1:2:3");
  });
});
