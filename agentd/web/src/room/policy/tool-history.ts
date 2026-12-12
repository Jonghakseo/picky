/**
 * What the tool history sheet lists and how each call reads, ported from the Mac's tool history:
 *
 * - which calls a tap opens: `tool-history-scope.ts`;
 * - one call as a row: `PickyToolHistoryRenderer.entry` (category, status, duration, the argument that names the call),
 *   `PickyToolHistoryPresentation` (display name, title, dimmed context, duration text) and `PickyToolDescriptorRegistry`
 *   (the one argument worth scanning for tools without a structured detail).
 *
 * The phone reads the calls from the gateway's `session.toolHistory` answer, which carries the same previews the Mac's
 * list reads (`RemoteToolHistoryEntry`). Nothing here is kept beyond the sheet that shows it.
 */
import type { RemoteToolDetail, RemoteToolHistory, RemoteToolHistoryEntry } from "../../../../src/remote/protocol";
import { t } from "../i18n";
import { recoverStringValue } from "./presence";

/* ---- one call as a row ---------------------------------------------------- */

export type ToolHistoryCategory = "read" | "bash" | "edit" | "write" | "other";

/** The Mac card's icon family (`PickyToolCallCard.Icon`), drawn in the detail's header and the row. */
export type ToolHistoryIcon = "terminal" | "read" | "edit" | "write" | "search" | "web" | "agent" | "checklist" | "question" | "code" | "memory" | "tool";

export interface ToolHistoryRow {
  id: string;
  /** The raw tool name, for the row's tooltip and the detail's header. */
  name: string;
  /** `PickyToolHistoryPresentation.displayName`: `ask`, `todo`, an MCP tool without its server. */
  displayName: string;
  title: string;
  /** Dimmed after the title: the parent folder of a file tool, or an MCP tool's server. */
  context?: string;
  status: RemoteToolHistoryEntry["status"];
  category: ToolHistoryCategory;
  icon: ToolHistoryIcon;
  durationMs?: number;
  /** The file a read, edit or write named, for the file preview (only paths the room references open there). */
  filePath?: string;
  /** The stored previews, shown when the original cannot be read. */
  argsPreview?: string;
  resultPreview?: string;
  previewTruncated: boolean;
}

export interface ParsedToolHistory {
  rows: ToolHistoryRow[];
  omitted: number;
  cwd?: string;
  /**
   * The gateway does not hold all of this Pickle's calls (a large session's snapshot left them out): what is listed arrived
   * since, and the rest is on the Mac.
   */
  toolsIncomplete?: true;
}

/** The gateway's answer as rows; anything malformed is left out rather than drawn wrong. */
export function parseToolHistory(data: unknown): ParsedToolHistory {
  const answer = (data !== null && typeof data === "object" ? data : {}) as Partial<RemoteToolHistory>;
  const entries = Array.isArray(answer.entries) ? answer.entries : [];
  const rows = entries.filter(isEntry).map(toolHistoryRow);
  return {
    rows,
    omitted: typeof answer.omitted === "number" && answer.omitted > 0 ? answer.omitted : 0,
    ...(typeof answer.cwd === "string" && answer.cwd ? { cwd: answer.cwd } : {}),
    ...(answer.toolsIncomplete === true ? { toolsIncomplete: true as const } : {}),
  };
}

function isEntry(value: unknown): value is RemoteToolHistoryEntry {
  if (value === null || typeof value !== "object") return false;
  const entry = value as Partial<RemoteToolHistoryEntry>;
  return typeof entry.toolCallId === "string" && typeof entry.name === "string" && (entry.status === "running" || entry.status === "succeeded" || entry.status === "failed");
}

export function toolHistoryRow(entry: RemoteToolHistoryEntry): ToolHistoryRow {
  const lowered = entry.name.toLowerCase();
  const category = toolCategory(entry.name);
  const args = parseArgs(entry.argsPreview);
  const file = category === "read" || category === "edit" || category === "write" ? stringValue(args, FILE_KEYS, entry.argsPreview) : undefined;
  const durationMs = entry.durationMs ?? spanMs(entry.startedAt, entry.endedAt);
  const context = file ? parentFolder(file) : mcpParts(entry.name)?.server;
  return {
    id: entry.toolCallId,
    name: entry.name,
    displayName: displayName(entry.name),
    title: title(entry, lowered, category, args, file),
    ...(context ? { context } : {}),
    status: entry.status,
    category,
    icon: icon(lowered, category, entry.argsPreview),
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(file ? { filePath: file } : {}),
    ...(entry.argsPreview !== undefined ? { argsPreview: entry.argsPreview } : {}),
    ...(entry.resultPreview !== undefined ? { resultPreview: entry.resultPreview } : {}),
    previewTruncated: entry.previewTruncated === true,
  };
}

