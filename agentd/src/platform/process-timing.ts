/**
 * How long the Host waits for its daemons and for itself, and how long a daemon that exits waits for its writes. The POSIX values are
 * contracts with the app and its updater (see where each is used).
 *
 * In both rows a daemon's write barrier ends before the Host's shutdown grace, that grace before the Host's own deadline, and that
 * deadline before whoever stops the Host kills it. A longer bound costs nothing in a normal stop, which ends when the work does.
 */
export interface ProcessTiming {
  /** From a spawn request to the daemon's ready line. */
  spawnTimeoutMs: number;
  /** From a child's termination request to its forced kill. */
  childKillGraceMs: number;
  primaryKillGraceMs: number;
  /** The same for every daemon while the Host itself stops. */
  shutdownKillGraceMs: number;
  /** The Host's own last resort: it exits after this long whatever is left. */
  shutdownDeadlineMs: number;
  /** One deadline for all a starting Host asks its recorded daemons (Windows, where asking takes time). */
  adoptionPlanMs: number;
  /** A Host told to stop while it still decides about recorded daemons waits this long for that first; the deadline runs from there. */
  adoptionPlanWaitMs: number;
  /** What a client allows a Host it asked to stop before it kills it (on macOS the app, `PickyAgentDaemonLauncher`). */
  clientStopWaitMs: number;
  /** A daemon told to stop: how long its session writes may take to reach the disk. */
  shutdownWriteBarrierMs: number;
  /** The same for a child that commits its runtime release. The Host waits 10 s for that answer. */
  releaseCommitWriteBarrierMs: number;
  /** A daemon whose app or Host is gone exits after this long whatever is left. */
  parentExitForceShutdownMs: number;
  /** A child that acknowledged its release exits by itself: how long the Host waits before it stops it. */
  releaseExitGraceMs: number;
  /** The repository worker's git processes, with the hooks they started: how long a stop of the worker, or of the Host, waits for their end. */
  repositoryEndMs: number;
}

/** Windows ends the commands of a daemon's agents with programs of its own, which a stopping daemon waits for this long, after the writes. */
export const WINDOWS_COMMAND_END_MS = 2_000;

const POSIX_TIMING: ProcessTiming = {
  spawnTimeoutMs: 30_000,
  childKillGraceMs: 10_000,
  primaryKillGraceMs: 15_000,
  shutdownKillGraceMs: 1_500,
  shutdownDeadlineMs: 1_900,
  adoptionPlanMs: 6_000,
  adoptionPlanWaitMs: 4_000,
  clientStopWaitMs: 2_000,
  shutdownWriteBarrierMs: 1_000,
  releaseCommitWriteBarrierMs: 3_000,
  parentExitForceShutdownMs: 2_000,
  releaseExitGraceMs: 3_000,
  repositoryEndMs: 1_000,
};

/**
 * Measured in a shared Windows 11 ARM64 VM (audit HP-09): 300 session writes queued on one child, which take 0.1 to 0.4 s on a Mac, took
 * 0.6 to 5.9 s, so the POSIX barriers cut writes off. A normal stop with five children took 0.4 to 1.7 s, close to the POSIX deadline.
 * Nothing on Windows ends a Host after 2 s as the Mac app does; a client that stops one waits `clientStopWaitMs`.
 */
const WINDOWS_TIMING: ProcessTiming = {
  ...POSIX_TIMING,
  shutdownKillGraceMs: 9_500,
  shutdownDeadlineMs: 10_000,
  adoptionPlanWaitMs: 2_000,
  clientStopWaitMs: 13_000,
  shutdownWriteBarrierMs: 7_000,
  releaseCommitWriteBarrierMs: 8_000,
  parentExitForceShutdownMs: 9_500,
  releaseExitGraceMs: 11_000,
  // Git's process table takes up to 3 s, and one or two `taskkill` follow it (`process-tree.ts`). Cut off, the hooks live on.
  repositoryEndMs: 7_000,
};

export function processTiming(platform: NodeJS.Platform = process.platform): ProcessTiming {
  return platform === "win32" ? WINDOWS_TIMING : POSIX_TIMING;
}
