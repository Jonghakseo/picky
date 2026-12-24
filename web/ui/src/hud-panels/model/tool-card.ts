/**
 * What one tool call shows in the side panel and in the conversation's call list, a port of
 * Picky/HUD/ToolHistory/PickyToolCallCard.swift. Built from the call's arguments, the text Pi gave the model, and the facts Pi
 * recorded beside it. Notes meant for the model ("Command exited with code 1", "Do not poll") become facts instead of text, so
 * this file depends on Pi's exact wording. It holds meaning; `tool-card-text.ts` turns it into words.
 *
 * Beyond the Mac: paths of both systems (paths.ts), and CRLF line ends, which Windows programs print.
 */
import { recoverStringValue } from "../../room/policy/presence";
import { firstLine, integerOf, jsonObject, objectList, stringOf, type JsonObject } from "./json";
import { changedLines } from "./line-diff";
import { displayPath, fileName, homeRelative, parentFolder, resolveFolder, type PathPlace } from "./paths";

export type ToolCardIcon = "terminal" | "read" | "image" | "edit" | "write" | "search" | "folder" | "checklist" | "code" | "agent" | "question" | "web" | "memory" | "tool";

export type ToolCardTitle = { kind: "text"; text: string } | { kind: "todoUpdated" } | { kind: "script"; calls: string[] } | { kind: "question" };

export type ToolCardFact =
  | { kind: "exitCode"; code: number }
  | { kind: "aborted" }
  | { kind: "timedOut"; seconds?: number }
  | { kind: "failed" }
  | { kind: "lines"; count: number }
  | { kind: "readRange"; start: number; end: number; total?: number }
  | { kind: "image"; type: string }
  | { kind: "background"; run?: number }
  | { kind: "matches"; count: number }
  | { kind: "items"; count: number }
  | { kind: "progress"; done: number; total: number }
  | { kind: "diff"; added: number; removed: number }
  | { kind: "answers"; count: number }
  | { kind: "results"; count: number };

export type ToolCardPlaceholder = "noOutput" | "noMatches" | "runsInBackground" | "dismissed" | "emptyFolder";

export type ToolCardNote =
  | { kind: "outputTrimmed"; skippedLines: number; logPath?: string }
  | { kind: "firstMatchesOnly"; count: number }
  | { kind: "firstItemsOnly"; count: number }
  | { kind: "lineTooLong"; line: number };

export interface CardDiffLine { kind: "context" | "added" | "removed" | "gap"; number: string; text: string }
export interface ChecklistItem { status: "pending" | "inProgress" | "completed"; text: string }
export interface CardAnswer { question: string; answer: string }
export interface CardListItem { title: string; detail?: string }
export interface CardMatch { location: string; text: string }

export type ToolCardBody =
  | { kind: "none" }
  | { kind: "code"; lines: string[]; firstLineNumber?: number }
  | { kind: "prose"; lines: string[] }
  | { kind: "diff"; lines: CardDiffLine[] }
  | { kind: "image"; path: string }
  | { kind: "checklist"; items: ChecklistItem[] }
  | { kind: "answers"; answers: CardAnswer[] }
  | { kind: "list"; items: CardListItem[] }
  | { kind: "matches"; matches: CardMatch[] };

export interface ToolCard {
  icon: ToolCardIcon;
  title: ToolCardTitle;
  /** Where the call ran or what it touched, dim beside the title in the list. */
  context?: string;
  /** The folder the command ran in, with the home folder as `~`. */
  workingDirectory?: string;
  /** The file, path or query the panel names above the body. */
  subject?: string;
  subjectIsCode: boolean;
  /** A command or script, one element per line. */
  command: string[];
  commandIsShell: boolean;
  facts: ToolCardFact[];
  placeholder?: ToolCardPlaceholder;
  body: ToolCardBody;
  note?: ToolCardNote;
  /** A file the panel can open: the one read or written, or the full output log. As recorded; `openablePath` resolves it. */
  openablePath?: string;
  failed: boolean;
}

