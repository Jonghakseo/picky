import { loadPiSdkDistModule } from "./picky-mcp.js";

/**
 * Ends every command the shells of this process's agents still run, with all it started. Pi records them and ends them in its own entry
 * points; a process that embeds the SDK has to do it itself, before it exits: afterwards a command lives on without an owner, and on
 * Windows nothing could find it any more. Windows blocks until `taskkill` is done, 2 s at most.
 *
 * Open on Windows: `taskkill /T` follows parent pids, which Git Bash breaks for a program it starts through another of its own processes.
 * Such a program stays, as it does when a turn is aborted (Pi's `killProcessTree`).
 *
 * Loaded while the daemon starts, not when it stops: the package does not export this function, and a stopping daemon has no time to spare.
 */
export async function loadShellCommandEnder(): Promise<() => void> {
  const { killTrackedDetachedChildren } = await loadPiSdkDistModule("./utils/shell.js");
  if (typeof killTrackedDetachedChildren !== "function") throw new Error("Pi SDK shell tracking moved: killTrackedDetachedChildren");
  return killTrackedDetachedChildren as () => void;
}
