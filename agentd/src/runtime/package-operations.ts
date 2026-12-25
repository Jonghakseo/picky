import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DefaultPackageManager, getAgentDir, SettingsManager, type ProgressEvent } from "@earendil-works/pi-coding-agent";
import type { WebSocket } from "ws";
import { resolveNpmCommand } from "../domain/npm-command.js";
import { windowsNpmCommand } from "../platform/bundled-npm.js";
import { curatedPackageSafetyError } from "../domain/curated-package-safety.js";
import { curatedPackageConflictError, type CuratedPackageConflict } from "../domain/curated-package-resources.js";
import { inspectCuratedPackageConflicts, type CuratedConflictInspectionInput } from "./curated-package-conflicts.js";
import {
  enablePackageExtensions,
  listPluginResources,
  PluginResourceError,
  setPluginResourceEnabled,
  type PluginResource,
  type PluginResourceErrorCode,
  type PluginResourceKind,
} from "./plugin-resources.js";
import type { RuntimeLoadedResources } from "./types.js";
import { logAgentd } from "../local-log.js";
import { CRON_PACKAGE_SOURCE, CronPackageLifecycle, isCronPackageSource, type CronBundledPiMove, type CronLifecycleResult } from "../application/cron-package-lifecycle.js";
import { hostRunsScheduledJobs } from "../platform/job-scheduler.js";
import { cronDirectory, removeStoredCronJob } from "../features/cron-jobs/cron-store.js";
import { loadCronStoreLock, removeCronJob, type CronJobRemovalOutcome } from "../features/cron-jobs/cron-job-store.js";
import { CancellablePackageProcessController, installCancellablePackageCommands } from "../application/package-process-controller.js";

/**
 * Failure kinds the app turns into its own wording. The raw `errorMessage` stays
 * in the event for logs; anything without a code is shown as a generic failure.
 */
export type PackageOperationErrorCode = "duplicate" | "held" | "timeout";

export class PackageOperationError extends Error {
  constructor(readonly code: PackageOperationErrorCode, message: string) {
    super(message);
    this.name = "PackageOperationError";
  }
}

export interface PackageManager {
  installAndPersist(source: string): Promise<void>;
  removeAndPersist(source: string): Promise<boolean>;
  /** `latestVersion` is best effort; absent when the registry lookup is unavailable. */
  checkAvailableUpdates(): Promise<Array<{ source: string; latestVersion?: string }>>;
  update(source: string): Promise<void>;
  resolveInstalledExtension?(source: string): Promise<string>;
  /** Sources of the packages configured in the user's Pi settings (user scope only). */
  listUserPackageSources?(): string[];
  setProgressCallback(callback: ((event: ProgressEvent) => void) | undefined): void;
  /** Waits until package settings changes are durable before completing the request. */
  flush?(): Promise<void>;
  /** Stops external commands and settles the active mutation before the queue is released. */
  cancel?(): Promise<void>;
}

export interface PackageManagerFactoryOptions {
  cwd: string;
  agentDir: string;
}

type PiPackageManagerOptions = ConstructorParameters<typeof DefaultPackageManager>[0];

export interface DefaultPackageManagerDependencies {
  createSettingsManager?: (cwd: string, agentDir?: string) => SettingsManager;
  createPackageManager?: (options: PiPackageManagerOptions) => PackageManager;
  execPath?: string;
  fileExists?: (path: string) => boolean;
  npmCommandRunnerPath?: string;
  npmCommandTimeoutMs?: number;
}

const DEFAULT_NPM_COMMAND_TIMEOUT_MS = 90_000;
const DEFAULT_PACKAGE_OPERATION_TIMEOUT_MS = 110_000;
const DEFAULT_NPM_COMMAND_RUNNER_PATH = fileURLToPath(new URL("../application/npm-command-runner.js", import.meta.url));