export interface ToolCardInput {
  name: string;
  /** Originals once they were read, the session's previews until then. */
  arguments?: string | undefined;
  result?: string | undefined;
  details?: string | undefined;
  failed: boolean;
  place: PathPlace;
}

interface Call {
  name: string;
  argumentsText: string | undefined;
  hasResult: boolean;
  args: JsonObject;
  details: JsonObject;
  failed: boolean;
  place: PathPlace;
  /** Previews stop at 500 characters, mid-JSON; the head of a string value still reads. */
  string(key: string): string | undefined;
}

export function buildToolCard(input: ToolCardInput): ToolCard {
  const args = jsonObject(input.arguments);
  const isCut = Object.keys(args).length === 0;
  const call: Call = {
    name: input.name.toLowerCase(), argumentsText: input.arguments, hasResult: input.result !== undefined,
    args, details: jsonObject(input.details), failed: input.failed, place: input.place,
    string: (key) => (stringOf(args[key]) ?? (isCut ? recoverStringValue(input.arguments, key) : undefined)) || undefined,
  };
  const text = clean(input.result ?? "");
  const card: ToolCard = { icon: "tool", title: { kind: "text", text: "" }, subjectIsCode: true, command: [], commandIsShell: true, facts: [], body: { kind: "none" }, failed: input.failed };
  const fill = BUILDERS[call.name];
  if (fill) fill(card, call, text);
  else fillUnknown(card, call, text, input.name);
  if (card.title.kind === "text" && card.title.text === "") card.title = titled(input.name);
  return card;
}

const titled = (text: string): ToolCardTitle => ({ kind: "text", text });

function fillUnknown(card: ToolCard, call: Call, text: string, name: string): void {
  const summary = Object.keys(call.args).sort().map((key) => call.args[key]).find((value) => typeof value === "string");
  card.title = titled(typeof summary === "string" ? firstLine(summary) : name);
  if (summary !== undefined) card.context = name;
  const lines = trimmedLines(stripModelNotes(text));
  if (lines.length === 0) card.placeholder = "noOutput";
  else card.body = { kind: "prose", lines };
  if (call.failed) card.facts = [{ kind: "failed" }];
}

/* Per tool ------------------------------------------------------------------------------------------------------------------- */

const BUILDERS: Readonly<Record<string, (card: ToolCard, call: Call, text: string) => void>> = {
  bash: fillBash, bash_async: fillBash, read: fillRead, edit: fillEdit, write: fillWrite, grep: fillSearch, find: fillSearch, ls: fillSearch,
  todo_write: fillTodo, todowrite: fillTodo, codemode: fillCodemode, subagent: fillSubagent, ask_user_question: fillQuestion,
  web_search: fillWebSearch, memory_recall: fillMemoryRecall,
};

/** Takes what `pattern` matches out of a text. */
class Cut {
  constructor(public text: string) {}
  take(pattern: RegExp): RegExpExecArray | undefined {
    const match = pattern.exec(this.text);
    if (!match) return undefined;
    this.text = this.text.slice(0, match.index) + this.text.slice(match.index + match[0].length);
    return match;
  }
}

const numberOf = (text: string | undefined): number | undefined => (text === undefined ? undefined : Number(text));

