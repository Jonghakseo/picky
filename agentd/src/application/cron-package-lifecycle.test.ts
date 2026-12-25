import { chmod, mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CRON_BUILT_IN_MESSAGE } from "../platform/job-scheduler.js";
import { CRON_PACKAGE_SOURCE, CronPackageLifecycle, DefaultCronLifecycleProbe, isCronPackageSource, type CronLifecycleProbe, type CronPackageLifecycleDependencies } from "./cron-package-lifecycle.js";

const extensionPath = "/tmp/cron-package/index.ts";
const piBinary = "/tmp/picky-pi";

function probe(overrides: Partial<CronLifecycleProbe> = {}): CronLifecycleProbe {
  return {
    isInstalled: vi.fn(async () => false),
    isConfigured: vi.fn(async () => false),
    isMatchingPlist: vi.fn(async () => false),
    isUninstalled: vi.fn(async () => false),
    readPlist: vi.fn(async () => undefined),
    ...overrides,
  };
}

type LifecycleOverrides = Omit<Partial<CronPackageLifecycleDependencies>, "resolveExtension"> & {
  resolveExtension?: CronPackageLifecycleDependencies["resolveExtension"];
};

function lifecycle(overrides: LifecycleOverrides = {}) {
  const { resolveExtension, ...rest } = overrides;
  return new CronPackageLifecycle({
    resolveExtension: resolveExtension ?? vi.fn(async () => extensionPath),
    runCommand: vi.fn(async () => ({ ok: true, stderr: "", notifications: [], extensionErrors: [] })),
    probe: probe(),
    environment: { PI_CRON_PI_BIN: piBinary, PI_CRON_LAUNCHD_PLIST_PATH: "/tmp/dev.pi.cron.plist" },
    isExecutable: vi.fn(async () => true),
    platform: "darwin",
    ...rest,
  });
}

