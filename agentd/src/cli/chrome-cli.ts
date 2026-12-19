import { isAbsolute, resolve as resolvePath } from "node:path";
import {
  CHROME_BUNDLE_ID, CHROME_COMMANDS, chromeConnectFailureGuidance, ChromeEngineError, DAEMON_COMMANDS, DEVTOOLS_COMMANDS, ensureDaemon, isChromeConnectFailure,
  pickyDaemonRunning, runEngine, SELECTED_TAB_LINE, stopForeignDaemon, UPLOAD_COMMAND,
} from "../features/chrome/engine.js";
import { DEVICE_CONTROL_MAX_TITLE_LENGTH } from "../features/device-control/schema.js";
import { DEVICE_EXIT, deviceExitCode, formatDeviceRunResult, sendDeviceRun } from "./device-control-cli.js";
import { parseWaitArgs, WAIT_HELP, type WaitConditions, waitForPage, WaitUsageError } from "./chrome-wait.js";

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
  "open_devtools", "reveal_in_devtools", "resolve_devtools_comment",
  "evaluate_script", "set_logpoints", "emulate", "resize_page", "performance_start_trace", "lighthouse_audit", "execute_webmcp_tool",
]);

/** A tab's title as the app is told it: `cut` when `text` is only the beginning of the title. */
export interface TabTitle {
  text: string;
  cut: boolean;
}

/**
 * The engine cuts a title longer than 50 UTF-16 code units: it keeps whole graphemes up to 47 and ends it with three
 * dots (`truncateTitle` in its McpResponse.js; an emoji at the cut makes the kept part a little shorter). Chrome's window
 * carries the whole title, so a cut one equals no window's title, and the front tab was marked as a background tab on
 * every page with a long title. The app is told such a title is only a beginning. A title that really ends in three dots
 * is taken as cut too, which finds the same window. A shorter one ("Loading...") is left whole: as a beginning it would
 * fit other tabs.
 */
const ENGINE_TITLE_ELLIPSIS = "...";
const SHORTEST_CUT_TITLE = 30;

/**
 * The title of tab `pageId` in the engine's `list_pages --output-format json` answer (`{ pages: [{ id, title }] }`),
 * or undefined when the answer has no such tab or is not that JSON.
 */
