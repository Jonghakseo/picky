/**
 * Sends some `child_process.spawn` calls of code Picky does not own through the Windows rules of `platform/spawn.ts`.
 *
 * The vendored subagent provider starts Pi with Node's `spawn` and `shell: false`. On Windows that cannot start a `.cmd`, which is what
 * both Picky's `picky-pi` and an npm-installed `pi` are, and the provider is pinned by hash, so its call cannot change its import (CW-01).
 * The child's `kill` ends everything below it too: on POSIX the provider's SIGTERM lets Pi stop the programs its tools run, while Windows
 * ends Pi at once and would leave them running.
 *
 * Only calls whose command `matches` accepts are touched. On POSIX nothing is replaced.
 */
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { signalChild } from "./process-tree.js";
import { prepareCommand } from "./spawn.js";

type Spawn = (command: string, args?: readonly string[], options?: childProcess.SpawnOptions) => childProcess.ChildProcess;

/** Replaces `spawn` for this process, for `import` and `require` alike. Returns the function that puts the previous one back. */
export function routeSpawn(matches: (command: string) => boolean, platform: NodeJS.Platform = process.platform): () => void {
  if (platform !== "win32") return () => undefined;
  const original = childProcess.spawn as Spawn;
  const routed: Spawn = (command, ...rest) => {
    const [args, options] = rest;
    if (!matches(command) || !Array.isArray(args)) return original(command, ...rest);
    const prepared = prepareCommand(command, args, options ?? {}, { platform });
    // `original`, not the `spawn` of platform/spawn.ts, which is this function by now.
    return endsWithItsTree(original(prepared.command, prepared.args, prepared.options), platform);
  };
  const install = (spawn: Spawn): void => {
    childProcess.spawn = spawn as typeof childProcess.spawn;
    syncBuiltinESMExports();
  };
  install(routed);
  return () => install(original);
}

/** `kill` answers as Node's does: false once the child has ended, true when the request is on its way. */
function endsWithItsTree(child: childProcess.ChildProcess, platform: NodeJS.Platform): childProcess.ChildProcess {
  const kill = child.kill.bind(child);
  child.kill = (signal) => {
    if (signal === 0) return kill(0);
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return false;
    signalChild(child, "SIGTERM", { platform });
    return true;
  };
  return child;
}
