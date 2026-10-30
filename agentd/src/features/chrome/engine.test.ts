import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { CHROME_COMMANDS, DAEMON_COMMANDS, daemonHasPickysSwitches, requiredDaemonSwitches, UPLOAD_COMMAND } from "./engine.js";

/** The CLI commands the pinned chrome-devtools-mcp really has (its generated CLI table). */
async function engineCliCommands(): Promise<string[]> {
  const require = createRequire(import.meta.url);
  const entry = join(dirname(require.resolve("chrome-devtools-mcp/package.json")), "build", "src", "config", "cli-options.js");
  const loaded = await import(pathToFileURL(entry).href) as { commands: Record<string, unknown> };
  return Object.keys(loaded.commands);
}

describe("picky chrome's command list", () => {
  it("offers only commands the bundled engine has, so a version that drops one fails here and not in front of the user", async () => {
    const real = new Set(await engineCliCommands());
    const missing = [...CHROME_COMMANDS].filter((name) => !real.has(name));
    expect(missing).toEqual([]);
    for (const name of DAEMON_COMMANDS) expect(CHROME_COMMANDS.has(name)).toBe(false);
  });

  it("offers JavaScript in a page, and the commands agents use most", () => {
    expect(CHROME_COMMANDS.has("evaluate_script")).toBe(true);
    expect(CHROME_COMMANDS.has("hover") && CHROME_COMMANDS.has("select_page") && CHROME_COMMANDS.has("list_pages")).toBe(true);
    expect(CHROME_COMMANDS.has(UPLOAD_COMMAND)).toBe(true);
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
