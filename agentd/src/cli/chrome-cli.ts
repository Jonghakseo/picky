import { isAbsolute, resolve as resolvePath } from "node:path";
import {
  CHROME_BUNDLE_ID, CHROME_COMMANDS, chromeConnectGuidance, ChromeEngineError, DAEMON_COMMANDS, ensureDaemon, isChromeConnectFailure,
  runEngine, stopForeignDaemon, UPLOAD_COMMAND,
} from "../features/chrome/engine.js";
import { DEVICE_CONTROL_MAX_TITLE_LENGTH } from "../features/device-control/schema.js";
import { DEVICE_EXIT, deviceExitCode, formatDeviceRunResult, sendDeviceRun } from "./device-control-cli.js";

export { CHROME_COMMANDS } from "../features/chrome/engine.js";

/**
 * `picky chrome`: web pages in the user's own Google Chrome through Picky's bundled chrome-devtools-mcp
 * (docs/device-control-design.md 8.10). Google Chrome only: the engine supports no other browser officially, and
 * `--autoConnect` finds Chrome's channels only. Safari speaks no DevTools protocol; its pages go through picky device. One daemon, Picky's own, holds one DevTools connection that every
 * agent shares; pages are tabs named by id, not native windows. Picky adds only what it owns: which
 * commands are offered (every one that works in the user's Chrome), the daemon's privacy switches, the app's check (every command asks the app first, so the
 * turned-off setting, the block list, and the upload path policy apply; nothing asks the user), which tabs an
 * answer may name, and the mark on the window showing a tab a command acted on (design 8.11). The engine prints its
 * own results.
 */

/**
 * Commands that act on the tab they name. After one succeeds, Picky reads that tab's title and the app marks the
 * window showing it in front (design 8.11). Looks (snapshots, screenshots, network, console, memory) leave no mark.
 * `select_page` and `close_page` are left out on purpose: select_page only picks the tab for later commands (the next
 * action marks it), and close_page leaves no tab to find.
 */
export const TAB_ACTION_COMMANDS: ReadonlySet<string> = new Set([
  "click", "click_at", "hover", "fill", "type_text", "press_key", "drag", "handle_dialog", "upload_file", "navigate_page",
  "evaluate_script", "emulate", "resize_page", "performance_start_trace", "lighthouse_audit", "execute_webmcp_tool",
  "execute_3p_developer_tool",
]);

/**
 * The title of tab `pageId` in the engine's `list_pages --output-format json` answer (`{ pages: [{ id, title }] }`),
 * or undefined when the answer has no such tab or is not that JSON.
 */
export function tabTitle(output: string, pageId: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return undefined;
  }
  const pages = typeof parsed === "object" && parsed !== null ? (parsed as { pages?: unknown }).pages : undefined;
  if (!Array.isArray(pages)) return undefined;
  const tab = pages.find((page: unknown) => typeof page === "object" && page !== null && String((page as { id?: unknown }).id) === pageId) as { title?: unknown } | undefined;
  const title = typeof tab?.title === "string" ? tab.title.trim() : "";
  return title ? title.slice(0, DEVICE_CONTROL_MAX_TITLE_LENGTH) : undefined;
}

/** `input`: the command line is wrong (exit 64). `stopped`: it was fine but could not go on, as when Chrome is unreachable (exit 1). */
export class ChromeCommandError extends Error {
  constructor(message: string, readonly kind: "input" | "stopped" = "input") {
    super(message);
    this.name = "ChromeCommandError";
  }
}

/** The process exit code for a command that could not run. Approval results keep `deviceExitCode`. */
export function chromeErrorExitCode(error: ChromeCommandError): number {
  return error.kind === "input" ? DEVICE_EXIT.inputError : DEVICE_EXIT.stopped;
}

export interface ChromePlan {
  command: string;
  kind: "command" | "upload" | "daemon" | "help";
  /** Arguments for the engine, with relative upload paths made absolute. */
  args: string[];
  /** The files an upload sends, absolute. */
  files: string[];
  /** `list_pages --query <text>`: only the tabs whose title or address contains it are printed. */
  query?: string;
  /** The tab the command names (its first argument, when it is a page id). */
  pageId?: string;
}

const TAB_LINE = /^(\d+): /;
const SELECTED_TAB = / \[selected\](?: isolatedContext=\S+)?$/;
const PAGES_HEADING = /^## (?:Extension )?Pages\s*$/;
/**
 * The headings the engine itself prints (McpResponse.js). A tab section ends at one of these and nowhere else: a tab's
 * title is page text, so a title with a newline and `## Notes` must not end the section and let the tabs after it through.
 */
