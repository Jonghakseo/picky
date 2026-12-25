/**
 * Remote access while the Host runs in the background lifetime (docs/host-background-mode.md, U6).
 *
 * With Picky.app open or closed, the Host follows the app's `remoteAccess` settings: it runs the gateway on the
 * configured loopback port and, for the Cloudflare entrance's temporary address, the user's `cloudflared` in front of it.
 * It replaces `PickyRemoteGatewayLauncher` and `PickyCloudflareQuickTunnel` for this lifetime and keeps their rules:
 * restart with backoff (a busy port too, see `gatewayExited`), a tunnel Cloudflare deleted is started again with a new address,
 * a `cloudflared` a crash left behind is stopped through `Remote/cloudflared.pid`.
 *
 * The settings file is the only input. The Host polls it (and `Remote/restart-request`, the app's "try again") instead of
 * taking a command, so a change made from the Hub, the CLI, or while the Host restarts all reach it the same way. What
 * runs is written to `Remote/host-remote-access.json` for the app and the gateway.
 */
import type { LogField } from "../../local-log.js";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  hostRemoteAccessStatePath,
  hostRemoteHubTokenPath,
  hostRemoteQuickTunnelRestartRequestPath,
  hostRemoteRestartRequestPath,
  remoteDataDir,
  type HostRemoteAccessState,
  type HostRemoteGatewayState,
  type HostRemoteQuickTunnelState,
} from "../../remote/host-remote-access.js";
import { renameWithRetrySync } from "../../platform/atomic-file.js";
import { cloudflaredQuickTunnelArguments, locateCloudflared, stopLeftoverCloudflared, writeQuickTunnelConfig } from "../../platform/cloudflared.js";
import { programEnvironment } from "../../platform/env.js";
import { appSettingsPath, DEFAULT_REMOTE_ACCESS_SETTINGS, needsGateway, normalizedPublicUrl, readRemoteAccessSettings, usesQuickTunnel, type RemoteAccessSettings } from "./settings.js";
import { quickTunnelUrlIn, registersTunnelConnection, reportsTunnelGone, tunnelErrorMessage } from "./quick-tunnel-log.js";
import { RotatingLog, spawnRemoteProcess, type RemoteProcess, type RemoteProcessSpawner } from "./processes.js";

/** `picky-gateway listening on 127.0.0.1:<port>` marks readiness (`gateway/main.ts`). */
const GATEWAY_READY = /^picky-gateway listening on 127\.0\.0\.1:(\d+)/;
/** The gateway's own stderr marker and exit code for a busy port (`GATEWAY_PORT_IN_USE_EXIT_CODE`). */
const GATEWAY_PORT_IN_USE = /^PICKY_GATEWAY_PORT_IN_USE:(\d+)/;
export const GATEWAY_PORT_IN_USE_EXIT_STATUS = 3;

export const GATEWAY_RESTART_BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000];
export const TUNNEL_RESTART_BACKOFF_MS = [2_000, 5_000, 10_000, 30_000];
/** A busy port is tried again this often at most once the backoff has run up (see `gatewayExited`). */
export const GATEWAY_PORT_IN_USE_RETRY_MS = 60_000;
/** A new gateway waits this long at most for the one before it to let go of the port (`PickyRemoteGatewayLauncher`). */
const GATEWAY_LEAVING_LIMIT_MS = 3_000;
/** A missing `cloudflared` is looked for again this often, so installing it needs no other step. */
export const TUNNEL_INSTALL_RECHECK_MS = 30_000;
export const SETTINGS_POLL_MS = 2_000;

export interface GatewayLaunch {
  command: string;
  args: string[];
  /** The environment without the per-launch values (port and hub token), which the supervisor adds. */
  env: NodeJS.ProcessEnv;
  cwd?: string;
  /** The key its control endpoint proves itself with (`RemoteProcessSpec.gatewayControl`). */
  controlKey?: () => string | undefined;
}

