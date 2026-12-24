import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { defaultPickyAppSupportDir } from "../../platform/app-support-dir.js";
import { chromeProfileAccessHint, openChromeHint } from "../../platform/chrome-browser.js";
import { copyEnvironment } from "../../platform/env.js";
import { usesNamedPipes } from "../../platform/local-socket.js";
import { spawn } from "../../platform/spawn.js";
import { openRemoteDebuggingSetupIfOff, REMOTE_DEBUGGING_PAGE } from "./remote-debugging-setup.js";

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
export const PINNED_ENGINE_VERSION = "1.17.0";

export const DEVTOOLS_COMMANDS = ["open_devtools", "get_devtools_comments", "resolve_devtools_comment", "reveal_in_devtools"];

/**
 * The engine commands `picky chrome` offers: every command of the pinned engine's CLI that works in the user's own
 * Chrome (the user's decision, 2026-10-31: everything but raw DevTools protocol, which the engine has no command
 * for). Picky does not ask before any of them (design 8.10): the app only applies the turned-off setting and the
 * block lists first. The list is spelled out rather than read from the engine, so that a new engine version's
 * commands are added on purpose; the engine test fails until each one is offered or listed in LEFT_OUT_COMMANDS.
 */
export const CHROME_COMMANDS: ReadonlySet<string> = new Set([
  // Tabs and navigation
  "list_pages", "select_page", "new_page", "navigate_page", "close_page",
  // Input
  "click", "click_at", "hover", "fill", "type_text", "press_key", "drag", "handle_dialog", "upload_file",
  // Reading the page, scripts, console, and recording
  "take_snapshot", "take_screenshot", "evaluate_script", "get_css_styles", "list_console_messages",
  "get_console_message", "set_logpoints", "screencast_start", "screencast_stop", "lighthouse_audit",
  ...DEVTOOLS_COMMANDS,
  // Network
  "list_network_requests", "get_network_request",
  // Emulation
  "emulate", "resize_page",
  // Performance
  "performance_start_trace", "performance_stop_trace", "performance_analyze_insight", "performance_analyze_custom_track",
  // Memory
  "take_heapsnapshot", "close_heapsnapshot", "compare_heapsnapshots", "analyze_heapsnapshot_contexts",
  "get_heapsnapshot_summary", "get_heapsnapshot_details", "get_heapsnapshot_class_nodes",
  "get_heapsnapshot_object_details", "get_heapsnapshot_edges", "get_heapsnapshot_retainers",
  "get_heapsnapshot_retaining_paths", "get_heapsnapshot_dominators", "get_heapsnapshot_duplicate_strings",
  "query_heapsnapshot_objects",
  // Tools a page exposes itself (WebMCP)
  "list_webmcp_tools", "execute_webmcp_tool",
]);

/**
 * Engine commands that cannot work in the user's own Chrome, or that Picky leaves off, with why. Chrome offers its
 * Extensions domain and PWA installs only to a browser started through a pipe with extension debugging on; Picky
 * attaches to the running Chrome (`--autoConnect`), and the engine itself turns these tools off for an attached browser.
 * The page's own developer tools are off on purpose (CHROME_DAEMON_ARGS). So are the two test tools that put a stand-in
 * between the user and the site for as long as the tab lives: network mocks answer in place of the site, and the virtual
 * authenticator answers in place of the user's passkeys. They are made for a browser a test owns, and Picky works in
 * the browser the user is signed in to.
 */
export const LEFT_OUT_COMMANDS: ReadonlyMap<string, string> = new Map([
  ...["install_extension", "uninstall_extension", "reload_extension", "list_extensions", "trigger_extension_action"]
    .map((name): [string, string] => [name, "Chrome allows extension tools only for a browser the engine launched, not for your running Chrome."]),
  ...["install_pwa", "launch_pwa", "uninstall_pwa", "get_os_app_state"]
    .map((name): [string, string] => [name, "Chrome allows web app installs only for a browser the engine launched, not for your running Chrome."]),
  ...["list_3p_developer_tools", "execute_3p_developer_tool"]
    .map((name): [string, string] => [name, "Picky leaves a page's own developer tools off: looking for them runs a script in the selected tab, and while that tab shows an alert, the script never ends and every picky chrome command waits behind it."]),
  ...["mock_network", "remove_network_mock"]
    .map((name): [string, string] => [name, "Picky leaves network mocks off: a mock stays on the tab and answers the page's requests in place of the site, with the cache off, until it is removed, so one left behind would change what the user sees in their own signed-in tab."]),
  ["configure_webauthn", "Picky leaves the virtual authenticator off: while it is on, the tab's passkey prompts are answered by it and not by the user's own passkeys, and a passkey registered through it belongs to no device of the user's."],
]);