function fillBash(card: ToolCard, call: Call, text: string): void {
  const { details } = call;
  card.icon = "terminal";
  // A command the user ran from the composer is previewed as `$ command`, not JSON.
  const userCommand = call.argumentsText?.startsWith("$ ") ? call.argumentsText.slice(2) : undefined;
  const { folder, command } = splitLeadingCd(call.string("command") ?? userCommand ?? "");
  const ranIn = folder === undefined ? (call.string("cwd") ?? call.place.cwd) : resolveFolder(folder, call.place);
  if (ranIn !== undefined) card.workingDirectory = homeRelative(ranIn, call.place);
  card.command = command.split("\n");
  card.title = titled(firstLine(call.string("title") ?? command));
  const rest = new Cut(text);
  // `runInBackground` returns the finished job inline when it ends inside the sync window.
  const job = /^\[[^\]\n]+\] (succeeded|failed|timed_out|killed|shutdown)(?: \(exit (-?\d+)\))? in [^\n]*\n?/.exec(text);
  const jobStatus = stringOf(details.status) ?? job?.[1];
  const logPath = stringOf(details.logPath);
  const isBackground = call.name === "bash_async" || text.startsWith("Started background job") || text.startsWith("Command is still running after") || (details.jobId !== undefined && details.jobId !== null);
  if (isBackground && !job && (jobStatus === undefined || jobStatus === "queued" || jobStatus === "running")) {
    card.facts = [{ kind: "background" }];
    card.placeholder = "runsInBackground";
    if (logPath !== undefined) card.openablePath = logPath;
    return;
  }
  let exitCode = integerOf(details.exitCode);
  let [aborted, timedOut, failedWithoutCode] = [false, false, false];
  let timeoutSeconds: number | undefined;
  if (job) {
    exitCode ??= numberOf(job[2]);
    timedOut = jobStatus === "timed_out";
    aborted = jobStatus === "killed" || jobStatus === "shutdown";
    failedWithoutCode = jobStatus === "failed";
    rest.text = text.slice(job[0].length);
    const log = logPath ?? rest.take(/\n*Log: ([^\n]+)\s*$/)?.[1];
    if (logPath !== undefined) rest.take(/\n*Log: ([^\n]+)\s*$/);
    const shown = rest.take(/^\((showing the last (\d+) of (\d+) lines)?[^\n]*read the log below for the full output\)\n?/);
    if (shown?.[1]) card.note = { kind: "outputTrimmed", skippedLines: Math.max(0, Number(shown[3]) - Number(shown[2])), ...(log === undefined ? {} : { logPath: log }) };
    if (log !== undefined) card.openablePath = log;
  }
  if (userCommand !== undefined) {
    const status = rest.take(/^(ok|exit (-?\d+)|cancelled)(?:: ?|\s*$)/);
    if (status) {
      exitCode ??= numberOf(status[2]);
      aborted = status[1] === "cancelled";
    }
  }
  // Pi appends its status after the trimmed-output notice, and enhanced bash a hint after that, so the trailing lines come off first.
  for (;;) {
    let match: RegExpExecArray | undefined;
    if (rest.take(/\n*\[macOS hint\][^\n]*\s*$/)) continue;
    if ((match = rest.take(/\n*Command exited with code (-?\d+)\s*$/))) exitCode ??= Number(match[1]);
    else if (rest.take(/\n*Command aborted\s*$/)) aborted = true;
    else if ((match = rest.take(/\n*Command timed out after (\d+) seconds[^\n]*\s*$/))) [timedOut, timeoutSeconds] = [true, Number(match[1])];
    else if (rest.take(/\n*Command terminated without an exit code\s*$/)) failedWithoutCode = true;
    else break;
  }
  const trimmed = rest.take(/\n*\[Showing (?:lines (\d+)-\d+ of \d+|last [^\]]*? of line (\d+))[^\]]*?(?:Full output: ([^\]]+))?\]\s*$/);
  if (trimmed) {
    const path = stringOf(details.fullOutputPath) ?? trimmed[3]?.trim();
    card.note = { kind: "outputTrimmed", skippedLines: Math.max(0, Number(trimmed[1] ?? trimmed[2] ?? 1) - 1), ...(path === undefined ? {} : { logPath: path }) };
    if (path !== undefined) card.openablePath = path;
  }
  const lines = trimmedLines(rest.text);
  const isEmpty = lines.length === 0 || (lines.length === 1 && lines[0] === "(no output)");
  if (isEmpty) card.placeholder = "noOutput";
  else card.body = { kind: "code", lines };
  if (timedOut) card.facts = [{ kind: "timedOut", ...(timeoutSeconds === undefined ? {} : { seconds: timeoutSeconds }) }];
  else if (aborted) card.facts = [{ kind: "aborted" }];
  else if (exitCode !== undefined && exitCode !== 0) card.facts = [{ kind: "exitCode", code: exitCode }];
  else if (call.failed || failedWithoutCode) card.facts = [{ kind: "failed" }];
  else if (!isEmpty) card.facts = [{ kind: "lines", count: lines.length }];
}