/** `PickyToolHistoryRenderer.category(for:)`. */
export function toolCategory(name: string): ToolHistoryCategory {
  switch (name.toLowerCase()) {
    case "read":
      return "read";
    case "bash":
      return "bash";
    case "edit":
    case "multiedit":
      return "edit";
    case "write":
      return "write";
    default:
      return "other";
  }
}

const FILE_KEYS = ["path", "file", "file_path", "filePath"];

/** `PickyToolHistoryPresentation.displayName(for:)`. */
export function displayName(name: string): string {
  switch (name.toLowerCase()) {
    case "ask_user_question":
      return "ask";
    case "todo_write":
    case "todowrite":
      return "todo";
    default:
      return mcpParts(name)?.tool ?? name;
  }
}

/** `PickyToolHistoryPresentation.title(for:)`: the one value a reader scans the list for. */
function title(entry: RemoteToolHistoryEntry, lowered: string, category: ToolHistoryCategory, args: Args, file: string | undefined): string {
  switch (category) {
    case "read":
    case "edit":
    case "write":
      return file ? (file.split("/").filter((part) => part.length > 0).pop() ?? file) : entry.name;
    case "bash":
      return firstLine(stringValue(args, ["title"], entry.argsPreview)) ?? firstLine(stringValue(args, ["command", "cmd", "script"], entry.argsPreview) ?? userCommand(entry.argsPreview)) ?? entry.name;
    case "other":
      break;
  }
  if (lowered === "todo_write" || lowered === "todowrite") return t("hud.toolHistory.todo.updated");
  if (lowered === "subagent") {
    const agents = entry.subagentAgents?.filter((agent) => agent.trim().length > 0) ?? [];
    if (entry.subagentAction && agents.length > 0) return agents.join(", ");
    const task = subagentTask(stringValue(args, ["command"], entry.argsPreview));
    if (task) return task;
  }
  if (lowered === "ask_user_question") {
    const heading = firstLine(stringValue(args, ["title"], entry.argsPreview));
    if (heading) return heading;
    const first = objectList(args.object?.questions)?.[0];
    const prompt = first ? firstLine(stringOf(first.prompt) ?? stringOf(first.question)) : undefined;
    if (prompt) return prompt;
  }
  if (lowered === "codemode") {
    const tools = codemodeToolNames(args, entry.argsPreview);
    if (tools.length === 0) return entry.name;
    const shown = tools.slice(0, 3).join(" · ");
    return t("hud.toolHistory.codemode.calls", tools.length > 3 ? `${shown} +${tools.length - 3}` : shown);
  }
  // Registered tools have a known argument meaning; an unknown tool keeps its name, so a free-form argument never becomes its label.
  return descriptorSummary(entry.name, args, entry.argsPreview) ?? entry.name;
}

/** A command the user ran from the composer is previewed as `$ command`, not JSON (`PickyToolCallCard.fillBash`). */
function userCommand(argsPreview: string | undefined): string | undefined {
  return argsPreview?.startsWith("$ ") ? argsPreview.slice(2) : undefined;
}

/** `subagent run <agent> [--flags] -- <task>`: the task, as the Mac's subagent detail titles it. */
function subagentTask(command: string | undefined): string | undefined {
  if (!command) return undefined;
  const tokens = shellTokens(command);
  if (tokens[0] !== "subagent" || (tokens[1] !== "run" && tokens[1] !== "continue")) return undefined;
  const delimiter = tokens.indexOf("--", 3);
  if (delimiter < 0) return undefined;
  const task = tokens.slice(delimiter + 1).join(" ").trim();
  return task ? firstLine(task) : undefined;
}

/** Quotes and backslashes as a shell reads them; enough to find `--` and the words after it. */
function shellTokens(command: string): string[] {
  const tokens: string[] = [];
  let index = 0;
  while (index < command.length) {
    while (index < command.length && /\s/.test(command[index]!)) index += 1;
    if (index >= command.length) break;
    let value = "";
    let quote: string | undefined;
    while (index < command.length) {
      const character = command[index]!;
      if (quote) {
        if (character === quote) quote = undefined;
        else if (character === "\\" && quote === '"' && index + 1 < command.length) value += command[(index += 1)]!;
        else value += character;
        index += 1;
      } else if (character === '"' || character === "'") {
        quote = character;
        index += 1;
      } else if (character === "\\" && index + 1 < command.length) {
        value += command[index + 1]!;
        index += 2;
      } else if (/\s/.test(character)) {
        break;
      } else {
        value += character;
        index += 1;
      }
    }
    tokens.push(value);
  }
  return tokens;
}