export interface HostRemoteAccessOptions {
  appSupportDir: string;
  hostPid: number;
  gateway: GatewayLaunch;
  spawn?: RemoteProcessSpawner;
  /** Undefined when the file is there but unreadable: the last settings stay (off at startup). */
  readSettings?: () => RemoteAccessSettings | undefined;
  locateCloudflared?: () => string | undefined;
  /** Stops a `cloudflared` a crashed Host or app left running; the default checks the pid's executable first. */
  stopLeftoverTunnel?: (pid: number) => void;
  /** The remote-access reason of the Host's keep-awake holder. */
  keepAwake?: (wanted: boolean) => void;
  /** The gateway process that can be asked by name (Windows), or that there is none any more. */
  recordGateway?: (gateway: { pid: number; controlId: string } | undefined) => void;
  pollIntervalMs?: number;
  /** What runs changed. For a Host that drives remote access itself (`control.ts`); the Mac app reads the state file. */
  onState?: (state: HostRemoteAccessState) => void;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

interface GatewayRun {
  port: number;
  /** The web channel (`PICKY_GATEWAY_WEB`); the gateway reads it once, so a change means a new gateway. */
  web: boolean;
  process?: RemoteProcess;
  /** The gateway said its port is taken (stderr marker). */
  portConflict: boolean;
}

export class HostRemoteAccess {
  private settings: RemoteAccessSettings;
  private gatewayState: HostRemoteGatewayState = { state: "stopped" };
  private tunnelState: HostRemoteQuickTunnelState = { state: "stopped" };
  private gatewayRun?: GatewayRun;
  private gatewayFailures = 0;
  private gatewayTimer?: NodeJS.Timeout;
  /** Settles when the gateway that was told to stop is gone, or has had its time. */
  private gatewayLeaving?: Promise<void>;
  private tunnelPort?: number;
  private tunnelProcess?: RemoteProcess;
  private tunnelFailures = 0;
  private tunnelTimer?: NodeJS.Timeout;
  private tunnelPendingUrl?: string;
  private tunnelLastError?: string;
  private pollTimer?: NodeJS.Timeout;
  private settingsStamp = "";
  private restartStamp = "";
  private tunnelRestartStamp = "";
  private stopped = false;
  private readonly spawnProcess: RemoteProcessSpawner;
  private readonly readSettings: () => RemoteAccessSettings | undefined;
  private readonly findCloudflared: () => string | undefined;
  private readonly gatewayLogs: { stdout: RotatingLog; stderr: RotatingLog };
  private readonly tunnelLog: RotatingLog;
  readonly hubToken: string;

  constructor(private readonly options: HostRemoteAccessOptions) {
    this.spawnProcess = options.spawn ?? spawnRemoteProcess;
    this.readSettings = options.readSettings ?? (() => readRemoteAccessSettings(options.appSupportDir));
    this.findCloudflared = options.locateCloudflared ?? (() => locateCloudflared());
    const logs = join(options.appSupportDir, "Logs");
    this.gatewayLogs = {
      stdout: new RotatingLog(join(logs, "gateway.stdout.log"), 5 * 1024 * 1024, 3),
      stderr: new RotatingLog(join(logs, "gateway.stderr.log"), 5 * 1024 * 1024, 3),
    };
    this.tunnelLog = new RotatingLog(join(logs, "cloudflared.log"), 2 * 1024 * 1024, 1);
    this.hubToken = ensureHubToken(options.appSupportDir);
    this.settings = this.readSettings() ?? { ...DEFAULT_REMOTE_ACCESS_SETTINGS };
  }

  /** Applies the current settings and starts following the settings file. */
  start(): void {
    this.settingsStamp = fileStamp(appSettingsPath(this.options.appSupportDir));
    this.restartStamp = fileStamp(hostRemoteRestartRequestPath(this.options.appSupportDir));
    this.tunnelRestartStamp = fileStamp(hostRemoteQuickTunnelRestartRequestPath(this.options.appSupportDir));
    this.reconcile();
    this.pollTimer = setInterval(() => this.poll(), this.options.pollIntervalMs ?? SETTINGS_POLL_MS);
    this.pollTimer.unref();
  }

