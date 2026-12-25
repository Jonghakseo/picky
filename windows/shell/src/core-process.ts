/**
 * client-core as this shell's child process: started, spoken to over its stdin and stdout, started again when it dies, and gone when the
 * shell is. Its Host and the Host's daemons are its own children and end with it (web/client-core/src/main.ts).
 *
 * The end of its stdin is its order to stop, so a shell that crashes leaves nothing behind either: Windows closes the pipe.
 */
import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import type { FromShell, ToShell } from "../../../web/client-core/src/shell/stdio";
import type { Log } from "./log";

export type ToCore = FromShell | { type: "answer"; id: number; value?: unknown; error?: string };

export interface CoreCommand {
  node: string;
  arguments: string[];
  environment: NodeJS.ProcessEnv;
  folder: string;
}

export interface CoreTiming {
  backoffMs(attempt: number): number;
  /** A run this long ends the count of failures. */
  stableAfterMs: number;
  /** Its Host may need 9 s: asked, asked again, ended (web/client-core/src/launcher/host-launcher.ts). */
  stopGraceMs: number;
}

const TIMING: CoreTiming = { backoffMs: (attempt) => Math.min(500 * 2 ** (attempt - 1), 30_000), stableAfterMs: 30_000, stopGraceMs: 15_000 };

export interface CoreProcessOptions {
  command: CoreCommand;
  onMessage(message: ToShell): void;
  /** It died and starts again by itself; its pages' addresses are void until the next `ready`. */
  onLost(): void;
  /** A line of its log. */
  onLog(line: string): void;
  log: Log;
  timing?: Partial<CoreTiming>;
}

type Child = ChildProcessByStdio<Writable, Readable, Readable>;

export class CoreProcess {
  private child?: Child;
  private restart?: NodeJS.Timeout;
  private attempts = 0;
  private stopping?: Promise<void>;
  private readonly timing: CoreTiming;

  constructor(private readonly options: CoreProcessOptions) {
    this.timing = { ...TIMING, ...options.timing };
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  start(): void {
    if (this.child || this.stopping) return;
    const { command, log } = this.options;
    const startedAt = Date.now();
    const child: Child = spawn(command.node, command.arguments, { cwd: command.folder, env: command.environment, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.child = child;
    // It may go away while something is written to it; its exit says so.
    child.stdin.on("error", () => {});
    readLines(child.stdout, (line) => this.receive(line));
    readLines(child.stderr, (line) => this.options.onLog(line));
    let ended = false;
    const end = (reason: Record<string, unknown>): void => {
      if (ended) return;
      ended = true;
      this.child = undefined;
      log("client-core ended", { pid: child.pid, ...reason });
      if (this.stopping) return;
      if (Date.now() - startedAt >= this.timing.stableAfterMs) this.attempts = 0;
      this.attempts += 1;
      this.options.onLost();
      this.restart = setTimeout(() => this.start(), this.timing.backoffMs(this.attempts));
    };
    child.once("error", (error) => end({ error: error.message }));
    child.once("exit", (code, signal) => end({ code, signal }));
    log("client-core started", { pid: child.pid });
  }

  send(message: ToCore): void {
    this.child?.stdin.write(`${JSON.stringify(message)}\n`);
  }

  /** Resolves when it is gone, with its Host. */
  stop(): Promise<void> {
    this.stopping ??= this.end();
    return this.stopping;
  }

  private async end(): Promise<void> {
    clearTimeout(this.restart);
    const { child } = this;
    if (!child) return;
    const gone = new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
      child.once("error", () => resolve());
    });
    child.stdin.end(`${JSON.stringify({ type: "shutdown" } satisfies ToCore)}\n`);
    const late = setTimeout(() => {
      this.options.log("client-core did not stop and is ended", { pid: child.pid });
      // Its Host watches it and ends by itself.
      child.kill("SIGKILL");
    }, this.timing.stopGraceMs);
    await gone;
    clearTimeout(late);
  }

  private receive(line: string): void {
    let message: ToShell;
    try {
      message = JSON.parse(line) as ToShell;
    } catch {
      return this.options.log("unreadable line from client-core", { length: line.length });
    }
    this.options.onMessage(message);
  }
}

function readLines(stream: Readable, onLine: (line: string) => void): void {
  let buffer = "";
  stream.setEncoding("utf8").on("data", (chunk: string) => {
    const lines = (buffer + chunk).split("\n");
    buffer = lines.pop()!;
    for (const line of lines) if (line.trim() !== "") onLine(line.trimEnd());
  });
}
