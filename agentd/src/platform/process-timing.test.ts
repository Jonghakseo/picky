import { describe, expect, it } from "vitest";
import { processTiming } from "./process-timing.js";

/** `child-lifecycle.ts` gives up on a child's release answer after this long. */
const RELEASE_ANSWER_WAIT_MS = 10_000;

describe("process timing", () => {
  it("stays inside what the Mac app allows: a stopped Host is killed after 2 s", () => {
    expect(processTiming("darwin")).toMatchObject({ shutdownWriteBarrierMs: 1_000, shutdownKillGraceMs: 1_500, shutdownDeadlineMs: 1_900 });
  });

  it.each(["darwin", "linux", "win32"] as const)("lets a daemon's writes finish before anything ends it on %s", (platform) => {
    const timing = processTiming(platform);
    expect(timing.shutdownWriteBarrierMs).toBeLessThan(timing.shutdownKillGraceMs);
    expect(timing.shutdownKillGraceMs).toBeLessThan(timing.shutdownDeadlineMs);
    expect(timing.shutdownWriteBarrierMs).toBeLessThan(timing.parentExitForceShutdownMs);
    expect(timing.shutdownWriteBarrierMs).toBeLessThan(Math.min(timing.childKillGraceMs, timing.primaryKillGraceMs));
    expect(timing.releaseCommitWriteBarrierMs).toBeLessThan(RELEASE_ANSWER_WAIT_MS);
  });
});