export function tabTitle(output: string, pageId: string): TabTitle | undefined {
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
  if (!title) return undefined;
  const kept = title.length - ENGINE_TITLE_ELLIPSIS.length;
  const cutByEngine = title.endsWith(ENGINE_TITLE_ELLIPSIS) && kept >= SHORTEST_CUT_TITLE;
  const text = cutByEngine ? title.slice(0, kept).trimEnd() : title;
  return { text: text.slice(0, DEVICE_CONTROL_MAX_TITLE_LENGTH), cut: cutByEngine || text.length > DEVICE_CONTROL_MAX_TITLE_LENGTH };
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

/** Commands Picky runs itself, on top of the engine's (chrome-wait.ts). Not engine commands, so not in CHROME_COMMANDS. */
export const PICKY_CHROME_COMMANDS: ReadonlySet<string> = new Set(["wait_for"]);

export interface ChromePlan {
  command: string;
  kind: "command" | "upload" | "daemon" | "help" | "wait";
  /** Arguments for the engine, with relative upload paths made absolute. */
  args: string[];
  /** The files an upload sends, absolute. */
  files: string[];
  /** `list_pages --query <text>`: only the tabs whose title or address contains it are printed. */
  query?: string;
  /** The tab the command names (its first argument, when it is a page id). */
  pageId?: string;
  /** wait_for: what to wait for. */
  wait?: WaitConditions;
}

const TAB_LINE = /^(\d+): /;
const PAGES_HEADING = /^## (?:Extension )?Pages\s*$/;
/**
 * The headings the engine itself prints (McpResponse.js). A tab section ends at one of these and nowhere else: a tab's
 * title is page text, so a title with a newline and `## Notes` must not end the section and let the tabs after it through.
 */
const ENGINE_HEADING = /^(?:## (?:Opened pages|Extension Pages|Extension Service Workers|Lighthouse audit results|Latest page snapshot|Heap Snapshot Data|Extensions|Third-party developer tools|WebMCP tools|Network requests|Console messages|Console errors during this call)|# Open dialog)\s*$/;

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
    // A section that ends the answer ends with its line end (an empty last line here). Kept after Picky's own lines, so
    // the next output starts on a line of its own.
    let lineEnds = 0;
    while (lineEnds < section.length && section[section.length - 1 - lineEnds] === "") lineEnds += 1;
    result.push(line);
    if (tabs.length === 0) {
      result.push("(Picky could not read the tab list, so no tabs are shown.)", ...Array<string>(lineEnds).fill(""));
      continue;
    }
    const kept = tabs.filter((tab) => needle !== undefined
      ? tab.toLowerCase().includes(needle)
      : TAB_LINE.exec(tab)?.[1] === scope.pageId || SELECTED_TAB_LINE.test(tab));
    result.push(...kept);
    if (kept.length === 0 && needle !== undefined) result.push("(no tab matches)");
    if (tabs.length > kept.length) result.push(`… ${tabs.length - kept.length} other tabs not shown`);
    result.push(...Array<string>(lineEnds).fill(""));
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
  // screencast_start since 1.17.0: the recording shows the browser's own tab strip, and with it the user's other tabs.
  ["browserwindow", "a recording of the browser window shows the titles of the user's other tabs. Run screencast_start <pageId> without it to record the page alone."],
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
  if (!CHROME_COMMANDS.has(command) && !PICKY_CHROME_COMMANDS.has(command)) {
    throw new ChromeCommandError(`picky chrome does not offer "${command}". Commands: ${[...CHROME_COMMANDS, ...PICKY_CHROME_COMMANDS].join(", ")}.`);
  }
  const names = args.map(flagName);
  // The engine's own help for the command: it touches no tab, so it checks nothing and starts nothing.
  if (names.includes("help") || names.includes("h")) return { command, kind: "help", args: ["--help"], files: [] };
  if (command === "wait_for") {
    try {
      const { pageId, conditions } = parseWaitArgs(args);
      return { command, kind: "wait", args: [], files: [], pageId, wait: conditions };
    } catch (error) {
      if (error instanceof WaitUsageError) throw new ChromeCommandError(error.message);
      throw error;
    }
  }
  refuseEscapingFlags(args, names);
  const pageId = namedPage(args);
  if (command === "list_pages") {
    const query = planPageQuery(command, args);
    if (query) return query;
  }
  if (command === UPLOAD_COMMAND) return planUpload(command, args, cwd, pageId);
  return { command, kind: "command", args, files: [], ...(pageId ? { pageId } : {}) };
}

/**
 * The engine CLI's `--rpc-timeout` defaults to 180 s independently of the tool's `--timeout` (daemon/chrome-devtools-cli.js).
 * Before Picky turned the page's own developer tools off, a tab's open alert caused this; anything that still holds
 * the engine's queue does too.
 */
const DAEMON_TIMEOUT = /Timeout waiting for daemon response/;

export function daemonTimeoutGuidance(): string {
  return "Picky's Chrome connection did not answer in time, and later commands may wait behind the one that is stuck. "
    + "A tab may be showing an alert, confirm, or prompt: take_snapshot <pageId> shows it, and handle_dialog <pageId> accept|dismiss answers it. "
    + "If nothing answers, run picky chrome start to reconnect; it prints which page ids changed.";
}

/** The selected tab of an answer: the `[selected]` line of its tab section, or `selected: true` in JSON. */
function selectedPageIn(output: string): string | undefined {
  try {
    const pages = (JSON.parse(output) as { pages?: unknown }).pages;
    if (Array.isArray(pages)) {
      const selected = pages.find((page: unknown) => typeof page === "object" && page !== null && (page as { selected?: unknown }).selected === true) as { id?: unknown } | undefined;
      return selected?.id === undefined ? undefined : String(selected.id);
    }
  } catch {
    // Text answer.
  }
  for (const line of output.split("\n")) {
    if (SELECTED_TAB_LINE.test(line)) return TAB_LINE.exec(line)?.[1];
  }
  return undefined;
}

/**
 * The engine reports the dialog of the tab the answer is about without naming it: the named tab for a command on one
 * tab, the selected tab for list_pages, new_page, select_page, and close_page (whose page id names the closed tab).
 * Picky adds the page id, so the caller knows where to send handle_dialog.
 */
export function nameDialogPage(output: string, plan: Pick<ChromePlan, "command" | "pageId">, rawOutput: string = output): string {
  const pageId = plan.pageId !== undefined && plan.command !== "close_page" ? plan.pageId : selectedPageIn(rawOutput);
  if (pageId === undefined) return output;
  try {
    const parsed = JSON.parse(output) as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      const dialog = (parsed as { dialog?: unknown }).dialog;
      if (typeof dialog !== "object" || dialog === null) return output;
      return `${JSON.stringify({ ...parsed, dialog: { ...dialog, pageId: Number(pageId) } })}\n`;
    }
  } catch {
    // Text answer.
  }
  return output.replace(/^# Open dialog\s*$/m, `# Open dialog on page ${pageId}`);
}

interface ListedTab { id: string; url: string; title: string }

function listedTabs(output: string): ListedTab[] | undefined {
  try {
    const pages = (JSON.parse(output) as { pages?: unknown }).pages;
    if (!Array.isArray(pages)) return undefined;
    return pages.flatMap((page: unknown) => {
      if (typeof page !== "object" || page === null) return [];
      const { id, url, title } = page as { id?: unknown; url?: unknown; title?: unknown };
      if (typeof id !== "number" && typeof id !== "string") return [];
      return [{ id: String(id), url: typeof url === "string" ? url : "", title: typeof title === "string" ? title : "" }];
    });
  } catch {
    return undefined;
  }
}

/**
 * Page ids restart at 1 when the daemon restarts (McpContext.js counts them per process), so Picky matches the tabs
 * from before to the tabs after: the same address and title first, then the same address, each only when exactly one
 * tab on each side has it. A tab with no single match is left out rather than guessed.
 */
export function matchPageIds(before: ListedTab[], after: ListedTab[]): { changed: Array<[string, string]>; unmatched: string[] } {
  const left = [...before];
  const free = [...after];
  const pairs = new Map<string, string>();
  for (const key of [(tab: ListedTab) => `${tab.url}\u0000${tab.title}`, (tab: ListedTab) => tab.url]) {
    for (const old of [...left]) {
      const sameBefore = left.filter((tab) => key(tab) === key(old));
      const sameAfter = free.filter((tab) => key(tab) === key(old));
      if (sameBefore.length !== 1 || sameAfter.length !== 1) continue;
      const match = sameAfter[0] as ListedTab;
      pairs.set(old.id, match.id);
      left.splice(left.indexOf(old), 1);
      free.splice(free.indexOf(match), 1);
    }
  }
  return {
    changed: before.flatMap((tab) => {
      const now = pairs.get(tab.id);
      return now !== undefined && now !== tab.id ? [[tab.id, now] as [string, string]] : [];
    }),
    unmatched: left.map((tab) => tab.id),
  };
}

/** What `start` tells the caller about page ids. Only ids are printed: the tabs' titles and addresses stay out. */
export function pageIdReport(before: ListedTab[] | undefined, after: ListedTab[] | undefined): string {
  if (!before || !after) {
    return "Page ids restart when Picky reconnects, and Picky could not read the tabs on both sides, so ids from before may now name other tabs. Run list_pages --query to find a tab again.";
  }
  const { changed, unmatched } = matchPageIds(before, after);
  const lines: string[] = [];
  lines.push(changed.length
    ? `Page ids changed: ${changed.map(([old, now]) => `${old} -> ${now}`).join(", ")}.`
    : "Page ids are unchanged.");
  if (unmatched.length) lines.push(`No single match for ${unmatched.join(", ")} (closed, or several tabs with the same address): run list_pages --query to find them.`);
  return lines.join("\n");
}

/** The tabs of Picky's running daemon, or undefined when it is not running, not Picky's, or does not answer in time. */
async function readTabs(timeoutMs: number): Promise<ListedTab[] | undefined> {
  if (!(await pickyDaemonRunning())) return undefined;
  const pages = await runEngine(["list_pages", "--output-format", "json"], { inherit: false, timeoutMs });
  return pages.code === 0 ? listedTabs(pages.stdout) : undefined;
}

/** Before reconnecting, a stuck daemon gets this long to list its tabs. */
const TABS_BEFORE_RESTART_TIMEOUT_MS = 5_000;

async function restartDaemon(): Promise<void> {
  const before = await readTabs(TABS_BEFORE_RESTART_TIMEOUT_MS);
  await runEngine(["stop"], { inherit: false });
  await ensureDaemonOrFail();
  const after = await readTabs(30_000);
  process.stdout.write(`Picky's Chrome connection is running.\n${pageIdReport(before, after)}\n`);
}

async function runWait(plan: ChromePlan): Promise<void> {
  const pageId = plan.pageId as string;
  const outcome = await waitForPage(pageId, plan.wait as WaitConditions, {
    run: (args, timeoutMs) => runEngine(args, { inherit: false, timeoutMs }),
    pickyDaemonRunning,
    sleep: (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms)),
    now: () => Date.now(),
  });
  if (await stopForeignDaemon()) {
    throw new ChromeCommandError("Picky's Chrome connection was lost while waiting. Run list_pages, then wait_for again if it is still needed.", "stopped");
  }
  if (outcome.kind === "stopped") throw new ChromeCommandError(outcome.message, "stopped");
  process.stdout.write(`${outcome.message}\n`);
}