const ENGINE_HEADING = /^(?:## (?:Opened pages|Extension Pages|Extension Service Workers|Lighthouse audit results|Latest page snapshot|Heap Snapshot Data|Extensions|Third-party developer tools|WebMCP tools|Network requests|Console messages)|# Open dialog)\s*$/;

export interface TabScope {
  /** Show only the tabs whose title or address contains this. */
  query?: string;
  /** Show only this tab and the selected one. */
  pageId?: string;
  /** `list_pages` without a query: the caller asked for every tab. */
  everyTab?: boolean;
}

/**
 * The engine appends a `## Pages` section (every tab: `id: title (address)`, the selected one marked) to the answers
 * of list_pages and of every command that changes the tab set, and whatever it prints reaches the model. Like picky
 * device's `--query`, this keeps the user's other tabs out of it: a query keeps the tabs it matches, any other
 * command keeps the tab it named and the selected one, and the rest are only counted. It fails closed: a section
 * with no readable tab line prints none.
 */
export function limitTabSections(output: string, scope: TabScope): string {
  const lines = output.split("\n");
  const result: string[] = [];
  const needle = scope.query?.toLowerCase();
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at] ?? "";
    if (!PAGES_HEADING.test(line)) {
      result.push(line);
      continue;
    }
    const section: string[] = [];
    while (at + 1 < lines.length && !ENGINE_HEADING.test(lines[at + 1] ?? "")) {
      at += 1;
      section.push(lines[at] ?? "");
    }
    const tabs = section.filter((candidate) => TAB_LINE.test(candidate));
    if (scope.everyTab) {
      result.push(line, ...section);
      continue;
    }
    result.push(line);
    if (tabs.length === 0) {
      result.push("(Picky could not read the tab list, so no tabs are shown.)");
      continue;
    }
    const kept = tabs.filter((tab) => needle !== undefined
      ? tab.toLowerCase().includes(needle)
      : TAB_LINE.exec(tab)?.[1] === scope.pageId || SELECTED_TAB.test(tab));
    result.push(...kept);
    if (kept.length === 0 && needle !== undefined) result.push("(no tab matches)");
    if (tabs.length > kept.length) result.push(`… ${tabs.length - kept.length} other tabs not shown`);
  }
  return result.join("\n");
}

/** The keys of the engine's JSON answer that list tabs (McpResponse.js). `openedPages` names only tabs the command opened. */
const JSON_TAB_KEYS = ["pages", "extensionPages"] as const;

/** Whether limitTabSections would keep this tab of a JSON answer (`{id, url, title, selected}`, McpResponse.js createStructuredPage). */
function keepsJsonTab(tab: unknown, scope: TabScope): boolean {
  if (typeof tab !== "object" || tab === null) return false;
  const { id, url, title, selected } = tab as { id?: unknown; url?: unknown; title?: unknown; selected?: unknown };
  if (scope.query !== undefined) {
    const line = `${typeof title === "string" ? title : ""} (${typeof url === "string" ? url : ""})`;
    return line.toLowerCase().includes(scope.query.toLowerCase());
  }
  return (typeof id === "number" || typeof id === "string") && String(id) === scope.pageId || selected === true;
}

/** limitTabSections for a JSON object answer: each tab list keeps what it would keep, and `<key>NotShown` counts the rest. */
function limitJsonTabs(answer: Record<string, unknown>, scope: TabScope): Record<string, unknown> {
  if (scope.everyTab) return answer;
  const limited: Record<string, unknown> = { ...answer };
  for (const key of JSON_TAB_KEYS) {
    const tabs = limited[key];
    if (tabs === undefined) continue;
    const kept = Array.isArray(tabs) ? tabs.filter((tab) => keepsJsonTab(tab, scope)) : [];
    limited[key] = kept;
    const hidden = Array.isArray(tabs) ? tabs.length - kept.length : "Picky could not read the tab list, so no tabs are shown.";
    if (hidden !== 0) limited[`${key}NotShown`] = hidden;
  }
  return limited;
}

/**
 * The tab rule of limitTabSections for every answer, text or `--output-format json`. A JSON object (the engine's
 * structured answer) has its tab lists cut; a JSON list (the engine's JSON for an answer without structure, or an
 * error's content) is cut text by text; anything else is text.
 */
export function limitTabs(output: string, scope: TabScope): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return limitTabSections(output, scope);
  }
  if (Array.isArray(parsed)) {
    return `${JSON.stringify(parsed.map((item: unknown) => {
      if (typeof item === "string") return limitTabSections(item, scope);
      const text = typeof item === "object" && item !== null ? (item as { text?: unknown }).text : undefined;
      return typeof text === "string" ? { ...(item as object), text: limitTabSections(text, scope) } : item;
    }))}\n`;
  }
  if (typeof parsed !== "object" || parsed === null) return limitTabSections(output, scope);
  return `${JSON.stringify(limitJsonTabs(parsed as Record<string, unknown>, scope))}\n`;
}

