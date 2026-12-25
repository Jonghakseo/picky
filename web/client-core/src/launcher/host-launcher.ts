/**
 * Runs the Host as a child of this process and keeps it running (`Picky/PickyAgentDaemonLauncher.swift`, its app-child mode). It ends
 * with this process: the Host and every daemon watch this pid.
 *
 * What an exit means (`agentd/src/host/main.ts`):
 * - 0: somebody asked it to stop. It is not started again until the user says so, or two clients would fight over the folder.
 * - 75: it retired for a new Host, which starts at once.
 * - 73: another Picky's Host holds the support folder. Never stopped here by itself: the user's Pickles run in it.
 * - 2 with its marker line: this Node is too old.
 * - anything else: a crash. It starts again after 1, 2, 4, 8, and 16 s, then the launcher gives up. A run of 30 s ends the count.
 *
 * Not here yet, each with its place: a Host that outlives this process (another `HostSupervision`, which finds and wakes one instead of
 * starting a child), the handover to a Host of a newer build (`retireHost`, where that one finds another build), and the start at login
 * (the shell registers it).
 */
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { TerminalClipboardFilter } from "@src/application/terminal-clipboard";
import { DEFAULT_HOST_PORT } from "@src/host/background-environment";
import { HOST_ALREADY_RUNNING_EXIT_CODE, hostOfFolder, type HostHolder } from "@src/host/lifetime";
import { HOST_RETIRE_EXIT_CODE } from "@src/host/lifecycle-protocol";
import { logsDir } from "@src/host/log-files";
import { writeFileAtomicSync } from "@src/platform/atomic-file";
import { findPortOwner, type PortOwner } from "@src/platform/port-owner";
import { forceKill, isPidAlive, requestTermination } from "@src/platform/process-control";
import type { HostService } from "../commands/context";
import { findHostEndpoint, isOwnLiveHost, type HostEndpoint, type VerifyHost } from "../host/connection-info";
import { HostControl } from "../host/host-control";
import { errorMessage, silentLog, type Log } from "../log";
import type { HostFailure, HostFailureCause, HostServiceState } from "../page/protocol";
import { findHostProgram, HostFilesMissing, hostEnvironment, nodeHostStarter, type HostExit, type HostProcess, type HostProgram, type HostStarter } from "./host-program";
import { HostLogs, HostOutput, type HostDiagnosis } from "./host-output";

/** What `main.ts` needs of whoever takes care of the Host. */
export interface HostSupervision extends HostService {
  readonly state: HostServiceState;
  /** Whether a Host's process is the one this client may talk to. */
  readonly verify: VerifyHost;
  start(): void;
  /** Resolves when no Host of this client is left. */
  stop(): Promise<void>;
}

export interface LauncherTiming {
  backoffMs(attempt: number): number;
  stableAfterMs: number;
  /** How long a Host that is going down by itself may hold the folder: one of this client's last run, after a crash. */
  otherHostSettleMs: number;
  stopGraceMs: number;
  terminateGraceMs: number;
}

const TIMING: LauncherTiming = {
  backoffMs: (attempt) => Math.min(1_000 * 2 ** (attempt - 1), 30_000),
  stableAfterMs: 30_000,
  otherHostSettleMs: 5_000,
  stopGraceMs: 5_000,
  terminateGraceMs: 2_000,
};
const MAX_ATTEMPTS = 5;
const MAX_RETIREMENTS = 3;
const POLL_MS = 100;

export interface HostLauncherOptions {
  supportDir: string;
  agentdRoot: string;
  environment?: NodeJS.ProcessEnv;
  onState(state: HostServiceState): void;
  /** A tool in a daemon asked the terminal to copy this. */
  onClipboard?(text: string): void;
  /** Who listens on a port that the Host could not have. */
  portOwner?(port: number): Promise<PortOwner | undefined>;
  /** Tests replace how a process starts. */
  starter?(program: HostProgram): HostStarter;
  timing?: Partial<LauncherTiming>;
  log?: Log;
}