/** Runs one `picky chrome` command and leaves its exit code for the process to end with. */
export async function executeChromeCommand(command: string, args: string[]): Promise<void> {
  const plan = planChromeCommand(command, args);
  if (await runWithoutBrowser(plan)) return;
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
  // From here the command may open a new connection to Chrome, and Chrome then asks the user to allow it. While it
  // runs, the app may press Allow for the user after the countdown set in Picky (design 8.10, auto-allow).
  await watchConsent(true);
  let watching = true;
  try {
    if (plan.kind === "daemon") {
      await restartDaemon();
      return;
    }
    const { started } = await ensureDaemonOrFail();
    // Page ids restart at 1 in a new daemon, so an id the caller names came from an earlier one and may mean another tab.
    if (started && plan.pageId !== undefined) {
      throw new ChromeCommandError(
        "Picky's Chrome connection was restarted, so page ids from before no longer exist. Run list_pages again.", "stopped",
      );
    }
    if (plan.kind === "wait") {
      // A wait can last 15 minutes and only reads through the connection that is already up.
      watching = false;
      await watchConsent(false);
      await runWait(plan);
      return;
    }
    await runEngineCommand(plan);
  } finally {
    if (watching) await watchConsent(false);
  }
}

/** The app answers a consent_watch at once; an app too old to know the step gets this long before Picky moves on. */
const CONSENT_WATCH_TIMEOUT_MS = 1_500;