  /** Stops the gateway and the tunnel and removes the state file. Called when the Host stops. */
  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = undefined;
    this.options.keepAwake?.(false);
    await Promise.all([this.stopGateway(), this.stopTunnel()]);
    rmSync(hostRemoteAccessStatePath(this.options.appSupportDir), { force: true });
  }

  state(): HostRemoteAccessState {
    const publicUrl = this.publicUrl();
    return {
      version: 1,
      hostPid: this.options.hostPid,
      updatedAt: new Date().toISOString(),
      gateway: this.gatewayState,
      quickTunnel: this.tunnelState,
      ...(publicUrl ? { publicUrl } : {}),
    };
  }

  /** Reads the settings file and the restart requests again; for tests and the poll timer. */
  poll(): void {
    if (this.stopped) return;
    const restartStamp = fileStamp(hostRemoteRestartRequestPath(this.options.appSupportDir));
    const tunnelRestartStamp = fileStamp(hostRemoteQuickTunnelRestartRequestPath(this.options.appSupportDir));
    const settingsStamp = fileStamp(appSettingsPath(this.options.appSupportDir));
    const restartRequested = restartStamp !== this.restartStamp && restartStamp !== "";
    const newTunnelRequested = tunnelRestartStamp !== this.tunnelRestartStamp && tunnelRestartStamp !== "";
    this.restartStamp = restartStamp;
    this.tunnelRestartStamp = tunnelRestartStamp;
    if (newTunnelRequested) this.restartTunnel();
    if (settingsStamp === this.settingsStamp && !restartRequested) return;
    this.settingsStamp = settingsStamp;
    const previous = this.settings;
    const read = this.readSettings();
    if (!read) this.options.log?.("remote access settings unreadable, keeping the last ones");
    this.settings = read ?? previous;
    if (restartRequested) this.restartFailed();
    if (!sameSettings(previous, this.settings)) this.options.log?.("remote access settings changed", { enabled: this.settings.enabled, telegram: this.settings.telegramEnabled, port: this.settings.port, entrance: this.settings.entrance });
    this.reconcile();
  }

  private reconcile(): void {
    if (this.stopped) return;
    const settings = this.settings;
    if (!needsGateway(settings)) {
      void this.stopGateway();
    } else if (!this.gatewayRun) {
      this.startGateway(settings.port);
    } else if (this.gatewayRun.port !== settings.port || this.gatewayRun.web !== settings.enabled) {
      // A new port, or the web channel turned on or off, means a new gateway.
      void this.stopGateway().then(() => this.startGateway(settings.port));
    }
    if (usesQuickTunnel(settings)) this.startTunnel(settings.port);
    else void this.stopTunnel();
    this.publish();
  }

  /** The app's "try again": a failed gateway or tunnel starts now instead of after its backoff. */
  private restartFailed(): void {
    if (this.gatewayRun && this.gatewayState.state === "failed") {
      const port = this.gatewayRun.port;
      void this.stopGateway().then(() => this.startGateway(port));
    }
    if (this.tunnelPort !== undefined && (this.tunnelState.state === "failed" || this.tunnelState.state === "notInstalled")) {
      const port = this.tunnelPort;
      void this.stopTunnel().then(() => this.startTunnel(port));
    }
  }

  /** A new gateway in whatever state it is: a messenger channel that gave up inside a running one starts again only with it. */
  restartGateway(): void {
    const port = this.gatewayRun?.port;
    if (port !== undefined) void this.stopGateway().then(() => this.startGateway(port));
  }

  /**
   * The app found that the temporary address does not reach Picky: a new `cloudflared` run, with a new address, whatever
   * state the tunnel is in. Only on this request, never on a timer: Cloudflare refuses Quick Tunnels asked for too often.
   */
  restartTunnel(): void {
    const port = this.tunnelPort;
    if (port === undefined) return;
    this.options.log?.("quick tunnel restart requested");
    void this.stopTunnel().then(() => this.startTunnel(port));
  }

  /* ----------------------------------------------------------------- */
  /* Gateway                                                            */
  /* ----------------------------------------------------------------- */

