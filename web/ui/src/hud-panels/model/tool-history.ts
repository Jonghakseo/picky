/**
 * The entries of the tool history window and of the work process panel: PickyToolHistoryEntry.swift, PickyToolHistoryPresentation.swift
 * and PickyToolHistoryFilterPolicy.swift. Names, titles and durations of a row come from the room's port of the same Swift files
 * (`room/policy/tool-history.ts`); what is here is the rest: structured details, search, filters, and paths of both systems.
 */
import type { PickyToolActivity } from "@src/protocol";
import { durationText, toolCategory, toolHistoryRow, type ToolHistoryCategory } from "../../room/policy/tool-history";
import { recoverStringValue } from "../../room/policy/presence";
import type { ToolHistoryRange } from "../../room/policy/tool-history-scope";
import { t } from "../copy";
import { firstLine, integerOf, isObject, jsonObject, objectList, parseJson, prettyJson, stringOf, type JsonObject } from "./json";
import { fileName, homeRelative, parentFolder, type PathPlace } from "./paths";

export { durationText, type ToolHistoryCategory, type ToolHistoryRange };

export const HISTORY_CATEGORIES: readonly ToolHistoryCategory[] = ["read", "bash", "edit", "write", "other"];

export type ToolStatus = "running" | "succeeded" | "failed";
export interface EditChange { oldText: string; newText: string }
export interface TodoItem { marker: "done" | "active" | "pending" | "added" | "removed"; text: string }

export type EntryDetail =
  | { kind: "read"; file?: string; range?: string }
  | { kind: "bash"; command?: string; title?: string }
  | { kind: "edit"; file?: string; changes: EditChange[] }
  | { kind: "write"; file?: string; content?: string }
  | { kind: "subagent"; mode: string; agents: string[]; task?: string }
  | { kind: "todo"; summary: string; items: TodoItem[] }
  | { kind: "generic"; arguments?: string };

export interface StoredResult { text: string; isTruncated: boolean }

export interface ToolEntry {
  id: string;
  name: string;
  /** `ask`, `todo`, an MCP tool without its server. */
  displayName: string;
  title: string;
  /** Dim after the title: the parent folder of a file tool, the server of an MCP tool. */
  context?: string;
  category: ToolHistoryCategory;
  status: ToolStatus;
  durationMs?: number;
  startedAt?: string;
  detail: EntryDetail;
  result?: StoredResult;
}

/** `succeeded` is done and `failed` or `error` failed; anything else still runs. */
const statusOf = (raw: string): ToolStatus => (raw === "succeeded" ? "succeeded" : raw === "failed" || raw === "error" ? "failed" : "running");

export function toolEntry(tool: PickyToolActivity, place: PathPlace): ToolEntry {
  const status = statusOf(tool.status);
  const detail = entryDetail(tool);
  const row = toolHistoryRow({
    toolCallId: tool.toolCallId, name: tool.name, status, startedAt: tool.startedAt, endedAt: tool.endedAt, durationMs: tool.durationMs, argsPreview: tool.argsPreview,
    ...(tool.subagentSummary ? { subagentAction: tool.subagentSummary.action, subagentAgents: tool.subagentSummary.agents } : {}),
  } as Parameters<typeof toolHistoryRow>[0]);
  const stored = tool.resultPreview ?? (status === "running" ? undefined : tool.preview);
  const context = contextOf(detail, row.context, place);
  return {
    id: tool.toolCallId, name: tool.name, displayName: row.displayName, title: titleOf(detail, row.title, place), ...(context ? { context } : {}),
    category: row.category, status, ...(row.durationMs === undefined ? {} : { durationMs: row.durationMs }), ...(tool.startedAt === undefined ? {} : { startedAt: tool.startedAt }),
    detail, ...(stored === undefined ? {} : { result: { text: stored, isTruncated: tool.resultPreviewTruncated === true } }),
  };
}

const isFile = (detail: EntryDetail): detail is Extract<EntryDetail, { file?: string }> => detail.kind === "read" || detail.kind === "edit" || detail.kind === "write";