/**
 * Tells the app that this command may (`true`) or no longer may (`false`) make Chrome ask to allow a connection. The
 * signal only lets the app help with Chrome's own question, so a refusal or a lost connection changes nothing here.
 */
async function watchConsent(active: boolean): Promise<void> {
  try {
    await sendDeviceRun({ steps: [{ op: "consent_watch", app: CHROME_BUNDLE_ID, active }] }, { timeoutMs: CONSENT_WATCH_TIMEOUT_MS });
  } catch {
    // Without the app's help, the user presses Allow in Chrome as before.
  }
}

/** Help, status, and stop touch no tab, so they check nothing and start nothing. True when the plan was one of them. */
async function runWithoutBrowser(plan: ChromePlan): Promise<boolean> {
  if (plan.kind === "help" && plan.command === "wait_for") {
    process.stdout.write(WAIT_HELP);
    return true;
  }
  if (plan.kind === "help") {
    process.exitCode = (await runEngine([plan.command, ...plan.args], { inherit: true })).code;
    return true;
  }
  if (plan.kind === "daemon" && plan.command !== "start") {
    process.exitCode = (await runEngine([plan.command], { inherit: true })).code;
    return true;
  }
  return false;
}

/** The engine's DevTools tools (since 1.16) report some failures as successful messages. Never match inside a comment or reply. */
function devToolsFailure(output: string): string | undefined {
  let parsed: { message?: unknown } | undefined;
  if (output.startsWith("{")) {
    try {
      parsed = JSON.parse(output) as { message?: unknown };
    } catch {
      return undefined;
    }
  }
  const message = parsed ? parsed.message : output.replace(/^Note: the browser was restarted or reconnected .*\n/, "").split("\n", 1)[0];
  if (typeof message !== "string") return undefined;
  if (message.startsWith("DevTools comments are not supported by the connected browser.")) {
    // The engine also suggests switching to Canary, but Picky connects only to stable Chrome.
    const guidance = "DevTools comments and highlighting require Chrome 159 or later. Update Google Chrome and reopen DevTools for this tab.";
    return parsed ? `${JSON.stringify({ ...parsed, message: guidance })}\n` : output.replace(message, guidance);
  }
  return /^(?:DevTools window is not open for this page\.|Failed to open DevTools:|Failed to resolve comment thread |Warning: Could not resolve (?:snapshot UID|network request ID) )/.test(message)
    ? output : undefined;
}