  private startGateway(port: number): void {
    if (this.stopped || !needsGateway(this.settings) || this.settings.port !== port) return;
    if (this.gatewayRun?.process) return;
    // The one before may still hold the port, which would be reported as taken.
    const { gatewayLeaving } = this;
    if (gatewayLeaving) {
      void gatewayLeaving.then(() => { if (!this.gatewayRun) this.startGateway(port); });
      return;
    }
    this.gatewayFailures = 0;
    this.gatewayRun = { port, web: this.settings.enabled, portConflict: false };
    this.launchGateway();
  }

  private launchGateway(): void {
    const run = this.gatewayRun;
    if (!run || this.stopped) return;
    this.clearGatewayTimer();
    run.portConflict = false;
    // A retry into a busy port keeps saying so until the gateway listens: no flicker on the settings page, and no
    // keep-awake holder started and stopped on every try.
    const retryingBusyPort = this.gatewayState.state === "failed" && this.gatewayState.reason === "portInUse";
    if (!retryingBusyPort) this.setGatewayState({ state: "starting", port: run.port });
    const launch = this.options.gateway;
    // A gateway entry missing from this runtime cannot be retried into working.
    const entry = launch.args.at(-1);
    if (entry && (entry.endsWith(".js") || entry.endsWith(".ts")) && !existsSync(entry)) {
      this.setGatewayState({ state: "failed", port: run.port, reason: "notBuilt" });
      return;
    }
    let process: RemoteProcess;
    try {
      process = this.spawnProcess({
        command: launch.command,
        args: launch.args,
        env: { ...launch.env, PICKY_GATEWAY_PORT: String(run.port), PICKY_GATEWAY_HUB_TOKEN: this.hubToken, PICKY_GATEWAY_WEB: run.web ? "1" : "0" },
        ...(launch.cwd ? { cwd: launch.cwd } : {}),
        ...(launch.controlKey ? { gatewayControl: { key: launch.controlKey } } : {}),
        logs: this.gatewayLogs,
        onLine: (stream, line) => this.gatewayLine(run, stream, line),
      });
    } catch (error) {
      this.options.log?.("remote gateway spawn failed", { error: error instanceof Error ? error.message : String(error) });
      this.setGatewayState({ state: "failed", port: run.port, reason: "spawnFailed" });
      this.scheduleGatewayRestart(run);
      return;
    }
    run.process = process;
    this.recordGateway(process);
    this.options.log?.("remote gateway started", { port: run.port, pid: process.pid ?? null });
    void process.exited.then(({ code, signal }) => this.gatewayExited(run, process, code, signal));
  }

  private gatewayLine(run: GatewayRun, stream: "stdout" | "stderr", line: string): void {
    if (this.gatewayRun !== run) return;
    if (stream === "stdout") {
      const ready = GATEWAY_READY.exec(line.trim());
      if (ready) {
        this.gatewayFailures = 0;
        // It listens under its final name by now.
        if (run.process) this.recordGateway(run.process);
        this.setGatewayState({ state: "running", port: Number(ready[1]) });
      }
    } else if (GATEWAY_PORT_IN_USE.test(line.trim())) {
      run.portConflict = true;
    }
  }

  private gatewayExited(run: GatewayRun, process: RemoteProcess, code: number | null, signal: NodeJS.Signals | null): void {
    if (this.gatewayRun !== run || run.process !== process) return;
    run.process = undefined;
    this.options.recordGateway?.(undefined);
    this.options.log?.("remote gateway exited", { code, signal });
    if (this.stopped || !needsGateway(this.settings)) {
      this.setGatewayState({ state: "stopped" });
      return;
    }
    if (run.portConflict || code === GATEWAY_PORT_IN_USE_EXIT_STATUS) {
      // Never given up: a gateway the previous Host left exits within a second, and an app that ran its own gateway
      // on the port frees it when it quits, which is exactly when the phone needs this one. The state stays
      // `portInUse` across the tries, so the user still sees what to fix if another program holds the port.
      this.setGatewayState({ state: "failed", port: run.port, reason: "portInUse" });
      this.scheduleGatewayRestart(run, GATEWAY_PORT_IN_USE_RETRY_MS);
      return;
    }
    this.setGatewayState({ state: "failed", port: run.port, reason: "exited", ...(code !== null ? { exitStatus: code } : {}) });
    this.scheduleGatewayRestart(run);
  }

