/**
 * How long the Host waits for its daemons and for itself, and how long a daemon that exits waits for its writes. The POSIX values are
 * contracts with the app and its updater (see where each is used).
 *
 * In both rows a daemon's write barrier ends before the Host's shutdown grace, and that grace before the Host's own deadline. A longer
 * bound costs nothing in a normal stop, which ends when the work does.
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
  /** A daemon told to stop: how long its session writes may take to reach the disk. */
  shutdownWriteBarrierMs: number;
  /** The same for a child that commits its runtime release. The Host waits 10 s for that answer. */
  releaseCommitWriteBarrierMs: number;
  /** A daemon whose app or Host is gone exits after this long whatever is left. */
  parentExitForceShutdownMs: number;
}

const POSIX_TIMING: ProcessTiming = {
  spawnTimeoutMs: 30_000,
  childKillGraceMs: 10_000,
  primaryKillGraceMs: 15_000,
  shutdownKillGraceMs: 1_500,
  shutdownDeadlineMs: 1_900,
  shutdownWriteBarrierMs: 1_000,
  releaseCommitWriteBarrierMs: 3_000,
  parentExitForceShutdownMs: 2_000,
};

/**
 * Measured in a shared Windows 11 ARM64 VM (audit HP-09): 300 session writes queued on one child, which take 0.1 to 0.4 s on a Mac, took
 * 0.6 to 5.9 s, so the POSIX barriers cut writes off. A normal stop with five children took 0.4 to 1.7 s, close to the POSIX deadline. Nothing on Windows ends a Host after 2 s as the Mac app does; a client that
 * stops one waits at least `shutdownDeadlineMs` before it kills it.
 */
const WINDOWS_TIMING: ProcessTiming = {
  ...POSIX_TIMING,
  shutdownKillGraceMs: 8_500,
  shutdownDeadlineMs: 9_000,
  shutdownWriteBarrierMs: 8_000,
  releaseCommitWriteBarrierMs: 8_000,
  parentExitForceShutdownMs: 9_000,
};

export function processTiming(platform: NodeJS.Platform = process.platform): ProcessTiming {
  return platform === "win32" ? WINDOWS_TIMING : POSIX_TIMING;
}
