/**
 * Keeping the Mac from idle sleep while a background Host has work (docs/host-background-mode.md, "잠자기 방지"). macOS does it with
 * `caffeinate -i -w <pid>`: an idle-sleep assertion that lasts while the process runs, and ends by itself when the watched pid exits,
 * so a Host that crashes leaves no assertion behind. The display may still sleep (`-i` only), and a closed lid still sleeps the Mac.
 * Other platforms have no adapter yet: `createSleepPreventer` answers undefined.
 */
import { spawn, type ChildProcess } from "node:child_process";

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
  /** The caffeinate binary; tests point it at a stand-in. */
  command?: string;
  spawnProcess?: (command: string, args: string[]) => Pick<ChildProcess, "kill" | "once" | "pid">;
  log?: (event: string, fields?: Record<string, string | number | boolean>) => void;
}

export function createSleepPreventer(options: SleepPreventerOptions): SleepPreventer | undefined {
  if ((options.platform ?? process.platform) !== "darwin") return undefined;
  const start = options.spawnProcess ?? ((command: string, args: string[]) => spawn(command, args, { stdio: "ignore" }));
  let child: Pick<ChildProcess, "kill" | "once" | "pid"> | undefined;
  return {
    get held() {
      return child !== undefined;
    },
    hold() {
      if (child) return;
      try {
        const started = start(options.command ?? "/usr/bin/caffeinate", ["-i", "-w", String(options.watchPid)]);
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