  private hasGatewayProcess(): boolean {
    return this.gatewayRun?.process !== undefined;
  }

  private recordGateway(process: RemoteProcess): void {
    if (process.pid !== undefined && process.controlId !== undefined) this.options.recordGateway?.({ pid: process.pid, controlId: process.controlId });
  }

  private scheduleGatewayRestart(run: GatewayRun, ceilingMs?: number): void {
    if (this.stopped) return;
    const backoff = GATEWAY_RESTART_BACKOFF_MS[Math.min(this.gatewayFailures, GATEWAY_RESTART_BACKOFF_MS.length - 1)] ?? 30_000;
    const exhausted = this.gatewayFailures >= GATEWAY_RESTART_BACKOFF_MS.length;
    const delay = exhausted && ceilingMs !== undefined ? ceilingMs : backoff;
    this.gatewayFailures += 1;
    this.clearGatewayTimer();
    this.gatewayTimer = setTimeout(() => {
      this.gatewayTimer = undefined;
      if (this.gatewayRun === run && !run.process) this.launchGateway();
    }, delay);
    this.gatewayTimer.unref();
  }

  private async stopGateway(): Promise<void> {
    this.clearGatewayTimer();
    const run = this.gatewayRun;
    this.gatewayRun = undefined;
    if (this.gatewayState.state !== "stopped") this.setGatewayState({ state: "stopped" });
    const process = run?.process;
    if (!run || !process) return;
    run.process = undefined;
    const gone = process.terminate();
    const leaving = atMost(gone, GATEWAY_LEAVING_LIMIT_MS).then(() => { if (this.gatewayLeaving === leaving) this.gatewayLeaving = undefined; });
    this.gatewayLeaving = leaving;
    await gone;
    // A new gateway may have been started and recorded during the wait.
    if (!this.hasGatewayProcess()) this.options.recordGateway?.(undefined);
    this.options.log?.("remote gateway stopped", { port: run.port });
  }

  private clearGatewayTimer(): void {
    if (this.gatewayTimer) clearTimeout(this.gatewayTimer);
    this.gatewayTimer = undefined;
  }

  private setGatewayState(state: HostRemoteGatewayState): void {
    this.gatewayState = state;
    this.publish();
  }

  /* ----------------------------------------------------------------- */
  /* Quick tunnel                                                       */
  /* ----------------------------------------------------------------- */

  /** Idempotent for the same port: a running tunnel keeps its address, and a gateway restart does not touch it. */
  private startTunnel(port: number): void {
    // A start deferred behind a stop may meet newer settings: another port, or the tunnel no longer wanted.
    if (this.stopped || !usesQuickTunnel(this.settings) || this.settings.port !== port) return;
    if (this.tunnelPort === port && this.tunnelState.state !== "stopped") return;
    if (this.tunnelPort !== undefined && this.tunnelPort !== port) {
      void this.stopTunnel().then(() => this.startTunnel(port));
      return;
    }
    this.tunnelPort = port;
    this.tunnelFailures = 0;
    this.launchTunnel();
  }

