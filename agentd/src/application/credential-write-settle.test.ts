import { afterEach, describe, expect, it, vi } from "vitest";
import { settleCredentialWritesBeforeExit } from "./credential-write-settle.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("settleCredentialWritesBeforeExit", () => {
  it("waits for every pending token write before shutdown goes on", async () => {
    let finish!: () => void;
    const write = new Promise<void>((resolve) => { finish = resolve; });
    const log = vi.fn();
    let outcome: string | undefined;
    const settling = settleCredentialWritesBeforeExit(
      [{ settleCredentialWrites: async () => {} }, { settleCredentialWrites: () => write }],
      1_000,
      log,
    ).then((value) => { outcome = value; });

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(outcome).toBeUndefined();
    finish();
    await settling;
    expect(outcome).toBe("settled");
    expect(log).not.toHaveBeenCalled();
  });

  it("gives up on a stuck write at the deadline instead of holding the exit", async () => {
    vi.useFakeTimers();
    const log = vi.fn();
    const settling = settleCredentialWritesBeforeExit([{ settleCredentialWrites: () => new Promise(() => {}) }], 1_000, log);

    await vi.advanceTimersByTimeAsync(1_000);

    await expect(settling).resolves.toBe("timedOut");
    expect(log).toHaveBeenCalledWith("credential writes still pending at shutdown", { waitedMs: 1_000 });
  });

  it("logs a failed write and still lets shutdown go on", async () => {
    const log = vi.fn();

    await expect(settleCredentialWritesBeforeExit(
      [{ settleCredentialWrites: () => Promise.reject(new Error("disk full")) }],
      1_000,
      log,
    )).resolves.toBe("failed");
    expect(log).toHaveBeenCalledWith("credential writes failed at shutdown", { error: "disk full" });
  });
});
