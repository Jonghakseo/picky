import childProcess from "node:child_process";
import { spawn, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import { routeGitShellKills } from "./git-shell-kill-route.js";

const BASH = "C:\\Program Files\\Git\\bin\\bash.exe";
const TASKKILL = "C:\\Windows\\System32\\taskkill.exe";
/** The shell (Windows pid 100) forked, and the fork became a program whose Windows parent is gone. */
const TABLE = "      PID    PPID    PGID     WINPID   TTY         UID    STIME COMMAND\n      900       1     900        100  ?        197609 09:00:00 /usr/bin/bash\n      901     900     900        333  ?        197609 09:00:00 /c/node\n      950       1     950        444  ?        197609 09:00:00 /usr/bin/bash\n";

let undo: Array<() => void> = [];
afterEach(() => { for (const step of undo.reverse()) step(); undo = []; });

/** Node's functions replaced by ones that only write down what was started. */
function fake(): { calls: string[]; shell: EventEmitter } {
  const [realSpawn, realSpawnSync] = [childProcess.spawn, childProcess.spawnSync];
  const calls: string[] = [];
  const shell = Object.assign(new EventEmitter(), { pid: 100 });
  childProcess.spawn = vi.fn((command: string, args: string[] = []) => {
    if (command === BASH) return shell;
    calls.push(`spawn ${args.join(" ")}`);
    return Object.assign(new EventEmitter(), { pid: 7 });
  }) as never;
  childProcess.spawnSync = vi.fn((command: string, args: string[] = []) => {
    calls.push(command === "ps" ? "ps" : args.join(" "));
    return { stdout: command === "ps" ? TABLE : "SUCCESS: The process with PID 100 (child process of PID 5) has been terminated." };
  }) as never;
  undo.push(() => { Object.assign(childProcess, { spawn: realSpawn, spawnSync: realSpawnSync }); syncBuiltinESMExports(); });
  undo.push(routeGitShellKills({ platform: "win32", psOf: (command) => (command === BASH ? "ps" : undefined) }));
  return { calls, shell };
}

describe("a taskkill of Pi's CLI", () => {
  it("also ends what Git Bash started, before the CLI's own call, for one shell and for all at the exit", () => {
    const { calls } = fake();
    spawn(BASH, ["-c", "x"]);
    spawn(TASKKILL, ["/F", "/T", "/PID", "100"]);
    expect(calls).toEqual(["ps", "/F /T /PID 100", "/F /T /PID 333", "spawn /F /T /PID 100"]);
    calls.length = 0;
    spawnSync(TASKKILL, ["/F", "/T", "/PID", "100", "/PID", "42"]);
    expect(calls).toEqual(["ps", "/F /T /PID 100", "/F /T /PID 333", "/F /T /PID 100 /PID 42"]);
  });

  it("is left alone for a process that is no shell of this one, or no longer runs", () => {
    const { calls, shell } = fake();
    spawn(TASKKILL, ["/F", "/T", "/PID", "42"]);
    spawn(BASH, []);
    shell.emit("exit", 0, null);
    spawn(TASKKILL, ["/F", "/T", "/PID", "100"]);
    expect(calls).toEqual(["spawn /F /T /PID 42", "spawn /F /T /PID 100"]);
  });

  it("replaces nothing on POSIX, and nothing twice", () => {
    const original = childProcess.spawn;
    routeGitShellKills({ platform: "darwin" });
    expect(childProcess.spawn).toBe(original);
    fake();
    const routed = childProcess.spawn;
    routeGitShellKills({ platform: "win32" });
    expect(childProcess.spawn).toBe(routed);
  });
});
