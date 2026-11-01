import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CHROME_COMMANDS, CHROME_DAEMON_ARGS, DAEMON_COMMANDS, daemonHasPickysSwitches, LEFT_OUT_COMMANDS, requiredDaemonSwitches,
  UPLOAD_COMMAND,
} from "./engine.js";

/** A module of the pinned chrome-devtools-mcp build, by its path under build/src. */
async function engineModule<T>(path: string): Promise<T> {
  const require = createRequire(import.meta.url);
  const entry = join(dirname(require.resolve("chrome-devtools-mcp/package.json")), "build", "src", path);
  return await import(pathToFileURL(entry).href) as T;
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

  it("offers every engine command but the extension and web app tools and the page's own developer tools", async () => {
    const notOffered = (await engineCliCommands()).filter((name) => !CHROME_COMMANDS.has(name)).sort();
    // A new engine version's command fails here until it is offered or left out with a reason.
    expect(notOffered).toEqual([...LEFT_OUT_COMMANDS.keys()].sort());
    expect(notOffered.every((name) => /extension|pwa|os_app_state|3p_developer_tool/.test(name))).toBe(true);
    expect(CHROME_COMMANDS.has(UPLOAD_COMMAND) && CHROME_COMMANDS.has("evaluate_script")).toBe(true);
  });
});

describe("the daemon Picky starts", () => {
  it("is one the engine accepts and then reports as Picky's, so commands do not restart it each time", async () => {
    // The engine's start: strict yargs over its CLI options, then the switches the daemon is started with (bin/chrome-devtools.js).
    const { yargs } = await engineModule<{ yargs: (args: string[]) => { options: (o: unknown) => { strict: () => { parseSync: () => Record<string, unknown> } } } }>("third_party/cli.js");
    const { getCliOptions } = await engineModule<{ getCliOptions: () => Record<string, unknown> }>("config/mcp-options.js");
    const { serializeArgs } = await engineModule<{ serializeArgs: (options: unknown, argv: unknown) => string[] }>("daemon/utils.js");
    const { ConfigParser } = await engineModule<{ ConfigParser: new (version: string, argv: string[]) => { parse: () => Record<string, unknown> } }>("config/ConfigParser.js");
    const started = ["--viaCli", ...serializeArgs(getCliOptions(), yargs(CHROME_DAEMON_ARGS).options(getCliOptions()).strict().parseSync())];
    const config = new ConfigParser("1.12.0", [process.execPath, "chrome-devtools", ...started]).parse();
    expect(daemonHasPickysSwitches(`chrome-devtools-mcp daemon is running.\nargs=${JSON.stringify(started)}\n`)).toBe(true);
    // Every tool the offered commands need is on, and traces keep their addresses on this Mac. The page's own developer
    // tools stay off: looking for them evaluates a script in the selected tab, which hangs behind an open alert and,
    // through list_pages's exclusive queue, every later command with it (CHROME_DAEMON_ARGS).
    expect(config).toMatchObject({
      autoConnect: true, usageStatistics: false, performanceCrux: false, categoryPerformance: true, categoryEmulation: true,
      memoryDebugging: true, experimentalVision: true, categoryExperimentalWebmcp: true, categoryExperimentalThirdParty: false,
    });
  });
});

describe("a running daemon is Picky's only when it carries Picky's switches", () => {
  const picky = `chrome-devtools-mcp daemon is running.\npid=1 socket=/tmp/s start-date=x version=1.12.0\nargs=${JSON.stringify(["--viaCli", ...requiredDaemonSwitches()])}\n`;

  it("accepts the arguments the engine echoes for Picky's own start", () => {
    expect(requiredDaemonSwitches()).toContain("--auto-connect");
    expect(requiredDaemonSwitches()).toContain("--no-usage-statistics");
    expect(daemonHasPickysSwitches(picky)).toBe(true);
  });

  it("refuses a daemon another agent started, one with usage statistics on, and an answer with no args line", () => {
    expect(daemonHasPickysSwitches(`chrome-devtools-mcp daemon is running.\nargs=${JSON.stringify(["--viaCli", "--auto-connect"])}\n`)).toBe(false);
    expect(daemonHasPickysSwitches("chrome-devtools-mcp daemon is running.\n")).toBe(false);
    expect(daemonHasPickysSwitches("chrome-devtools-mcp daemon is running.\nargs=not json\n")).toBe(false);
  });
});
