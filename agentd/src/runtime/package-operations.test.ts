import { hostRunsScheduledJobs } from "../platform/job-scheduler.js";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi, type Mock } from "vitest";
import type { WebSocket } from "ws";
import { CRON_PACKAGE_SOURCE } from "../application/cron-package-lifecycle.js";
import { createDefaultPackageManager, PackageOperations, type CronPackageLifecycleLike, type PackageManager } from "./package-operations.js";

function packageManager(overrides: Partial<PackageManager> = {}): PackageManager {
  return {
    installAndPersist: vi.fn(async () => {}),
    removeAndPersist: vi.fn(async () => true),
    checkAvailableUpdates: vi.fn(async () => []),
    update: vi.fn(async () => {}),
    setProgressCallback: vi.fn(),
    flush: vi.fn(async () => {}),
    resolveInstalledExtension: vi.fn(async () => "/tmp/cron/index.ts"),
    ...overrides,
  };
}

function subject(input: {
  packageManager?: PackageManager;
  reconcile?: Mock<CronPackageLifecycleLike["reconcile"]>;
  launchAgentConfigured?: boolean;
  bundledPiMove?: Awaited<ReturnType<CronPackageLifecycleLike["moveToBundledPi"]>>;
  unsupported?: string;
  enableCronExtension?: ReturnType<typeof vi.fn>;
  inspectConflicts?: () => Promise<never[] | Array<{ source: string; kind: "tool" | "skill"; name: string; owner: string }>>;
} = {}) {
  const events: Array<Record<string, unknown>> = [];
  const manager = input.packageManager ?? packageManager();
  const reconcile = input.reconcile ?? vi.fn<CronPackageLifecycleLike["reconcile"]>(async () => ({ ok: true }));
  const isLaunchAgentConfigured = vi.fn(async () => input.launchAgentConfigured ?? false);
  const enableCronExtension = input.enableCronExtension ?? vi.fn(async () => []);
  const operations = new PackageOperations({
    createPackageManager: () => manager,
    createCronLifecycle: () => ({ reconcile, isLaunchAgentConfigured, unsupportedMessage: () => input.unsupported, moveToBundledPi: async () => input.bundledPiMove ?? { status: "notNeeded" } }),
    getAgentDir: () => "/tmp/picky-agent",
    enableCronExtension: enableCronExtension as never,
    ...(input.inspectConflicts ? { inspectConflicts: input.inspectConflicts as never } : {}),
    send: (_ws, event) => events.push(event),
  });
  operations.start();
  return { operations, events, manager, reconcile, isLaunchAgentConfigured, enableCronExtension };
}

describe("default npm command", () => {
  it("wraps npm in a timeout runner module that exists next to the compiled package operations", () => {
    let captured: { settingsManager: { getNpmCommand(): string[] | undefined } } | undefined;
    createDefaultPackageManager({ cwd: "/tmp", agentDir: "/tmp/unused-runner-agent" }, {
      createSettingsManager: () => SettingsManager.inMemory({}),
      createPackageManager: (options) => {
        captured = options as unknown as typeof captured;
        return packageManager();
      },
    });
    const command = captured?.settingsManager.getNpmCommand() ?? [];
    const runner = command[1] ?? "";
    expect(command[2]).toBe("--timeout-ms");
    // Source runs as .ts under vitest; the packaged app runs the compiled .js sibling.
    expect(existsSync(runner) || existsSync(runner.replace(/\.js$/, ".ts"))).toBe(true);
  });
});