/** Title, folder and path shared by `read`, `edit` and `write`. */
function fillFileHeader(card: ToolCard, call: Call): string {
  const path = call.string("path") ?? "";
  card.title = titled(fileName(path, call.place));
  const shown = displayPath(path, call.place);
  const folder = parentFolder(shown, call.place);
  if (folder) card.context = folder;
  card.subject = shown;
  card.openablePath = path;
  return path;
}

/** A failed file call shows the reason Pi gave, not content that was never read or written. */
function fillFailure(card: ToolCard, text: string): void {
  card.facts = [{ kind: "failed" }];
  const lines = trimmedLines(text);
  if (lines.length > 0) card.body = { kind: "prose", lines };
}

function fillRead(card: ToolCard, call: Call, text: string): void {
  card.icon = "read";
  const path = fillFileHeader(card, call);
  if (text.includes('"type": "image"') || text.startsWith("Read image file")) {
    // `Read image file assets/image/a.png [image/png]` (Pi 1.11 names the file): the type is the bracketed one.
    const type = (/\[image\/([A-Za-z0-9+.-]+)\]/.exec(text) ?? /image\/([A-Za-z0-9+.-]+)/.exec(text))?.[1] ?? "";
    card.icon = "image";
    card.body = { kind: "image", path };
    card.facts = [{ kind: "image", type: type.toUpperCase() }];
    return;
  }
  if (call.failed) return fillFailure(card, text);
  let start = Math.max(1, integerOf(call.args.offset) ?? 1);
  // A first line over Pi's byte limit comes back as a note to the model and no text.
  const tooLong = /^\s*\[Line (\d+) is [^\]\n]*exceeds [^\]\n]*limit[^\]\n]*\]\s*$/.exec(text);
  if (tooLong) {
    card.note = { kind: "lineTooLong", line: Number(tooLong[1]) };
    return;
  }
  let end: number | undefined;
  let total: number | undefined;
  const rest = new Cut(text);
  const showing = rest.take(/\n*\[Showing lines (\d+)-(\d+) of (\d+)[^\]]*\]\s*$/);
  if (showing) [start, end, total] = [Number(showing[1]), Number(showing[2]), Number(showing[3])];
  else {
    const more = rest.take(/\n*\[(\d+) more lines in file\. Use offset=(\d+) to continue\.\]\s*$/);
    if (more) total = Number(more[2]) - 1 + Number(more[1]);
  }
  const lines = withoutBlankEnd(rest.text);
  if (lines.length === 0) {
    // No result yet (a read still running) says nothing; an empty original is an empty file.
    if (call.hasResult) card.facts = [{ kind: "lines", count: 0 }];
    return;
  }
  card.body = { kind: "code", lines, firstLineNumber: start };
  card.facts = [{ kind: "readRange", start, end: end ?? start + lines.length - 1, ...(total === undefined ? {} : { total }) }];
}

function fillEdit(card: ToolCard, call: Call, text: string): void {
  card.icon = "edit";
  fillFileHeader(card, call);
  if (call.failed) return fillFailure(card, text);
  const recorded = parseDiff(stringOf(call.details.diff) ?? "");
  const lines = recorded.length > 0 ? recorded : diffFromEdits(call.args);
  if (lines.length > 0) card.body = { kind: "diff", lines };
  card.facts = [{ kind: "diff", added: lines.filter((line) => line.kind === "added").length, removed: lines.filter((line) => line.kind === "removed").length }];
}

