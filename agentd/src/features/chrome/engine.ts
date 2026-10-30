import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { defaultPickyAppSupportDir } from "../../platform/app-support-dir.js";

/**
 * Picky's bundled Google chrome-devtools-mcp (docs/device-control-design.md 8.10): its daemon, the switches Picky
 * runs it with, and how to start and stop it. `picky chrome` runs commands through it; the Host stops it on exit so
 * no connection to the user's Chrome outlives Picky.
 */

/**
 * The daemon's session id: a socket of Picky's own, apart from any chrome-devtools the user runs, and one per app
 * support folder, so a test Host (in a temporary folder) never stops the running app's connection. Hex only.
 */
export function chromeSessionID(env: NodeJS.ProcessEnv = process.env): string {
  const folder = env.PICKY_APP_SUPPORT_DIR?.trim() || defaultPickyAppSupportDir({ env });
  return `c0de-${createHash("sha256").update(resolve(folder)).digest("hex").slice(0, 8)}`;
}
/** The browser the daemon attaches to (`--autoConnect`, stable channel). */
export const CHROME_BUNDLE_ID = "com.google.Chrome";

/**
 * The engine commands `picky chrome` offers. Picky does not ask before any of them (design 8.10): the app only
 * applies the turned-off setting and the block lists first. evaluate_script is offered (the user's decision,
 * 2026-10-31): it runs JavaScript in a signed-in tab, for what the snapshot and the input commands cannot do. Left
 * out: the performance, memory, emulation, and extension tools, and wait_for and fill_form, which the engine's CLI
 * does not have.
 */
export const CHROME_COMMANDS: ReadonlySet<string> = new Set([
  "list_pages", "take_snapshot", "take_screenshot", "list_console_messages", "get_console_message",
  "list_network_requests", "get_network_request",
  "select_page", "hover", "new_page", "navigate_page", "close_page", "click", "fill", "type_text", "press_key",
  "drag", "handle_dialog", "upload_file", "evaluate_script",
]);

/** The one command that sends files from this Mac to a page: Picky checks their paths before it runs. */
export const UPLOAD_COMMAND = "upload_file";

/** The engine's own daemon commands, run with Picky's settings. */
export const DAEMON_COMMANDS: ReadonlySet<string> = new Set(["status", "stop", "start"]);

/** Tools the daemon leaves out: performance (it may send trace URLs to Google's CrUX API), memory, emulation, extensions. */
export const CHROME_DAEMON_ARGS = [
  "--autoConnect", "--usageStatistics=false", "--redactNetworkHeaders",
  "--categoryPerformance=false", "--categoryMemory=false", "--categoryEmulation=false", "--categoryExtensions=false",
];

/** Google's usage statistics and the npm update check stay off (AGENTS.md: no remote analytics). */
export function chromeEngineEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...env, CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS: "1", CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS: "1" };
}

/** The engine's CLI script inside Picky's own node_modules. `PICKY_CHROME_ENGINE_SCRIPT` replaces it for tests. */
export function chromeEngineScript(env: NodeJS.ProcessEnv = process.env): string {
  if (env.PICKY_CHROME_ENGINE_SCRIPT) return env.PICKY_CHROME_ENGINE_SCRIPT;
  const require = createRequire(import.meta.url);
  return join(dirname(require.resolve("chrome-devtools-mcp/package.json")), "build", "src", "bin", "chrome-devtools.js");
}

interface EngineRun { code: number; stdout: string; stderr: string }