describe("PackageOperations Cron lifecycle sequencing", () => {
  it("installs no Cron package where Picky schedules the jobs itself, and has nothing to set up", async () => {
    const { operations, events, manager, reconcile } = subject({ unsupported: "part of Picky" });
    for (const operation of ["install", "update", "setup"] as const) {
      const requestId = `unsupported-${operation}`;
      if (operation === "setup") await operations.runSetup({} as WebSocket, requestId, CRON_PACKAGE_SOURCE);
      else await operations.runOperation({} as WebSocket, requestId, operation, CRON_PACKAGE_SOURCE);
      expect(events).toContainEqual(expect.objectContaining({
        type: "packageOperationCompleted", requestId, packageChanged: false, ...(operation === "setup" ? { ok: true } : { ok: false, errorMessage: "part of Picky" }),
      }));
    }
    expect(manager.installAndPersist).not.toHaveBeenCalled();
    expect(manager.update).not.toHaveBeenCalled();
    expect(reconcile).not.toHaveBeenCalled();
  });

  it("rejects curated installs and updates pinned before the safety cutover without touching files", async () => {
    const mutations = packageManager();
    const manager = createDefaultPackageManager({ cwd: "/tmp", agentDir: "/tmp/unused-safety-agent" }, {
      createSettingsManager: () => SettingsManager.inMemory({}),
      createPackageManager: () => mutations,
    });
    const { operations, events, reconcile } = subject({ packageManager: manager });
    for (const source of [`${CRON_PACKAGE_SOURCE}@0.3.0`, `${CRON_PACKAGE_SOURCE}@0.3.3`, `${CRON_PACKAGE_SOURCE}@^0.4.0`, "npm:@ryan_nookpi/pi-extension-memory-layer@0.4.0", "npm:@ryan_nookpi/pi-extension-memory-layer@0.5.1"]) {
      for (const operation of ["install", "update"] as const) {
        const requestId = `${operation}-${source}`;
        await operations.runOperation({} as WebSocket, requestId, operation, source);
        expect(events).toContainEqual(expect.objectContaining({ requestId, ok: false, errorCode: "held", errorMessage: expect.stringContaining("predate the memory/cron safety cutover") }));
        expect(events.find((event) => event.requestId === requestId && event.type === "packageOperationCompleted")?.packageChanged).not.toBe(true);
      }
    }
    expect(mutations.installAndPersist).not.toHaveBeenCalled();
    expect(mutations.update).not.toHaveBeenCalled();
    expect(reconcile).not.toHaveBeenCalled();
    await operations.runOperation({} as WebSocket, "unrelated", "install", "npm:@example/plugin");
    expect(mutations.installAndPersist).toHaveBeenCalledWith("npm:@example/plugin");
    for (const source of ["npm:@ryan_nookpi/pi-extension-memory-layer", "npm:@ryan_nookpi/pi-extension-memory-layer@0.6.0"]) {
      await operations.runOperation({} as WebSocket, `verified-${source}`, "install", source);
      expect(mutations.installAndPersist).toHaveBeenCalledWith(source);
    }
  });

  it("offers verified memory/cron updates but hides updates for pre-cutover pinned specs", async () => {
    const manager = createDefaultPackageManager({ cwd: "/tmp", agentDir: "/tmp/unused-safety-agent" }, {
      createSettingsManager: () => SettingsManager.inMemory({}),
      createPackageManager: () => ({
        ...packageManager(),
        checkForAvailableUpdates: async () => [{ source: CRON_PACKAGE_SOURCE }, { source: "npm:@ryan_nookpi/pi-extension-memory-layer" }, { source: "npm:@ryan_nookpi/pi-extension-memory-layer@0.4.0" }, { source: "npm:@example/plugin" }],
      }),
    });
    const { operations, events } = subject({ packageManager: manager });
    await operations.runUpdateCheck({} as WebSocket, "safety-check");
    expect(events).toContainEqual({ type: "packageUpdatesAvailable", commandId: "safety-check", sources: [CRON_PACKAGE_SOURCE, "npm:@ryan_nookpi/pi-extension-memory-layer", "npm:@example/plugin"] });
  });

  // parity: P22-243
  it("reports the registry version for unranged npm updates and omits it when unresolvable", async () => {
    const getLatestNpmVersion = vi.fn(async (name: string) => {
      if (name === "@example/offline") throw new Error("registry unavailable");
      return "0.3.1";
    });
    const manager = createDefaultPackageManager({ cwd: "/tmp", agentDir: "/tmp/unused-version-agent" }, {
      createSettingsManager: () => SettingsManager.inMemory({}),
      createPackageManager: () => ({
        ...packageManager(),
        getLatestNpmVersion,
        checkForAvailableUpdates: async () => [
          { source: "npm:@example/plugin", type: "npm", displayName: "@example/plugin" },
          { source: "npm:@example/ranged@^1.0.0", type: "npm", displayName: "@example/ranged" },
          { source: "npm:@example/offline", type: "npm", displayName: "@example/offline" },
          { source: "git:github.com/example/repo", type: "git", displayName: "repo" },
        ],
      }),
    });
    const { operations, events } = subject({ packageManager: manager });

    await operations.runUpdateCheck({} as WebSocket, "version-check");

    expect(events).toContainEqual({
      type: "packageUpdatesAvailable",
      commandId: "version-check",
      sources: ["npm:@example/plugin", "npm:@example/ranged@^1.0.0", "npm:@example/offline", "git:github.com/example/repo"],
      latestVersions: { "npm:@example/plugin": "0.3.1" },
    });
    expect(getLatestNpmVersion).not.toHaveBeenCalledWith("@example/ranged");
  });

  it("resolves setup only from existing configured package files without installing", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-cron-existing-"));
    const packageRoot = join(root, "npm", "node_modules", "@ryan_nookpi", "pi-extension-cron");
    const installAndPersist = vi.fn(async () => {});
    const settingsManager = SettingsManager.inMemory({ packages: [CRON_PACKAGE_SOURCE] });
    const configuredPackage = {
      source: CRON_PACKAGE_SOURCE,
      scope: "user" as const,
      filtered: false,
      installedPath: packageRoot,
    };
    const manager = createDefaultPackageManager(
      { cwd: root, agentDir: root },
      {
        createSettingsManager: () => settingsManager,
        createPackageManager: () => ({
          installAndPersist,
          removeAndPersist: vi.fn(async () => true),
          checkAvailableUpdates: vi.fn(async () => []),
          update: vi.fn(async () => {}),
          setProgressCallback: vi.fn(),
          listConfiguredPackages: () => [configuredPackage],
        } as PackageManager & { listConfiguredPackages(): typeof configuredPackage[] }),
      },
    );

    try {
      await expect(manager.resolveInstalledExtension!(CRON_PACKAGE_SOURCE)).rejects.toThrow(/files are missing/);
      expect(installAndPersist).not.toHaveBeenCalled();

      await mkdir(packageRoot, { recursive: true });
      await writeFile(join(packageRoot, "package.json"), JSON.stringify({ pi: { extensions: ["./index.ts"] } }));
      await writeFile(join(packageRoot, "index.ts"), "export default function cron() {}\n");
      await expect(manager.resolveInstalledExtension!(CRON_PACKAGE_SOURCE)).resolves.toBe(join(packageRoot, "index.ts"));
      expect(installAndPersist).not.toHaveBeenCalled();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("installs, flushes, then reconciles Cron and marks the package as changed", async () => {
    const { operations, events, manager, reconcile } = subject();

    await operations.runOperation({} as WebSocket, "install-cron", "install", CRON_PACKAGE_SOURCE);

    expect(manager.installAndPersist).toHaveBeenCalledWith(CRON_PACKAGE_SOURCE);
    expect(manager.flush).toHaveBeenCalledOnce();
    expect(reconcile).toHaveBeenCalledWith({ source: CRON_PACKAGE_SOURCE, agentDir: "/tmp/picky-agent", desiredState: "installed" });
    expect(events).toContainEqual(expect.objectContaining({
      type: "packageOperationCompleted", requestId: "install-cron", operation: "install", ok: true, packageChanged: true,
    }));
  });

  it("reports changed Cron package files when settings flush fails before setup", async () => {
    const reconcile = vi.fn();
    const { operations, events } = subject({
      reconcile,
      packageManager: packageManager({ flush: vi.fn(async () => { throw new Error("settings are read-only"); }) }),
    });

    await operations.runOperation({} as WebSocket, "install-flush-failure", "install", CRON_PACKAGE_SOURCE);

    expect(reconcile).not.toHaveBeenCalled();
    expect(events).toContainEqual(expect.objectContaining({
      requestId: "install-flush-failure",
      ok: false,
      packageChanged: true,
      errorMessage: "settings are read-only",
    }));
  });

  // parity: P22-245
  it("reports installed-but-unconfigured Cron as a retryable partial success", async () => {
    const reconcile = vi.fn(async () => ({ ok: false, errorMessage: "launchctl did not load Cron" }));
    const { operations, events, manager } = subject({ reconcile });

    await operations.runOperation({} as WebSocket, "install-partial", "install", CRON_PACKAGE_SOURCE);

    expect(manager.installAndPersist).toHaveBeenCalledOnce();
    expect(events).toContainEqual(expect.objectContaining({
      requestId: "install-partial", ok: false, packageChanged: true, errorMessage: "launchctl did not load Cron",
    }));
  });

  it("reconciles setup without invoking a package mutation", async () => {
    const { operations, events, manager, reconcile } = subject();

    await operations.runSetup({} as WebSocket, "setup-cron", CRON_PACKAGE_SOURCE);

    expect(manager.installAndPersist).not.toHaveBeenCalled();
    expect(manager.update).not.toHaveBeenCalled();
    expect(manager.removeAndPersist).not.toHaveBeenCalled();
    expect(reconcile).toHaveBeenCalledWith({ source: CRON_PACKAGE_SOURCE, agentDir: "/tmp/picky-agent", desiredState: "installed" });
    expect(events).toContainEqual(expect.objectContaining({ requestId: "setup-cron", operation: "setup", ok: true, packageChanged: false }));
  });

  it("reinstalls Cron lifecycle after package updates", async () => {
    const { operations, events, manager, reconcile } = subject();

    await operations.runOperation({} as WebSocket, "update-cron", "update", CRON_PACKAGE_SOURCE);

    expect(manager.update).toHaveBeenCalledWith(CRON_PACKAGE_SOURCE);
    expect(reconcile).toHaveBeenCalledWith({
      source: CRON_PACKAGE_SOURCE,
      agentDir: "/tmp/picky-agent",
      desiredState: "installed",
      forceCommand: true,
    });
    expect(events).toContainEqual(expect.objectContaining({ requestId: "update-cron", ok: true, packageChanged: true }));
  });

  it("keeps the per-agent queue held until Cron lifecycle verification settles", async () => {
    const calls: string[] = [];
    let releaseLifecycle: (() => void) | undefined;
    let markLifecycleStarted: (() => void) | undefined;
    const lifecycleStarted = new Promise<void>((resolve) => { markLifecycleStarted = resolve; });
    const lifecycleGate = new Promise<void>((resolve) => { releaseLifecycle = resolve; });
    const manager = packageManager({
      installAndPersist: vi.fn(async (source: string) => { calls.push(`install:${source}`); }),
    });
    const reconcile = vi.fn(async () => {
      calls.push("lifecycle:start");
      markLifecycleStarted?.();
      await lifecycleGate;
      calls.push("lifecycle:end");
      return { ok: true };
    });
    const { operations } = subject({ packageManager: manager, reconcile });

    const first = operations.runOperation({} as WebSocket, "install-cron-serialized", "install", CRON_PACKAGE_SOURCE);
    await lifecycleStarted;
    const second = operations.runOperation({} as WebSocket, "install-after-cron", "install", "npm:@example/plugin");
    await new Promise<void>((resolve) => { setImmediate(resolve); });

    expect(calls).toEqual([`install:${CRON_PACKAGE_SOURCE}`, "lifecycle:start"]);
    releaseLifecycle?.();
    await Promise.all([first, second]);
    expect(calls).toEqual([
      `install:${CRON_PACKAGE_SOURCE}`,
      "lifecycle:start",
      "lifecycle:end",
      "install:npm:@example/plugin",
    ]);
  });

  // parity: P19-174
  it("reports a stuck package install as a timeout and cancels it", async () => {
    const events: Array<Record<string, unknown>> = [];
    let release: () => void = () => {};
    const cancel = vi.fn(async () => release());
    const manager = packageManager({
      installAndPersist: vi.fn(() => new Promise<void>((resolve) => { release = resolve; })),
      cancel,
    });
    const operations = new PackageOperations({
      createPackageManager: () => manager,
      getAgentDir: () => "/tmp/picky-agent",
      inspectConflicts: async () => [],
      packageOperationTimeoutMs: 20,
      send: (_ws, event) => events.push(event),
    });
    operations.start();

    await operations.runOperation({} as WebSocket, "slow", "install", "npm:@example/plugin");

    expect(events).toContainEqual(expect.objectContaining({ requestId: "slow", ok: false, errorCode: "timeout" }));
    expect(cancel).toHaveBeenCalled();
  });

  it("keeps non-Cron package completion compatible with the existing event shape", async () => {
    const { operations, events } = subject();

    await operations.runOperation({} as WebSocket, "install-other", "install", "npm:@example/plugin");

    expect(events).toContainEqual(expect.objectContaining({ requestId: "install-other", ok: true }));
    expect(events.find((event) => event.requestId === "install-other")).not.toHaveProperty("packageChanged");
  });
});

describe("Required Cron package", () => {
  const conflict = { source: CRON_PACKAGE_SOURCE, kind: "tool" as const, name: "cron", owner: "npm:@example/other-cron" };

  it("installs Cron and sets up its LaunchAgent when the package is missing", async () => {
    const { operations, manager, reconcile } = subject({
      packageManager: packageManager({ listUserPackageSources: () => ["npm:@example/plugin"] }),
      inspectConflicts: async () => [],
    });

    await expect(operations.ensureRequiredCron()).resolves.toEqual({ status: "installed" });

    expect(manager.installAndPersist).toHaveBeenCalledWith(CRON_PACKAGE_SOURCE);
    expect(reconcile).toHaveBeenCalledWith({ source: CRON_PACKAGE_SOURCE, agentDir: "/tmp/picky-agent", desiredState: "installed" });
  });

  it("installs only the package when a LaunchAgent from an earlier install is still configured", async () => {
    const { operations, manager, reconcile } = subject({
      packageManager: packageManager({ listUserPackageSources: () => [] }),
      inspectConflicts: async () => [],
      launchAgentConfigured: true,
    });

    await expect(operations.ensureRequiredCron()).resolves.toEqual({ status: "installed" });

    expect(manager.installAndPersist).toHaveBeenCalledWith(CRON_PACKAGE_SOURCE);
    expect(reconcile).not.toHaveBeenCalled();
  });

  it("does not install Cron when another package already provides its tools", async () => {
    const { operations, manager, reconcile } = subject({
      packageManager: packageManager({ listUserPackageSources: () => [] }),
      inspectConflicts: async () => [conflict],
    });

    const outcome = await operations.ensureRequiredCron();

    expect(outcome.status).toBe("blocked");
    expect(manager.installAndPersist).not.toHaveBeenCalled();
    expect(reconcile).not.toHaveBeenCalled();
  });

  it("reports a failed install as retryable and a failed duplicate check as retryable too", async () => {
    const failing = subject({
      packageManager: packageManager({ listUserPackageSources: () => [], installAndPersist: vi.fn(async () => { throw new Error("offline"); }) }),
      inspectConflicts: async () => [],
    });
    await expect(failing.operations.ensureRequiredCron()).resolves.toEqual({ status: "failed", message: "offline" });
    expect(failing.reconcile).not.toHaveBeenCalled();

    const unknown = subject({
      packageManager: packageManager({ listUserPackageSources: () => [] }),
      inspectConflicts: async () => { throw new Error("resolver crashed"); },
    });
    const outcome = await unknown.operations.ensureRequiredCron();
    expect(outcome.status).toBe("failed");
    expect(unknown.manager.installAndPersist).not.toHaveBeenCalled();
  });

  it("sets up the LaunchAgent when the package is configured but no LaunchAgent exists", async () => {
    const { operations, manager, reconcile } = subject({
      packageManager: packageManager({ listUserPackageSources: () => [`${CRON_PACKAGE_SOURCE}@0.4.1`] }),
      launchAgentConfigured: false,
    });

    await expect(operations.ensureRequiredCron()).resolves.toEqual({ status: "setUp" });

    expect(manager.installAndPersist).not.toHaveBeenCalled();
    expect(reconcile).toHaveBeenCalledWith({ source: CRON_PACKAGE_SOURCE, agentDir: "/tmp/picky-agent", desiredState: "installed" });
  });

  it("reports a LaunchAgent moved to Picky's Pi, and puts the move off while a job runs", async () => {
    const configured = { packageManager: packageManager({ listUserPackageSources: () => [CRON_PACKAGE_SOURCE] }), launchAgentConfigured: true };

    await expect(subject({ ...configured, bundledPiMove: { status: "moved" } }).operations.ensureRequiredCron()).resolves.toEqual({ status: "moved" });
    await expect(subject({ ...configured, bundledPiMove: { status: "busy" } }).operations.ensureRequiredCron()).resolves.toEqual({ status: "deferred" });
    await expect(subject({ ...configured, bundledPiMove: { status: "failed", message: "launchctl refused" } }).operations.ensureRequiredCron())
      .resolves.toEqual({ status: "failed", message: "launchctl refused" });
  });

  it("leaves a configured LaunchAgent alone", async () => {
    const { operations, manager, reconcile } = subject({
      packageManager: packageManager({ listUserPackageSources: () => [CRON_PACKAGE_SOURCE] }),
      launchAgentConfigured: true,
    });

    await expect(operations.ensureRequiredCron()).resolves.toEqual({ status: "present" });

    expect(reconcile).not.toHaveBeenCalled();
    expect(manager.installAndPersist).not.toHaveBeenCalled();
    expect(manager.update).not.toHaveBeenCalled();
  });

  it("turns a switched-off Cron back on and retries when that fails", async () => {
    const enableCronExtension = vi.fn(async () => [CRON_PACKAGE_SOURCE]);
    const { operations } = subject({
      packageManager: packageManager({ listUserPackageSources: () => [CRON_PACKAGE_SOURCE] }),
      launchAgentConfigured: true,
      enableCronExtension,
    });
    await expect(operations.ensureRequiredCron()).resolves.toEqual({ status: "present" });
    expect(enableCronExtension).toHaveBeenCalledWith("/tmp/picky-agent");

    const failing = subject({
      packageManager: packageManager({ listUserPackageSources: () => [CRON_PACKAGE_SOURCE] }),
      launchAgentConfigured: true,
      enableCronExtension: vi.fn(async () => { throw new Error("settings locked"); }),
    });
    await expect(failing.operations.ensureRequiredCron()).resolves.toEqual({ status: "failed", message: "settings locked" });
  });

  it("fails retryably when the LaunchAgent setup does not finish", async () => {
    const { operations } = subject({
      packageManager: packageManager({ listUserPackageSources: () => [CRON_PACKAGE_SOURCE] }),
      reconcile: vi.fn(async () => ({ ok: false, errorMessage: "launchctl did not load Cron" })),
    });

    await expect(operations.ensureRequiredCron()).resolves.toEqual({ status: "failed", message: "launchctl did not load Cron" });
  });

  it("refuses to remove Cron and changes nothing", async () => {
    const { operations, events, manager, reconcile } = subject();

    for (const source of [CRON_PACKAGE_SOURCE, `${CRON_PACKAGE_SOURCE}@0.4.1`]) {
      await operations.runOperation({} as WebSocket, `remove-${source}`, "remove", source);
      expect(events).toContainEqual(expect.objectContaining({
        requestId: `remove-${source}`, operation: "remove", ok: false, packageChanged: false,
        errorMessage: "Cron is part of Picky and cannot be removed",
      }));
    }
    expect(manager.removeAndPersist).not.toHaveBeenCalled();
    expect(reconcile).not.toHaveBeenCalled();
    expect(events.every((event) => event.errorCode === undefined)).toBe(true);
  });

  it("still removes other packages", async () => {
    const { operations, events, manager } = subject();

    await operations.runOperation({} as WebSocket, "remove-other", "remove", "npm:@example/plugin");

    expect(manager.removeAndPersist).toHaveBeenCalledWith("npm:@example/plugin");
    expect(events).toContainEqual(expect.objectContaining({ requestId: "remove-other", ok: true }));
  });

  it("refuses to turn off the Cron extension and leaves Pi settings untouched", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-cron-toggle-"));
    try {
      const events: Array<Record<string, unknown>> = [];
      const operations = new PackageOperations({ getAgentDir: () => root, send: (_ws, event) => events.push(event) });
      operations.start();

      await operations.runResourceToggle({} as WebSocket, "toggle-cron", "extension", `package:${CRON_PACKAGE_SOURCE}`, false);

      expect(events).toEqual([expect.objectContaining({
        type: "pluginResourceOperationCompleted", requestId: "toggle-cron", ok: false,
        errorMessage: "Cron is part of Picky and cannot be turned off",
      })]);
      expect(events[0]).not.toHaveProperty("errorCode");
      expect(existsSync(join(root, "settings.json"))).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("Cron job removal", () => {
  it("deletes the job in Pi's agent directory, with the installed Cron package's own store lock where that package runs the jobs", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-cron-remove-"));
    try {
      const extensionDir = join(root, "pi-extension-cron");
      const agentDir = join(root, "agent");
      await mkdir(extensionDir, { recursive: true });
      await mkdir(join(agentDir, "cron"), { recursive: true });
      // Records which directory the package's lock guarded, as the real lock's owner file would.
      await writeFile(join(extensionDir, "store-lock.mjs"), [
        "import { writeFileSync } from 'node:fs';",
        "export const withStoreLock = (dir, action) => { writeFileSync(dir + '/locked-by-package', '1'); return action(); };",
        "export const writeAtomicFile = (path, content) => writeFileSync(path, content);",
      ].join("\n"));
      await writeFile(join(agentDir, "cron", "jobs.json"), JSON.stringify({ version: 2, jobs: [{ id: "orphan" }, { id: "keep" }], history: [] }));
      const operations = new PackageOperations({
        createPackageManager: () => packageManager({ resolveInstalledExtension: vi.fn(async () => join(extensionDir, "index.ts")) }),
        getAgentDir: () => agentDir,
        send: () => {},
      });
      operations.start();

      await expect(operations.removeCronJob("orphan")).resolves.toEqual({ ok: true });
      expect(existsSync(join(agentDir, "cron", "locked-by-package"))).toBe(!hostRunsScheduledJobs());
      expect(JSON.parse(await readFile(join(agentDir, "cron", "jobs.json"), "utf8")).jobs).toEqual([{ id: "keep" }]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