  private launchTunnel(): void {
    const port = this.tunnelPort;
    if (port === undefined || this.stopped) return;
    this.clearTunnelTimer();
    this.stopLeftoverTunnel();
    this.tunnelPendingUrl = undefined;
    this.tunnelLastError = undefined;
    const executable = this.findCloudflared();
    if (!executable) {
      this.setTunnelState({ state: "notInstalled" });
      this.tunnelTimer = setTimeout(() => {
        this.tunnelTimer = undefined;
        if (this.tunnelPort === port && this.tunnelState.state === "notInstalled") this.launchTunnel();
      }, TUNNEL_INSTALL_RECHECK_MS);
      this.tunnelTimer.unref();
      return;
    }
    this.setTunnelState({ state: "starting" });
    let process: RemoteProcess;
    try {
      process = this.spawnProcess({
        command: executable,
        args: cloudflaredQuickTunnelArguments(port, writeQuickTunnelConfig(ensureRemoteDir(this.options.appSupportDir))),
        // A third-party program facing the internet: none of the Host's or the gateway's credentials.
        env: tunnelEnvironment(this.options.gateway.env),
        logs: { stderr: this.tunnelLog },
        onLine: (stream, line) => {
          if (stream === "stderr" && this.tunnelProcess === process) this.tunnelLine(process, line);
        },
      });
    } catch (error) {
      this.setTunnelState({ state: "failed", message: error instanceof Error ? error.message : String(error) });
      this.scheduleTunnelRestart();
      return;
    }
    this.tunnelProcess = process;
    // Only a help for the next start to find a leftover: a failed write must never take the Host down.
    if (process.pid !== undefined) {
      try {
        writeFileSync(this.tunnelPidPath(), `${process.pid}\n`, { mode: 0o600 });
      } catch (error) {
        this.options.log?.("cloudflared pid not written", { error: error instanceof Error ? error.message : String(error) });
      }
    }
    void process.exited.then(({ code }) => this.tunnelExited(process, code));
  }

  private tunnelLine(process: RemoteProcess, line: string): void {
    const url = quickTunnelUrlIn(line);
    if (url) this.tunnelPendingUrl = url;
    const error = tunnelErrorMessage(line);
    if (error) this.tunnelLastError = error;
    if (reportsTunnelGone(line)) {
      // Only a fresh run, with a new address, brings the phone back.
      this.tunnelProcess = undefined;
      void process.terminate().then(() => this.removeTunnelPidFile(process.pid));
      this.setTunnelState({ state: "failed", ...(this.tunnelLastError ? { message: this.tunnelLastError } : {}) });
      this.scheduleTunnelRestart();
      return;
    }
    if (registersTunnelConnection(line) && this.tunnelPendingUrl) {
      this.tunnelFailures = 0;
      if (this.tunnelState.state !== "running" || this.tunnelState.url !== this.tunnelPendingUrl) {
        this.options.log?.("quick tunnel running");
        this.setTunnelState({ state: "running", url: this.tunnelPendingUrl });
      }
    }
  }

  private tunnelExited(process: RemoteProcess, code: number | null): void {
    if (this.tunnelProcess !== process) return;
    this.tunnelProcess = undefined;
    this.removeTunnelPidFile(process.pid);
    if (this.tunnelPort === undefined || this.stopped) {
      this.setTunnelState({ state: "stopped" });
      return;
    }
    this.setTunnelState({ state: "failed", ...(this.tunnelLastError ? { message: this.tunnelLastError } : {}), ...(code !== null ? { exitStatus: code } : {}) });
    this.scheduleTunnelRestart();
  }

  private scheduleTunnelRestart(): void {
    if (this.tunnelPort === undefined || this.stopped) return;
    const delay = TUNNEL_RESTART_BACKOFF_MS[Math.min(this.tunnelFailures, TUNNEL_RESTART_BACKOFF_MS.length - 1)] ?? 30_000;
    this.tunnelFailures += 1;
    this.clearTunnelTimer();
    const port = this.tunnelPort;
    this.tunnelTimer = setTimeout(() => {
      this.tunnelTimer = undefined;
      if (this.tunnelPort === port && !this.tunnelProcess) this.launchTunnel();
    }, delay);
    this.tunnelTimer.unref();
  }

  private async stopTunnel(): Promise<void> {
    this.clearTunnelTimer();
    this.tunnelPort = undefined;
    const process = this.tunnelProcess;
    this.tunnelProcess = undefined;
    if (this.tunnelState.state !== "stopped") this.setTunnelState({ state: "stopped" });
    if (!process) return;
    // After it is gone, so a Host killed meanwhile still finds it next time; a tunnel started again during the wait has
    // written its own pid, which the check leaves in place.
    await process.terminate();
    this.removeTunnelPidFile(process.pid);
  }

