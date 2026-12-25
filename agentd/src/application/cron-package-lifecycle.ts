import { access, constants, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { cronPackageRefusal } from "../platform/job-scheduler.js";
import { pathFor } from "../platform/paths.js";
import { PiExtensionCommandRunner, type PiExtensionCommandRunResult } from "../runtime/pi-extension-command-runner.js";

const execFileAsync = promisify(execFile);
export const CRON_PACKAGE_SOURCE = "npm:@ryan_nookpi/pi-extension-cron";
export const CRON_LAUNCH_AGENT_LABEL = "dev.pi.cron";
const DEFAULT_PROBE_TIMEOUT_MS = 5_000;

export type CronLifecycleDesiredState = "installed" | "uninstalled";

export interface CronLifecycleProbe {
  isInstalled(input: { plistPath: string; daemonPath: string; piBinaryPath: string; agentDir: string }): Promise<boolean>;
  /** True if launchd or its plist may still own Cron. Unknown state is configured. */
  isConfigured(input: { plistPath: string }): Promise<boolean>;
  /** Checks static plist contents without requiring the service to be loaded. */
  isMatchingPlist(input: { plistPath: string; daemonPath: string; piBinaryPath: string; agentDir: string }): Promise<boolean>;
  isUninstalled(input: { plistPath: string }): Promise<boolean>;
  /** What the plist on disk starts and with which Pi. Undefined when there is no plist or it cannot be read. */
  readPlist(input: { plistPath: string }): Promise<CronLaunchAgentPlist | undefined>;
}

export interface CronLaunchAgentPlist {
  programArguments: string[];
  piBinaryPath?: string;
  agentDir?: string;
}

/**
 * What `moveToBundledPi` did. `notNeeded`: the LaunchAgent already runs a Picky wrapper, or it is not one this Picky set up for
 * this agent directory and package, so it is left alone. `busy`: a job is running (or that could not be told), so nothing changed.
 */
export type CronBundledPiMove =
  | { status: "notNeeded" }
  | { status: "busy" }
  | { status: "moved" }
  | { status: "failed"; message: string };

/** A `running` mark older than this is a leftover of a daemon that died mid-run, not a run: no job runs that long. */
export const CRON_STALE_RUNNING_MS = 60 * 60_000;

export interface CronPackageLifecycleDependencies {
  resolveExtension(source: string): Promise<string>;
  runCommand?: (input: {
    agentDir: string;
    extensionPath: string;
    command: "install" | "uninstall" | "update";
    environment: NodeJS.ProcessEnv;
    timeoutMs?: number;
  }) => Promise<PiExtensionCommandRunResult>;
  probe?: CronLifecycleProbe;
  environment?: NodeJS.ProcessEnv;
  homeDirectory?: () => string;
  isExecutable?: (path: string) => Promise<boolean>;
  platform?: NodeJS.Platform;
}

export interface CronLifecycleResult {
  ok: boolean;
  errorMessage?: string;
}

/** True only for the curated Cron npm identity, with an optional npm version suffix. */
export function isCronPackageSource(source: string): boolean {
  return /^npm:@ryan_nookpi\/pi-extension-cron(?:@[^/]+)?$/.test(source.trim());
}

/**
 * Reconciles Cron's public slash-command lifecycle with durable launchd state.
 * RPC transport acknowledgements are diagnostic only: the requested postcondition
 * is authoritative after an ambiguous child-process result.
 */
export class CronPackageLifecycle {
  constructor(private readonly dependencies: CronPackageLifecycleDependencies) {}

  /** Why this system does without the package (Picky schedules the jobs itself), or undefined. Ask before installing or updating it. */
  unsupportedMessage(): string | undefined {
    return cronPackageRefusal(this.dependencies.platform);
  }

  async reconcile(input: {
    source: string;
    agentDir: string;
    desiredState: CronLifecycleDesiredState;
    forceCommand?: boolean;
  }): Promise<CronLifecycleResult> {
    if (!isCronPackageSource(input.source)) {
      return { ok: false, errorMessage: `Cron lifecycle is unavailable for non-Cron source: ${input.source}` };
    }

    const unsupported = this.unsupportedMessage();
    // No LaunchAgent can be registered there, so a package somebody installed may go, and none is set up.
    if (unsupported) return input.desiredState === "uninstalled" ? { ok: true } : { ok: false, errorMessage: unsupported };

    const environment = this.dependencies.environment ?? process.env;
    const plistPath = this.plistPath();
    if (input.desiredState === "uninstalled") {
      const alreadyUninstalled = await this.isUninstalled(plistPath);
      if (alreadyUninstalled) return { ok: true };
    }

    let extensionPath: string;
    try {
      extensionPath = await this.dependencies.resolveExtension(input.source);
    } catch (error) {
      return { ok: false, errorMessage: `Unable to resolve the installed Cron extension: ${error instanceof Error ? error.message : String(error)}` };
    }
    const daemonPath = this.daemonPath(extensionPath);

    if (input.desiredState === "uninstalled") {
      const run = await this.safeRun({
        agentDir: input.agentDir,
        extensionPath,
        command: "uninstall",
        environment: { ...environment, PI_CODING_AGENT_DIR: input.agentDir },
      });
      const reconciled = await this.isUninstalled(plistPath);
      return reconciled
        ? { ok: true }
        : { ok: false, errorMessage: lifecycleFailureMessage("uninstall", run) };
    }

    const candidates = await this.executablePiCandidates(environment);
    const piBinaryPath = candidates[0];
    if (!piBinaryPath) {
      return { ok: false, errorMessage: "Cron setup could not find Picky's bundled Pi runtime. Relaunch Picky and try again." };
    }
    if (input.forceCommand) {
      // An update must not migrate a working LaunchAgent. One installed before Picky
      // bundled its Pi runtime keeps the user's `pi` until the next explicit setup.
      for (const candidate of candidates) {
        if (await this.isInstalled(plistPath, daemonPath, candidate, input.agentDir)) {
          return await this.updateInstalledRuntime({
            alreadyInstalled: true, plistPath, daemonPath, agentDir: input.agentDir, extensionPath, piBinaryPath: candidate, environment,
          });
        }
      }
      const matchingCandidate = await this.firstMatchingPlistCandidate(plistPath, daemonPath, candidates, input.agentDir);
      return await this.updateInstalledRuntime({
        alreadyInstalled: false,
        plistPath,
        daemonPath,
        agentDir: input.agentDir,
        extensionPath,
        piBinaryPath: matchingCandidate ?? piBinaryPath,
        environment,
      });
    }
    // Setup (re)writes the LaunchAgent, so it always targets the bundled runtime.
    const alreadyInstalled = await this.isInstalled(plistPath, daemonPath, piBinaryPath, input.agentDir);
    if (alreadyInstalled) return { ok: true };
    const run = await this.safeRun({
      agentDir: input.agentDir,
      extensionPath,
      command: "install",
      environment: { ...environment, PI_CODING_AGENT_DIR: input.agentDir, PI_CRON_PI_BIN: piBinaryPath },
    });
    const reconciled = await this.isInstalled(plistPath, daemonPath, piBinaryPath, input.agentDir);
    return reconciled
      ? { ok: true }
      : { ok: false, errorMessage: lifecycleFailureMessage("install", run) };
  }

  /**
   * True when launchd or the plist may already own Cron, whatever it points at. An unknown state counts
   * as configured, so a caller that only wants a first-time setup never rewrites a LaunchAgent it cannot read.
   */
  async isLaunchAgentConfigured(): Promise<boolean> {
    if (this.unsupportedMessage()) return false;
    return await this.probe().isConfigured({ plistPath: this.plistPath() }).catch(() => true);
  }

  /**
   * Moves a LaunchAgent that starts a Pi of the user's own (set up before Picky bundled one) to Picky's wrapper, so its jobs run
   * with Picky's credentials and in a Task worker. `/cron install` boots the daemon out and would end a job mid-run, so it runs
   * only while `jobs.json` shows none running. A job that starts between that read and the bootout is still cut short: the
   * daemon ticks every 30 seconds, and the next schedule runs it again.
   */
  async moveToBundledPi(input: { source: string; agentDir: string; now?: number }): Promise<CronBundledPiMove> {
    if (this.unsupportedMessage()) return { status: "notNeeded" };
    const environment = this.dependencies.environment ?? process.env;
    const wrapper = environment.PICKY_BUNDLED_PI_BIN;
    if (!wrapper || !await (this.dependencies.isExecutable ?? executableFile)(wrapper)) return { status: "notNeeded" };
    const plistPath = this.plistPath();
    const plist = await this.probe().readPlist({ plistPath }).catch(() => undefined);
    // Another build's wrapper (a dev build with its own support folder) counts as moved: two builds must not take turns.
    if (!plist?.piBinaryPath || basename(plist.piBinaryPath) === basename(wrapper)) return { status: "notNeeded" };
    let extensionPath: string;
    try {
      extensionPath = await this.dependencies.resolveExtension(input.source);
    } catch {
      return { status: "notNeeded" };
    }
    const daemonPath = this.daemonPath(extensionPath);
    if (plist.agentDir !== input.agentDir || !plist.programArguments.includes(daemonPath)) return { status: "notNeeded" };
    if (await cronJobsMayBeRunning(input.agentDir, input.now ?? Date.now())) return { status: "busy" };
    const run = await this.safeRun({
      agentDir: input.agentDir,
      extensionPath,
      command: "install",
      environment: { ...environment, PI_CODING_AGENT_DIR: input.agentDir, PI_CRON_PI_BIN: wrapper },
    });
    return await this.isInstalled(plistPath, daemonPath, wrapper, input.agentDir)
      ? { status: "moved" }
      : { status: "failed", message: lifecycleFailureMessage("install", run) };
  }

  private daemonPath(extensionPath: string): string {
    const { dirname, join: joinPath } = pathFor(this.dependencies.platform);
    return joinPath(dirname(extensionPath), "daemon.mjs");
  }

  private plistPath(): string {
    const environment = this.dependencies.environment ?? process.env;
    return environment.PI_CRON_LAUNCHD_PLIST_PATH
      ?? join((this.dependencies.homeDirectory ?? homedir)(), "Library", "LaunchAgents", `${CRON_LAUNCH_AGENT_LABEL}.plist`);
  }

  private async updateInstalledRuntime(input: {
    alreadyInstalled: boolean;
    plistPath: string;
    daemonPath: string;
    agentDir: string;
    extensionPath: string;
    piBinaryPath: string;
    environment: NodeJS.ProcessEnv;
  }): Promise<CronLifecycleResult> {
    // A package update must never use `/cron install`: that bootout/bootstrap cycle
    // can kill an active daemon before its SIGUSR2 drain completes. `update-runtime`
    // leaves a stopped daemon stopped, while safely replacing a manual active daemon.
    // A configured-but-mismatched plist needs an explicit migration because it may
    // still point at another package or agent dir.
    if (!input.alreadyInstalled) {
      const [configured, matchingPlist] = await Promise.all([
        this.probe().isConfigured({ plistPath: input.plistPath }).catch(() => true),
        this.probe().isMatchingPlist({
          plistPath: input.plistPath,
          daemonPath: input.daemonPath,
          piBinaryPath: input.piBinaryPath,
          agentDir: input.agentDir,
        }).catch(() => false),
      ]);
      if (configured && !matchingPlist) {
        return {
          ok: false,
          errorMessage: "Cron update found a LaunchAgent configuration that does not match the updated package or agent directory. Automatic migration is blocked and the running daemon was not changed. Schedule a maintenance window, confirm work has drained, then explicitly reinstall from the updated package.",
        };
      }
    }

    const run = await this.safeRun({
      agentDir: input.agentDir,
      extensionPath: input.extensionPath,
      command: "update",
      // The isolated RPC session must not schedule a detached coordinator that races
      // its awaited `/cron update-runtime` command.
      environment: {
        ...input.environment,
        PI_CODING_AGENT_DIR: input.agentDir,
        PI_CRON_PI_BIN: input.piBinaryPath,
        PI_CRON_SUPPRESS_AUTO_UPGRADE: "1",
        PI_CRON_UPDATE_COMMAND_TIMEOUT_MS: "895000",
      },
      timeoutMs: 900_000,
    });
    return run.ok
      ? { ok: true }
      : { ok: false, errorMessage: lifecycleFailureMessage("update", run) };
  }

  private async safeRun(input: {
    agentDir: string;
    extensionPath: string;
    command: "install" | "uninstall" | "update";
    environment: NodeJS.ProcessEnv;
    timeoutMs?: number;
  }): Promise<PiExtensionCommandRunResult> {
    try {
      return await (this.dependencies.runCommand ?? ((request) => new PiExtensionCommandRunner().run(request)))(input);
    } catch (error) {
      return {
        ok: false,
        errorMessage: error instanceof Error ? error.message : String(error),
        stderr: "",
        notifications: [],
        extensionErrors: [],
      };
    }
  }

  /**
   * Pi executables Cron may run, best first: Picky's bundled wrapper, then a Pi
   * the user configured (kept only so an older LaunchAgent stays updatable).
   */
  private async executablePiCandidates(environment: NodeJS.ProcessEnv): Promise<string[]> {
    const isExecutable = this.dependencies.isExecutable ?? executableFile;
    const paths = [environment.PICKY_BUNDLED_PI_BIN, environment.PICKY_PI_BINARY_PATH ?? environment.PI_CRON_PI_BIN]
      .filter((path): path is string => Boolean(path));
    const executable: string[] = [];
    for (const path of new Set(paths)) {
      if (await isExecutable(path)) executable.push(path);
    }
    return executable;
  }

  private async firstMatchingPlistCandidate(plistPath: string, daemonPath: string, candidates: string[], agentDir: string): Promise<string | undefined> {
    for (const piBinaryPath of candidates) {
      const matches = await this.probe().isMatchingPlist({ plistPath, daemonPath, piBinaryPath, agentDir }).catch(() => false);
      if (matches) return piBinaryPath;
    }
    return undefined;
  }

  private probe(): CronLifecycleProbe {
    return this.dependencies.probe ?? new DefaultCronLifecycleProbe(this.dependencies.environment ?? process.env);
  }

  private async isInstalled(plistPath: string, daemonPath: string, piBinaryPath: string, agentDir: string): Promise<boolean> {
    return await this.probe().isInstalled({ plistPath, daemonPath, piBinaryPath, agentDir }).catch(() => false);
  }

  private async isUninstalled(plistPath: string): Promise<boolean> {
    return await this.probe().isUninstalled({ plistPath }).catch(() => false);
  }
}

export class DefaultCronLifecycleProbe implements CronLifecycleProbe {
  constructor(private readonly environment: NodeJS.ProcessEnv = process.env) {}

  async isInstalled(input: { plistPath: string; daemonPath: string; piBinaryPath: string; agentDir: string }): Promise<boolean> {
    try {
      await access(input.plistPath, constants.F_OK);
      const [programArguments, environmentVariables, launchctl] = await Promise.all([
        plistValue(input.plistPath, "ProgramArguments", this.environment),
        plistValue(input.plistPath, "EnvironmentVariables", this.environment),
        launchctlPrint(this.environment),
      ]);
      return Array.isArray(programArguments)
        && programArguments.includes(input.daemonPath)
        && isExactCronEnvironment(environmentVariables, input)
        && launchctl.loaded
        && launchctlBlockValues(launchctl.output, "arguments").includes(input.daemonPath)
        && launchctlEnvironmentValue(launchctl.output, "PI_CRON_PI_BIN") === input.piBinaryPath
        && launchctlEnvironmentValue(launchctl.output, "PI_CODING_AGENT_DIR") === input.agentDir;
    } catch {
      return false;
    }
  }

  async isConfigured(input: { plistPath: string }): Promise<boolean> {
    const [plist, launchctl] = await Promise.all([
      pathPresence(input.plistPath),
      launchctlPrint(this.environment),
    ]);
    return plist !== "absent" || launchctl.loaded || !launchctl.verified;
  }

  async isMatchingPlist(input: { plistPath: string; daemonPath: string; piBinaryPath: string; agentDir: string }): Promise<boolean> {
    try {
      await access(input.plistPath, constants.F_OK);
      const [programArguments, environmentVariables] = await Promise.all([
        plistValue(input.plistPath, "ProgramArguments", this.environment),
        plistValue(input.plistPath, "EnvironmentVariables", this.environment),
      ]);
      return Array.isArray(programArguments)
        && programArguments.includes(input.daemonPath)
        && isExactCronEnvironment(environmentVariables, input);
    } catch {
      return false;
    }
  }

  async readPlist(input: { plistPath: string }): Promise<CronLaunchAgentPlist | undefined> {
    try {
      await access(input.plistPath, constants.F_OK);
      const [programArguments, environmentVariables] = await Promise.all([
        plistValue(input.plistPath, "ProgramArguments", this.environment),
        plistValue(input.plistPath, "EnvironmentVariables", this.environment),
      ]);
      const env = environmentVariables !== null && typeof environmentVariables === "object" ? environmentVariables as Record<string, unknown> : {};
      return {
        programArguments: Array.isArray(programArguments) ? programArguments.filter((value): value is string => typeof value === "string") : [],
        ...(typeof env.PI_CRON_PI_BIN === "string" ? { piBinaryPath: env.PI_CRON_PI_BIN } : {}),
        ...(typeof env.PI_CODING_AGENT_DIR === "string" ? { agentDir: env.PI_CODING_AGENT_DIR } : {}),
      };
    } catch {
      return undefined;
    }
  }

  async isUninstalled(input: { plistPath: string }): Promise<boolean> {
    const [plistAbsent, loaded] = await Promise.all([
      pathIsExplicitlyAbsent(input.plistPath),
      launchctlPrint(this.environment),
    ]);
    return plistAbsent && loaded.verified && !loaded.loaded;
  }
}

/** True when a job is marked running in the daemon's store, or the store cannot be read. No store means no jobs. */
async function cronJobsMayBeRunning(agentDir: string, now: number): Promise<boolean> {
  let text: string;
  try {
    text = await readFile(join(agentDir, "cron", "jobs.json"), "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
  try {
    const jobs = (JSON.parse(text) as { jobs?: unknown }).jobs;
    if (!Array.isArray(jobs)) return true;
    return jobs.some((job: { running?: unknown; updatedAt?: unknown }) => {
      if (job?.running !== true) return false;
      const markedAt = typeof job.updatedAt === "string" ? Date.parse(job.updatedAt) : Number.NaN;
      return !(now - markedAt > CRON_STALE_RUNNING_MS);
    });
  } catch {
    return true;
  }
}

async function executableFile(path: string): Promise<boolean> {
  try {
    const details = await stat(path);
    if (!details.isFile()) return false;
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function plistValue(plistPath: string, key: "ProgramArguments" | "EnvironmentVariables", environment: NodeJS.ProcessEnv): Promise<unknown> {
  const { stdout } = await execFileAsync(
    environment.PI_CRON_PLUTIL_BIN ?? "/usr/bin/plutil",
    ["-extract", key, "json", "-o", "-", plistPath],
    processOptions(environment),
  );
  return JSON.parse(stdout);
}

async function launchctlPrint(environment: NodeJS.ProcessEnv): Promise<{ loaded: boolean; output: string; verified: boolean }> {
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
  if (uid === undefined) return { loaded: false, output: "", verified: false };
  try {
    const { stdout } = await execFileAsync(
      environment.PI_CRON_LAUNCHCTL_BIN ?? "/bin/launchctl",
      ["print", `gui/${uid}/${CRON_LAUNCH_AGENT_LABEL}`],
      processOptions(environment),
    );
    return { loaded: true, output: stdout, verified: true };
  } catch (error) {
    const failure = error as { code?: unknown; killed?: boolean; signal?: unknown; stderr?: unknown };
    const stderr = typeof failure.stderr === "string" ? failure.stderr : "";
    const verifiedUnloaded = typeof failure.code === "number"
      && failure.killed !== true
      && failure.signal == null
      && /could not find service\b/i.test(stderr);
    return { loaded: false, output: "", verified: verifiedUnloaded };
  }
}

async function pathIsExplicitlyAbsent(path: string): Promise<boolean> {
  return (await pathPresence(path)) === "absent";
}

async function pathPresence(path: string): Promise<"present" | "absent" | "unknown"> {
  try {
    await access(path, constants.F_OK);
    return "present";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "unknown";
  }
}

function launchctlBlockValues(output: string, name: string): string[] {
  const lines = output.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === `${name} = {`);
  if (start < 0) return [];
  const values: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const value = line.trim();
    if (value === "}") return values;
    if (value) values.push(value.replace(/^\d+\s*=\s*/, ""));
  }
  return [];
}

function launchctlEnvironmentValue(output: string, key: string): string | undefined {
  for (const value of launchctlBlockValues(output, "environment")) {
    const separator = value.indexOf("=>");
    if (separator < 0 || value.slice(0, separator).trim() !== key) continue;
    return value.slice(separator + 2).trim();
  }
  return undefined;
}

function processOptions(environment: NodeJS.ProcessEnv): { env: NodeJS.ProcessEnv; timeout: number; killSignal: NodeJS.Signals } {
  const configured = Number(environment.PI_CRON_PROBE_TIMEOUT_MS);
  const timeout = Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_PROBE_TIMEOUT_MS;
  return { env: environment, timeout, killSignal: "SIGKILL" };
}

function isExactCronEnvironment(
  environmentVariables: unknown,
  input: { piBinaryPath: string; agentDir: string },
): boolean {
  return environmentVariables !== null
    && typeof environmentVariables === "object"
    && (environmentVariables as Record<string, unknown>).PI_CRON_PI_BIN === input.piBinaryPath
    && (environmentVariables as Record<string, unknown>).PI_CODING_AGENT_DIR === input.agentDir;
}

function lifecycleFailureMessage(command: "install" | "uninstall" | "update", run: PiExtensionCommandRunResult): string {
  const details = [run.errorMessage, ...run.extensionErrors, ...run.notifications, run.stderr.trim()]
    .filter((value): value is string => Boolean(value))
    .join("; ");
  return `Cron ${command} did not reach its durable launchd postcondition${details ? `: ${details}` : ""}`;
}