function titleOf(detail: EntryDetail, rowTitle: string, place: PathPlace): string {
  if (isFile(detail) && detail.file) return fileName(detail.file, place);
  if (detail.kind === "subagent") return detail.task ?? (detail.agents.length > 0 ? detail.agents.join(", ") : rowTitle);
  return rowTitle;
}

function contextOf(detail: EntryDetail, rowContext: string | undefined, place: PathPlace): string | undefined {
  if (!isFile(detail)) return rowContext;
  const parent = detail.file ? parentFolder(detail.file, place) : "";
  return parent === "" || parent === "." ? undefined : homeRelative(parent, place);
}

/** Entries of a range, in the order the calls came. While a Pickle works one tool changes at a time, so unchanged ones are kept. */
export class ToolEntries {
  private known = new Map<string, { tool: PickyToolActivity; entry: ToolEntry }>();
  constructor(private readonly place: PathPlace) {}

  in(range: ToolHistoryRange, tools: readonly PickyToolActivity[]): ToolEntry[] {
    const next = new Map<string, { tool: PickyToolActivity; entry: ToolEntry }>();
    for (const tool of tools) {
      if (!isInRange(tool, range)) continue;
      const kept = this.known.get(tool.toolCallId);
      next.set(tool.toolCallId, kept && isSameTool(kept.tool, tool) ? kept : { tool, entry: toolEntry(tool, this.place) });
    }
    this.known = next;
    return [...next.values()].map(({ entry }) => entry);
  }
}

const isSameTool = (a: PickyToolActivity, b: PickyToolActivity): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/** Start inclusive, end exclusive. A call without a start time belongs to no turn, so it shows only when both ends are open. */
export function isInRange(tool: Pick<PickyToolActivity, "startedAt">, { start, end }: ToolHistoryRange): boolean {
  if (tool.startedAt === undefined) return start === undefined && end === undefined;
  const at = Date.parse(tool.startedAt);
  return (start === undefined || at >= Date.parse(start)) && (end === undefined || at < Date.parse(end));
}

/* Details of the arguments ---------------------------------------------------------------------------------------------------- */

const FILE_KEYS = ["path", "file", "file_path", "filePath"];
const OLD_KEYS = ["oldText", "old_string", "oldString", "old"];
const NEW_KEYS = ["newText", "new_string", "newString", "new"];
const CONTENT_KEYS = ["content", "text", "body"];

/** The first non-empty string under one of the keys, or its readable head in a preview cut mid-JSON. */
function valueOf(args: JsonObject, keys: readonly string[], text: string | undefined): string | undefined {
  return keys.map((key) => stringOf(args[key])).find(Boolean) ?? keys.map((key) => recoverStringValue(text, key)).find(Boolean);
}

export function entryDetail(tool: Pick<PickyToolActivity, "name" | "argsPreview" | "subagentSummary">): EntryDetail {
  const text = tool.argsPreview;
  const args = jsonObject(text);
  const name = tool.name.toLowerCase();
  const special = name === "subagent" ? subagentDetail(args, text, tool.subagentSummary) : name === "todo_write" || name === "todowrite" ? todoDetail(args) : undefined;
  if (special) return special;
  const file = (): { file?: string } => optional("file", valueOf(args, FILE_KEYS, text));
  switch (toolCategory(tool.name)) {
    case "read": return { kind: "read", ...file(), ...optional("range", readRange(args)) };
    case "bash": return { kind: "bash", ...optional("command", valueOf(args, ["command", "cmd", "script"], text) ?? (text?.startsWith("$ ") ? text.slice(2) : undefined)), ...optional("title", valueOf(args, ["title"], text)) };
    case "edit": return { kind: "edit", ...file(), changes: editChanges(args, text) };
    case "write": return { kind: "write", ...file(), ...optional("content", valueOf(args, CONTENT_KEYS, text)) };
    case "other": return { kind: "generic", ...optional("arguments", prettyJson(text) ?? text) };
  }
}