/**
 * The marks the engine puts after a tab line's `(address)` in a `## Pages` section (McpResponse.js). 1.17.0 writes
 * ` [selected]`, then ` isolatedContext=<name>` and ` webauthn=<protocol>/<transport>`; its main branch after 1.17.0 adds
 * ` [unloaded]` after ` [selected]` for a tab Chrome unloaded (2446cc7). Any bracketed word and any `name=value` count as a
 * mark, so one the engine adds later does not hide the selected tab or its address. No mark holds a parenthesis, so on a
 * line with a title the marks are only what follows the engine's own `)` after the address. An address can hold spaces (a
 * `data:` page's), so `data:,(https://bank.example/) a=b` inside the parentheses is not taken apart into a mark and a
 * bank address. A tab with no title is printed as its bare address, which a page can still shape like marks; that was so
 * before these marks too.
 */
const TAB_MARK = String.raw`(?: \[[a-z][a-z-]*\]| [A-Za-z]+=[^\s()]+)`;
/** Every mark at the end of a tab line, for taking them off. */
export const TAB_LINE_MARKS = new RegExp(`${TAB_MARK}*$`);
/** A tab line of the selected tab: ` [selected]` among the marks at its end. */
export const SELECTED_TAB_LINE = new RegExp(`${TAB_MARK}*? \\[selected\\]${TAB_MARK}*$`);

/** The one command that sends files from this Mac to a page: Picky checks their paths before it runs. */
export const UPLOAD_COMMAND = "upload_file";

/** The engine's own daemon commands, run with Picky's settings. */
export const DAEMON_COMMANDS: ReadonlySet<string> = new Set(["status", "stop", "start"]);

/**
 * The switches Picky's daemon runs with. Every tool category that works in an attached Chrome is on, set explicitly
 * so an engine default changing does not take a tool away: memory tools, coordinate clicks (`click_at`), and the
 * WebMCP tools a page exposes. Performance traces stay local (`--performanceCrux=false`: the engine would otherwise
 * send the trace's addresses to Google's CrUX API), usage statistics stay off, and network answers hide sensitive
 * headers as chrome-cdp did. Extension tools are off: they cannot work in an attached Chrome (LEFT_OUT_COMMANDS).
 * Network mocks and the virtual authenticator are off too (LEFT_OUT_COMMANDS). Since 1.14.0 the engine's CLI turns
 * every optional category but web apps on by itself, so a category Picky leaves out has to be named here.
 *
 * The page's own developer tools (`--categoryExperimentalThirdParty`) are off. With them on, list_pages, new_page,
 * select_page, close_page, and handle_dialog look for them by evaluating a script in the selected tab, and that
 * evaluation never returns while the tab shows an alert, confirm, or prompt. list_pages holds the engine's exclusive
 * queue, so every later command, handle_dialog included, timed out until the daemon was restarted (seen with a
 * phone sign-in popup's alert, 2026-11). With them off, list_pages answers and shows the open dialog.
 */
export const CHROME_DAEMON_ARGS = [
  "--autoConnect", "--usageStatistics=false", "--redactNetworkHeaders", "--performanceCrux=false",
  "--memoryDebugging=true", "--experimentalVision=true",
  "--categoryExperimentalWebmcp=true", "--categoryExperimentalThirdParty=false", "--categoryExtensions=false",
  "--categoryNetworkMocks=false", "--categoryWebauthn=false",
];

/** Google's usage statistics and the npm update check stay off (AGENTS.md: no remote analytics). */
export function chromeEngineEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...copyEnvironment(env), CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS: "1", CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS: "1" };
}

/** The engine package's folder inside Picky's own node_modules. */
export function chromeEnginePackageRoot(): string {
  const require = createRequire(import.meta.url);
  return dirname(require.resolve("chrome-devtools-mcp/package.json"));
}

/**
 * A file of the engine's compiled sources, such as `daemon/utils.js`. This is the one place that names their folder:
 * the engine moved them from `build/src` to `out/Default/gen/src` in 1.13.0.
 */
export function chromeEngineSourcePath(...segments: string[]): string {
  return join(chromeEnginePackageRoot(), "out", "Default", "gen", "src", ...segments);
}

/** The engine's CLI script inside Picky's own node_modules. `PICKY_CHROME_ENGINE_SCRIPT` replaces it for tests. */
export function chromeEngineScript(env: NodeJS.ProcessEnv = process.env): string {
  if (env.PICKY_CHROME_ENGINE_SCRIPT) return env.PICKY_CHROME_ENGINE_SCRIPT;
  return chromeEngineSourcePath("bin", "chrome-devtools.js");
}

interface EngineRun { code: number; stdout: string; stderr: string }

