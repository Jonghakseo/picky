/**
 * Keeping the computer from idle sleep while a background Host has work (docs/host-background-mode.md, "잠자기 방지"). macOS does it with
 * `caffeinate -i -w <pid>`: an idle-sleep assertion that lasts while the process runs, and ends by itself when the watched pid exits,
 * so a Host that crashes leaves no assertion behind. The display may still sleep (`-i` only), and a closed lid still sleeps the Mac.
 *
 * Windows has no such program. There a hidden Windows PowerShell asks for it with `SetThreadExecutionState(ES_CONTINUOUS |
 * ES_SYSTEM_REQUIRED)`, which holds while the thread that asked lives, and waits for the watched pid. It ends with the Host in three
 * ways: `release` ends it, it sees the Host exit, and Windows ends it with the Host's job object. The display may sleep there too, and
 * a closed lid or the power button still sleeps the PC.
 *
 * Other platforms have no adapter yet: `createSleepPreventer` answers undefined.
 */
import type { ChildProcess } from "node:child_process";
import { windowsPowerShellCommand } from "./powershell.js";
import { spawn } from "./spawn.js";

export interface SleepPreventer {
  /** Takes the assertion if it is not held. */
  hold(): void;
  /** Lets it go if it is held. */
  release(): void;
  readonly held: boolean;
}

export interface SleepPreventerOptions {
  /** The process whose life bounds the assertion: the Host's own pid. */
  watchPid: number;
  platform?: NodeJS.Platform;
  /** The program to start instead; tests point it at a stand-in. */
  command?: string;
  spawnProcess?: (command: string, args: string[], env?: NodeJS.ProcessEnv) => Pick<ChildProcess, "kill" | "once" | "pid">;
  log?: (event: string, fields?: Record<string, string | number | boolean>) => void;
}

/** Waits for the pid in the same thread that asked, because the request ends with its thread. */
function windowsSleepScript(watchPid: number): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    `$watched = Get-Process -Id ${watchPid}`,
    // C# wants double quotes, which a script for the command line cannot hold.
    "$import = '[DllImport(~kernel32.dll~)] public static extern uint SetThreadExecutionState(uint flags);'.Replace('~', [string][char]34)",
    "$power = Add-Type -MemberDefinition $import -Name Power -Namespace PickySleep -PassThru",
    // 0x80000001: ES_CONTINUOUS | ES_SYSTEM_REQUIRED. The answer 0 is a failure.
    "if ($power::SetThreadExecutionState([uint32]2147483649) -eq 0) { exit 1 }",
    "$watched.WaitForExit()",
  ].join("; ");
}

/** The program that holds the assertion for as long as it runs. */
function sleepCommand(platform: NodeJS.Platform, watchPid: number): { command: string; args: string[]; env?: NodeJS.ProcessEnv } | undefined {
  if (platform === "darwin") return { command: "/usr/bin/caffeinate", args: ["-i", "-w", String(watchPid)] };
  if (platform === "win32") return windowsPowerShellCommand(windowsSleepScript(watchPid));
  return undefined;
}

export function createSleepPreventer(options: SleepPreventerOptions): SleepPreventer | undefined {
  const program = sleepCommand(options.platform ?? process.platform, options.watchPid);
  if (!program) return undefined;
  const start = options.spawnProcess ?? ((command: string, args: string[], env?: NodeJS.ProcessEnv) => spawn(command, args, { stdio: "ignore", ...(env ? { env } : {}) }));
  let child: Pick<ChildProcess, "kill" | "once" | "pid"> | undefined;
  return {
    get held() {
      return child !== undefined;
    },
    hold() {
      if (child) return;
      try {
        const started = start(options.command ?? program.command, program.args, program.env);
        child = started;
        // Ended by someone else (or failed to start): the next hold starts a new one.
        started.once("exit", () => { if (child === started) child = undefined; });
        started.once("error", (error: Error) => {
          if (child === started) child = undefined;
          options.log?.("sleep prevention failed", { error: error.message });
        });
        options.log?.("sleep prevention held", { pid: started.pid ?? 0 });
      } catch (error) {
        child = undefined;
        options.log?.("sleep prevention failed", { error: error instanceof Error ? error.message : String(error) });
      }
    },
    release() {
      const current = child;
      if (!current) return;
      child = undefined;
      current.kill("SIGTERM");
      options.log?.("sleep prevention released");
    },
  };
}
