import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CHROME_COMMANDS, CHROME_DAEMON_ARGS, chromeConnectGuidance, chromeEngineSourcePath, DAEMON_COMMANDS, daemonHasPickysSwitches, LEFT_OUT_COMMANDS,
  PINNED_ENGINE_VERSION, requiredDaemonSwitches, UPLOAD_COMMAND,
} from "./engine.js";

/** A module of the pinned chrome-devtools-mcp build, by its path under the engine's compiled sources. */
async function engineModule<T>(path: string): Promise<T> {
  return await import(pathToFileURL(chromeEngineSourcePath(path)).href) as T;
}

/** The CLI commands the pinned chrome-devtools-mcp really has (its generated CLI table). */
async function engineCliCommands(): Promise<string[]> {
  return Object.keys((await engineModule<{ commands: Record<string, unknown> }>("config/cli-options.js")).commands);
}

describe("picky chrome's command list", () => {
  it("offers only commands the bundled engine has, so a version that drops one fails here and not in front of the user", async () => {
    const real = new Set(await engineCliCommands());
    const missing = [...CHROME_COMMANDS].filter((name) => !real.has(name));
    expect(missing).toEqual([]);
    for (const name of DAEMON_COMMANDS) expect(CHROME_COMMANDS.has(name)).toBe(false);
  });

  it("offers every engine command but the extension and web app tools, the page's own developer tools, network mocks, and the virtual authenticator", async () => {
    const notOffered = (await engineCliCommands()).filter((name) => !CHROME_COMMANDS.has(name)).sort();
    // A new engine version's command fails here until it is offered or left out with a reason.
    expect(notOffered).toEqual([...LEFT_OUT_COMMANDS.keys()].sort());
    expect(notOffered.every((name) => /extension|pwa|os_app_state|3p_developer_tool|network_mock|mock_network|webauthn/.test(name))).toBe(true);
    expect(CHROME_COMMANDS.has(UPLOAD_COMMAND) && CHROME_COMMANDS.has("evaluate_script")).toBe(true);
  });
});

describe("what the caller is told when Chrome cannot be reached", () => {
  it("names the settings of the system Picky runs on", () => {
    const mac = chromeConnectGuidance(undefined, undefined, "darwin");
    expect(mac).toContain("Full Disk Access");
    expect(mac).toContain('"app":"com.google.Chrome"');

    const windows = chromeConnectGuidance(undefined, undefined, "win32");
    expect(windows).toContain("chrome://inspect/#remote-debugging");
    expect(windows).toContain("%LOCALAPPDATA%\\Google\\Chrome\\User Data");
    expect(windows).not.toMatch(/macOS|System Settings|com\.google\.Chrome/);
  });
});

function daemonStatus(args: string[], version = PINNED_ENGINE_VERSION): string {
  return `chrome-devtools-mcp daemon is running.\npid=1 socket=/tmp/s start-date=x version=${version}\nargs=${JSON.stringify(args)}\n`;
}

describe("the daemon Picky starts", () => {
  it("is one the engine accepts and then reports as Picky's, so commands do not restart it each time", async () => {
    // The engine's start: strict yargs over its CLI options, then the switches the daemon is started with (bin/chrome-devtools.js).
    const { yargs } = await engineModule<{ yargs: (args: string[]) => { options: (o: unknown) => { strict: () => { parseSync: () => Record<string, unknown> } } } }>("third_party/cli.js");
    const { getCliOptions } = await engineModule<{ getCliOptions: () => Record<string, unknown> }>("config/mcp-options.js");
    const { serializeArgs } = await engineModule<{ serializeArgs: (options: unknown, argv: unknown) => string[] }>("daemon/utils.js");
    const { ConfigParser } = await engineModule<{ ConfigParser: new (version: string, argv: string[]) => { parse: () => Record<string, unknown> } }>("config/ConfigParser.js");
    const started = ["--viaCli", ...serializeArgs(getCliOptions(), yargs(CHROME_DAEMON_ARGS).options(getCliOptions()).strict().parseSync())];
    const config = new ConfigParser(PINNED_ENGINE_VERSION, [process.execPath, "chrome-devtools", ...started]).parse();
    expect(daemonHasPickysSwitches(daemonStatus(started))).toBe(true);
    // Every tool the offered commands need is on (logpoints are debugging tools), and traces keep their addresses on this
    // Mac. The page's own developer tools stay off: looking for them evaluates a script in the selected tab, which hangs
    // behind an open alert and, through list_pages's exclusive queue, every later command with it (CHROME_DAEMON_ARGS).
    // Network mocks and the virtual authenticator, which the engine's CLI turns on by itself, are off as well.
    expect(config).toMatchObject({
      autoConnect: true, usageStatistics: false, performanceCrux: false, categoryPerformance: true, categoryEmulation: true,
      categoryDebugging: true, memoryDebugging: true, experimentalVision: true, categoryExperimentalWebmcp: true,
      categoryExperimentalThirdParty: false, categoryExtensions: false, categoryNetworkMocks: false, categoryWebauthn: false, devtoolsComments: true,
    });
  });
});

describe("a running daemon is Picky's only when it carries Picky's switches", () => {
  const args = ["--viaCli", ...requiredDaemonSwitches()];

  it("accepts the arguments the engine echoes for Picky's own start", () => {
    expect(requiredDaemonSwitches()).toContain("--auto-connect");
    expect(requiredDaemonSwitches()).toContain("--no-usage-statistics");
    expect(daemonHasPickysSwitches(daemonStatus(args))).toBe(true);
  });

  it("does not reuse an older daemon or one with DevTools comments disabled", () => {
    expect(daemonHasPickysSwitches(daemonStatus(args, "1.15.0"))).toBe(false);
    expect(daemonHasPickysSwitches(daemonStatus([...args, "--no-devtools-comments"]))).toBe(false);
  });

  it("refuses a daemon another agent started, one with usage statistics on, and an answer with no args line", () => {
    expect(daemonHasPickysSwitches(daemonStatus(["--viaCli", "--auto-connect"]))).toBe(false);
    expect(daemonHasPickysSwitches(daemonStatus([...args, "--usage-statistics"].filter((arg) => arg !== "--no-usage-statistics")))).toBe(false);
    expect(daemonHasPickysSwitches(daemonStatus(args).replace(/^args=.*$/m, ""))).toBe(false);
    expect(daemonHasPickysSwitches(daemonStatus(args).replace(/^args=.*$/m, "args=not json"))).toBe(false);
  });
});