interface Run {
  process: HostProcess;
  output: HostOutput;
  startedAt: number;
  isFromSources: boolean;
  exited: Promise<void>;
}

export class HostLauncher implements HostSupervision {
  private current: HostServiceState = { status: "stopped" };
  private run?: Run;
  /** Grows with every start and stop: what an earlier one still had under way ends without effect. */
  private generation = 0;
  private attempts = 0;
  private retirements = 0;
  private lastDiagnosis: HostDiagnosis & { launchFailed?: boolean } = {};
  private readonly token = randomBytes(32).toString("base64url");
  private readonly runId = randomUUID();
  private readonly timing: LauncherTiming;
  private readonly logs: HostLogs;
  private readonly log: Log;
  private readonly environment: NodeJS.ProcessEnv;

  constructor(private readonly options: HostLauncherOptions) {
    this.timing = { ...TIMING, ...options.timing };
    this.logs = new HostLogs(options.supportDir);
    this.log = options.log ?? silentLog;
    this.environment = options.environment ?? process.env;
  }

  get state(): HostServiceState {
    return this.current;
  }

  readonly verify: VerifyHost = async (pid) => pid === this.run?.process.pid && await isOwnLiveHost(this.options.supportDir, pid);

  start(): void {
    if (this.current.status !== "stopped") return;
    this.attempts = 0;
    this.retirements = 0;
    void this.launch();
  }

  retry(): void {
    if (this.current.status !== "failed") return;
    this.current = { status: "stopped" };
    this.start();
  }

  async stop(): Promise<void> {
    this.generation += 1;
    const { run } = this;
    if (run) await this.stopHost(run.process.pid, run.exited);
    this.run = undefined;
    this.logs.close();
    this.setState({ status: "stopped" });
  }

  /** The user agreed that the other Picky's background work stops. */
  stopOtherHostAndStart(): void {
    const { current } = this;
    if (current.status !== "failed" || current.failure.holder?.lifetime !== "background") return;
    this.setState({ status: "starting" });
    const generation = (this.generation += 1);
    void this.otherHost().then(async (endpoint) => {
      // Only what was agreed to: another one may have come up meanwhile.
      if (endpoint?.hostLifetime === "background") await this.stopHost(endpoint.pid);
      if (generation !== this.generation) return;
      this.current = { status: "stopped" };
      this.start();
    });
  }

  private async launch(): Promise<void> {
    const generation = (this.generation += 1);
    const isCurrent = (): boolean => generation === this.generation;
    this.setState({ status: "starting" });
    let program: HostProgram;
    try {
      program = findHostProgram(this.options.agentdRoot, this.environment);
    } catch (error) {
      if (!(error instanceof HostFilesMissing)) throw error;
      return this.fail("filesMissing", error.message, { isDevelopment: this.namesOwnNode });
    }
    const other = await this.otherHost();
    if (!isCurrent()) return;
    if (other) return await this.besideOtherHost(holderOf(other), generation);
    let started: HostProcess;
    try {
      const environment = hostEnvironment({ base: this.environment, supportDir: this.options.supportDir, token: this.token, build: program.build, runId: this.runId });
      started = await (this.options.starter ?? nodeHostStarter)(program).start(environment);
    } catch (error) {
      this.log("host not started", { error: errorMessage(error) });
      this.lastDiagnosis = { launchFailed: true };
      if (isCurrent()) this.scheduleRestart();
      return;
    }
    const output = new HostOutput((port) => {
      if (isCurrent()) this.setState({ status: "running", pid: started.pid, port });
    });
    let markExited = (): void => {};
    const run: Run = { process: started, output, startedAt: Date.now(), isFromSources: program.isFromSources, exited: new Promise((resolve) => { markExited = resolve; }) };
    // Nobody but this process reads the daemons' terminal requests (P21-058). An earlier run's late ones are dropped (P21-057).
    const terminal = new TerminalClipboardFilter((text) => { if (isCurrent()) this.options.onClipboard?.(text); });
    started.onOutput((stream, chunk) => {
      const shown = stream === "stdout" ? terminal.process(chunk) : chunk;
      this.logs.write(stream, shown);
      output.read(stream, shown);
    });
    started.onExit((exit) => {
      markExited();
      if (this.run === run) this.run = undefined;
      if (isCurrent()) void this.exited(run, exit, generation);
    });
    this.run = run;
    // Asked to stop while the process was starting: nobody else knows of it.
    if (!isCurrent()) await this.stopHost(started.pid, run.exited);
  }