function fillWrite(card: ToolCard, call: Call, text: string): void {
  card.icon = "write";
  fillFileHeader(card, call);
  if (call.failed) return fillFailure(card, text);
  const lines = withoutBlankEnd(clean(call.string("content") ?? ""));
  card.body = { kind: "code", lines, firstLineNumber: 1 };
  card.facts = [{ kind: "lines", count: lines.length }];
}

function fillSearch(card: ToolCard, call: Call, text: string): void {
  const isList = call.name === "ls";
  card.icon = isList ? "folder" : "search";
  const path = call.string("path") ?? call.place.cwd ?? "";
  if (isList) card.title = titled(displayPath(path, call.place));
  else {
    card.title = titled(`\u201c${firstLine(call.string("pattern") ?? "")}\u201d`);
    card.subject = displayPath(path, call.place);
  }
  const rest = new Cut(text);
  // Pi ends a capped list with one bracket of notices joined by ". ".
  const notice = rest.take(/\n*\[([^\]\n]*(?:limit reached|Some lines truncated)[^\]\n]*)\]\s*$/)?.[1];
  const matches = notice === undefined ? null : /(\d+) (?:matches|results) limit reached/.exec(notice);
  const entries = notice === undefined ? null : /(\d+) entries limit reached/.exec(notice);
  if (matches) card.note = { kind: "firstMatchesOnly", count: Number(matches[1]) };
  else if (entries) card.note = { kind: "firstItemsOnly", count: Number(entries[1]) };
  const lines = trimmedLines(rest.text);
  if (isList && lines.length === 1 && lines[0] === "(empty directory)") card.placeholder = "emptyFolder";
  else if (lines.length === 0 || /^No (?:matches|files)/.test(lines[0]!)) card.placeholder = "noMatches";
  else if (call.name === "grep") {
    const grouped = groupedMatches(lines, call.string("path"), call.place);
    card.body = { kind: "matches", matches: grouped.matches };
    card.facts = [{ kind: "matches", count: grouped.count }];
    // Rows then carry only line numbers, so a folder search names its one file above them.
    if (grouped.file !== undefined && path !== "" && grouped.file !== fileName(path, call.place)) {
      card.subject = displayPath(`${path}${path.includes("\\") && !path.includes("/") ? "\\" : "/"}${grouped.file}`, call.place);
    }
  } else {
    card.body = { kind: "code", lines };
    card.facts = [{ kind: "items", count: lines.length }];
  }
}

function fillTodo(card: ToolCard, call: Call, text: string): void {
  card.icon = "checklist";
  card.title = { kind: "todoUpdated" };
  const items = (objectList(call.details.tasks) ?? []).map((task): ChecklistItem => ({ status: checklistStatus(task.status), text: stringOf(task.content) ?? "" }));
  if (items.length === 0) {
    card.body = { kind: "prose", lines: trimmedLines(text) };
    return;
  }
  // Unfinished work first: the list is read for what is left.
  const done = items.filter((item) => item.status === "completed");
  card.body = { kind: "checklist", items: [...items.filter((item) => item.status !== "completed"), ...done] };
  card.facts = [{ kind: "progress", done: done.length, total: items.length }];
}

function checklistStatus(raw: unknown): ChecklistItem["status"] {
  if (raw === "completed" || raw === "done") return "completed";
  return raw === "in_progress" || raw === "active" ? "inProgress" : "pending";
}