function optional<K extends string>(key: K, value: string | undefined): { [Key in K]?: string } {
  return (value === undefined ? {} : { [key]: value }) as { [Key in K]?: string };
}

function readRange(args: JsonObject): string | undefined {
  const [offset, limit] = [integerOf(args.offset) ?? integerOf(args.start), integerOf(args.limit) ?? integerOf(args.count)];
  if (offset !== undefined) return limit === undefined ? `from L${offset}` : `L${offset}\u2013L${offset + limit - 1}`;
  return limit === undefined ? undefined : `first ${limit} lines`;
}

function editChanges(args: JsonObject, text: string | undefined): EditChange[] {
  const change = (read: (keys: readonly string[]) => string | undefined): EditChange[] => {
    const [oldText, newText] = [read(OLD_KEYS), read(NEW_KEYS)];
    return oldText === undefined && newText === undefined ? [] : [{ oldText: oldText ?? "", newText: newText ?? "" }];
  };
  const inObject = (object: JsonObject): EditChange[] => change((keys) => keys.map((key) => stringOf(object[key])).find(Boolean));
  const listed = (objectList(args.edits) ?? []).flatMap(inObject);
  if (listed.length > 0) return listed;
  const single = inObject(args);
  return single.length > 0 ? single : change((keys) => keys.map((key) => recoverStringValue(text, key)).find(Boolean));
}

/** Words as a shell splits them. `room/policy/tool-history.ts` has the same function unexported. */
function shellWords(command: string): string[] {
  return [...command.matchAll(/(?:"(?:\\[\s\S]|[^"\\])*"?|'[^']*'?|\\[\s\S]?|[^\s"'\\])+/g)].map(([word]) =>
    word.replace(/"((?:\\[\s\S]|[^"\\])*)"?|'([^']*)'?|\\([\s\S]?)/g, (_, double?: string, single?: string, escaped?: string) => double?.replace(/\\([\s\S])/g, "$1") ?? single ?? escaped ?? ""));
}

const CONTROL_ACTIONS = new Set(["status", "detail", "list", "abort"]);

function subagentDetail(args: JsonObject, text: string | undefined, summary: PickyToolActivity["subagentSummary"]): EntryDetail | undefined {
  if (summary && (summary.action === "batch" || summary.action === "chain") && summary.agents.length > 0 && summary.agents.every((agent) => agent.trim() !== "")) {
    return { kind: "subagent", mode: summary.action, agents: [...summary.agents] };
  }
  const command = valueOf(args, ["command"], text);
  const [program, action, ...rest] = command === undefined ? [] : shellWords(command);
  if (program !== "subagent" || action === undefined) return undefined;
  if (action === "run" || action === "continue") {
    const [agent, ...more] = rest;
    const at = more.indexOf("--");
    const task = at < 0 ? "" : more.slice(at + 1).join(" ").trim();
    if (!agent || !task) return undefined;
    return { kind: "subagent", mode: [action, ...more.slice(0, at).filter((word) => word.startsWith("--"))].join(" \u00b7 "), agents: [agent], task };
  }
  if (action === "batch" || action === "chain") {
    const agents: string[] = [];
    let agent: string | undefined;
    for (let index = 0; index < rest.length; index += 1) {
      if (rest[index] !== "--agent" && rest[index] !== "--task") continue;
      const value = rest[index + 1];
      if (rest[index] === "--agent") {
        if (value === undefined) return undefined;
        agent = value;
      } else {
        if (agent === undefined || !value) return undefined;
        agents.push(agent);
        agent = undefined;
      }
      index += 1;
    }
    return agents.length > 0 ? { kind: "subagent", mode: action, agents } : undefined;
  }
  return CONTROL_ACTIONS.has(action) ? { kind: "subagent", mode: [action, ...rest].join(" "), agents: [] } : undefined;
}

