/**
 * The main room's one activity line: what the main agent works on, named at one level (an app, a service, files, a web
 * page) with a small mark in front, or the bash title the agent wrote. Raw tool names, commands, paths, URLs, and
 * reasoning text never show; a step whose target says nothing to the user (git, pnpm, unknown tools) reads "working".
 *
 * Keep in step with `PickyMainActivityConcisePolicy` (Picky/Overlay/PickyMainActivityChipPolicy.swift), which draws the
 * same line on the Mac's cursor card. The phone gets one activity at a time, so the Mac's stacking rules do not apply.
 */
import type { PickyMainActivity } from "../../../../src/protocol";
import { t } from "../i18n";
import { recoverStringValue } from "./presence";

/** Brand marks and app icons drawn in color, or step symbols drawn in the text color (`MainActivityMark.tsx`). */
export type MainActivityMark =
  | "chrome"
  | "xcode"
  | "github"
  | "google"
  | "gmail"
  | "googleDocs"
  | "googleSheets"
  | "googleDrive"
  | "notion"
  | "slack"
  | "jira"
  | "figma"
  | "sentry"
  | "docText"
  | "pencil"
  | "globe"
  | "magnifyingGlass"
  | "brain";

export interface MainActivityLine {
  label: string;
  /** A query or title the user would recognize; never a command, path, or URL. */
  detail?: string;
  /** Absent: the plain dots. */
  mark?: MainActivityMark;
  /** A running tool's call id, for its elapsed time. */
  toolCallId?: string;
}

/** What a shell command works on, read from its first program. `CommandTarget` on the Mac. */
type CommandTarget = "chrome" | "deviceControl" | "github" | "xcodeBuild" | "webPage" | "files" | "editingFiles";

const MAX_LABEL_LENGTH = 44;

const PICKLE_TOOLS = new Set(["picky_start_pickle", "picky_steer_pickle", "picky_handoff", "picky_side_steer"]);

function oneLine(text: string | undefined): string | undefined {
  const line = text?.split(/\r?\n/).join(" ").trim();
  if (!line) return undefined;
  return line.length > MAX_LABEL_LENGTH ? `${line.slice(0, MAX_LABEL_LENGTH)}…` : line;
}

/** "working" for any tool call: the activity is cleared when the main turn ends. */
function working(activity: PickyMainActivity): MainActivityLine {
  return { label: t("hud.liveStep.working"), ...(activity.toolCallId ? { toolCallId: activity.toolCallId } : {}) };
}

export function mainActivityLine(activity: PickyMainActivity | undefined, busy: boolean): MainActivityLine | null {
  if (!activity) return busy ? { label: t("hud.presence.thinking") } : null;
  // Never the reasoning text; the label alone says the agent is thinking.
  if (activity.kind === "thinking") return { label: t("hud.presence.thinking") };
  const line = toolLine(activity);
  if (!line) return working(activity);
  return activity.toolCallId && activity.status === "running" ? { ...line, toolCallId: activity.toolCallId } : line;
}

function toolLine(activity: PickyMainActivity): MainActivityLine | null {
  const toolName = activity.toolName?.trim() ?? "";
  if (!toolName) return null;
  const value = (key: string) => oneLine(recoverStringValue(activity.argsPreview, key));
  const name = toolName.toLowerCase();
  if (PICKLE_TOOLS.has(name)) {
    const title = value("title");
    return { label: t("hud.liveStep.working"), ...(title ? { detail: title } : {}) };
  }
  switch (name) {
    case "bash":
    case "bash_async": {
      const command = recoverStringValue(activity.argsPreview, "command") ?? (activity.argsPreview?.startsWith("$ ") ? activity.argsPreview.slice(2) : undefined);
      const target = command ? commandTarget(command) : undefined;
      const title = value("title");
      if (title) return { label: title, ...markFor(target) };
      const label = target ? labelFor(target) : undefined;
      return label ? { label, ...markFor(target) } : null;
    }
    case "read":
    case "grep":
    case "find":
    case "ls":
      return { label: t("overlay.activity.readingFiles"), mark: "docText" };
    case "edit":
    case "multiedit":
    case "write":
      return { label: t("overlay.activity.editingFiles"), mark: "pencil" };
    case "fetch_content":
      return { label: t("overlay.activity.webPage"), mark: "globe" };
    case "vault_browser_fill":
      return { label: t("deviceControl.activity.operating", "Google Chrome"), mark: "chrome" };
    case "recall":
    case "memory_recall":
    case "vcc_recall":
    case "session_recall":
      return withDetail({ label: t("overlay.activity.memory.recall"), mark: "brain" }, value("query"));
    case "remember":
    case "memory_remember":
      return withDetail({ label: t("overlay.activity.memory.remember"), mark: "brain" }, value("title"));
    case "forget":
    case "memory_forget":
      return { label: t("overlay.activity.memory.forget"), mark: "brain" };
    case "web_search":
      return withDetail({ label: t("overlay.activity.webSearch"), mark: "magnifyingGlass" }, value("query") ?? firstQuery(activity.argsPreview));
    default: {
      const google = googleWorkspaceLine(name);
      if (google) return google;
      const server = mcpServerName(toolName, activity.argsPreview);
      if (!server) return null;
      const mark = mcpServerMark(server);
      return { label: t("overlay.activity.mcp", server), ...(mark ? { mark } : {}) };
    }
  }
}