export function runEngine(args: string[], options: { inherit: boolean }): Promise<EngineRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [chromeEngineScript(), ...args, "--sessionId", chromeSessionID()], {
      env: chromeEngineEnv(),
      stdio: options.inherit ? "inherit" : ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
    child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

/** The switches a daemon must show in `status` (`args=[...]`) to be Picky's: CHROME_DAEMON_ARGS as the engine echoes them. */
export function requiredDaemonSwitches(): string[] {
  return CHROME_DAEMON_ARGS.map((arg) => {
    const [name, value] = arg.slice(2).split("=");
    const kebab = (name ?? "").replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
    return value === "false" ? `--no-${kebab}` : `--${kebab}`;
  });
}

function isRunning(statusOutput: string): boolean {
  return /is running/.test(statusOutput) && !/not running/.test(statusOutput);
}

/** True when a running daemon was started with Picky's switches: another agent's chrome-devtools start would not have them. */
export function daemonHasPickysSwitches(statusOutput: string): boolean {
  const line = statusOutput.split("\n").find((candidate) => candidate.startsWith("args="));
  if (!line) return false;
  try {
    const args = JSON.parse(line.slice("args=".length)) as unknown;
    return Array.isArray(args) && requiredDaemonSwitches().every((required) => args.includes(required));
  } catch {
    return false;
  }
}

/** What to tell the caller when Chrome cannot be reached. `detail` is the engine's own last line, when there is one. */
export function chromeConnectGuidance(detail?: string): string {
  return `Picky could not connect to Chrome${detail ? ` (${detail})` : ""}. `
    + "Chrome 144 or later must be running with remote debugging on: open chrome://inspect/#remote-debugging and turn it on, then press Allow when Chrome asks. "
    + "If Chrome is not running, open it with picky device run --stdin and {\"steps\":[{\"op\":\"open\",\"app\":\"com.google.Chrome\"}]}, then run the command again.";
}

/** True when a failed engine command says it could not reach Chrome (BrowserManager.js: "Could not connect to Chrome"). */
export function isChromeConnectFailure(run: { code: number; stdout: string; stderr: string }): boolean {
  return run.code !== 0 && /Could not connect to Chrome/i.test(`${run.stderr}\n${run.stdout}`);
}

/**
 * Starts Picky's daemon when it is not running, or restarts one that does not carry Picky's switches (usage
 * statistics on, performance tools on). The first connection may make Chrome ask to allow remote debugging.
 * `started` tells the caller that the daemon is new in this call: page ids restart at 1 in a new daemon, so ids
 * the caller holds came from an earlier one.
 */
export async function ensureDaemon(): Promise<{ started: boolean }> {
  const status = await runEngine(["status"], { inherit: false });
  if (isRunning(status.stdout)) {
    if (daemonHasPickysSwitches(status.stdout)) return { started: false };
    await runEngine(["stop"], { inherit: false });
  }
  const started = await runEngine(["start", ...CHROME_DAEMON_ARGS], { inherit: false });
  if (started.code === 0) return { started: true };
  // Another agent may have started it between our status and our start.
  const again = await runEngine(["status"], { inherit: false });
  if (isRunning(again.stdout) && daemonHasPickysSwitches(again.stdout)) return { started: true };
  throw new ChromeEngineError(chromeConnectGuidance((started.stderr || started.stdout).trim().split("\n").pop() || "no answer"));
}

/**
 * The engine's CLI starts a daemon of its own when none runs, without Picky's switches and without `--autoConnect`, so
 * it opens a separate Chrome and the command "succeeds" in the wrong browser. After a command, a running daemon that
 * is not Picky's is stopped; the caller then drops the command's answer. Returns whether it stopped one.
 */
export async function stopForeignDaemon(): Promise<boolean> {
  const status = await runEngine(["status"], { inherit: false });
  if (!isRunning(status.stdout) || daemonHasPickysSwitches(status.stdout)) return false;
  await runEngine(["stop"], { inherit: false });
  return true;
}

export class ChromeEngineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChromeEngineError";
  }
}

/** Stops Picky's daemon if it runs, within `timeoutMs`. Never throws: the Host calls it on its way out. */
export async function stopChromeEngine(timeoutMs = 1_500): Promise<void> {
  await Promise.race([
    runEngine(["stop"], { inherit: false }).catch(() => undefined),
    new Promise((resolveWait) => setTimeout(resolveWait, timeoutMs).unref()),
  ]);
}