const MARKERS: Readonly<Record<string, TodoItem["marker"]>> = { completed: "done", in_progress: "active", pending: "pending" };
const filled = (value: unknown): string | undefined => stringOf(value)?.trim() || undefined;

function todoDetail(args: JsonObject): Extract<EntryDetail, { kind: "todo" }> | undefined {
  const read = (list: readonly JsonObject[], item: (raw: JsonObject) => TodoItem | undefined): TodoItem[] | undefined => {
    const items = list.map(item);
    return items.every((found) => found !== undefined) ? items : undefined;
  };
  const todos = objectList(args.todos);
  if (todos) {
    const items = read(todos, (raw) => {
      const [text, marker] = [filled(raw.content), MARKERS[stringOf(raw.status) ?? ""]];
      return text && marker ? { marker, text } : undefined;
    });
    return items && { kind: "todo", summary: `replace \u00b7 ${items.length} tasks`, items };
  }
  if (args.op !== "patch") return undefined;
  const [set, add] = [objectList(args.set) ?? [], objectList(args.add) ?? []];
  const remove = Array.isArray(args.remove) && args.remove.every((id) => typeof id === "string") ? args.remove : [];
  const changed = read(set, (raw) => {
    const [text, status] = [filled(raw.content) ?? filled(raw.id), stringOf(raw.status) ?? ""];
    const marker = MARKERS[status];
    return text && marker ? { marker, text: `${text} \u2192 ${status}` } : undefined;
  });
  const added = read(add, (raw) => (filled(raw.content) ? { marker: "added", text: filled(raw.content)! } : undefined));
  if (!changed || !added || remove.some((id) => id.trim() === "") || set.length + add.length + remove.length === 0) return undefined;
  const parts = [[set, "set"], [add, "add"], [remove, "remove"]].flatMap(([list, word]) => (list!.length > 0 ? [`${list!.length} ${word as string}`] : []));
  return { kind: "todo", summary: `patch \u00b7 ${parts.join(", ")}`, items: [...changed, ...added, ...remove.map((text): TodoItem => ({ marker: "removed", text }))] };
}

/** One line for a subagent or a todo call in the transcript (`PickyToolHistoryRenderer.inlineSummary`). */
export function inlineSummary(detail: EntryDetail): string | undefined {
  if (detail.kind === "subagent") {
    const action = detail.mode.split("\u00b7")[0]!.trim();
    if (action === "run" || action === "continue") return detail.agents[0] && detail.task ? `${action} ${detail.agents[0]} \u00b7 ${detail.task.split(/\r?\n/).find(Boolean) ?? detail.task}` : detail.mode;
    if (action === "batch") {
      const unique = [...new Set(detail.agents)];
      return `batch \u00d7${detail.agents.length} (${unique.slice(0, 2).join(", ")}${unique.length > 2 ? ", \u2026" : ""})`;
    }
    return action === "chain" ? `chain \u00d7${detail.agents.length} (${detail.agents.join(" \u2192 ")})` : detail.mode;
  }
  if (detail.kind !== "todo") return undefined;
  const { items, summary } = detail;
  const count = (marker: TodoItem["marker"]): number => items.filter((item) => item.marker === marker).length;
  if (summary.startsWith("replace")) {
    const active = items.find((item) => item.marker === "active");
    return `${items.length} tasks${active ? ` \u00b7 \u2192 ${active.text}` : ""}`;
  }
  const parts = [count("done") && `\u2713 ${count("done")} done`, count("active") && `\u2192 ${count("active")} started`, count("added") && `+ ${count("added")}`, count("removed") && `\u2212 ${count("removed")}`];
  return parts.filter(Boolean).join(" \u00b7 ") || summary;
}

const IDENTIFYING_KEYS = ["issue_key", "key", "query", "jql", "url", "path", "pageId", "recordId", "eventId", "channelId", "threadTs", "tableId", "datasetId", "baseId", "id", "name"];