function withDetail(line: MainActivityLine, detail: string | undefined): MainActivityLine {
  return detail ? { ...line, detail } : line;
}

function googleWorkspaceLine(name: string): MainActivityLine | null {
  if (name.startsWith("google_calendar_")) return { label: t("overlay.activity.calendar"), mark: "google" };
  if (name.startsWith("google_gmail_")) return { label: t("overlay.activity.mail"), mark: "gmail" };
  if (name.startsWith("google_docs_")) return { label: t("overlay.activity.documents"), mark: "googleDocs" };
  if (name.startsWith("google_sheets_")) return { label: t("overlay.activity.documents"), mark: "googleSheets" };
  if (name.startsWith("google_drive_")) return { label: t("overlay.activity.documents"), mark: "googleDrive" };
  return null;
}

/** Servers whose brand mark the phone carries; others keep the plain dots. */
function mcpServerMark(server: string): MainActivityMark | undefined {
  const lowered = server.toLowerCase();
  const marks: [string, MainActivityMark][] = [
    ["github", "github"],
    ["sentry", "sentry"],
    ["notion", "notion"],
    ["slack", "slack"],
    ["jira", "jira"],
    ["atlassian", "jira"],
    ["figma", "figma"],
  ];
  return marks.find(([match]) => lowered.includes(match))?.[1];
}

/**
 * MCP tools arrive as `mcp__<server>__<tool>` or, with Pi's codemode exposure, inside a `codemode` script. Both collapse
 * to the server name. `PickyMainActivityConcisePolicy.mcpServerName`.
 */
export function mcpServerName(toolName: string, argsPreview: string | undefined): string | undefined {
  const source = toolName.startsWith("mcp__") ? toolName : toolName.toLowerCase() === "codemode" ? argsPreview : undefined;
  const match = source ? /mcp__([A-Za-z0-9_-]*?)__/.exec(source) : null;
  return match?.[1] ? match[1] : undefined;
}

function firstQuery(argsPreview: string | undefined): string | undefined {
  try {
    const queries = (JSON.parse(argsPreview ?? "") as { queries?: unknown }).queries;
    return Array.isArray(queries) && typeof queries[0] === "string" ? oneLine(queries[0]) : undefined;
  } catch {
    return undefined;
  }
}

function labelFor(target: CommandTarget): string | undefined {
  switch (target) {
    case "chrome":
      return t("deviceControl.activity.operating", "Google Chrome");
    case "deviceControl":
      return undefined;
    case "github":
      return t("overlay.activity.github");
    case "xcodeBuild":
      return t("overlay.activity.xcodeBuild");
    case "webPage":
      return t("overlay.activity.webPage");
    case "files":
      return t("overlay.activity.readingFiles");
    case "editingFiles":
      return t("overlay.activity.editingFiles");
  }
}

function markFor(target: CommandTarget | undefined): { mark?: MainActivityMark } {
  const marks: Partial<Record<CommandTarget, MainActivityMark>> = {
    chrome: "chrome",
    github: "github",
    xcodeBuild: "xcode",
    webPage: "globe",
    files: "docText",
    editingFiles: "pencil",
  };
  const mark = target ? marks[target] : undefined;
  return mark ? { mark } : {};
}

const WRAPPERS = new Set(["sudo", "env", "time", "command", "exec", "nohup"]);
const SETUP = new Set(["cd", "pushd", "export", "set", "source", ".", "unset"]);
const FILE_READERS = new Set(["rg", "grep", "find", "fd", "ls", "cat", "head", "tail", "wc", "tree"]);

/**
 * The target of the first program a command runs, past `cd`, `export`, environment assignments, and wrappers such as
 * `sudo`. `PickyMainActivityConcisePolicy.commandTarget(for:)`.
 */
export function commandTarget(command: string): CommandTarget | undefined {
  const firstLine = command.split(/\r?\n/)[0] ?? "";
  for (const segment of firstLine.split(/&&|\|\||;|\|/)) {
    const words = segment.split(/\s+/).filter((word) => word.length > 0);
    while (words.length > 0 && (WRAPPERS.has(words[0] ?? "") || isAssignment(words[0] ?? ""))) words.shift();
    const first = words[0];
    if (!first) continue;
    const program = first.split("/").pop() ?? first;
    if (SETUP.has(program)) continue;
    const next = words[1];
    if (program === "picky") return next === "chrome" ? "chrome" : next === "device" ? "deviceControl" : undefined;
    if (program === "gh") return "github";
    if (program === "xcodebuild") return "xcodeBuild";
    if (program === "curl" || program === "wget") return "webPage";
    if (FILE_READERS.has(program)) return redirectsIntoFile(words.slice(1)) ? "editingFiles" : "files";
    return undefined;
  }
  return undefined;
}

function isAssignment(word: string): boolean {
  const equals = word.indexOf("=");
  return equals > 0 && /^[A-Za-z0-9_]+$/.test(word.slice(0, equals));
}

/** Standard output into a file (`> a`, `>>a`); other streams (`2>`, `&>`), `>&2`, and `/dev/null` do not count. */
function redirectsIntoFile(words: string[]): boolean {
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index] ?? "";
    if (!word.startsWith(">")) continue;
    const target = word.replace(/^>+/, "") || (words[index + 1] ?? "");
    if (target && !target.startsWith("&") && target !== "/dev/null") return true;
  }
  return false;
}
