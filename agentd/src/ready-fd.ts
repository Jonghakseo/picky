import { closeSync, writeSync } from "node:fs";

/** Set by the Host for every daemon it spawns: the fd the ready line goes to. */
export const READY_FD_ENV = "PICKY_AGENTD_READY_FD";

/** A usable fd number (3 or higher; 0 to 2 are the standard streams), or undefined. */
export function parseReadyFd(value: string | undefined): number | undefined {
  const trimmed = value?.trim();
  if (!trimmed || !/^[0-9]+$/.test(trimmed)) return undefined;
  const fd = Number(trimmed);
  return fd >= 3 ? fd : undefined;
}

/**
 * Tells the Host this daemon is listening: one line on the ready fd, then the fd is closed. The
 * Host owns the other end of that pipe, and the daemon's stdout stays the Host's own (the app's),
 * so no daemon output depends on the Host staying alive. Never throws; a Host that went away has
 * no use for the line.
 */
export function reportReadyOnFd(fd: number, line: string): void {
  try {
    writeSync(fd, `${line}\n`);
  } catch {
    // Nobody is listening any more.
  }
  try {
    closeSync(fd);
  } catch {
    // Already closed.
  }
}
