import type { DaemonProcess, DaemonProcessLauncher, ProcessExit, SpawnDaemonRequest } from "../process.js";

/** Test double for a daemon process. */
export class FakeDaemonProcess implements DaemonProcess {
  readonly signals: string[] = [];
  private readonly readyListeners: Array<(port: number) => void> = [];
  private readonly exitListeners: Array<(exit: ProcessExit) => void> = [];
  exited = false;
  /** When set, a SIGTERM makes the process exit with this status, like a daemon that shuts down. */
  exitOnTerm?: ProcessExit;

  constructor(readonly pid: number, readonly adopted: boolean, readonly env: NodeJS.ProcessEnv = {}, readonly controlId?: string) {}

  signal(signal: "SIGTERM" | "SIGKILL"): void {
    if (this.exited) return;
    this.signals.push(signal);
    if (signal === "SIGKILL") this.exit({ code: null, signal: "SIGKILL" });
    else if (this.exitOnTerm) this.exit(this.exitOnTerm);
  }

  onReady(listener: (port: number) => void): void { this.readyListeners.push(listener); }
  onExit(listener: (exit: ProcessExit) => void): void { this.exitListeners.push(listener); }

  /** The daemon reports ready on its ready fd. */
  ready(port: number): void { this.readyListeners.forEach((listener) => listener(port)); }

  exit(exit: ProcessExit = { code: 0, signal: null }): void {
    if (this.exited) return;
    this.exited = true;
    this.exitListeners.forEach((listener) => listener(exit));
  }
}

export class FakeDaemonLauncher implements DaemonProcessLauncher {
  readonly spawned: FakeDaemonProcess[] = [];
  readonly attached: FakeDaemonProcess[] = [];
  private nextPid = 1000;
  /** Applied to every process this launcher spawns. */
  exitOnTerm?: ProcessExit;

  spawn(request: SpawnDaemonRequest): FakeDaemonProcess {
    const process = new FakeDaemonProcess(this.nextPid++, false, request.env);
    if (this.exitOnTerm) process.exitOnTerm = this.exitOnTerm;
    this.spawned.push(process);
    return process;
  }

  attach({ pid, controlId }: { pid: number; controlId?: string | undefined }): FakeDaemonProcess {
    const process = new FakeDaemonProcess(pid, true, {}, controlId);
    if (this.exitOnTerm) process.exitOnTerm = this.exitOnTerm;
    this.attached.push(process);
    return process;
  }
}
