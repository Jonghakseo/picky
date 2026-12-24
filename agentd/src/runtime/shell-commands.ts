import { loadPiSdkDistModule } from "./picky-mcp.js";

/**
 * Ends every command the shells of this process's agents still run, with all it started. Pi records them and ends them in its own entry
 * points; a process that embeds the SDK has to do it itself, before it exits: afterwards a command lives on without an owner, and on
 * Windows nothing could find it any more. Windows blocks until `taskkill` is done, 2 s at most.
 *
 * Loaded while the daemon starts, not when it stops: the package does not export this function, and a stopping daemon has no time to spare.
 */
export async function loadShellCommandEnder(): Promise<() => void> {
  const { killTrackedDetachedChildren } = await loadPiSdkDistModule("./utils/shell.js");
  if (typeof killTrackedDetachedChildren !== "function") throw new Error("Pi SDK shell tracking moved: killTrackedDetachedChildren");
  return killTrackedDetachedChildren as () => void;
}
