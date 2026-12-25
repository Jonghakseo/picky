import { describe, expect, it } from "vitest";
import { processTiming, WINDOWS_COMMAND_END_MS } from "./process-timing.js";

/** `child-lifecycle.ts` gives up on a child's release answer after this long. */
const RELEASE_ANSWER_WAIT_MS = 10_000;

describe("process timing", () => {
  it("stays inside what the Mac app allows: a stopped Host is killed after 2 s", () => {
    expect(processTiming("darwin")).toMatchObject({ shutdownWriteBarrierMs: 1_000, shutdownKillGraceMs: 1_500, shutdownDeadlineMs: 1_900, adoptionPlanWaitMs: 4_000, clientStopWaitMs: 2_000, releaseCommitWriteBarrierMs: 3_000, parentExitForceShutdownMs: 2_000, releaseExitGraceMs: 3_000 });
  });

  it.each(["darwin", "linux", "win32"] as const)("lets a daemon's writes finish before anything ends it on %s", (platform) => {
    const timing = processTiming(platform);
    expect(timing.shutdownWriteBarrierMs).toBeLessThan(timing.shutdownKillGraceMs);
    expect(timing.shutdownKillGraceMs).toBeLessThan(timing.shutdownDeadlineMs);
    expect(timing.shutdownDeadlineMs).toBeLessThan(timing.clientStopWaitMs);
    expect(timing.repositoryEndMs).toBeLessThan(timing.shutdownDeadlineMs);
    expect(timing.shutdownWriteBarrierMs).toBeLessThan(timing.parentExitForceShutdownMs);
    // A child that said it leaves gets no command and no stop request while it may still be leaving.
    expect(timing.parentExitForceShutdownMs).toBeLessThan(timing.releaseExitGraceMs);
    expect(timing.shutdownWriteBarrierMs).toBeLessThan(Math.min(timing.childKillGraceMs, timing.primaryKillGraceMs));
    expect(timing.releaseCommitWriteBarrierMs).toBeLessThan(RELEASE_ANSWER_WAIT_MS);
  });

  it("leaves room on Windows for ending the agents' commands, and for a Host that is stopped while it adopts", () => {
    const timing = processTiming("win32");
    const daemonStop = timing.shutdownWriteBarrierMs + WINDOWS_COMMAND_END_MS;
    expect(daemonStop).toBeLessThan(Math.min(timing.shutdownKillGraceMs, timing.childKillGraceMs, timing.primaryKillGraceMs, timing.parentExitForceShutdownMs));
    expect(timing.adoptionPlanWaitMs + timing.shutdownDeadlineMs).toBeLessThan(timing.clientStopWaitMs);
    // 300 queued session writes took up to 5.9 s in the VM.
    expect(timing.shutdownWriteBarrierMs).toBeGreaterThan(5_900);
  });
});