/** `timeoutMs` ends a run that takes longer: the child is killed and the run closes with code 124 and what was read. */
export function runEngine(args: string[], options: { inherit: boolean; timeoutMs?: number }): Promise<EngineRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [chromeEngineScript(), ...args, "--sessionId", chromeSessionID()], {
      env: chromeEngineEnv(),
      stdio: options.inherit ? "inherit" : ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
    child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
    let timedOut = false;
    const timer = options.timeoutMs === undefined ? undefined : setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, options.timeoutMs);
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: timedOut ? 124 : code ?? 1, stdout, stderr });
    });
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

/** 1.15 has the same switches but no DevTools commands. 1.16 and 1.17 omit the default-on comments flag from status. */
export function daemonHasPickysSwitches(statusOutput: string): boolean {
  if (/^pid=.* version=(\S+)$/m.exec(statusOutput)?.[1] !== PINNED_ENGINE_VERSION) return false;
  const line = statusOutput.split("\n").find((candidate) => candidate.startsWith("args="));
  if (!line) return false;
  try {
    const args = JSON.parse(line.slice("args=".length)) as unknown;
    return Array.isArray(args) && !args.includes("--no-devtools-comments")
      && requiredDaemonSwitches().every((required) => args.includes(required));
  } catch {
    return false;
  }
}

/**
 * What to tell the caller when Chrome cannot be reached. `detail` is the engine's own last line, when there is one.
 * `setup` is what openRemoteDebuggingSetupIfOff found: when the toggle is off, the setting page is open in Chrome
 * (now or by a recent attempt), so the guidance says so instead of asking anyone to open it.
 */
export function chromeConnectGuidance(detail?: string, setup?: { opened: boolean }, platform: NodeJS.Platform = process.platform): string {
  const head = `Picky could not connect to Chrome${detail ? ` (${detail})` : ""}. `;
  if (setup) {
    return head
      + `Remote debugging is off in Chrome. ${setup.opened ? "Picky opened" : "Picky already opened"} ${REMOTE_DEBUGGING_PAGE} in Chrome: `
      + "ask the user to turn on remote debugging there, then run the command again and have the user press Allow when Chrome asks.";
  }
  return head
    + `Chrome 144 or later must be running with remote debugging on: open ${REMOTE_DEBUGGING_PAGE} and turn it on, then press Allow when Chrome asks. `
    + `If Chrome is not running, ${openChromeHint(platform)}, then run the command again. `
    + `If Chrome is running with remote debugging on and it still fails, ${chromeProfileAccessHint(platform)}`;
}

/** chromeConnectGuidance after opening Chrome's remote debugging page when Chrome's own setting says it is off. */
export async function chromeConnectFailureGuidance(detail?: string): Promise<string> {
  let setup: { opened: boolean } | undefined;
  try {
    setup = await openRemoteDebuggingSetupIfOff();
  } catch {
    setup = undefined;
  }
  return chromeConnectGuidance(detail, setup);
}

/** True when a failed engine command says it could not reach Chrome (BrowserManager.js: "Could not connect to Chrome"). */
export function isChromeConnectFailure(run: { code: number; stdout: string; stderr: string }): boolean {
  return run.code !== 0 && /Could not connect to Chrome/i.test(`${run.stderr}\n${run.stdout}`);
}

/**
 * Starts Picky's daemon when it is not running, or restarts one that does not carry Picky's switches (another
 * agent's, or one started by an earlier Picky with other switches). The first connection may make Chrome ask to allow remote debugging.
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
  throw new ChromeEngineError(await chromeConnectFailureGuidance((started.stderr || started.stdout).trim().split("\n").pop() || "no answer"));
}

/**
 * Whether Picky's daemon runs now. Ask this before an engine command that must not start a daemon (any engine command
 * starts one without Picky's switches when none runs; see stopForeignDaemon).
 */
export async function pickyDaemonRunning(): Promise<boolean> {
  const status = await runEngine(["status"], { inherit: false });
  return isRunning(status.stdout) && daemonHasPickysSwitches(status.stdout);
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

/**
 * Stops Picky's daemon if it runs, within `timeoutMs`. Never throws: the Host calls it on its way out. On Windows the engine's CLI
 * takes longer than that to start and to check the daemon's process, so the stop message goes straight to the daemon's pipe.
 */
export async function stopChromeEngine(timeoutMs = 1_500): Promise<void> {
  const stop = usesNamedPipes()
    ? import("./engine-client.js").then(({ stopEngineDaemon }) => stopEngineDaemon({ timeoutMs }))
    : runEngine(["stop"], { inherit: false });
  await Promise.race([
    stop.catch(() => undefined),
    new Promise((resolveWait) => setTimeout(resolveWait, timeoutMs).unref()),
  ]);
}
