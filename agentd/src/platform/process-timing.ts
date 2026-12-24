/**
 * How long the Host waits for its daemons and for itself. The POSIX values are contracts with the app and its updater (see where each
 * is used). Windows starts and ends processes more slowly, so it has its own row; it holds the same numbers until they are measured
 * there (audit HP-09).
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
}

const POSIX_TIMING: ProcessTiming = {
  spawnTimeoutMs: 30_000,
  childKillGraceMs: 10_000,
  primaryKillGraceMs: 15_000,
  shutdownKillGraceMs: 1_500,
  shutdownDeadlineMs: 1_900,
};

const WINDOWS_TIMING: ProcessTiming = { ...POSIX_TIMING };

export function processTiming(platform: NodeJS.Platform = process.platform): ProcessTiming {
  return platform === "win32" ? WINDOWS_TIMING : POSIX_TIMING;
}
