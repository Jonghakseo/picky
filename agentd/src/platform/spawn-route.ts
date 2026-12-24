/**
 * Sends some `child_process.spawn` calls of code Picky does not own through the Windows rules of `platform/spawn.ts`.
 *
 * The vendored subagent provider starts Pi with Node's `spawn` and `shell: false`. On Windows that cannot start a `.cmd`, which is what
 * both Picky's `picky-pi` and an npm-installed `pi` are, and the provider is pinned by hash, so its call cannot change its import (CW-01).
 * Only calls whose command `matches` accepts are touched. On POSIX nothing is replaced.
 */
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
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
    return original(prepared.command, prepared.args, prepared.options);
  };
  const install = (spawn: Spawn): void => {
    childProcess.spawn = spawn as typeof childProcess.spawn;
    syncBuiltinESMExports();
  };
  install(routed);
  return () => install(original);
}
