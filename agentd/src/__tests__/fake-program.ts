import childProcess from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";

/**
 * A stand-in for a program that code under test finds on `PATH` and starts by its bare name: `script` is an ES module run by this Node.
 * On POSIX it is an executable file in `binDir`, which the caller puts on `PATH`. Windows has no such file for a script (only an `.exe`
 * can be started by name), so there this process's `spawn` starts Node for that one name, as Picky does for its own launchers. Returns the undo.
 *
 * `outlivesSigterm`: the script ignores SIGTERM, so that a test can look at the time between the request and the exit. No Windows program
 * can do that, so there the request itself is dropped, and only SIGKILL ends the process.
 */
export function installFakeProgram(binDir: string, name: string, script: string, options: { outlivesSigterm?: boolean } = {}): () => void {
  mkdirSync(binDir, { recursive: true });
  if (process.platform !== "win32") {
    const file = join(binDir, name);
    writeFileSync(file, `#!${process.execPath}\n${script}`);
    chmodSync(file, 0o755);
    return () => undefined;
  }
  const file = join(binDir, `${name}.mjs`);
  writeFileSync(file, script);
  const { outlivesSigterm } = options;
  type Spawn = (command: string, args?: readonly string[], options?: childProcess.SpawnOptions) => childProcess.ChildProcess;
  const original = childProcess.spawn as Spawn;
  const install = (spawn: Spawn): void => {
    childProcess.spawn = spawn as typeof childProcess.spawn;
    syncBuiltinESMExports();
  };
  install((command, args, spawnOptions) => {
    if (command !== name) return original(command, args, spawnOptions);
    const child = original(process.execPath, [file, ...(args ?? [])], spawnOptions);
    const kill = child.kill.bind(child);
    if (outlivesSigterm) child.kill = (signal) => (signal === undefined || signal === "SIGTERM" ? true : kill(signal));
    return child;
  });
  return () => install(original);
}

/** `PATH` for a test that hides the user's own programs: `folders`, then what the shell needs. Windows finds Git Bash through its own `PATH`. */
export function isolatedPath(...folders: string[]): string {
  const system = process.platform === "win32" ? [process.env.PATH ?? ""] : ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  return [...folders, ...system].join(process.platform === "win32" ? ";" : ":");
}

/** What a child started with an exact environment needs from Windows to run at all: its own folders and where Git Bash is. Empty on POSIX. */
export function requiredSystemEnvironment(): Record<string, string> {
  if (process.platform !== "win32") return {};
  const names = ["SystemRoot", "SystemDrive", "ProgramFiles", "ProgramFiles(x86)", "ComSpec", "PATHEXT", "TEMP", "TMP"];
  return Object.fromEntries(names.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]!]])));
}
