import { afterEach, describe, expect, it, vi } from "vitest";
import { RequiredPackageScheduler, shouldEnsureRequiredPackages } from "./required-package-scheduler.js";

afterEach(() => { vi.useRealTimers(); });

describe("RequiredPackageScheduler", () => {
  it("checks once after the initial delay and keeps retrying a failure until it succeeds", async () => {
    vi.useFakeTimers();
    const run = vi.fn<() => Promise<{ status: string }>>()
      .mockResolvedValueOnce({ status: "failed" })
      .mockResolvedValueOnce({ status: "failed" })
      .mockResolvedValue({ status: "installed" });
    const scheduler = new RequiredPackageScheduler({ run, initialDelayMs: 100, retryDelayMs: 1_000 });
    scheduler.start();

    await vi.advanceTimersByTimeAsync(99);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(run).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(run).toHaveBeenCalledTimes(3);
    scheduler.stop();
  });

  it("looks again sooner after a check that was put off for a running job", async () => {
    vi.useFakeTimers();
    const run = vi.fn<() => Promise<{ status: string }>>()
      .mockResolvedValueOnce({ status: "deferred" })
      .mockResolvedValue({ status: "moved" });
    const scheduler = new RequiredPackageScheduler({ run, initialDelayMs: 100, retryDelayMs: 10_000, deferredDelayMs: 500 });
    scheduler.start();

    await vi.advanceTimersByTimeAsync(100);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(run).toHaveBeenCalledTimes(2);
    scheduler.stop();
  });

  it("does not retry a blocked outcome, and stop cancels a pending retry", async () => {
    vi.useFakeTimers();
    const blocked = vi.fn(async () => ({ status: "blocked" }));
    new RequiredPackageScheduler({ run: blocked, initialDelayMs: 10, retryDelayMs: 100 }).start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(blocked).toHaveBeenCalledTimes(1);

    const failing = vi.fn(async () => ({ status: "failed" }));
    const scheduler = new RequiredPackageScheduler({ run: failing, initialDelayMs: 10, retryDelayMs: 100 });
    scheduler.start();
    await vi.advanceTimersByTimeAsync(10);
    scheduler.stop();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(failing).toHaveBeenCalledTimes(1);
  });
});

describe("shouldEnsureRequiredPackages", () => {
  const base = { mode: "primary" as const, useMockRuntime: false, platform: "darwin" as const, env: {} };

  it("is on only for the primary daemon with the real runtime on macOS", () => {
    expect(shouldEnsureRequiredPackages(base)).toBe(true);
    expect(shouldEnsureRequiredPackages({ ...base, mode: "child" })).toBe(false);
    expect(shouldEnsureRequiredPackages({ ...base, useMockRuntime: true })).toBe(false);
    expect(shouldEnsureRequiredPackages({ ...base, platform: "linux" })).toBe(false);
  });

  it("is turned off by PICKY_SKIP_REQUIRED_PACKAGES=1", () => {
    expect(shouldEnsureRequiredPackages({ ...base, env: { PICKY_SKIP_REQUIRED_PACKAGES: "1" } })).toBe(false);
  });
});