  /** Removes the pid file only while it still names this process. */
  private removeTunnelPidFile(pid: number | undefined): void {
    try {
      if (pid !== undefined && readFileSync(this.tunnelPidPath(), "utf8").trim() !== String(pid)) return;
      rmSync(this.tunnelPidPath(), { force: true });
    } catch {
      // Gone already, or not ours to remove.
    }
  }

  private clearTunnelTimer(): void {
    if (this.tunnelTimer) clearTimeout(this.tunnelTimer);
    this.tunnelTimer = undefined;
  }

  private setTunnelState(state: HostRemoteQuickTunnelState): void {
    this.tunnelState = state;
    this.publish();
  }

  private tunnelPidPath(): string {
    return join(remoteDataDir(this.options.appSupportDir), "cloudflared.pid");
  }

  /** A `cloudflared` a crash left behind keeps forwarding to the gateway port; the pid file names it. */
  private stopLeftoverTunnel(): void {
    const path = this.tunnelPidPath();
    let pid: number | undefined;
    try {
      pid = Number(readFileSync(path, "utf8").trim());
      rmSync(path, { force: true });
    } catch {
      return;
    }
    if (!Number.isSafeInteger(pid) || pid <= 0) return;
    if (this.options.stopLeftoverTunnel) this.options.stopLeftoverTunnel(pid);
    else void stopLeftoverCloudflared(pid);
  }

  /* ----------------------------------------------------------------- */
  /* Published state                                                    */
  /* ----------------------------------------------------------------- */

  private publicUrl(): string | undefined {
    const settings = this.settings;
    if (!settings.enabled || settings.entrance !== "cloudflare") return undefined;
    if (settings.cloudflareMode === "custom") return normalizedPublicUrl(settings.cloudflareURL);
    return this.tunnelState.state === "running" ? this.tunnelState.url : undefined;
  }

  private publish(): void {
    if (this.stopped) return;
    const active = this.gatewayState.state === "starting" || this.gatewayState.state === "running";
    this.options.keepAwake?.(needsGateway(this.settings) && this.settings.keepAwake && active);
    try {
      writeStateFile(this.options.appSupportDir, this.state());
    } catch (error) {
      this.options.log?.("remote access state not written", { error: error instanceof Error ? error.message : String(error) });
    }
    this.options.onState?.(this.state());
  }
}

/** Only what a command-line program needs to run; never a Picky token. */
export function tunnelEnvironment(base: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  return programEnvironment(base, platform);
}

function sameSettings(left: RemoteAccessSettings, right: RemoteAccessSettings): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Size and modification time; empty when the file does not exist. */
function fileStamp(path: string): string {
  try {
    const info = statSync(path);
    return `${info.size}:${info.mtimeMs}`;
  } catch {
    return "";
  }
}

function ensureRemoteDir(appSupportDir: string): string {
  const dir = remoteDataDir(appSupportDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // Not ours to fix; the gateway tightens it too.
  }
  return dir;
}

function writeStateFile(appSupportDir: string, state: HostRemoteAccessState): void {
  ensureRemoteDir(appSupportDir);
  const path = hostRemoteAccessStatePath(appSupportDir);
  const temporary = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  renameWithRetrySync(temporary, path);
}

/**
 * The hub token the app presents on the gateway's `/hub`. Made once and kept, so the app connects whenever it starts and
 * a restarted Host's gateway still takes it. Only the Host writes it.
 */
export function ensureHubToken(appSupportDir: string): string {
  const path = hostRemoteHubTokenPath(appSupportDir);
  try {
    const existing = readFileSync(path, "utf8").trim();
    if (existing.length >= 32) return existing;
  } catch {
    // Not made yet.
  }
  ensureRemoteDir(appSupportDir);
  const token = randomBytes(32).toString("base64url");
  const temporary = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(temporary, `${token}\n`, { mode: 0o600 });
  renameWithRetrySync(temporary, path);
  return token;
}

async function atMost(work: Promise<void>, limitMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<void>((resolve) => { timer = setTimeout(resolve, limitMs); });
  await Promise.race([work, limit]);
  clearTimeout(timer);
}