/** An engine command, once the app has allowed it and Picky's daemon runs. */
async function runEngineCommand(plan: ChromePlan): Promise<void> {
  const answer = await runEngine([plan.command, ...plan.args], { inherit: false });
  if (answer.code === 0 && DEVTOOLS_COMMANDS.includes(plan.command)) {
    const failure = devToolsFailure(answer.stdout);
    if (failure !== undefined) {
      answer.code = 1;
      answer.stdout = failure;
    }
  }
  const markedTitle = await operatedTabTitle(plan, answer.code);
  if (await stopForeignDaemon()) {
    throw new ChromeCommandError(
      "Picky's Chrome connection was lost while the command ran, and the engine started one of its own, so its answer is not shown "
      + "and the command may not have run in your Chrome. Run list_pages, then the command again if it is still needed.", "stopped",
    );
  }
  if (isChromeConnectFailure(answer)) throw new ChromeCommandError(await chromeConnectFailureGuidance(), "stopped");
  if (answer.code !== 0 && DAEMON_TIMEOUT.test(answer.stderr)) throw new ChromeCommandError(daemonTimeoutGuidance(), "stopped");
  const limited = limitTabs(answer.stdout, {
    ...(plan.query !== undefined ? { query: plan.query } : {}),
    ...(plan.pageId !== undefined ? { pageId: plan.pageId } : {}),
    everyTab: plan.command === "list_pages" && plan.query === undefined,
  });
  process.stdout.write(nameDialogPage(limited, plan, answer.stdout));
  if (answer.stderr) process.stderr.write(answer.stderr);
  process.exitCode = answer.code;
  if (markedTitle !== undefined) await markOperatedTab(markedTitle);
}

/**
 * The title of the tab a successful command acted on, read right after it so a navigation shows its new title.
 * Read-only: unlike evaluate_script, list_pages cannot answer a dialog the command opened. The caller's daemon check
 * after this covers both engine runs.
 */
async function operatedTabTitle(plan: ChromePlan, exitCode: number): Promise<TabTitle | undefined> {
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
async function markOperatedTab(title: TabTitle): Promise<void> {
  try {
    await sendDeviceRun({ steps: [{ op: "indicate", app: CHROME_BUNDLE_ID, title: title.text, ...(title.cut ? { titleCut: true } : {}) }] }, { timeoutMs: MARK_TIMEOUT_MS });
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
