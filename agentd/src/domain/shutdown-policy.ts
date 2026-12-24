import { processTiming } from "../platform/process-timing.js";

const TIMING = processTiming();

// Nested shutdown owners must expire from the inside out. The npm runner owns
// lifecycle descendants, the package controller owns the runner/git command,
// and the parent-exit watchdog is the daemon's final safety deadline.
export const NPM_COMMAND_FORCE_KILL_GRACE_MS = 500;
export const PACKAGE_PROCESS_FORCE_KILL_GRACE_MS = 1_250;
export const PARENT_EXIT_FORCE_SHUTDOWN_MS = TIMING.parentExitForceShutdownMs;

// A daemon that exits must first let the session writes it started reach disk (an unfinished temp
// file + rename simply never lands). The wait is bounded so one stuck write cannot hold shutdown.
// The Host SIGKILLs a daemon 1.5 s after its SIGTERM (HostSupervisor's shutdown grace), so the
// barrier ends a half second before that, leaving the rest for closing sockets and exiting. Windows has
// longer bounds (`platform/process-timing.ts`). A stuck write is abandoned, not waited for.
export const SHUTDOWN_WRITE_BARRIER_MS = TIMING.shutdownWriteBarrierMs;
// A refreshed sign-in token being written when the daemon exits must land too, or a provider that
// rotates refresh tokens makes the user sign in again (application/credential-write-settle.ts). It
// runs alongside the session write barrier, under the same deadline, so it adds nothing to shutdown.
export const SHUTDOWN_CREDENTIAL_SETTLE_MS = SHUTDOWN_WRITE_BARRIER_MS;
// A committed runtime release has no Host deadline running yet (the app asked, and the Host waits
// for the ack), and the Pickle is archived, so a slow disk may take longer before the ack than a
// shutdown may. Past this the commit fails instead of acknowledging a file that is not final.
export const RELEASE_COMMIT_WRITE_BARRIER_MS = TIMING.releaseCommitWriteBarrierMs;