  private async exited(run: Run, { code, signal }: HostExit, generation: number): Promise<void> {
    const diagnosis = run.output.diagnosis();
    this.lastDiagnosis = diagnosis;
    this.log("host exited", { code: code ?? undefined, signal: signal ?? undefined });
    if (code === HOST_ALREADY_RUNNING_EXIT_CODE) return await this.besideOtherHost(diagnosis.holder, generation);
    if (diagnosis.nodeTooOld) return this.fail("nodeUnsupported", `Node ${diagnosis.nodeTooOld.installed} is too old. ${diagnosis.nodeTooOld.required} or newer is needed.`, { code, isDevelopment: this.namesOwnNode || run.isFromSources });
    if (code === 0) return this.fail("hostStopped", "The Host was asked to stop.", { code });
    const wasStable = Date.now() - run.startedAt >= this.timing.stableAfterMs;
    if (wasStable) this.retirements = 0;
    if (code === HOST_RETIRE_EXIT_CODE && this.retirements < MAX_RETIREMENTS) {
      this.retirements += 1;
      return await this.launch();
    }
    if (wasStable) this.attempts = 0;
    this.scheduleRestart(code);
  }

  private scheduleRestart(code?: number | null): void {
    if (this.attempts >= MAX_ATTEMPTS) {
      const { portTaken, portReserved, launchFailed } = this.lastDiagnosis;
      if (portReserved !== undefined) return this.fail("portReserved", `Windows reserves port ${portReserved}.`, { code, port: portReserved });
      if (portTaken !== undefined) return this.fail("portInUse", `Port ${portTaken} is in use.`, { code, port: portTaken, namesOwner: true });
      return this.fail(launchFailed ? "launchFailed" : "repeatedCrash", launchFailed ? "The Host could not be started." : "The Host ended again and again.", { code });
    }
    this.attempts += 1;
    const delayMs = this.timing.backoffMs(this.attempts);
    this.setState({ status: "restarting", attempt: this.attempts, delayMs });
    const { generation } = this;
    setTimeout(() => { if (generation === this.generation) void this.launch(); }, delayMs);
  }

  /** A background Host stays, so that is told at once. Any other may be on its way out and gets a moment. */
  private async besideOtherHost(found: HostHolder | undefined, generation: number): Promise<void> {
    const deadline = Date.now() + this.timing.otherHostSettleMs;
    let holder = found;
    for (;;) {
      if (holder?.lifetime !== "background" && holder?.pid !== undefined && !isPidAlive(holder.pid)) return this.scheduleRestart();
      if (holder?.lifetime === "background" || Date.now() >= deadline) break;
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      const endpoint = await this.otherHost();
      if (generation !== this.generation) return;
      // Its connection file may have come after its marker line.
      if (endpoint) holder = holderOf(endpoint);
    }
    this.fail("otherHostRunning", "Another Picky's Host holds the support folder.", holder ? { holder } : {});
  }

  private async otherHost(): Promise<HostEndpoint | undefined> {
    const lookup = await findHostEndpoint(this.options.supportDir);
    return lookup.kind === "missing" || lookup.endpoint.pid === this.run?.process.pid ? undefined : lookup.endpoint;
  }