/** A flag's name as the engine's option parser reads it: no leading dashes, nothing after `=`, case and `-`/`_` ignored. */
function flagName(arg: string): string | undefined {
  if (!arg.startsWith("-")) return undefined;
  return (arg.replace(/^-+/, "").split("=")[0] ?? "").toLowerCase().replace(/[-_]/g, "");
}

/** Flags that would get past something Picky enforces, by normalized name. */
const REFUSED_FLAGS: ReadonlyMap<string, string> = new Map([
  ["sessionid", "Picky runs every command in its own Chrome connection."],
  ["filepaths", "an upload's files are named after the uid, so that Picky checks their paths."],
]);

/** A flag's value: `--name value` or `--name=value`, or undefined when the flag is not there. */
function flagValue(args: string[], name: string): { value: string | undefined; at: number; inline: boolean } | undefined {
  const at = args.findIndex((arg) => arg === name || arg.startsWith(`${name}=`));
  if (at < 0) return undefined;
  const given = args[at] ?? "";
  const inline = given.startsWith(`${name}=`);
  return { value: inline ? given.slice(name.length + 1) : args[at + 1], at, inline };
}

/** Refuses a flag that would get past something Picky enforces. */
function refuseEscapingFlags(args: string[], names: Array<string | undefined>): void {
  const refusedAt = names.findIndex((name) => name !== undefined && REFUSED_FLAGS.has(name));
  if (refusedAt < 0) return;
  throw new ChromeCommandError(`picky chrome does not offer ${(args[refusedAt] ?? "").split("=")[0]}: ${REFUSED_FLAGS.get(names[refusedAt] ?? "") ?? "Picky sets it."}`);
}

/** The tab a command names: its first argument, or `--pageId <id>` for commands that take it as a flag (evaluate_script). */
function namedPage(args: string[]): string | undefined {
  const isPageId = (value: string | undefined): value is string => value !== undefined && /^\d+$/.test(value);
  if (isPageId(args[0])) return args[0];
  const flagged = flagValue(args, "--pageId")?.value;
  return isPageId(flagged) ? flagged : undefined;
}

/** `list_pages --query <text>`: the query is Picky's, so it is taken out of the engine's arguments. */
function planPageQuery(command: string, args: string[]): ChromePlan | undefined {
  const query = flagValue(args, "--query");
  if (!query) return undefined;
  if (!query.value) throw new ChromeCommandError("list_pages --query needs text to match, such as part of a title or an address.");
  return { command, kind: "command", args: [...args.slice(0, query.at), ...args.slice(query.at + (query.inline ? 1 : 2))], files: [], query: query.value };
}

/**
 * upload_file <pageId> <uid> <filePaths..> [--flags]: the positional arguments end at the first flag, and everything
 * from there on, flag values included, goes to the engine as it is. Relative files are made absolute.
 */
function planUpload(command: string, args: string[], cwd: string, pageId: string | undefined): ChromePlan {
  const firstFlag = args.findIndex((arg) => arg.startsWith("-"));
  const positional = firstFlag < 0 ? args : args.slice(0, firstFlag);
  const flags = firstFlag < 0 ? [] : args.slice(firstFlag);
  const [uploadPage, uid, ...paths] = positional;
  if (!uploadPage || !uid || paths.length === 0) throw new ChromeCommandError("upload_file needs a page id, a uid, and at least one file.");
  const files = paths.map((path) => (isAbsolute(path) ? path : resolvePath(cwd, path)));
  return { command, kind: "upload", args: [uploadPage, uid, ...files, ...flags], files, ...(pageId ? { pageId } : {}) };
}

/** What `picky chrome <command> [args]` will do. Unknown commands are refused, not passed through. */
export function planChromeCommand(command: string, args: string[], cwd: string = process.cwd()): ChromePlan {
  if (DAEMON_COMMANDS.has(command)) {
    if (args.length > 0) throw new ChromeCommandError(`picky chrome ${command} takes no arguments.`);
    return { command, kind: "daemon", args: [], files: [] };
  }
  if (!CHROME_COMMANDS.has(command)) {
    throw new ChromeCommandError(`picky chrome does not offer "${command}". Commands: ${[...CHROME_COMMANDS].join(", ")}.`);
  }
  const names = args.map(flagName);
  // The engine's own help for the command: it touches no tab, so it checks nothing and starts nothing.
  if (names.includes("help") || names.includes("h")) return { command, kind: "help", args: ["--help"], files: [] };
  refuseEscapingFlags(args, names);
  const pageId = namedPage(args);
  if (command === "list_pages") {
    const query = planPageQuery(command, args);
    if (query) return query;
  }
  if (command === UPLOAD_COMMAND) return planUpload(command, args, cwd, pageId);
  return { command, kind: "command", args, files: [], ...(pageId ? { pageId } : {}) };
}