function fillCodemode(card: ToolCard, call: Call, text: string): void {
  card.icon = "code";
  const calls = (objectList(call.details.calls) ?? []).flatMap((item) => (typeof item.name === "string" ? [item.name.split("__").at(-1)!] : []));
  card.title = { kind: "script", calls };
  card.command = (call.string("code") ?? "").split("\n");
  card.commandIsShell = false;
  const rest = new Cut(text);
  rest.take(/^Script (?:completed|failed)\s*\nWall time [^\n]*\n(?:Output:\s*\n)?/);
  const lines = trimmedLines(rest.text.replaceAll("Script error:\n", "").replaceAll("No tool calls were made.", ""));
  if (lines.length === 0) card.placeholder = "noOutput";
  else {
    card.body = { kind: "code", lines };
    card.facts = [call.failed ? { kind: "failed" } : { kind: "lines", count: lines.length }];
  }
}

function fillSubagent(card: ToolCard, call: Call, text: string): void {
  card.icon = "agent";
  const command = call.string("command") ?? "";
  const launch = objectList(call.details.launches)?.[0];
  const agent = stringOf(launch?.agent) ?? /\brun\s+([A-Za-z0-9_-]+)/.exec(command)?.[1];
  // Only `run <role> -- <task>` has one task; a batch or a control command is shown as written.
  const task = /^\s*(?:subagent\s+)?run\s+\S+[^\n]*?\s--\s([\s\S]*)$/.exec(command)?.[1]?.replace(/^["' \n]+|["' \n]+$/g, "");
  card.title = titled(firstLine(task ?? command));
  if (agent !== undefined) [card.context, card.subject] = [agent, agent];
  card.subjectIsCode = false;
  if (task === undefined) card.command = command.split("\n");
  const run = integerOf(launch?.runId) ?? numberOf(/run #(\d+)/.exec(text)?.[1]);
  if (run !== undefined) card.facts = [{ kind: "background", run }];
  const lines = trimmedLines(task ?? stripModelNotes(text).replace(/Started async subagent run #\d+[^\n]*/g, ""));
  if (lines.length > 0) card.body = { kind: "prose", lines };
}

function fillQuestion(card: ToolCard, call: Call, text: string): void {
  card.icon = "question";
  const title = call.string("title");
  card.title = title === undefined ? { kind: "question" } : titled(firstLine(title));
  if (call.details.cancelled === true || text.includes("dismissed without a submitted answer")) {
    card.placeholder = "dismissed";
    return;
  }
  const values = jsonValue(call.details.value);
  const answers = (objectList(call.args.questions) ?? []).flatMap((question): CardAnswer[] => {
    const id = stringOf(question.id);
    const answer = id === undefined ? undefined : values[id];
    if (id === undefined || answer === undefined) return [];
    return [{ question: stringOf(question.question) ?? stringOf(question.prompt) ?? id, answer: Array.isArray(answer) ? answer.join(", ") : String(answer) }];
  });
  if (answers.length === 0) card.body = { kind: "prose", lines: trimmedLines(text) };
  else {
    card.body = { kind: "answers", answers };
    card.facts = [{ kind: "answers", count: answers.length }];
  }
}

const jsonValue = (value: unknown): JsonObject => (value !== null && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : {});
const strings = (value: unknown): string[] | undefined => (Array.isArray(value) && value.every((item) => typeof item === "string") ? value : undefined);

function fillWebSearch(card: ToolCard, call: Call, text: string): void {
  card.icon = "web";
  const queries = strings(call.details.queries) ?? strings(call.args.queries) ?? [call.string("query") ?? ""];
  card.title = titled(firstLine(queries[0] ?? ""));
  card.subject = queries.map((query) => `\u201c${query}\u201d`).join("  ");
  card.subjectIsCode = false;
  const sources = text.split("\n").flatMap((line): CardListItem[] => {
    const match = /^Source:\s*(.*?)\s*\(https?:\/\/([^/)\s]+)[^)]*\)\s*$/.exec(line);
    return match ? [{ title: match[1]!, detail: match[2]! }] : [];
  });
  card.body = sources.length > 0 ? { kind: "list", items: sources } : { kind: "prose", lines: trimmedLines(stripModelNotes(text)) };
  card.facts = [{ kind: "results", count: integerOf(call.details.totalResults) ?? sources.length }];
}

function fillMemoryRecall(card: ToolCard, call: Call, text: string): void {
  card.icon = "memory";
  const query = call.string("query");
  card.title = titled(query === undefined ? (call.string("id") ?? "") : `\u201c${firstLine(query)}\u201d`);
  const matches = objectList(call.details.matches) ?? [];
  if (matches.length === 0) {
    card.body = { kind: "prose", lines: trimmedLines(stripModelNotes(text)) };
    return;
  }
  card.body = {
    kind: "list",
    items: matches.map((match) => {
      const scope = [stringOf(match.scope), stringOf(match.topic)].filter((part) => part !== undefined).join(" \u00b7 ");
      return { title: stringOf(match.title) ?? "", ...(scope ? { detail: scope } : {}) };
    }),
  };
  card.facts = [{ kind: "items", count: matches.length }];
}

/* Text ----------------------------------------------------------------------------------------------------------------------- */

/** Removes what never reads as output: terminal color codes, the block a dynamic-scope extension appends, and tabs, which break columns. */
export function clean(text: string): string {
  return text
    .replaceAll("\r\n", "\n")
    .replace(/<!--PI_DYNAMIC_SCOPE_START-->[\s\S]*?<!--PI_DYNAMIC_SCOPE_END-->/g, "")
    .replaceAll("<!--PI_DYNAMIC_SCOPE_END-->", "")
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replaceAll("\t", "    ");
}

const MODEL_NOTE = /^\s*(?:Use \w+ with |Use page:|Continue reading with)|[Dd][Oo] [Nn][Oo][Tt] (?:[Cc][Aa][Ll][Ll] [Ss][Ll][Ee][Ee][Pp]|[Pp][Oo][Ll][Ll])|The result will arrive automatically|If you have not told the user/;

/** Drops lines written to steer the model, not to inform the user. */
export const stripModelNotes = (text: string): string => text.split("\n").filter((line) => !MODEL_NOTE.test(line)).join("\n");

function withoutBlankEnd(text: string): string[] {
  const lines = text.split("\n");
  while (lines.length > 0 && lines.at(-1)!.trim() === "") lines.pop();
  return lines;
}

function trimmedLines(text: string): string[] {
  const lines = withoutBlankEnd(text);
  const first = lines.findIndex((line) => line.trim() !== "");
  return first > 0 ? lines.slice(first) : lines;
}

/** Splits a leading `cd <folder> &&` (or `;`) off a command: most commands start with one, and the folder belongs beside the command. */
export function splitLeadingCd(command: string): { folder?: string; command: string } {
  const match = /^\s*cd\s+("[^"]+"|'[^']+'|[^\s;&]+)\s*(?:&&|;)\s*/.exec(command);
  if (!match) return { command };
  return { folder: match[1]!.replace(/^["']+|["']+$/g, ""), command: command.slice(match[0].length) };
}

/* Structured bodies ---------------------------------------------------------------------------------------------------------- */

/** Pi's own diff text: a sign, the line's number, the line. */
export function parseDiff(diff: string): CardDiffLine[] {
  return diff.split(/\r?\n/).flatMap((line): CardDiffLine[] => {
    if (line.trim() === "...") return [{ kind: "gap", number: "", text: "" }];
    const match = /^\s*(\d+) ?(.*)$/.exec(line.slice(1));
    if (!match) return [];
    return [{ kind: line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : "context", number: match[1]!, text: clean(match[2]!) }];
  });
}

/** A line diff of each replaced block, for edits saved before Pi recorded a diff. */
function diffFromEdits(args: JsonObject): CardDiffLine[] {
  const listed = objectList(args.edits) ?? [];
  const edits = listed.length === 0 && (args.oldText !== undefined || args.newText !== undefined) ? [args] : listed;
  return edits.flatMap((edit, index): CardDiffLine[] => {
    const [before, after] = [(stringOf(edit.oldText) ?? "").split(/\r?\n/), (stringOf(edit.newText) ?? "").split(/\r?\n/)];
    const { removed, added } = changedLines(before, after);
    const rows = (lines: string[], picked: ReadonlySet<number>, kind: "removed" | "added"): CardDiffLine[] => lines.flatMap((line, at) => (picked.has(at) ? [{ kind, number: "", text: clean(line) }] : []));
    return [...(index > 0 ? [{ kind: "gap" as const, number: "", text: "" }] : []), ...rows(before, removed, "removed"), ...rows(after, added, "added")];
  });
}

interface MatchSplit { file: string; number: string; text: string; isMatch: boolean }

/**
 * `file:N: text` match rows and `file-N- text` context rows. Both the text (`at 10:30: ok`) and a file name (`2026-11-26-notes.md`)
 * can hold what looks like a separator, so a row is split where its prefix is a file the result names: the searched file itself, or
 * the file of a match row. When every match is in one file, the file is said once above the list instead of on every row.
 */
export function groupedMatches(lines: readonly string[], searchPath: string | undefined, place: PathPlace): { matches: CardMatch[]; count: number; file?: string } {
  const candidates = lines.map((line) => {
    const splits: MatchSplit[] = [];
    // A lookahead, because one separator may start inside the one before it.
    for (const match of line.matchAll(/(?=([:-])(\d+)\1(?: |$))/g)) {
      if (match.index > 0) splits.push({ file: line.slice(0, match.index), number: match[2]!, text: line.slice(match.index + match[2]!.length + 2).replace(/^ /, ""), isMatch: match[1] === ":" });
    }
    return splits;
  });
  let known = new Set<string>();
  if (searchPath) {
    const name = fileName(searchPath, place);
    if (candidates.some((splits) => splits.some((split) => split.file === name))) known = new Set([name]);
  }
  // A match row's first split names its file; a context row's first split is a dash one.
  if (known.size === 0) known = new Set(candidates.flatMap((splits) => (splits[0]?.isMatch ? [splits[0].file] : [])));
  const chosen = candidates.map((splits) => splits.find((split) => known.has(split.file)) ?? splits[0]);
  const files = new Set(chosen.flatMap((split) => (split ? [split.file] : [])));
  const only = files.size === 1 ? [...files][0] : undefined;
  return {
    matches: chosen.map((split, index) => (split ? { location: only === undefined ? `${split.file}:${split.number}` : split.number, text: split.text } : { location: "", text: lines[index]! })),
    count: chosen.filter((split) => split?.isMatch && known.has(split.file)).length,
    ...(only === undefined ? {} : { file: only }),
  };
}

/* Copy ----------------------------------------------------------------------------------------------------------------------- */

/** What the copy button puts on the clipboard: what the body shows, as text (`PickyToolCallPanelContent.copyText`). */
export function toolCardCopyText(card: ToolCard): string | undefined {
  const { body } = card;
  switch (body.kind) {
    case "code":
    case "prose": return body.lines.join("\n");
    case "diff": return body.lines.map((line) => ({ gap: "...", added: `+ ${line.text}`, removed: `- ${line.text}`, context: `  ${line.text}` })[line.kind]).join("\n");
    case "image": return body.path;
    case "checklist": return body.items.map((item) => `- ${item.text}`).join("\n");
    case "answers": return body.answers.map((answer) => `${answer.question}: ${answer.answer}`).join("\n");
    case "list": return body.items.map((item) => (item.detail === undefined ? item.title : `${item.title} \u2014 ${item.detail}`)).join("\n");
    case "matches": return body.matches.map((match) => [match.location, match.text].filter(Boolean).join(" ")).join("\n");
    case "none": return card.command.length === 0 ? undefined : card.command.join("\n");
  }
}