/** An unknown tool's first scalar as `key: value`, keys that identify something first (`PickyToolDescriptorRegistry.genericSummary`). */
export function genericSummary(argsPreview: string | undefined): string | undefined {
  const args = jsonObject(argsPreview);
  for (const key of [...IDENTIFYING_KEYS.filter((name) => name in args), ...Object.keys(args).filter((name) => !IDENTIFYING_KEYS.includes(name)).sort()]) {
    const value = args[key];
    const text = typeof value === "string" ? firstLine(value) : typeof value === "number" ? String(value) : typeof value === "boolean" ? String(Number(value)) : "";
    if (text) return `${key}: ${text}`;
  }
  return undefined;
}

/* Filters --------------------------------------------------------------------------------------------------------------------- */

export interface HistoryFilter { categories: ReadonlySet<ToolHistoryCategory>; failuresOnly: boolean; query: string }
export const NO_FILTER: HistoryFilter = { categories: new Set(), failuresOnly: false, query: "" };

export const isFiltering = ({ categories, failuresOnly, query }: HistoryFilter): boolean => categories.size > 0 || failuresOnly || query.trim() !== "";

/** `localizedCaseInsensitiveContains`: Korean typed decomposed (a file name from a Mac) still matches. */
export const folded = (text: string): string => text.normalize("NFC").toLocaleLowerCase();

export function filterEntries(entries: readonly ToolEntry[], filter: HistoryFilter): ToolEntry[] {
  const query = folded(filter.query.trim());
  return entries.filter((entry) =>
    (filter.categories.size === 0 || filter.categories.has(entry.category)) && (!filter.failuresOnly || entry.status === "failed")
    && (query === "" || folded(searchableText(entry)).includes(query)));
}

export function searchableText({ name, result, detail }: ToolEntry): string {
  const parts = ((): (string | undefined)[] => {
    switch (detail.kind) {
      case "read": return [detail.file, detail.range];
      case "bash": return [detail.command, detail.title];
      case "edit": return [detail.file, ...detail.changes.flatMap((change) => [change.oldText, change.newText])];
      case "write": return [detail.file, detail.content];
      case "subagent": return [detail.mode, detail.task, ...detail.agents];
      case "todo": return [detail.summary, ...detail.items.map((item) => item.text)];
      case "generic": return [detail.arguments];
    }
  })();
  return [name, result?.text, ...parts].filter((part) => part !== undefined).join("\n");
}

/** Characters of the name column: the longest visible name, at least "bash", at most 15 (`nameColumnWidth`). */
export const nameColumnCharacters = (names: readonly string[]): number => Math.min(15, Math.max(4, ...names.map((name) => [...name].length)));

/* The structured view of a complete record ------------------------------------------------------------------------------------- */

export interface AskedQuestion { prompt: string; type: "radio" | "checkbox" | "text"; answers?: string[] }
export type AnswerState = "answered" | "awaiting" | "cancelled" | "unavailable";

export type RecordView =
  | { kind: "edit"; file?: string; changes: EditChange[] }
  | { kind: "write"; file?: string; content: string }
  | { kind: "todo"; items: TodoItem[]; isSnapshot: boolean }
  | { kind: "ask"; questions: AskedQuestion[]; state: AnswerState };

/** Tools whose arguments make a structured view; without the originals the window says that the input is missing. */
export const needsOriginalArguments = (name: string): boolean => ["edit", "multiedit", "write", "todo_write", "todowrite", "ask_user_question"].includes(name.toLowerCase());