/** Creates the Pi package manager with a runtime-only bundled npm fallback. */
export function createDefaultPackageManager(
  options: PackageManagerFactoryOptions,
  dependencies: DefaultPackageManagerDependencies = {},
): PackageManager {
  const settingsManager = (dependencies.createSettingsManager ?? SettingsManager.create)(options.cwd, options.agentDir);
  const execPath = dependencies.execPath ?? process.execPath;
  const fileExists = dependencies.fileExists ?? existsSync;
  const packageManagerSettings = new Proxy(settingsManager, {
    get(target, property) {
      if (property === "getNpmCommand") {
        return () => {
          const configured = target.getNpmCommand();
          const windowsNpm = configured?.length ? undefined : windowsNpmCommand(execPath, { fileExists });
          const command = resolveNpmCommand({
            configured: windowsNpm ?? configured,
            execPath,
            fileExists,
            runnerPath: dependencies.npmCommandRunnerPath ?? DEFAULT_NPM_COMMAND_RUNNER_PATH,
            timeoutMs: dependencies.npmCommandTimeoutMs ?? DEFAULT_NPM_COMMAND_TIMEOUT_MS,
          });
          // The last argument tells Pi which package manager it is; for a command that starts with `node.exe` it is still npm.
          return windowsNpm && command ? [...command.slice(0, -1), "npm"] : command;
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const usesDefaultPackageManager = dependencies.createPackageManager === undefined;
  const packageManager = (dependencies.createPackageManager ?? ((params) => new DefaultPackageManager(params)))({
    ...options,
    settingsManager: packageManagerSettings,
  });
  const processController = usesDefaultPackageManager ? new CancellablePackageProcessController() : undefined;
  if (processController) installCancellablePackageCommands(packageManager as object, processController);

  return {
    installAndPersist: async (packageSource) => {
      const safetyError = curatedPackageSafetyError(packageSource);
      if (safetyError) throw new PackageOperationError("held", safetyError);
      await packageManager.installAndPersist(packageSource);
    },
    removeAndPersist: (packageSource) => packageManager.removeAndPersist(packageSource),
    checkAvailableUpdates: async () => {
      const updates = (await (packageManager as DefaultPackageManager).checkForAvailableUpdates())
        .filter(({ source }) => !curatedPackageSafetyError(source));
      return Promise.all(updates.map(async (update) => ({
        source: update.source,
        latestVersion: await lookupLatestNpmVersion(packageManager, update),
      })));
    },
    update: async (packageSource) => {
      const safetyError = curatedPackageSafetyError(packageSource);
      if (safetyError) throw new PackageOperationError("held", safetyError);
      await (packageManager as DefaultPackageManager).update(packageSource);
    },
    resolveInstalledExtension: (source) => resolveInstalledExtensionPath(packageManager as DefaultPackageManager, source),
    listUserPackageSources: () => (packageManager as DefaultPackageManager).listConfiguredPackages()
      .filter((candidate) => candidate.scope === "user")
      .map((candidate) => candidate.source),
    setProgressCallback: (callback) => packageManager.setProgressCallback(callback),
    cancel: processController ? () => processController.cancelAll() : undefined,
    flush: async () => {
      await settingsManager.flush();
      const errors = settingsManager.drainErrors();
      if (errors.length > 0) {
        throw new Error(errors.map(({ scope, error }) => `Failed to persist ${scope} settings: ${error.message}`).join("; "));
      }
    },
  };
}

/**
 * Pi reports which packages are outdated but not the version they would move to.
 * Its private `getLatestNpmVersion` resolves that with the same npm command and
 * registry configuration as the update check, so the Hub can show `v0.3.0 → v0.3.1`.
 * The seam is guarded: a missing method or failed lookup only drops the version.
 */
async function lookupLatestNpmVersion(
  packageManager: object,
  update: { source: string; type?: string; displayName?: string },
): Promise<string | undefined> {
  const lookup = (packageManager as { getLatestNpmVersion?: (spec: string) => Promise<string> }).getLatestNpmVersion;
  if (typeof lookup !== "function" || update.type !== "npm" || !update.displayName) return undefined;
  // Ranged or pinned sources may not move to the registry's latest version.
  if (update.source !== `npm:${update.displayName}`) return undefined;
  try {
    const version = await lookup.call(packageManager, update.displayName);
    return typeof version === "string" && version.length > 0 ? version : undefined;
  } catch {
    return undefined;
  }
}

type PackageOperation = "install" | "remove" | "update" | "setup";
type PackageOperationEvent =
  | { type: "packageUpdatesAvailable"; commandId: string; sources: string[]; latestVersions?: Record<string, string>; failed?: boolean }
  | { type: "packageConflicts"; commandId: string; conflicts: CuratedPackageConflict[]; failed?: boolean }
  | { type: "packageOperationProgress"; requestId: string; operation: Exclude<PackageOperation, "setup">; source: string; message: string }
  | { type: "packageOperationCompleted"; requestId: string; operation: PackageOperation; source: string; ok: boolean; errorMessage?: string; errorCode?: PackageOperationErrorCode; packageChanged?: boolean }
  | {
    type: "pluginResourceList";
    commandId: string;
    ok: boolean;
    agentDir?: string;
    live: boolean;
    resources: PluginResource[];
    folder?: { path: string; resources: PluginResource[] };
    errorMessage?: string;
  }
  | { type: "pluginResourceOperationCompleted"; requestId: string; resourceId: string; ok: boolean; errorCode?: PluginResourceErrorCode; errorMessage?: string };

type PackageMutationOutcome =
  | { kind: "completed" }
  | { kind: "failed"; error: unknown }
  | { kind: "timedOut"; timeoutMs: number };

export interface CronPackageLifecycleLike {
  reconcile(input: {
    source: string;
    agentDir: string;
    desiredState: "installed" | "uninstalled";
    forceCommand?: boolean;
  }): Promise<CronLifecycleResult>;
  /** Why this system runs the jobs without the package, which is then left as it is. */
  unsupportedMessage?(): string | undefined;
  /** True when a LaunchAgent (or an unknown launchd state) may already own Cron. */
  isLaunchAgentConfigured(): Promise<boolean>;
  /** Moves a LaunchAgent that starts the user's own Pi to Picky's wrapper, only while no job runs. */
  moveToBundledPi(input: { source: string; agentDir: string }): Promise<CronBundledPiMove>;
}

/** What `ensureRequiredCron` found and did. `failed` is retried, and `deferred` (a job was running) sooner. */
export type RequiredCronOutcome =
  | { status: "present" }
  | { status: "moved" }
  | { status: "deferred" }
  | { status: "installed" }
  | { status: "setUp" }
  | { status: "blocked"; message: string }
  | { status: "failed"; message: string };

export const CRON_REQUIRED_REMOVAL_MESSAGE = "Cron is part of Picky and cannot be removed";
export const CRON_REQUIRED_DISABLE_MESSAGE = "Cron is part of Picky and cannot be turned off";
const REQUIRED_CRON_REQUEST_ID = "required-cron";

type CompletedFields = Omit<Extract<PackageOperationEvent, { type: "packageOperationCompleted" }>, "type">;

/** Where one package operation reports to: a client's request, or the daemon's own log. */
interface OperationSink {
  complete(event: CompletedFields): void;
  progress(operation: Exclude<PackageOperation, "setup">, message: string): void;
}

export interface PackageOperationsDependencies {
  createPackageManager?: (options: PackageManagerFactoryOptions) => PackageManager;
  createCronLifecycle?: (packageManager: PackageManager) => CronPackageLifecycleLike;
  getAgentDir?: () => string;
  /** Turns a configured but switched-off Cron extension back on; returns the sources it turned on. */
  enableCronExtension?: (agentDir: string) => Promise<string[]>;
  /** Defaults to the static Pi resource inspection; tests inject resolved owners. */
  inspectConflicts?: (input: CuratedConflictInspectionInput) => Promise<CuratedPackageConflict[]>;
  /** Project scope used for duplicate detection; Pi resolves project skills relative to it. */
  getCwd?: () => string;
  /** What the main agent's live session loaded; absent until that session exists. */
  describeLoadedResources?: () => RuntimeLoadedResources | undefined;
  packageOperationTimeoutMs?: number;
  send(ws: WebSocket, event: PackageOperationEvent): void;
}

/** Serializes package-manager work that mutates the shared Pi agent settings directory. */
export class PackageOperations {
  private chains = new Map<string, Promise<void>>();
  private activeManagers = new Set<PackageManager>();
  private stopping = false;

  constructor(private readonly dependencies: PackageOperationsDependencies) {}

  start(): void {
    this.stopping = false;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    const activeManagers = [...this.activeManagers];
    await Promise.all(activeManagers.map(async (packageManager) => {
      await packageManager.cancel?.().catch((error) => {
        logAgentd("package operation shutdown cancellation failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }));
    await Promise.all([...this.chains.values()].map(async (operation) => {
      await operation.catch(() => {});
    }));
  }

  async runUpdateCheck(ws: WebSocket, commandId: string): Promise<void> {
    const agentDir = (this.dependencies.getAgentDir ?? getAgentDir)();
    await this.enqueue(agentDir, async () => {
      const packageManager = this.createPackageManager(agentDir);
      this.activeManagers.add(packageManager);
      try {
        try {
          const updates = await packageManager.checkAvailableUpdates();
          const latestVersions = Object.fromEntries(updates.flatMap(({ source, latestVersion }) => (
            latestVersion ? [[source, latestVersion] as const] : []
          )));
          this.dependencies.send(ws, {
            type: "packageUpdatesAvailable",
            commandId,
            sources: updates.map(({ source }) => source),
            ...(Object.keys(latestVersions).length > 0 ? { latestVersions } : {}),
          });
        } catch (error) {
          logAgentd("package update check failed", {
            error: error instanceof Error ? error.message : String(error),
          });
          this.dependencies.send(ws, { type: "packageUpdatesAvailable", commandId, sources: [], failed: true });
        }
      } finally {
        this.activeManagers.delete(packageManager);
      }
    });
  }

  /** Reports other owners of the tools/skills that the given curated packages provide. */
  async runConflictInspection(ws: WebSocket, commandId: string, sources: readonly string[]): Promise<void> {
    const agentDir = (this.dependencies.getAgentDir ?? getAgentDir)();
    await this.enqueue(agentDir, async () => {
      try {
        const conflicts = await this.inspectConflicts({ cwd: (this.dependencies.getCwd ?? process.cwd)(), agentDir, sources });
        this.dependencies.send(ws, { type: "packageConflicts", commandId, conflicts });
      } catch (error) {
        logAgentd("package conflict inspection failed", { error: error instanceof Error ? error.message : String(error) });
        this.dependencies.send(ws, { type: "packageConflicts", commandId, conflicts: [], failed: true });
      }
    });
  }

  /**
   * Lists installed extensions and skills. Read-only, so it does not wait behind a package
   * install that may take minutes; a listing taken mid-install simply shows the earlier state.
   */
  async runResourceListing(ws: WebSocket, commandId: string, folder?: string): Promise<void> {
    const agentDir = (this.dependencies.getAgentDir ?? getAgentDir)();
    try {
      const listing = await listPluginResources({ agentDir, folder, loaded: this.dependencies.describeLoadedResources?.() });
      this.dependencies.send(ws, { type: "pluginResourceList", commandId, ok: true, ...listing });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logAgentd("plugin resource listing failed", { error: message });
      this.dependencies.send(ws, { type: "pluginResourceList", commandId, ok: false, live: false, resources: [], errorMessage: message });
    }
  }

  /** Writes Pi settings, so it shares the queue with package mutations for the same directory. */
  async runResourceToggle(ws: WebSocket, requestId: string, kind: PluginResourceKind, resourceId: string, enabled: boolean): Promise<void> {
    if (this.stopping) {
      this.dependencies.send(ws, {
        type: "pluginResourceOperationCompleted", requestId, resourceId, ok: false,
        errorMessage: "Plugin change rejected because the daemon is stopping",
      });
      return;
    }
    if (!enabled && kind === "extension" && resourceId.startsWith("package:") && isCronPackageSource(resourceId.slice("package:".length))) {
      this.dependencies.send(ws, {
        type: "pluginResourceOperationCompleted", requestId, resourceId, ok: false,
        errorMessage: CRON_REQUIRED_DISABLE_MESSAGE,
      });
      return;
    }
    const agentDir = (this.dependencies.getAgentDir ?? getAgentDir)();
    await this.enqueue(agentDir, async () => {
      try {
        await setPluginResourceEnabled({ agentDir, kind, id: resourceId, enabled });
        this.dependencies.send(ws, { type: "pluginResourceOperationCompleted", requestId, resourceId, ok: true });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logAgentd("plugin resource toggle failed", { kind, enabled: enabled ? 1 : 0, error: message });
        this.dependencies.send(ws, {
          type: "pluginResourceOperationCompleted",
          requestId,
          resourceId,
          ok: false,
          errorMessage: message,
          ...(error instanceof PluginResourceError ? { errorCode: error.code } : {}),
        });
      }
    });
  }

  private inspectConflicts(input: CuratedConflictInspectionInput): Promise<CuratedPackageConflict[]> {
    return (this.dependencies.inspectConflicts ?? inspectCuratedPackageConflicts)(input);
  }

  async runOperation(ws: WebSocket, requestId: string, operation: Exclude<PackageOperation, "setup">, source: string): Promise<void> {
    if (operation === "remove" && isCronPackageSource(source)) {
      this.complete(ws, { requestId, operation, source, ok: false, errorMessage: CRON_REQUIRED_REMOVAL_MESSAGE, packageChanged: false });
      return;
    }
    await this.enqueueOperation(ws, requestId, operation, source);
  }

  async runSetup(ws: WebSocket, requestId: string, source: string): Promise<void> {
    await this.enqueueOperation(ws, requestId, "setup", source);
  }

  /**
   * Makes sure the Cron package is installed and has a LaunchAgent, without a client. It runs on the same
   * queue as every other package change. An existing LaunchAgent is rewritten here in one case only: it
   * starts a Pi of the user's own instead of Picky's wrapper, and no job is running (`moveToBundledPi`).
   * Otherwise it is left alone: a reinstall would bootout an active daemon.
   */
  async ensureRequiredCron(): Promise<RequiredCronOutcome> {
    const stopped: RequiredCronOutcome = { status: "failed", message: "The daemon is stopping" };
    if (this.stopping) return stopped;
    const agentDir = (this.dependencies.getAgentDir ?? getAgentDir)();
    let outcome: RequiredCronOutcome | undefined;
    await this.enqueue(agentDir, async () => {
      const packageManager = this.createPackageManager(agentDir);
      this.activeManagers.add(packageManager);
      try {
        outcome = await this.ensureCronUnderQueue(agentDir, packageManager);
      } catch (error) {
        outcome = { status: "failed", message: error instanceof Error ? error.message : String(error) };
      } finally {
        this.activeManagers.delete(packageManager);
      }
    });
    outcome ??= stopped;
    logAgentd("required Cron package check", {
      status: outcome.status,
      ...("message" in outcome ? { error: outcome.message } : {}),
    });
    return outcome;
  }

  private async ensureCronUnderQueue(agentDir: string, packageManager: PackageManager): Promise<RequiredCronOutcome> {
    const source = CRON_PACKAGE_SOURCE;
    if (!packageManager.listUserPackageSources) {
      return { status: "failed", message: "Pi package manager cannot list configured packages" };
    }
    const configured = packageManager.listUserPackageSources().some(isCronPackageSource);
    const lifecycle = this.createCronLifecycle(packageManager);
    if (configured) {
      // Cron could be switched off before it became part of Picky, and the Hub no longer offers that switch.
      const enabled = await (this.dependencies.enableCronExtension
        ?? ((dir: string) => enablePackageExtensions({ agentDir: dir, matches: isCronPackageSource })))(agentDir);
      if (enabled.length > 0) logAgentd("required Cron extension turned back on", { sources: enabled.join(",") });
      if (await lifecycle.isLaunchAgentConfigured()) return await this.moveCronToBundledPi(lifecycle, source, agentDir);
      const result = await lifecycle.reconcile({ source, agentDir, desiredState: "installed" });
      return result.ok
        ? { status: "setUp" }
        : { status: "failed", message: result.errorMessage ?? "Cron setup did not finish" };
    }

    const blocked = await this.installBlock(agentDir, source);
    if (blocked) {
      return blocked.errorCode === "duplicate"
        ? { status: "blocked", message: blocked.errorMessage }
        : { status: "failed", message: blocked.errorMessage };
    }
    // A LaunchAgent left from an earlier install (the package was removed without `/cron uninstall`, or another build or a terminal
    // `pi` set it up) is never set up again here: `/cron install` would boot the running daemon out. Only the package is installed;
    // **Set up** in the Hub moves the LaunchAgent when the user wants it (tools/meeting-spike/tla/RequiredCron.tla).
    if (await lifecycle.isLaunchAgentConfigured()) {
      const installed = await this.runPackageMutation("install", source, packageManager);
      return installed.ok ? { status: "installed" } : { status: "failed", message: installed.errorMessage ?? "Cron install did not finish" };
    }
    let completion: CompletedFields | undefined;
    await this.executeCron({
      complete: (event) => { completion = event; },
      progress: () => {},
    }, REQUIRED_CRON_REQUEST_ID, "install", source, agentDir, packageManager);
    packageManager.setProgressCallback(undefined);
    if (completion?.ok) return { status: "installed" };
    return { status: "failed", message: completion?.errorMessage ?? "Cron install did not finish" };
  }

  private async moveCronToBundledPi(lifecycle: CronPackageLifecycleLike, source: string, agentDir: string): Promise<RequiredCronOutcome> {
    const move = await lifecycle.moveToBundledPi({ source, agentDir });
    if (move.status === "notNeeded") return { status: "present" };
    return move.status === "busy" ? { status: "deferred" } : move;
  }

  /**
   * Fail closed: an inspection error must not let a second copy of a tool or skill load.
   * `errorCode` is `duplicate` only when another package really provides the same tools.
   */
  private installBlock(agentDir: string, source: string): Promise<{ errorMessage: string; errorCode?: "duplicate" } | undefined> {
    return this.inspectConflicts({ cwd: (this.dependencies.getCwd ?? process.cwd)(), agentDir, sources: [source] }).then(
      (conflicts) => {
        const errorMessage = curatedPackageConflictError(conflicts);
        return errorMessage ? { errorMessage, errorCode: "duplicate" as const } : undefined;
      },
      (error: unknown) => ({ errorMessage: `Could not check for duplicate tools or skills: ${error instanceof Error ? error.message : String(error)}` }),
    );
  }

  /**
   * Deletes one Cron job through the installed Cron package's own store lock. It waits behind any
   * package operation on the same agent directory, so a Cron update never swaps the lock module mid-change.
   * Where Picky schedules the jobs itself, there is no package and the store is Picky's.
   */
  async removeCronJob(jobId: string): Promise<CronJobRemovalOutcome> {
    if (this.stopping) throw new Error("Cron job change rejected because the daemon is stopping");
    const agentDir = (this.dependencies.getAgentDir ?? getAgentDir)();
    if (hostRunsScheduledJobs()) return await removeStoredCronJob(cronDirectory(agentDir), jobId);
    let outcome: CronJobRemovalOutcome | undefined;
    await this.enqueue(agentDir, async () => {
      const packageManager = this.createPackageManager(agentDir);
      if (!packageManager.resolveInstalledExtension) throw new Error("Pi package manager cannot find the installed Cron package");
      const extensionPath = await packageManager.resolveInstalledExtension(CRON_PACKAGE_SOURCE);
      const lock = await loadCronStoreLock(dirname(extensionPath));
      outcome = removeCronJob({ cronDir: join(agentDir, "cron"), jobId }, lock);
    });
    if (!outcome) throw new Error("Cron job change rejected because the daemon is stopping");
    return outcome;
  }

  private async enqueueOperation(ws: WebSocket, requestId: string, operation: PackageOperation, source: string): Promise<void> {
    if (this.stopping) {
      this.complete(ws, { requestId, operation, source, ok: false, errorMessage: "Package operation rejected because the daemon is stopping" });
      return;
    }
    const agentDir = (this.dependencies.getAgentDir ?? getAgentDir)();
    await this.enqueue(agentDir, () => this.execute({
      complete: (event) => { this.complete(ws, event); },
      progress: (progressOperation, message) => {
        this.dependencies.send(ws, { type: "packageOperationProgress", requestId, operation: progressOperation, source, message });
      },
    }, requestId, operation, source, agentDir));
  }

  private createPackageManager(agentDir: string): PackageManager {
    const createPackageManager = this.dependencies.createPackageManager ?? createDefaultPackageManager;
    return createPackageManager({ cwd: process.cwd(), agentDir });
  }

  private createCronLifecycle(packageManager: PackageManager): CronPackageLifecycleLike {
    if (this.dependencies.createCronLifecycle) return this.dependencies.createCronLifecycle(packageManager);
    return new CronPackageLifecycle({
      resolveExtension: async (source) => {
        if (!packageManager.resolveInstalledExtension) {
          throw new Error("Pi package manager cannot resolve an existing extension without installation");
        }
        return await packageManager.resolveInstalledExtension(source);
      },
    });
  }

  private async enqueue(agentDir: string, operation: () => Promise<void>): Promise<void> {
    const previous = this.chains.get(agentDir) ?? Promise.resolve();
    const current = previous.catch(() => {}).then(async () => {
      if (this.stopping) return;
      await operation();
    });
    this.chains.set(agentDir, current);
    void current.finally(() => {
      if (this.chains.get(agentDir) === current) this.chains.delete(agentDir);
    }).catch(() => {});
    await current;
  }

  private async execute(sink: OperationSink, requestId: string, operation: PackageOperation, source: string, agentDir: string): Promise<void> {
    const packageManager = this.createPackageManager(agentDir);
    this.activeManagers.add(packageManager);
    if (operation !== "setup") {
      packageManager.setProgressCallback((event) => {
        sink.progress(operation, event.message ?? `${event.action} ${event.source}`);
      });
    }
    try {
      if (operation === "install") {
        const blocked = await this.installBlock(agentDir, source);
        if (blocked) {
          sink.complete({ requestId, operation, source, ok: false, ...blocked, packageChanged: false });
          return;
        }
      }
      if (isCronPackageSource(source)) {
        await this.executeCron(sink, requestId, operation, source, agentDir, packageManager);
      } else if (operation === "setup") {
        sink.complete({ requestId, operation, source, ok: false, errorMessage: "Setup is available only for the curated Cron package", packageChanged: false });
      } else {
        await this.executePackageMutation(sink, requestId, operation, source, packageManager);
      }
    } finally {
      packageManager.setProgressCallback(undefined);
      this.activeManagers.delete(packageManager);
    }
  }

  private async executeCron(
    sink: OperationSink,
    requestId: string,
    operation: PackageOperation,
    source: string,
    agentDir: string,
    packageManager: PackageManager,
  ): Promise<void> {
    const lifecycle = this.createCronLifecycle(packageManager);
    const unsupported = operation === "remove" ? undefined : lifecycle.unsupportedMessage?.();
    if (unsupported) {
      // The jobs run without it, so the button that sets them up has nothing left to do.
      sink.complete({ requestId, operation, source, packageChanged: false, ...(operation === "setup" ? { ok: true } : { ok: false, errorMessage: unsupported }) });
      return;
    }
    if (operation === "setup") {
      const result = await lifecycle.reconcile({ source, agentDir, desiredState: "installed" });
      sink.complete({ requestId, operation, source, ok: result.ok, errorMessage: result.errorMessage, packageChanged: false });
      return;
    }
    if (operation === "remove") {
      sink.complete({ requestId, operation, source, ok: false, errorMessage: CRON_REQUIRED_REMOVAL_MESSAGE, packageChanged: false });
      return;
    }

    const mutationSucceeded = await this.runPackageMutation(operation, source, packageManager, (errorMessage) => {
      sink.complete({ requestId, operation, source, ok: false, errorMessage, errorCode: "timeout" });
    });
    if (!mutationSucceeded.ok) {
      if (!mutationSucceeded.reported) {
        sink.complete({
          requestId,
          operation,
          source,
          ok: false,
          errorMessage: mutationSucceeded.errorMessage,
          ...(mutationSucceeded.errorCode ? { errorCode: mutationSucceeded.errorCode } : {}),
          ...(mutationSucceeded.mutationCompleted ? { packageChanged: true } : {}),
        });
      }
      return;
    }
    const lifecycleResult = await lifecycle.reconcile({
      source,
      agentDir,
      desiredState: "installed",
      ...(operation === "update" ? { forceCommand: true } : {}),
    });
    sink.complete({
      requestId,
      operation,
      source,
      ok: lifecycleResult.ok,
      errorMessage: lifecycleResult.errorMessage,
      packageChanged: true,
    });
  }

  private async executePackageMutation(
    sink: OperationSink,
    requestId: string,
    operation: Exclude<PackageOperation, "setup">,
    source: string,
    packageManager: PackageManager,
    includePackageChanged?: boolean,
  ): Promise<void> {
    const result = await this.runPackageMutation(operation, source, packageManager, (errorMessage) => {
      sink.complete({
        requestId,
        operation,
        source,
        ok: false,
        errorMessage,
        errorCode: "timeout",
        ...(includePackageChanged === undefined ? {} : { packageChanged: false }),
      });
    });
    if (result.reported) return;
    sink.complete({
      requestId,
      operation,
      source,
      ok: result.ok,
      errorMessage: result.errorMessage,
      ...(result.errorCode ? { errorCode: result.errorCode } : {}),
      ...(includePackageChanged === undefined ? {} : { packageChanged: result.ok && includePackageChanged }),
    });
  }

  private async runPackageMutation(
    operation: Exclude<PackageOperation, "setup">,
    source: string,
    packageManager: PackageManager,
    onTimedOut?: (errorMessage: string) => void,
  ): Promise<{ ok: boolean; errorMessage?: string; errorCode?: PackageOperationErrorCode; reported?: boolean; mutationCompleted?: boolean }> {
    const mutation = operation === "install"
      ? packageManager.installAndPersist(source)
      : operation === "remove"
        ? packageManager.removeAndPersist(source).then(() => undefined)
        : packageManager.update(source);
    const outcome = await waitForPackageMutation(mutation, this.dependencies.packageOperationTimeoutMs ?? DEFAULT_PACKAGE_OPERATION_TIMEOUT_MS);
    if (outcome.kind === "timedOut") {
      const errorMessage = `Package operation timed out after ${outcome.timeoutMs}ms`;
      onTimedOut?.(errorMessage);
      await packageManager.cancel?.().catch((error) => {
        logAgentd("package operation cancellation failed", { operation, source, error: error instanceof Error ? error.message : String(error) });
      });
      await mutation.catch(() => {});
      return { ok: false, errorMessage, errorCode: "timeout", reported: onTimedOut !== undefined };
    }
    if (outcome.kind === "failed") {
      const error = outcome.error;
      return {
        ok: false,
        errorMessage: error instanceof Error ? error.message : String(error),
        ...(error instanceof PackageOperationError ? { errorCode: error.code } : {}),
      };
    }
    try {
      await packageManager.flush?.();
      return { ok: true, mutationCompleted: true };
    } catch (error) {
      return {
        ok: false,
        errorMessage: error instanceof Error ? error.message : String(error),
        mutationCompleted: true,
      };
    }
  }

  private complete(ws: WebSocket, event: Omit<Extract<PackageOperationEvent, { type: "packageOperationCompleted" }>, "type">): void {
    // The app shows its own wording; keep the raw npm/lifecycle detail here for diagnosis.
    if (!event.ok) {
      logAgentd("package operation failed", {
        operation: event.operation,
        source: event.source,
        errorCode: event.errorCode ?? "none",
        error: event.errorMessage ?? "unknown",
      });
    }
    this.dependencies.send(ws, {
      type: "packageOperationCompleted",
      ...event,
      ...(event.errorMessage === undefined ? {} : { errorMessage: event.errorMessage }),
      ...(event.packageChanged === undefined ? {} : { packageChanged: event.packageChanged }),
    });
  }
}

async function resolveInstalledExtensionPath(
  packageManager: Pick<DefaultPackageManager, "listConfiguredPackages">,
  source: string,
): Promise<string> {
  if (!isCronPackageSource(source)) throw new Error(`Unsupported existing extension source: ${source}`);
  const configured = packageManager.listConfiguredPackages().filter((candidate) => (
    candidate.scope === "user" && isCronPackageSource(candidate.source)
  ));
  if (configured.length !== 1) {
    throw new Error(`Expected exactly one configured user Cron package, found ${configured.length}`);
  }
  const packageRoot = configured[0]?.installedPath;
  if (!packageRoot || !existsSync(packageRoot)) {
    throw new Error("Configured Cron package files are missing; reinstall the package before setting up its daemon");
  }
  const manifestPath = join(packageRoot, "package.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as { pi?: { extensions?: unknown } };
  const extensions = manifest.pi?.extensions;
  if (!Array.isArray(extensions) || extensions.length !== 1 || typeof extensions[0] !== "string") {
    throw new Error("Installed Cron package must declare exactly one Pi extension entry");
  }
  const extensionPath = resolve(packageRoot, extensions[0]);
  const relativePath = relative(packageRoot, extensionPath);
  if (!relativePath || relativePath.startsWith("..") || isAbsolute(relativePath)) {
    throw new Error("Installed Cron extension entry resolves outside its package directory");
  }
  const details = await stat(extensionPath).catch(() => undefined);
  if (!details?.isFile()) throw new Error("Installed Cron extension entry is missing");
  return extensionPath;
}

async function waitForPackageMutation(mutation: Promise<void>, timeoutMs: number): Promise<PackageMutationOutcome> {
  return await new Promise<PackageMutationOutcome>((resolveOutcome) => {
    let settled = false;
    const finish = (outcome: PackageMutationOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveOutcome(outcome);
    };
    const timer = setTimeout(() => finish({ kind: "timedOut", timeoutMs }), timeoutMs);
    void mutation.then(
      () => finish({ kind: "completed" }),
      (error: unknown) => finish({ kind: "failed", error }),
    );
  });
}
