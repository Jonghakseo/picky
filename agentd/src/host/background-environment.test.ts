import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { appSettingsPath, buildBackgroundLaunchEnvironment, piAgentDir, readAppLaunchSettings } from "./background-environment.js";

const home = "/Users/someone";
const launchd: NodeJS.ProcessEnv = { HOME: home, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", PICKY_HOST_LIFETIME: "background" };

function build(settings: Parameters<typeof buildBackgroundLaunchEnvironment>[0]["settings"], env: NodeJS.ProcessEnv = launchd, executables: string[] = []) {
  return buildBackgroundLaunchEnvironment({
    env, appSupportDir: "/support", token: "t".repeat(43), settings, build: { buildId: "0.21.0+812.abc", appVersion: "0.21.0" }, homeDir: home, platform: "darwin",
    isExecutableFile: (file) => executables.includes(file),
  });
}

describe("a background Host's launch environment", () => {
  // parity: P21-050, P19-190, P19-192
  it("is what the app passed for a Host it started, from the app's settings", () => {
    const env = build({
      defaultCwd: "~/work", piCodingAgentDir: "~/custom-pi", mainAgentThinkingLevel: "high", mainAgentModelPattern: " opus ",
      pickleAgentModelPattern: "sonnet", pickleAgentThinkingLevel: "low", mainAgentDisplayName: "Jun", archivedPickleAutoDeleteEnabled: false,
    }, launchd, [`${home}/custom-pi/bin/pi`]);
    expect(env).toMatchObject({
      PICKY_AGENTD_TOKEN: "t".repeat(43),
      PICKY_APP_SUPPORT_DIR: "/support",
      PICKY_APP_VERSION: "0.21.0",
      PICKY_AGENTD_MODE: "primary",
      PICKY_AGENTD_PORT: "17631",
      PICKY_DEFAULT_CWD: `${home}/work`,
      PICKY_MAIN_AGENT_CWD: `${home}/work`,
      PICKY_MAIN_AGENT_THINKING_LEVEL: "high",
      PICKY_MAIN_AGENT_MODEL: "opus",
      PICKY_PICKLE_MODEL: "sonnet",
      PICKY_PICKLE_THINKING_LEVEL: "low",
      PICKY_MAIN_AGENT_DISPLAY_NAME: "Jun",
      PICKY_ARCHIVED_PICKLE_AUTO_DELETE: "0",
      PI_CODING_AGENT_DIR: `${home}/custom-pi`,
      PICKY_PI_BINARY_PATH: `${home}/custom-pi/bin/pi`,
    });
    // The app's fallbacks follow what PATH held, and Pi's bin comes first.
    expect(env.PATH).toBe(`${home}/custom-pi/bin:/usr/bin:/bin:/usr/sbin:/sbin:${home}/Library/pnpm:/opt/homebrew/bin:/usr/local/bin`);
  });

  it("ties no daemon to an app process", () => {
    const env = build({}, { ...launchd, PICKY_AGENTD_PARENT_PID: "123", PICKY_APP_RUN_ID: "run" });
    expect(env.PICKY_AGENTD_PARENT_PID).toBeUndefined();
    expect(env.PICKY_APP_RUN_ID).toBeUndefined();
  });

  it("uses the app's defaults where neither the settings nor the start environment name a value", () => {
    const env = build({ pickleAgentThinkingLevel: "automatic" }, { ...launchd, PICKY_PICKLE_THINKING_LEVEL: "high" });
    expect(env).toMatchObject({
      PICKY_DEFAULT_CWD: "/support/Workspace",
      PICKY_MAIN_AGENT_CWD: "/support/Workspace",
      PICKY_MAIN_AGENT_THINKING_LEVEL: "off",
      PICKY_MAIN_AGENT_DISPLAY_NAME: "Picky",
      PICKY_ARCHIVED_PICKLE_AUTO_DELETE: "1",
      PI_CODING_AGENT_DIR: `${home}/.pi/agent`,
    });
    expect(env.PICKY_PICKLE_THINKING_LEVEL).toBeUndefined();
    expect(env.PICKY_PI_BINARY_PATH).toBeUndefined();
  });

  // parity: P21-051, P19-192
  it("finds pi on the augmented PATH when the user named none", () => {
    expect(build({}, launchd, ["/opt/homebrew/bin/pi"]).PICKY_PI_BINARY_PATH).toBe("/opt/homebrew/bin/pi");
  });
});

describe("Pi's folder and program", () => {
  // parity: P19-190, P20-035
  it("is the user's folder, else the environment's, else the one in the home folder", () => {
    const folder = (piCodingAgentDir: string | undefined, env = {}) => build(piCodingAgentDir === undefined ? {} : { piCodingAgentDir }, { ...launchd, ...env }).PI_CODING_AGENT_DIR;
    expect([folder("~/mine", { PI_CODING_AGENT_DIR: "/env" }), folder("  ", { PI_CODING_AGENT_DIR: "/env" }), folder(undefined)]).toEqual([`${home}/mine`, "/env", `${home}/.pi/agent`]);
  });

  // parity: P19-191, P20-035
  it("is the user's program, else the one in the chosen folder, on PATH, and last in the home folder", () => {
    const everywhere = ["/mine/pi", "/chosen/bin/pi", "/usr/bin/pi", `${home}/.pi/agent/bin/pi`];
    const settings = { piBinaryPath: "/mine/pi", piCodingAgentDir: "/chosen" };
    const found = (from: number, part: object) => build(part, launchd, everywhere.slice(from)).PICKY_PI_BINARY_PATH;
    expect([found(0, settings), found(1, { piCodingAgentDir: "/chosen" }), found(2, { piCodingAgentDir: "/chosen" }), found(3, {}), build({}, launchd, []).PICKY_PI_BINARY_PATH]).toEqual([...everywhere, undefined]);
    // PATH ends with the common folders, so a pi in one of them comes before the one in the home folder.
    expect(build({}, launchd, ["/opt/homebrew/bin/pi", `${home}/.pi/agent/bin/pi`]).PICKY_PI_BINARY_PATH).toBe("/opt/homebrew/bin/pi");
    // A program the user named that is not there is not replaced by another one in silence.
    expect(found(1, settings)).toBeUndefined();
  });
});

// parity: P11-293
it("Pi's folder is the same one with a separator at its end", () => {
  const of = (piCodingAgentDir: string, platform: NodeJS.Platform, homeDir: string) => piAgentDir({ piCodingAgentDir }, {}, homeDir, platform);
  expect([of("~/.pi/agent/", "darwin", "/Users/me"), of("/pi//", "darwin", "/Users/me"), of("/", "darwin", "/Users/me"), of("", "darwin", "/Users/me")]).toEqual(["/Users/me/.pi/agent", "/pi", "/", "/Users/me/.pi/agent"]);
  const home = "C:\\Users\\me";
  expect([of("C:\\Users\\me\\.pi\\agent\\", "win32", home), of("C:/Users/me/.pi/agent/", "win32", home), of("D:\\", "win32", home), of("", "win32", home)]).toEqual(["C:\\Users\\me\\.pi\\agent", "C:\\Users\\me\\.pi\\agent", "D:\\", "C:\\Users\\me\\.pi\\agent"]);
});

describe("a background Host's launch environment on Windows", () => {
  const winHome = "C:\\Users\\someone";
  function buildWindows(settings: Parameters<typeof build>[0], env: NodeJS.ProcessEnv, executables: string[] = []) {
    return buildBackgroundLaunchEnvironment({
      env, appSupportDir: "C:\\support", token: "t".repeat(43), settings, build: { buildId: "dev" }, homeDir: winHome, platform: "win32",
      isExecutableFile: (file) => executables.includes(file),
    });
  }

  // parity: P21-051, P19-192
  it("keeps the user's PATH when the copied environment spells it Path", () => {
    const env = buildWindows({}, { Path: "C:\\Git\\cmd;C:\\Windows", PNPM_HOME: "C:\\pnpm" });
    expect(Object.keys(env).filter((key) => key.toUpperCase() === "PATH")).toEqual(["PATH"]);
    expect(env.PATH).toBe("C:\\Users\\someone\\.pi\\agent\\bin;C:\\Git\\cmd;C:\\Windows;C:\\pnpm");
  });

  it("adds no folder PATH already names in another spelling", () => {
    const env = buildWindows({}, { Path: "c:/users/someone/.pi/agent/bin/;C:\\PNPM\\", PNPM_HOME: "C:\\pnpm" });
    expect(env.PATH).toBe("c:/users/someone/.pi/agent/bin/;C:\\PNPM\\");
  });

  it("finds pi.cmd on PATH and not the shell script npm puts beside it", () => {
    const env = buildWindows({}, { Path: "C:\\npm" }, ["C:\\npm\\pi", "C:\\npm\\pi.cmd"]);
    expect(env.PICKY_PI_BINARY_PATH).toBe("C:\\npm\\pi.cmd");
  });

  it("reads home and Git Bash paths from the settings", () => {
    const env = buildWindows({ defaultCwd: "~\\Projects", mainAgentCwd: "/d/work", piBinaryPath: "~/tools/pi" }, { Path: "C:\\Windows" }, ["C:\\Users\\someone\\tools\\pi.exe"]);
    expect(env).toMatchObject({
      PICKY_DEFAULT_CWD: "C:\\Users\\someone\\Projects",
      PICKY_MAIN_AGENT_CWD: "D:\\work",
      PICKY_PI_BINARY_PATH: "C:\\Users\\someone\\tools\\pi.exe",
    });
  });
});

describe.runIf(process.platform === "win32")("a Pi installed on this Windows machine", () => {
  it.each([["pi.cmd", {}], ["pi.exe", {}], ["pi.cmd", { piBinaryPath: "~\\tools\\pi" }]])("is found on the disk as %s with settings %j", (name, settings) => {
    const root = mkdtempSync(join(tmpdir(), "picky-windows-pi-"));
    try {
      const folder = join(root, "tools");
      mkdirSync(folder);
      // npm puts a shell script without an extension beside it, which Windows cannot start.
      for (const file of ["pi", name]) writeFileSync(join(folder, file), "");
      const env = buildBackgroundLaunchEnvironment({
        env: { Path: folder }, appSupportDir: join(root, "support"), token: "t".repeat(43), settings, build: { buildId: "dev" }, homeDir: root,
      });
      expect(env.PICKY_PI_BINARY_PATH).toBe(join(folder, name));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("reading the app's settings", () => {
  it("keeps each usable key and leaves out the rest", () => {
    const dir = mkdtempSync(join(tmpdir(), "picky-host-settings-"));
    expect(readAppLaunchSettings(dir)).toEqual({});
    mkdirSync(join(dir, "Settings"));
    writeFileSync(appSettingsPath(dir), JSON.stringify({ defaultCwd: "/w", mainAgentThinkingLevel: "loud", pickleAgentThinkingLevel: "automatic", archivedPickleAutoDeleteEnabled: "no", piBinaryPath: 3, ttsEnabled: true }));
    expect(readAppLaunchSettings(dir)).toEqual({ defaultCwd: "/w", pickleAgentThinkingLevel: "automatic" });
  });
});

/**
 * The cases the app's launcher is held to as well (PickyTests/PickyHostLaunchEnvironmentContractTests.swift): a rule changed on one side
 * only fails one of the two tests. Both make real files for the executables and the settings.
 */
describe("the launch environment the app and a background Host share", () => {
  const fixture = join(dirname(fileURLToPath(import.meta.url)), "../../../contracts/host-environment/launch-environment.json");
  const { cases } = JSON.parse(readFileSync(fixture, "utf8")) as {
    cases: { name: string; env: Record<string, string>; settings: Record<string, unknown>; executables: string[]; expected: Record<string, string | null> }[];
  };

  it.each(cases.map((testCase) => [testCase.name, testCase] as const))("%s", (_name, testCase) => {
    const root = mkdtempSync(join(tmpdir(), "picky-launch-env-"));
    try {
      const home = join(root, "home");
      const support = join(root, "support");
      const fill = (text: string) => text.replaceAll("${HOME}", home).replaceAll("${SUPPORT}", support);
      for (const executable of testCase.executables.map(fill)) {
        mkdirSync(dirname(executable), { recursive: true });
        writeFileSync(executable, "#!/bin/sh\n");
        chmodSync(executable, 0o755);
      }
      mkdirSync(join(support, "Settings"), { recursive: true });
      const settings = Object.fromEntries(Object.entries(testCase.settings).map(([key, value]) => [key, typeof value === "string" ? fill(value) : value]));
      writeFileSync(appSettingsPath(support), JSON.stringify(settings));
      const env = buildBackgroundLaunchEnvironment({
        env: { ...Object.fromEntries(Object.entries(testCase.env).map(([key, value]) => [key, fill(value)])), HOME: home },
        appSupportDir: support, token: "t".repeat(43), settings: readAppLaunchSettings(support), build: { buildId: "dev" }, homeDir: home, platform: "darwin",
        // These are the macOS app's cases. NTFS keeps no execute bit, so on Windows the default check finds none of the files made above.
        ...(process.platform === "win32" ? { isExecutableFile: existsSync } : {}),
      });
      for (const [key, value] of Object.entries(testCase.expected)) {
        expect(env[key], key).toBe(value === null ? undefined : fill(value));
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