describe("CronPackageLifecycle", () => {
  it("recognizes only the curated Cron npm source", () => {
    expect(isCronPackageSource(CRON_PACKAGE_SOURCE)).toBe(true);
    expect(isCronPackageSource("npm:@ryan_nookpi/pi-extension-cron@1.2.3")).toBe(true);
    expect(isCronPackageSource("npm:@ryan_nookpi/pi-extension-memory-layer")).toBe(false);
    expect(isCronPackageSource("npm:@ryan_nookpi/pi-extension-cron/other")).toBe(false);
  });

  it("reports a LaunchAgent as configured from the probe, and unknown state as configured, without running a command", async () => {
    const runCommand = vi.fn();
    const plist = { plistPath: "/tmp/dev.pi.cron.plist" };
    const absent = probe({ isConfigured: vi.fn(async () => false) });
    await expect(lifecycle({ runCommand, probe: absent }).isLaunchAgentConfigured()).resolves.toBe(false);
    expect(absent.isConfigured).toHaveBeenCalledWith(plist);
    await expect(lifecycle({ runCommand, probe: probe({ isConfigured: async () => true }) }).isLaunchAgentConfigured()).resolves.toBe(true);
    await expect(lifecycle({ runCommand, probe: probe({ isConfigured: async () => { throw new Error("launchctl hung"); } }) }).isLaunchAgentConfigured()).resolves.toBe(true);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("runs install with the exact Pi binary and verifies the durable postcondition", async () => {
    let installed = false;
    const isInstalled = vi.fn(async () => installed);
    const runCommand = vi.fn(async (input: { environment: NodeJS.ProcessEnv }) => {
      installed = true;
      expect(input.environment).toMatchObject({ PI_CODING_AGENT_DIR: "/tmp/picky-agent", PI_CRON_PI_BIN: piBinary });
      return { ok: true, stderr: "", notifications: [], extensionErrors: [] };
    });
    const subject = lifecycle({ runCommand, probe: probe({ isInstalled }) });

    await expect(subject.reconcile({ source: CRON_PACKAGE_SOURCE, agentDir: "/tmp/picky-agent", desiredState: "installed" })).resolves.toEqual({ ok: true });
    expect(runCommand).toHaveBeenCalledWith(expect.objectContaining({ extensionPath, command: "install" }));
    expect(isInstalled).toHaveBeenCalledWith({
      plistPath: "/tmp/dev.pi.cron.plist",
      daemonPath: "/tmp/cron-package/daemon.mjs",
      piBinaryPath: piBinary,
      agentDir: "/tmp/picky-agent",
    });
  });

  it("prefers Picky's resolved Pi path over a stale inherited Cron override", async () => {
    let installed = false;
    const runCommand = vi.fn(async (input: { environment: NodeJS.ProcessEnv }) => {
      installed = true;
      expect(input.environment.PI_CRON_PI_BIN).toBe("/tmp/picky-resolved-pi");
      return { ok: true, stderr: "", notifications: [], extensionErrors: [] };
    });
    const isExecutable = vi.fn(async (path: string) => path === "/tmp/picky-resolved-pi");
    const subject = lifecycle({
      environment: {
        PICKY_PI_BINARY_PATH: "/tmp/picky-resolved-pi",
        PI_CRON_PI_BIN: "/tmp/stale-pi",
        PI_CRON_LAUNCHD_PLIST_PATH: "/tmp/dev.pi.cron.plist",
      },
      isExecutable,
      runCommand,
      probe: probe({ isInstalled: async () => installed }),
    });

    await expect(subject.reconcile({ source: CRON_PACKAGE_SOURCE, agentDir: "/tmp/picky-agent", desiredState: "installed" })).resolves.toEqual({ ok: true });
    expect(isExecutable).toHaveBeenCalledWith("/tmp/picky-resolved-pi");
  });

  it("does not rerun install when the exact durable state is already verified", async () => {
    const runCommand = vi.fn();
    const subject = lifecycle({ runCommand, probe: probe({ isInstalled: async () => true }) });

    await expect(subject.reconcile({ source: CRON_PACKAGE_SOURCE, agentDir: "/tmp/picky-agent", desiredState: "installed" })).resolves.toEqual({ ok: true });
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("drains through the update command instead of reinstalling an active daemon", async () => {
    const runCommand = vi.fn(async () => ({ ok: true, stderr: "", notifications: [], extensionErrors: [] }));
    const subject = lifecycle({ runCommand, probe: probe({ isInstalled: async () => true }) });

    await expect(subject.reconcile({
      source: CRON_PACKAGE_SOURCE,
      agentDir: "/tmp/picky-agent",
      desiredState: "installed",
      forceCommand: true,
    })).resolves.toEqual({ ok: true });
    expect(runCommand).toHaveBeenCalledWith(expect.objectContaining({
      command: "update",
      environment: expect.objectContaining({
        PI_CRON_SUPPRESS_AUTO_UPGRADE: "1",
        PI_CRON_UPDATE_COMMAND_TIMEOUT_MS: "895000",
      }),
      timeoutMs: 900_000,
    }));
  });

  it("uses the non-starting update command when a matching LaunchAgent is unloaded", async () => {
    const runCommand = vi.fn(async () => ({ ok: true, stderr: "", notifications: [], extensionErrors: [] }));
    const subject = lifecycle({ runCommand, probe: probe({
      isInstalled: async () => false,
      isConfigured: async () => true,
      isMatchingPlist: async () => true,
    }) });

    await expect(subject.reconcile({
      source: CRON_PACKAGE_SOURCE,
      agentDir: "/tmp/picky-agent",
      desiredState: "installed",
      forceCommand: true,
    })).resolves.toEqual({ ok: true });
    expect(runCommand).toHaveBeenCalledWith(expect.objectContaining({ command: "update" }));
  });

  it("fails closed when an update would migrate an existing LaunchAgent", async () => {
    const runCommand = vi.fn();
    const subject = lifecycle({ runCommand, probe: probe({
      isInstalled: async () => false,
      isConfigured: async () => true,
      isMatchingPlist: async () => false,
    }) });

    await expect(subject.reconcile({
      source: CRON_PACKAGE_SOURCE,
      agentDir: "/tmp/picky-agent",
      desiredState: "installed",
      forceCommand: true,
    })).resolves.toMatchObject({
      ok: false,
      errorMessage: expect.stringContaining("Automatic migration is blocked"),
    });
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("reports a visible lifecycle failure when no executable Pi path is available", async () => {
    const runCommand = vi.fn();
    const subject = lifecycle({ environment: {}, runCommand });

    await expect(subject.reconcile({ source: CRON_PACKAGE_SOURCE, agentDir: "/tmp/picky-agent", desiredState: "installed" })).resolves.toMatchObject({
      ok: false,
      errorMessage: "Cron setup could not find Picky's bundled Pi runtime. Relaunch Picky and try again.",
    });
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("sets Cron up on Picky's bundled Pi even when the user also has a Pi installed", async () => {
    let installed = false;
    const runCommand = vi.fn(async (input: { environment: NodeJS.ProcessEnv }) => {
      installed = true;
      expect(input.environment.PI_CRON_PI_BIN).toBe("/tmp/app-support/bin/picky-pi");
      return { ok: true, stderr: "", notifications: [], extensionErrors: [] };
    });
    const subject = lifecycle({
      environment: {
        PICKY_BUNDLED_PI_BIN: "/tmp/app-support/bin/picky-pi",
        PICKY_PI_BINARY_PATH: "/opt/homebrew/bin/pi",
        PI_CRON_LAUNCHD_PLIST_PATH: "/tmp/dev.pi.cron.plist",
      },
      runCommand,
      probe: probe({ isInstalled: async (input) => installed && input.piBinaryPath === "/tmp/app-support/bin/picky-pi" }),
    });

    await expect(subject.reconcile({ source: CRON_PACKAGE_SOURCE, agentDir: "/tmp/picky-agent", desiredState: "installed" })).resolves.toEqual({ ok: true });
    expect(runCommand).toHaveBeenCalledWith(expect.objectContaining({ command: "install" }));
  });

  it("sets Cron up without any user-installed Pi", async () => {
    const runCommand = vi.fn(async () => ({ ok: true, stderr: "", notifications: [], extensionErrors: [] }));
    let installed = false;
    runCommand.mockImplementation(async () => { installed = true; return { ok: true, stderr: "", notifications: [], extensionErrors: [] }; });
    const subject = lifecycle({
      environment: { PICKY_BUNDLED_PI_BIN: "/tmp/app-support/bin/picky-pi", PI_CRON_LAUNCHD_PLIST_PATH: "/tmp/dev.pi.cron.plist" },
      isExecutable: vi.fn(async (path: string) => path === "/tmp/app-support/bin/picky-pi"),
      runCommand,
      probe: probe({ isInstalled: async () => installed }),
    });

    await expect(subject.reconcile({ source: CRON_PACKAGE_SOURCE, agentDir: "/tmp/picky-agent", desiredState: "installed" })).resolves.toEqual({ ok: true });
  });

  it("updates a LaunchAgent that still runs the user's Pi instead of blocking it as a migration", async () => {
    const runCommand = vi.fn(async (input: { command: string; environment: NodeJS.ProcessEnv }) => {
      expect(input.command).toBe("update");
      expect(input.environment.PI_CRON_PI_BIN).toBe("/opt/homebrew/bin/pi");
      return { ok: true, stderr: "", notifications: [], extensionErrors: [] };
    });
    const subject = lifecycle({
      environment: {
        PICKY_BUNDLED_PI_BIN: "/tmp/app-support/bin/picky-pi",
        PICKY_PI_BINARY_PATH: "/opt/homebrew/bin/pi",
        PI_CRON_LAUNCHD_PLIST_PATH: "/tmp/dev.pi.cron.plist",
      },
      runCommand,
      probe: probe({ isInstalled: async (input) => input.piBinaryPath === "/opt/homebrew/bin/pi" }),
    });

    await expect(subject.reconcile({
      source: CRON_PACKAGE_SOURCE, agentDir: "/tmp/picky-agent", desiredState: "installed", forceCommand: true,
    })).resolves.toEqual({ ok: true });
    expect(runCommand).toHaveBeenCalledTimes(1);
  });

  it("accepts the desired durable state after an ambiguous RPC acknowledgement loss", async () => {
    let installed = false;
    const runCommand = vi.fn(async () => {
      installed = true;
      return { ok: false, errorMessage: "stdin closed", stderr: "", notifications: ["installed"], extensionErrors: [] };
    });
    const subject = lifecycle({ runCommand, probe: probe({ isInstalled: async () => installed }) });

    await expect(subject.reconcile({ source: CRON_PACKAGE_SOURCE, agentDir: "/tmp/picky-agent", desiredState: "installed" })).resolves.toEqual({ ok: true });
  });

  it("does not resolve or run Cron when plist absence and launchctl unload are already verified", async () => {
    const resolveExtension = vi.fn();
    const runCommand = vi.fn();
    const subject = lifecycle({ resolveExtension, runCommand, probe: probe({ isUninstalled: async () => true }) });

    await expect(subject.reconcile({ source: CRON_PACKAGE_SOURCE, agentDir: "/tmp/picky-agent", desiredState: "uninstalled" })).resolves.toEqual({ ok: true });
    expect(resolveExtension).not.toHaveBeenCalled();
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("keeps failure visible when uninstall cannot reach the durable unloaded state", async () => {
    const runCommand = vi.fn(async () => ({ ok: true, stderr: "", notifications: [], extensionErrors: [] }));
    const subject = lifecycle({ runCommand, probe: probe({ isUninstalled: async () => false }) });

    await expect(subject.reconcile({ source: CRON_PACKAGE_SOURCE, agentDir: "/tmp/picky-agent", desiredState: "uninstalled" })).resolves.toMatchObject({
      ok: false,
      errorMessage: expect.stringContaining("Cron uninstall did not reach its durable launchd postcondition"),
    });
    expect(runCommand).toHaveBeenCalledWith(expect.objectContaining({ command: "uninstall" }));
  });

  // The probe reads launchd's state for a numeric uid through shell scripts that stand in for plutil and launchctl.
  it.runIf(process.platform !== "win32")("verifies plist contents and loaded state through hermetic command overrides", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-cron-probe-"));
    const plistPath = join(root, "dev.pi.cron.plist");
    const plutilPath = join(root, "plutil");
    const launchctlPath = join(root, "launchctl");
    await writeFile(plistPath, "temporary plist fixture");
    await writeFile(plutilPath, `#!/bin/sh
case "$2" in
  ProgramArguments) printf '%s\\n' '["/usr/bin/node","/tmp/cron/daemon.mjs"]' ;;
  EnvironmentVariables) printf '%s\\n' '{"PI_CRON_PI_BIN":"/tmp/picky-pi","PI_CODING_AGENT_DIR":"/tmp/picky-agent"}' ;;
  *) exit 2 ;;
esac
`);
    await writeFile(launchctlPath, `#!/bin/sh
if [ "\${PICKY_TEST_LAUNCHCTL_EXIT:-0}" -ne 0 ]; then
  if [ "\${PICKY_TEST_LAUNCHCTL_MISSING:-0}" -eq 1 ]; then
    printf '%s\n' 'Could not find service "dev.pi.cron" in domain for user' >&2
  else
    printf '%s\n' 'launchctl unavailable' >&2
  fi
  exit "$PICKY_TEST_LAUNCHCTL_EXIT"
fi
printf 'arguments = {\\n\\t%s\\n}\\nenvironment = {\\n\\tPI_CRON_PI_BIN => %s\\n\\tPI_CODING_AGENT_DIR => %s\\n}\\n' "\${PICKY_TEST_LOADED_DAEMON:-/tmp/cron/daemon.mjs}" "\${PICKY_TEST_LOADED_PI:-/tmp/picky-pi}" "\${PICKY_TEST_LOADED_AGENT_DIR:-/tmp/picky-agent}"
`);
    await Promise.all([chmod(plutilPath, 0o755), chmod(launchctlPath, 0o755)]);

    try {
      const loadedProbe = new DefaultCronLifecycleProbe({
        PI_CRON_PLUTIL_BIN: plutilPath,
        PI_CRON_LAUNCHCTL_BIN: launchctlPath,
        PICKY_TEST_LAUNCHCTL_EXIT: "0",
      });
      const exactConfiguration = {
        plistPath,
        daemonPath: "/tmp/cron/daemon.mjs",
        piBinaryPath: "/tmp/picky-pi",
        agentDir: "/tmp/picky-agent",
      };
      await expect(loadedProbe.isInstalled(exactConfiguration)).resolves.toBe(true);
      await expect(loadedProbe.isMatchingPlist(exactConfiguration)).resolves.toBe(true);
      await expect(loadedProbe.isConfigured({ plistPath })).resolves.toBe(true);
      await expect(loadedProbe.isInstalled({
        plistPath,
        daemonPath: "/tmp/cron/daemon.mjs",
        piBinaryPath: "/tmp/other-pi",
        agentDir: "/tmp/picky-agent",
      })).resolves.toBe(false);
      const matchingUnloadedProbe = new DefaultCronLifecycleProbe({
        PI_CRON_PLUTIL_BIN: plutilPath,
        PI_CRON_LAUNCHCTL_BIN: launchctlPath,
        PICKY_TEST_LAUNCHCTL_EXIT: "1",
        PICKY_TEST_LAUNCHCTL_MISSING: "1",
      });
      await expect(matchingUnloadedProbe.isInstalled(exactConfiguration)).resolves.toBe(false);
      await expect(matchingUnloadedProbe.isMatchingPlist(exactConfiguration)).resolves.toBe(true);
      await expect(matchingUnloadedProbe.isConfigured({ plistPath })).resolves.toBe(true);
      const staleLoadedProbe = new DefaultCronLifecycleProbe({
        PI_CRON_PLUTIL_BIN: plutilPath,
        PI_CRON_LAUNCHCTL_BIN: launchctlPath,
        PICKY_TEST_LAUNCHCTL_EXIT: "0",
        PICKY_TEST_LOADED_DAEMON: "/tmp/cron/daemon.mjs.backup",
        PICKY_TEST_LOADED_PI: "/tmp/picky-pi.backup",
      });
      await expect(staleLoadedProbe.isInstalled({
        plistPath,
        daemonPath: "/tmp/cron/daemon.mjs",
        piBinaryPath: "/tmp/picky-pi",
        agentDir: "/tmp/picky-agent",
      })).resolves.toBe(false);
      await expect(staleLoadedProbe.isMatchingPlist(exactConfiguration)).resolves.toBe(true);

      await unlink(plistPath);
      // A loaded service without a plist is still an active configuration and must
      // block automatic migration. An unknown launchctl failure is also unsafe.
      await expect(loadedProbe.isConfigured({ plistPath })).resolves.toBe(true);
      const unloadedProbe = new DefaultCronLifecycleProbe({
        PI_CRON_PLUTIL_BIN: plutilPath,
        PI_CRON_LAUNCHCTL_BIN: launchctlPath,
        PICKY_TEST_LAUNCHCTL_EXIT: "1",
        PICKY_TEST_LAUNCHCTL_MISSING: "1",
      });
      await expect(unloadedProbe.isUninstalled({ plistPath })).resolves.toBe(true);
      await expect(unloadedProbe.isConfigured({ plistPath })).resolves.toBe(false);
      await expect(loadedProbe.isUninstalled({ plistPath })).resolves.toBe(false);
      const genericFailureProbe = new DefaultCronLifecycleProbe({
        PI_CRON_PLUTIL_BIN: plutilPath,
        PI_CRON_LAUNCHCTL_BIN: launchctlPath,
        PICKY_TEST_LAUNCHCTL_EXIT: "1",
      });
      await expect(genericFailureProbe.isUninstalled({ plistPath })).resolves.toBe(false);
      await expect(genericFailureProbe.isConfigured({ plistPath })).resolves.toBe(true);
      const unverifiedProbe = new DefaultCronLifecycleProbe({
        PI_CRON_PLUTIL_BIN: plutilPath,
        PI_CRON_LAUNCHCTL_BIN: join(root, "missing-launchctl"),
        PI_CRON_PROBE_TIMEOUT_MS: "10",
      });
      await expect(unverifiedProbe.isUninstalled({ plistPath })).resolves.toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects a non-Cron source before resolving any extension", async () => {
    const resolveExtension = vi.fn();
    const subject = lifecycle({ resolveExtension });

    await expect(subject.reconcile({ source: "npm:@example/plugin", agentDir: "/tmp/picky-agent", desiredState: "installed" })).resolves.toMatchObject({ ok: false });
    expect(resolveExtension).not.toHaveBeenCalled();
  });
});

describe("Cron where Picky is the scheduler (Windows)", () => {
  function unsupported() {
    const runCommand = vi.fn();
    const resolveExtension = vi.fn();
    const probes = probe({ isConfigured: vi.fn(async () => true), readPlist: vi.fn(async () => ({ programArguments: [], piBinaryPath: "C:\\pi.cmd" })) });
    return { runCommand, resolveExtension, probes, subject: lifecycle({ platform: "win32", runCommand, resolveExtension, probe: probes }) };
  }

  it("says there is no package to install, before it looks for launchd or runs anything", async () => {
    const { runCommand, resolveExtension, probes, subject } = unsupported();
    for (const forceCommand of [false, true]) {
      await expect(subject.reconcile({ source: CRON_PACKAGE_SOURCE, agentDir: "C:\\agent", desiredState: "installed", forceCommand }))
        .resolves.toEqual({ ok: false, errorMessage: CRON_BUILT_IN_MESSAGE });
    }
    expect(subject.unsupportedMessage()).toBe(CRON_BUILT_IN_MESSAGE);
    expect(resolveExtension).not.toHaveBeenCalled();
    expect(runCommand).not.toHaveBeenCalled();
    expect(probes.isConfigured).not.toHaveBeenCalled();
  });

  it("has nothing registered: an uninstall succeeds, nothing is configured, and nothing moves", async () => {
    const { runCommand, subject } = unsupported();
    await expect(subject.reconcile({ source: CRON_PACKAGE_SOURCE, agentDir: "C:\\agent", desiredState: "uninstalled" })).resolves.toEqual({ ok: true });
    await expect(subject.isLaunchAgentConfigured()).resolves.toBe(false);
    await expect(subject.moveToBundledPi({ source: CRON_PACKAGE_SOURCE, agentDir: "C:\\agent" })).resolves.toEqual({ status: "notNeeded" });
    expect(runCommand).not.toHaveBeenCalled();
  });
});

describe("moving a LaunchAgent from the user's Pi to Picky's wrapper", () => {
  const wrapper = "/support/bin/picky-pi";
  const daemonPath = "/tmp/cron-package/daemon.mjs";
  const now = Date.parse("2026-11-16T10:00:00.000Z");

  /** An agent directory whose Cron store holds `jobs`, and a LaunchAgent that starts `piBinaryPath` for it. */
  async function setUp(options: { jobs?: unknown[] | "unreadable" | "none"; piBinaryPath?: string; agentDir?: string; programArguments?: string[]; installed?: boolean } = {}) {
    const agentDir = await mkdtemp(join(tmpdir(), "picky-cron-move-"));
    if (options.jobs !== "none") {
      await mkdir(join(agentDir, "cron"), { recursive: true });
      await writeFile(join(agentDir, "cron", "jobs.json"), options.jobs === "unreadable" ? "{ half a file" : JSON.stringify({ version: 2, jobs: options.jobs ?? [], history: [] }));
    }
    const runCommand = vi.fn(async () => ({ ok: true, stderr: "", notifications: [], extensionErrors: [] }));
    const subject = lifecycle({
      runCommand,
      environment: { PICKY_BUNDLED_PI_BIN: wrapper, PI_CRON_LAUNCHD_PLIST_PATH: "/tmp/dev.pi.cron.plist" },
      probe: probe({
        readPlist: async () => ({ programArguments: options.programArguments ?? ["/node", daemonPath], piBinaryPath: options.piBinaryPath ?? "/usr/local/bin/pi", agentDir: options.agentDir ?? agentDir }),
        isInstalled: async (input) => (options.installed ?? true) && input.piBinaryPath === wrapper,
      }),
    });
    const move = async () => {
      try {
        return await subject.moveToBundledPi({ source: CRON_PACKAGE_SOURCE, agentDir, now });
      } finally {
        await rm(agentDir, { recursive: true, force: true });
      }
    };
    return { agentDir, runCommand, move };
  }

  it("reinstalls the LaunchAgent with the wrapper while no job is running", async () => {
    const { agentDir, runCommand, move } = await setUp({ jobs: [{ id: "daily-backup", running: false }, { id: "old" }] });

    await expect(move()).resolves.toEqual({ status: "moved" });

    expect(runCommand).toHaveBeenCalledTimes(1);
    expect(runCommand).toHaveBeenCalledWith(expect.objectContaining({
      command: "install",
      environment: expect.objectContaining({ PI_CRON_PI_BIN: wrapper, PI_CODING_AGENT_DIR: agentDir }),
    }));
  });

  it("changes nothing while a job is running, or when the store cannot be read", async () => {
    const running = await setUp({ jobs: [{ id: "daily-backup", running: true, updatedAt: "2026-11-16T09:58:00.000Z" }] });
    await expect(running.move()).resolves.toEqual({ status: "busy" });
    expect(running.runCommand).not.toHaveBeenCalled();

    const unreadable = await setUp({ jobs: "unreadable" });
    await expect(unreadable.move()).resolves.toEqual({ status: "busy" });
    expect(unreadable.runCommand).not.toHaveBeenCalled();
  });

  it("does not wait for a running mark a dead daemon left behind, and moves when there is no store yet", async () => {
    const stale = await setUp({ jobs: [{ id: "daily-backup", running: true, updatedAt: "2026-11-15T01:00:00.000Z" }] });
    await expect(stale.move()).resolves.toEqual({ status: "moved" });

    const empty = await setUp({ jobs: "none" });
    await expect(empty.move()).resolves.toEqual({ status: "moved" });
  });

  it("leaves alone a LaunchAgent that already starts a Picky wrapper, another agent directory's, or another package's", async () => {
    for (const options of [
      { piBinaryPath: wrapper },
      // A dev build's wrapper under its own support folder.
      { piBinaryPath: "/dev-support/bin/picky-pi" },
      { agentDir: "/Users/me/other-agent" },
      { programArguments: ["/node", "/somewhere/else/daemon.mjs"] },
    ]) {
      const { runCommand, move } = await setUp(options);
      await expect(move()).resolves.toEqual({ status: "notNeeded" });
      expect(runCommand).not.toHaveBeenCalled();
    }
  });

  it("reports a failure when launchd does not end up running the wrapper", async () => {
    const { move } = await setUp({ installed: false });
    await expect(move()).resolves.toMatchObject({ status: "failed" });
  });
});