function codemodeToolNames(args: Args, argsPreview: string | undefined): string[] {
  const code = stringOf(args.object?.code) ?? argsPreview ?? "";
  const names: string[] = [];
  for (const match of code.matchAll(/\btools\.([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) {
    const raw = match[1]!;
    const name = mcpParts(raw)?.tool ?? raw;
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

/** `PickyToolDescriptorRegistry.descriptor(forToolNamed:argsJSON:)?.summary`. */
function descriptorSummary(name: string, args: Args, json: string | undefined): string | undefined {
  const value = (key: string) => firstLine(stringValue(args, [key], json));
  const list = (key: string) => stringList(args.object?.[key]);
  const single = (one: string, many: string) => {
    const first = value(one);
    if (first) return first;
    const values = list(many);
    if (!values || values.length === 0) return undefined;
    return values.length > 1 ? `${values[0]} +${values.length - 1}` : values[0];
  };
  if (mcpParts(name)) {
    const object = args.object;
    if (object) {
      for (const key of orderedKeys(object)) {
        const text = scalarText(object[key]);
        if (text) return text;
      }
      return undefined;
    }
    const match = json ? /"[^"]+"\s*:\s*"((?:\\.|[^"])+)/.exec(json) : null;
    return match?.[1] ? firstLine(match[1]) : undefined;
  }
  switch (name.toLowerCase()) {
    case "bash_async": {
      const action = value("action") ?? "start";
      if (action === "start") return value("title") ?? value("command");
      const job = value("jobId");
      return job ? `${action} · ${job}` : action;
    }
    case "bash_stop":
      return value("jobId");
    case "grep":
    case "find": {
      const pattern = value("pattern") ?? value("query") ?? value("glob");
      const path = value("path");
      if (pattern && path && path !== ".") return `${pattern} in ${path}`;
      return pattern ?? path;
    }
    case "ls":
      return value("path") ?? ".";
    case "web_search":
      return single("query", "queries");
    case "fetch_content": {
      const url = single("url", "urls");
      return url ? stripScheme(url) : undefined;
    }
    case "get_search_content": {
      const url = value("url");
      return value("query") ?? (url ? stripScheme(url) : undefined) ?? value("responseId");
    }
    case "recall":
    case "memory_recall":
      return value("query") ?? value("id");
    case "vcc_recall":
    case "session_recall":
      return value("query") ?? list("expand")?.join(", ") ?? value("mode");
    case "remember":
    case "memory_remember":
      return value("title") ?? value("content");
    case "forget":
    case "memory_forget":
      return value("id");
    case "subagent": {
      const command = value("command");
      return command ? stripPrefix("subagent", command) : undefined;
    }
    case "cron": {
      const command = value("command");
      return command ? stripPrefix("cron", command) : undefined;
    }
    case "delay": {
      const parts = [value("delay"), value("prompt")].filter((part): part is string => part !== undefined);
      return parts.length > 0 ? parts.join(" · ") : undefined;
    }
    case "show_widget":
      return value("title");
    default:
      return undefined;
  }
}

const IDENTIFYING_KEYS = ["issue_key", "key", "query", "jql", "url", "path", "pageId", "recordId", "eventId", "channelId", "threadTs", "tableId", "datasetId", "baseId", "id", "name"];

function orderedKeys(object: Record<string, unknown>): string[] {
  const preferred = IDENTIFYING_KEYS.filter((key) => object[key] !== undefined);
  const rest = Object.keys(object).filter((key) => !IDENTIFYING_KEYS.includes(key)).sort();
  return [...preferred, ...rest];
}

function scalarText(value: unknown): string | undefined {
  if (typeof value === "string") return firstLine(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

function stripScheme(url: string): string {
  const at = url.indexOf("://");
  return at < 0 ? url : url.slice(at + 3);
}

function stripPrefix(prefix: string, command: string): string {
  const trimmed = command.trim();
  return trimmed.startsWith(`${prefix} `) ? trimmed.slice(prefix.length + 1) : trimmed;
}

/** The card's icon (`PickyToolCallCard.build`), by tool. */
function icon(lowered: string, category: ToolHistoryCategory, argsPreview: string | undefined): ToolHistoryIcon {
  switch (lowered) {
    case "bash":
    case "bash_async":
    case "bash_stop":
      return "terminal";
    case "read":
      return "read";
    case "edit":
    case "multiedit":
      return "edit";
    case "write":
      return "write";
    case "grep":
    case "find":
    case "ls":
      return "search";
    case "todo_write":
    case "todowrite":
      return "checklist";
    case "codemode":
      return "code";
    case "subagent":
      return "agent";
    case "ask_user_question":
      return "question";
    case "web_search":
    case "fetch_content":
    case "get_search_content":
      return "web";
    case "memory_recall":
    case "recall":
    case "session_recall":
    case "vcc_recall":
      return "memory";
    default:
      return category === "other" && argsPreview?.startsWith("$ ") ? "terminal" : "tool";
  }
}

/** The parent folder with the home folder as `~`, as `abbreviatingWithTildeInPath` reads on the Mac. */
function parentFolder(file: string): string | undefined {
  const at = file.lastIndexOf("/");
  if (at <= 0) return undefined;
  const parent = file.slice(0, at);
  if (parent === ".") return undefined;
  return parent.replace(/^\/Users\/[^/]+(?=\/|$)/, "~");
}

function mcpParts(name: string): { server: string; tool: string } | undefined {
  if (!name.startsWith("mcp__")) return undefined;
  const parts = name.slice("mcp__".length).split("__");
  const tool = parts.at(-1);
  if (parts.length < 2 || !tool || !parts[0]) return undefined;
  return { server: parts[0], tool };
}

/** `PickyToolHistoryPresentation.durationText(milliseconds:)`: `0.8s`, `12s`, `2m 05s`. */
export function durationText(milliseconds: number | undefined): string | undefined {
  if (milliseconds === undefined || !(milliseconds >= 0)) return undefined;
  if (milliseconds < 10_000) return `${(milliseconds / 1000).toFixed(1)}s`;
  const seconds = Math.floor(milliseconds / 1000);
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

function spanMs(start: string | undefined, end: string | undefined): number | undefined {
  if (!start || !end) return undefined;
  const value = Date.parse(end) - Date.parse(start);
  return Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
}

/* ---- arguments ------------------------------------------------------------ */

interface Args {
  object?: Record<string, unknown>;
}

function parseArgs(json: string | undefined): Args {
  if (!json) return {};
  try {
    const value: unknown = JSON.parse(json);
    return value !== null && typeof value === "object" && !Array.isArray(value) ? { object: value as Record<string, unknown> } : {};
  } catch {
    return {};
  }
}

/** A string argument, or its readable head from a preview cut mid-JSON (`stringValue` in `PickyToolHistoryRenderer`). */
function stringValue(args: Args, keys: readonly string[], json: string | undefined): string | undefined {
  for (const key of keys) {
    const value = args.object?.[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  if (args.object) return undefined;
  for (const key of keys) {
    const recovered = recoverStringValue(json, key);
    if (recovered) return recovered;
  }
  return undefined;
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const values = value.map((item) => (typeof item === "string" ? firstLine(item) : undefined)).filter((item): item is string => item !== undefined);
  return values.length > 0 ? values : undefined;
}

function objectList(value: unknown): Array<Record<string, unknown>> | undefined {
  let list = value;
  if (typeof list === "string") {
    try {
      list = JSON.parse(list);
    } catch {
      return undefined;
    }
  }
  return Array.isArray(list) ? list.filter((item): item is Record<string, unknown> => item !== null && typeof item === "object") : undefined;
}

function firstLine(text: string | undefined): string | undefined {
  if (!text) return undefined;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}

/* ---- one call's input and output ----------------------------------------- */

/**
 * The input as the detail shows it: a shell call's command, as the Mac card shows it, and the saved arguments otherwise
 * (pretty JSON from the session file, or the stored preview).
 */
export function inputText(row: Pick<ToolHistoryRow, "category" | "icon">, text: string): string {
  if (row.icon !== "terminal") return text;
  const args = parseArgs(text);
  const command = stringOf(args.object?.command);
  if (command) return command;
  return userCommand(text) ?? text;
}

/** What the detail says about a part it could not read from the session file, before the stored preview. */
export type DetailNote =
  | "loading"
  | "macOffline"
  | "deviceOffline"
  | "pending"
  | "unsupported"
  | "sourceChanged"
  | "unavailable"
  | "failed";

export type DetailState =
  | { kind: "ready"; text: string; truncated: boolean; attachmentsOmitted: boolean }
  | { kind: "note"; note: DetailNote };

/** The gateway's answer to `session.toolDetail`, or why it is missing. */
export function detailState(result: { ok: true; data: unknown } | { ok: false; error: { code: string } }): DetailState {
  if (!result.ok) return { kind: "note", note: result.error.code === "macOffline" ? "macOffline" : "failed" };
  const detail = (result.data !== null && typeof result.data === "object" ? result.data : {}) as Partial<RemoteToolDetail>;
  switch (detail.status) {
    case "ready":
      return { kind: "ready", text: typeof detail.text === "string" ? detail.text : "", truncated: detail.truncated === true, attachmentsOmitted: detail.attachmentsOmitted === true };
    case "pending":
      return { kind: "note", note: "pending" };
    case "unsupported":
      return { kind: "note", note: "unsupported" };
    case "sourceChanged":
      return { kind: "note", note: "sourceChanged" };
    default:
      return { kind: "note", note: "unavailable" };
  }
}