/** Runs one `picky chrome` command and leaves its exit code for the process to end with. */
export async function executeChromeCommand(command: string, args: string[]): Promise<void> {
  const plan = planChromeCommand(command, args);
  if (plan.kind === "help") {
    process.exitCode = (await runEngine([plan.command, ...plan.args], { inherit: true })).code;
    return;
  }
  if (plan.kind === "daemon" && plan.command !== "start") {
    process.exitCode = (await runEngine([plan.command], { inherit: true })).code;
    return;
  }
  // Every command that reaches the browser asks the app first, so Picky's turned-off setting, the user's block list,
  // and (with files) the upload path policy stop it. The app never asks the user (design 8.10).
  const check = await sendDeviceRun({ steps: [{
    op: "authorize", app: CHROME_BUNDLE_ID,
    ...(plan.files.length ? { files: plan.files } : {}),
  }] });
  if (check.status !== "completed") {
    process.stdout.write(formatDeviceRunResult(check));
    process.exitCode = deviceExitCode(check);
    return;
  }
  if (plan.kind === "daemon") {
    await runEngine(["stop"], { inherit: false });
    await ensureDaemonOrFail();
    process.stdout.write("Picky's Chrome connection is running.\n");
    return;
  }
  const { started } = await ensureDaemonOrFail();
  // Page ids restart at 1 in a new daemon, so an id the caller names came from an earlier one and may mean another tab.
  if (started && plan.pageId !== undefined) {
    throw new ChromeCommandError(
      "Picky's Chrome connection was restarted, so page ids from before no longer exist. Run list_pages again.", "stopped",
    );
  }
  const answer = await runEngine([plan.command, ...plan.args], { inherit: false });
  const markedTitle = await operatedTabTitle(plan, answer.code);
  if (await stopForeignDaemon()) {
    throw new ChromeCommandError(
      "Picky's Chrome connection was lost while the command ran, and the engine started one of its own, so its answer is not shown "
      + "and the command may not have run in your Chrome. Run list_pages, then the command again if it is still needed.", "stopped",
    );
  }
  if (isChromeConnectFailure(answer)) throw new ChromeCommandError(chromeConnectGuidance(), "stopped");
  process.stdout.write(limitTabs(answer.stdout, {
    ...(plan.query !== undefined ? { query: plan.query } : {}),
    ...(plan.pageId !== undefined ? { pageId: plan.pageId } : {}),
    everyTab: plan.command === "list_pages" && plan.query === undefined,
  }));
  if (answer.stderr) process.stderr.write(answer.stderr);
  process.exitCode = answer.code;
  if (markedTitle !== undefined) await markOperatedTab(markedTitle);
}

/**
 * The title of the tab a successful command acted on, read right after it so a navigation shows its new title.
 * Read-only: unlike evaluate_script, list_pages cannot answer a dialog the command opened. The caller's daemon check
 * after this covers both engine runs.
 */
async function operatedTabTitle(plan: ChromePlan, exitCode: number): Promise<string | undefined> {
  if (exitCode !== 0 || plan.pageId === undefined || !TAB_ACTION_COMMANDS.has(plan.command)) return undefined;
  try {
    const pages = await runEngine(["list_pages", "--output-format", "json"], { inherit: false, timeoutMs: MARK_TIMEOUT_MS });
    return pages.code === 0 ? tabTitle(pages.stdout, plan.pageId) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The mark is for the user's eyes only, so neither its title lookup nor its request may hold the command's exit for
 * long. list_pages normally answers in well under 100 ms; each step is bounded to 1 s, so the added time is 2 s at most.
 */
const MARK_TIMEOUT_MS = 1_000;

/**
 * Asks the app to mark the window showing the tab (an `indicate` step). The mark is for the user's eyes only: the
 * command has run and its answer is printed, so a refusal or a lost connection here changes neither.
 */
async function markOperatedTab(title: string): Promise<void> {
  try {
    await sendDeviceRun({ steps: [{ op: "indicate", app: CHROME_BUNDLE_ID, title }] }, { timeoutMs: MARK_TIMEOUT_MS });
  } catch {
    // Nothing to tell the caller.
  }
}

async function ensureDaemonOrFail(): Promise<{ started: boolean }> {
  try {
    return await ensureDaemon();
  } catch (error) {
    if (error instanceof ChromeEngineError) throw new ChromeCommandError(error.message, "stopped");
    throw error;
  }
}