  /** Asks it over its own connection, then as the system asks a process, and only then ends it. */
  private async stopHost(pid: number, exited: Promise<void> = goneFrom(pid)): Promise<void> {
    const within = async (ms: number): Promise<boolean> => {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), ms); });
      try {
        return await Promise.race([exited.then(() => true as const), late]);
      } finally {
        clearTimeout(timer);
      }
    };
    if (await this.askToStop(pid) && await within(this.timing.stopGraceMs)) return;
    if (!isPidAlive(pid)) return;
    const asked = await requestTermination(hostOfFolder(this.options.supportDir, pid));
    this.log("host asked to terminate", { pid, result: asked });
    if (await within(this.timing.terminateGraceMs)) return;
    this.log("host killed", { pid });
    // Its daemons end by themselves: they watch their Host and this process.
    if (isPidAlive(pid)) forceKill(pid);
    await within(this.timing.terminateGraceMs);
  }

  /** False when it has not told where it listens yet, or does not answer. */
  private async askToStop(pid: number): Promise<boolean> {
    try {
      const lookup = await findHostEndpoint(this.options.supportDir);
      if (lookup.kind === "missing" || lookup.endpoint.pid !== pid || !lookup.endpoint.hostRunId) return false;
      await new HostControl(this.options.supportDir, async (found) => found === pid, this.timing.terminateGraceMs).stop(lookup.endpoint.hostRunId);
      return true;
    } catch (error) {
      this.log("host did not answer the stop", { error: errorMessage(error) });
      return !isPidAlive(pid);
    }
  }

  private get namesOwnNode(): boolean {
    return (this.environment.PICKY_NODE_PATH ?? "").trim() !== "";
  }

  private fail(cause: HostFailureCause, message: string, more: { code?: number | null | undefined; port?: number; holder?: HostHolder; isDevelopment?: boolean; namesOwner?: boolean } = {}): void {
    const { code, port, holder, isDevelopment, namesOwner } = more;
    const failure: HostFailure = {
      cause, message, restartAttempts: this.attempts,
      ...(typeof code === "number" ? { lastExitCode: code } : {}), ...(port === undefined ? {} : { port }), ...(holder ? { holder } : {}), ...(isDevelopment ? { isDevelopment } : {}),
    };
    this.setState({ status: "failed", failure });
    if (namesOwner && port !== undefined) void this.namePortOwner(failure, port);
  }

  /** The failure is told at once and named when the system answers, unless the user tried again meanwhile. */
  private async namePortOwner(failure: HostFailure, port: number): Promise<void> {
    const portOwner = await (this.options.portOwner ?? findPortOwner)(port);
    if (portOwner && this.current.status === "failed" && this.current.failure === failure) this.setState({ status: "failed", failure: { ...failure, portOwner } });
  }

  private setState(state: HostServiceState): void {
    this.current = state;
    this.log("host state", { status: state.status, ...(state.status === "failed" ? { cause: state.failure.cause } : {}) });
    this.writeStatus();
    this.options.onState(state);
  }

  /** `Logs/agentd.status.json`, which a feedback report takes along (P21-038). */
  private writeStatus(): void {
    const { current } = this;
    const folder = logsDir(this.options.supportDir);
    const status = {
      state: current.status,
      ...(current.status === "running" ? { pid: current.pid } : {}),
      role: "primary",
      port: current.status === "running" ? current.port : Number(this.environment.PICKY_AGENTD_PORT?.trim() || DEFAULT_HOST_PORT),
      attempts: this.attempts,
      lastUpdatedAt: new Date().toISOString(),
      ...(current.status === "failed" ? { lastFailureKind: current.failure.cause, detail: current.failure.message } : {}),
    };
    try {
      mkdirSync(folder, { recursive: true });
      const file = join(folder, "agentd.status.json");
      writeFileAtomicSync(file, `${JSON.stringify(status, null, 2)}\n`, { temporaryPath: `${file}.${process.pid}.tmp`, mode: 0o600 });
    } catch (error) {
      this.log("host status not written", { error: errorMessage(error) });
    }
  }
}

function holderOf({ pid, hostLifetime, hostBuildId }: HostEndpoint): HostHolder {
  return { pid, ...(hostLifetime ? { lifetime: hostLifetime } : {}), ...(hostBuildId ? { buildId: hostBuildId } : {}) };
}

/** For a process that is no child of this one. */
async function goneFrom(pid: number): Promise<void> {
  while (isPidAlive(pid)) await new Promise((resolve) => setTimeout(resolve, POLL_MS));
}