/** From saved arguments only, never from a preview; malformed ones give undefined rather than a view with parts missing. */
export function recordView(entry: Pick<ToolEntry, "name" | "status">, argumentsText: string | undefined, structuredResult: string | undefined): RecordView | undefined {
  const args = parseJson(argumentsText);
  if (!isObject(args)) return undefined;
  const read = (object: JsonObject, keys: readonly string[]): string | undefined => keys.map((key) => stringOf(object[key])).find((value) => value !== undefined);
  const file = optional("file", read(args, FILE_KEYS));
  switch (entry.name.toLowerCase()) {
    case "edit":
    case "multiedit": {
      const edits = args.edits === undefined || args.edits === null ? [args] : objectList(args.edits);
      if (!edits?.length) return undefined;
      const changes = edits.map((edit) => ({ oldText: read(edit, OLD_KEYS), newText: read(edit, NEW_KEYS) }));
      return changes.every((change): change is EditChange => change.oldText !== undefined && change.newText !== undefined) ? { kind: "edit", ...file, changes } : undefined;
    }
    case "write": {
      const content = read(args, CONTENT_KEYS);
      return content === undefined ? undefined : { kind: "write", ...file, content };
    }
    case "todo_write":
    case "todowrite": {
      const isSnapshot = args.todos !== undefined;
      const isMalformed = isSnapshot ? !objectList(args.todos)
        : [args.set, args.add].some((list) => list !== undefined && !objectList(list)) || (args.remove !== undefined && !(Array.isArray(args.remove) && args.remove.every((id) => typeof id === "string")));
      const detail = isMalformed ? undefined : todoDetail(args);
      if (!detail) return undefined;
      const items = isSnapshot ? detail.items : detail.items.map((item) => (item.marker === "added" || item.marker === "removed" ? item : { ...item, text: item.text.replace(/ \u2192 (?:completed|in_progress|pending)$/, "") }));
      return { kind: "todo", items, isSnapshot };
    }
    case "ask_user_question": return askView(args, entry.status, jsonObject(structuredResult));
    default: return undefined;
  }
}

/** Some tools pass nested arrays as a JSON string. */
const listOf = (value: unknown): unknown => (typeof value === "string" ? parseJson(value) : value);

function askView(args: JsonObject, status: ToolStatus, result: JsonObject): RecordView | undefined {
  const asked = objectList(listOf(args.questions));
  if (!asked?.length) return undefined;
  const values = isObject(result.value) ? result.value : undefined;
  const state: AnswerState = result.cancelled === true ? "cancelled" : status === "running" ? "awaiting" : result.cancelled === false && values ? "answered" : "unavailable";
  const questions: AskedQuestion[] = [];
  for (const [index, raw] of asked.entries()) {
    const type = raw.type;
    const prompt = stringOf(raw.prompt) ?? stringOf(raw.question) ?? stringOf(raw.label);
    if ((type !== "radio" && type !== "checkbox" && type !== "text") || prompt === undefined) return undefined;
    const labels = new Map<string, string>();
    if (raw.options !== undefined) {
      const options = listOf(raw.options);
      if (!Array.isArray(options)) return undefined;
      for (const option of options as unknown[]) {
        const [value, label] = typeof option === "string" ? [option, option] : isObject(option) ? [stringOf(option.value), stringOf(option.label)] : [];
        if (value === undefined || label === undefined) return undefined;
        if (!labels.has(value)) labels.set(value, label);
      }
    }
    const answer = state === "answered" ? values?.[filled(raw.id) ?? `q${index + 1}`] : undefined;
    const picked = typeof answer === "string" ? [answer] : Array.isArray(answer) && answer.every((item) => typeof item === "string") ? answer : undefined;
    questions.push({ prompt, type, ...(picked ? { answers: picked.map((value) => (type === "text" ? value : (labels.get(value) ?? value))) } : {}) });
  }
  return { kind: "ask", questions, state };
}

/** Pi ends a failed command's merged output with its exit code; the window shows the code apart and keeps the rest (`bashOutput`). */
export function bashOutput(text: string): { body: string; exitCode?: number } {
  const match = /(?:^|\n)Command exited with code (-?\d+)\s*$/.exec(text);
  return match ? { body: text.slice(0, match.index).trimEnd(), exitCode: Number(match[1]) } : { body: text };
}

export const lineCount = (text: string): number => (text === "" ? 0 : text.split("\n").length);

export const statusText = (status: ToolStatus): string =>
  ({ running: t("hud.conversation.status.running"), succeeded: t("hud.conversation.status.completed"), failed: t("hud.conversation.status.failed") })[status];
