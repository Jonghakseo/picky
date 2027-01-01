// Nested shutdown owners must expire from the inside out. The npm runner owns
// lifecycle descendants, the package controller owns the runner/git command,
// and the parent-exit watchdog is the daemon's final safety deadline.
export const NPM_COMMAND_FORCE_KILL_GRACE_MS = 500;
export const PACKAGE_PROCESS_FORCE_KILL_GRACE_MS = 1_250;
export const PARENT_EXIT_FORCE_SHUTDOWN_MS = 2_000;

// A daemon that exits must first let the session writes it started reach disk (an unfinished temp
// file + rename simply never lands). The wait is bounded so one stuck write cannot hold shutdown.
// A Host that shuts down SIGKILLs its daemons 1.5 s after their SIGTERM (HostSupervisor's shutdown
// grace), so the barrier ends a half second before that, leaving the rest for closing sockets and
// exiting. A stuck write is abandoned, not waited for.
export const SHUTDOWN_WRITE_BARRIER_MS = 1_000;
// Writes that are still finishing one after another when the barrier ends are a slow disk, not a stuck
// write, and giving up on them drops changes the daemon already received. They get this much longer, as
// long as one finishes every SHUTDOWN_WRITE_STALL_MS. Both together stay inside the 10 s the Host gives
// a single child it stops. Where less time is left (the Host's own shutdown, a parent that exited), that
// deadline still ends the daemon first, and session files are replaced atomically, so none is half written.
export const SHUTDOWN_WRITE_BACKLOG_MS = 7_000;
export const SHUTDOWN_WRITE_STALL_MS = 1_000;
// A refreshed sign-in token being written when the daemon exits must land too, or a provider that
// rotates refresh tokens makes the user sign in again (application/credential-write-settle.ts). It
// runs alongside the session write barrier, under the same deadline, so it adds nothing to shutdown.
export const SHUTDOWN_CREDENTIAL_SETTLE_MS = SHUTDOWN_WRITE_BARRIER_MS;
// A committed runtime release has no Host deadline running yet (the app asked, and the Host waits
// for the ack), and the Pickle is archived, so a slow disk may take longer before the ack than a
// shutdown may. Past this the commit fails instead of acknowledging a file that is not final.
export const RELEASE_COMMIT_WRITE_BARRIER_MS = 3_000;
