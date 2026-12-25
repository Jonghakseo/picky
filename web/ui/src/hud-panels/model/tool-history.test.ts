/** PickyTests/PickyToolHistoryEntryTests.swift and PickyToolHistoryPresentationTests.swift. */
import type { PickyToolActivity } from "@src/protocol";
import { describe, expect, it } from "vitest";
import {
  bashOutput, durationText, entryDetail, filterEntries, genericSummary, inlineSummary, isFiltering, isInRange, lineCount, nameColumnCharacters, NO_FILTER, recordView, searchableText,
  toolEntry, ToolEntries, type ToolStatus,
} from "./tool-history";

const place = { home: "/Users/kim", cwd: "/work/app" };
const tool = (name: string, args?: unknown, more: Partial<PickyToolActivity> = {}): PickyToolActivity => ({ toolCallId: more.toolCallId ?? name, name, status: "succeeded", ...(args === undefined ? {} : { argsPreview: typeof args === "string" ? args : JSON.stringify(args) }), ...more });
const entry = (...parts: Parameters<typeof tool>) => toolEntry(tool(...parts), place);

describe("a row", () => {
  // parity: P07-233
  it("runs, is done or failed by the Host's word, those of older records too", () => {
    expect(["started", "running", "succeeded", "failed", "error"].map((status) => entry("bash", {}, { status } as Partial<PickyToolActivity>).status)).toEqual(["running", "running", "succeeded", "failed", "failed"]);
  });

  // parity: P08-090, P08-091
  it("is named and titled by what the call was about", () => {
    const row = (name: string, args: unknown) => { const { displayName, title, context } = entry(name, args); return [displayName, title, context]; };
    expect(row("read", { path: "/Users/kim/notes/a.md" })).toEqual(["read", "a.md", "~/notes"]);
    expect(row("edit", { file_path: "a.md" })).toEqual(["edit", "a.md", undefined]);
    expect(row("bash", { command: "pnpm test", title: "Run the tests" })).toEqual(["bash", "Run the tests", undefined]);
    expect(row("mcp__jira__get_issue", { fields: "summary", issue_key: "COM-1" })).toEqual(["get_issue", "COM-1", "jira"]);
    expect(row("ask_user_question", { questions: [{ prompt: "Which one?" }] })).toEqual(["ask", "Which one?", undefined]);
    expect(row("subagent", { command: "subagent run worker -- 'Fix it'" })).toEqual(["subagent", "Fix it", undefined]);
    expect(row("subagent", { command: "subagent batch --agent a --task x --agent b --task y" })).toEqual(["subagent", "a, b", undefined]);
    expect(row("Unknown", { title: "free text" })).toEqual(["Unknown", "Unknown", undefined]);
    expect(row("todo_write", { todos: [] })[0]).toBe("todo");
  });

  // parity: P08-108
  it("of a registered tool shows its one meaningful argument", () => {
    const title = (name: string, args: unknown) => entry(name, args).title;
    expect(title("grep", { pattern: "x", path: "src" })).toBe("x in src");
    expect(title("grep", { pattern: "x", path: "." })).toBe("x");
    expect(title("web_search", { queries: ["a", "b", "c"] })).toBe("a +2");
    expect(title("fetch_content", { url: "https://picky.day/x" })).toBe("picky.day/x");
    expect(title("cron", { command: "cron list" })).toBe("list");
  });

  it("on Windows takes the name and the folder apart at a backslash", () => {
    const windows = { home: "C:\\Users\\kim", cwd: "C:\\Users\\kim\\app" };
    expect(toolEntry(tool("read", { path: "C:\\Users\\kim\\app\\src\\a.ts" }), windows)).toMatchObject({ title: "a.ts", context: "~\\app\\src" });
    expect(toolEntry(tool("write", { path: "/c/Users/kim/b.ts" }), windows)).toMatchObject({ title: "b.ts", context: "~" });
  });

  // parity: P08-092, P08-093
  it("prefers the time Pi measured and says anything unknown is running", () => {
    const span = { startedAt: "2026-12-06T10:00:00.000Z", endedAt: "2026-12-06T10:00:02.500Z" };
    expect([entry("bash", {}, span).durationMs, entry("bash", {}, { ...span, durationMs: 40 }).durationMs, entry("bash", {}, { startedAt: span.endedAt, endedAt: span.startedAt }).durationMs]).toEqual([2500, 40, undefined]);
    expect([800, 9_999, 12_300, 125_000].map(durationText)).toEqual(["0.8s", "10.0s", "12s", "2m 05s"]);
    const status = (raw: string): ToolStatus => entry("bash", {}, { status: raw as "failed" }).status;
    expect(["succeeded", "failed", "error", "started"].map(status)).toEqual(["succeeded", "failed", "failed", "running"]);
  });

  // parity: P08-089
  it("shares a name column between 4 and 15 characters wide", () => {
    expect([nameColumnCharacters(["ls"]), nameColumnCharacters(["read", "web_search"]), nameColumnCharacters(["conversations_history"])]).toEqual([4, 10, 15]);
  });
});

describe("the calls of a range", () => {
  // parity: P08-015
  it("start with its first moment and end before its last", () => {
    const at = (startedAt?: string) => (startedAt === undefined ? {} : { startedAt });
    const range = { start: "2026-12-06T10:00:00Z", end: "2026-12-06T11:00:00Z" };
    expect([isInRange(at("2026-12-06T10:00:00.000Z"), range), isInRange(at("2026-12-06T11:00:00Z"), range), isInRange(at(), range), isInRange(at(), {})]).toEqual([true, false, false, true]);
  });

  // parity: P08-082
  it("keep the entries of calls that did not change", () => {
    const entries = new ToolEntries(place);
    const first = entries.in({}, [tool("read", { path: "a" }), tool("bash", {}, { status: "running" })]);
    const second = entries.in({}, [tool("read", { path: "a" }), tool("bash", {}, { status: "succeeded" })]);
    expect(second[0]).toBe(first[0]);
    expect([first[1]!.status, second[1]!.status]).toEqual(["running", "succeeded"]);
  });
});

describe("arguments", () => {
  // parity: P08-111
  it("of a read name its lines", () => {
    const range = (args: object) => entryDetail(tool("read", { path: "a", ...args }));
    expect([range({ offset: 10, limit: 20 }), range({ offset: 10 }), range({ limit: 20 }), range({})]).toMatchObject([{ range: "L10\u2013L29" }, { range: "from L10" }, { range: "first 20 lines" }, {}]);
  });

  // parity: P08-110
  it("of a subagent and a todo call read as one line", () => {
    const line = (name: string, args: unknown, more = {}) => inlineSummary(entryDetail(tool(name, args, more)));
    expect(line("subagent", { command: 'subagent run worker --main -- "Fix the build\nthen ship"' })).toBe("run worker \u00b7 Fix the build");
    expect(line("subagent", undefined, { subagentSummary: { action: "batch", agents: ["a", "b", "a", "c"] } })).toBe("batch \u00d74 (a, b, \u2026)");
    expect(line("subagent", { command: "subagent chain --agent a --task 'x y' --agent b --task z" })).toBe("chain \u00d72 (a \u2192 b)");
    expect(line("subagent", { command: "subagent status 3" })).toBe("status 3");
    expect(line("todo_write", { todos: [{ content: "A", status: "completed" }, { content: "B", status: "in_progress" }] })).toBe("2 tasks \u00b7 \u2192 B");
    expect(line("todo_write", { op: "patch", set: [{ id: "1", status: "completed" }, { id: "2", status: "completed" }], add: [{ content: "C" }], remove: ["9"] })).toBe("\u2713 2 done \u00b7 + 1 \u00b7 \u2212 1");
  });

  it("split words like a shell, quotes and escapes included", () => {
    const detail = entryDetail(tool("subagent", { command: `subagent run  worker -- say "a \\"b\\" c" it\\'s 'd "e"'` }));
    expect(detail).toMatchObject({ kind: "subagent", agents: ["worker"], task: `say a "b" c it's d "e"` });
    expect(entryDetail(tool("subagent", { command: "subagent run worker" })).kind).toBe("generic");
  });

  // parity: P08-109
  it("of an unknown tool lead with what identifies something", () => {
    expect(genericSummary('{"fields":"summary","issue_key":"COM-1"}')).toBe("issue_key: COM-1");
    expect(genericSummary('{"zeta":"z","alpha":3}')).toBe("alpha: 3");
    expect([genericSummary('{"list":[1]}'), genericSummary("{")]).toEqual([undefined, undefined]);
  });
});

describe("filters", () => {
  const entries = [
    entry("read", { path: "src/로그인.ts", offset: 10, limit: 5 }), entry("bash", { command: "pnpm Test" }, { status: "failed", resultPreview: "Boom" }),
    entry("edit", { path: "b.ts", edits: [{ oldText: "SESSION", newText: "cookie" }] }), entry("Other", { note: "deploy" }),
  ];
  const names = (filter: Partial<typeof NO_FILTER>) => filterEntries(entries, { ...NO_FILTER, ...filter }).map(({ name }) => name);

  // parity: P08-085
  it("search every text of a call, trimmed and in any case", () => {
    expect(names({ query: "  pnpm test " })).toEqual(["bash"]);
    expect(names({ query: "boom" })).toEqual(["bash"]);
    expect(names({ query: "session" })).toEqual(["edit"]);
    expect(names({ query: "DEPLOY" })).toEqual(["Other"]);
    expect(names({ query: "l10\u2013l14" })).toEqual(["read"]);
    expect(names({ query: "로그인".normalize("NFD") })).toEqual(["read"]);
    expect(searchableText(entries[1]!)).toBe("bash\nBoom\npnpm Test");
  });

  // parity: P08-086
  it("combine kinds and failures", () => {
    expect(names({ categories: new Set(["read", "edit"]) })).toEqual(["read", "edit"]);
    expect(names({ failuresOnly: true })).toEqual(["bash"]);
    expect(names({ categories: new Set(["read"]), failuresOnly: true })).toEqual([]);
    expect([isFiltering(NO_FILTER), isFiltering({ ...NO_FILTER, query: " " }), isFiltering({ ...NO_FILTER, failuresOnly: true })]).toEqual([false, false, true]);
  });
});

describe("the structured view", () => {
  const view = (name: string, args: unknown, result?: unknown, status: ToolStatus = "succeeded") => recordView({ name, status }, typeof args === "string" ? args : JSON.stringify(args), result === undefined ? undefined : JSON.stringify(result));

  // parity: P08-099, P08-098
  it("needs complete arguments, or there is none", () => {
    expect(view("edit", { path: "a", edits: [{ oldText: "a", newText: "" }, { oldText: "c", newText: "d" }] })).toMatchObject({ kind: "edit", file: "a", changes: [{ oldText: "a", newText: "" }, { oldText: "c", newText: "d" }] });
    expect(view("edit", { path: "a", edits: [{ oldText: "a", newText: "b" }, { oldText: "c" }] })).toBeUndefined();
    expect(view("write", { path: "a", content: "" })).toMatchObject({ kind: "write", content: "" });
    expect([view("write", { path: "a" }), view("write", '{"path":"a","content":"cut'), view("bash", { command: "x" })]).toEqual([undefined, undefined, undefined]);
    expect(view("todo_write", { op: "patch", set: "x", add: [{ content: "a" }] })).toBeUndefined();
  });

  // parity: P08-100
  it("of a todo call shows the whole list, or only what a patch changed", () => {
    expect(view("todo_write", { todos: [{ content: "A", status: "completed" }, { content: "B", status: "pending" }] })).toEqual({ kind: "todo", isSnapshot: true, items: [{ marker: "done", text: "A" }, { marker: "pending", text: "B" }] });
    expect(view("todo_write", { op: "patch", set: [{ content: "A", status: "in_progress" }], add: [{ content: "C" }], remove: ["b"] })).toEqual({ kind: "todo", isSnapshot: false, items: [{ marker: "active", text: "A" }, { marker: "added", text: "C" }, { marker: "removed", text: "b" }] });
  });

  // parity: P08-101
  it("of a question shows labels, free text, and how it ended", () => {
    const args = { questions: JSON.stringify([{ type: "radio", prompt: "Where?", options: [{ value: "r", label: "Repo" }] }, { id: "why", type: "text", question: "Why?" }, { id: "none", type: "checkbox", prompt: "More?", options: ["a"] }]) };
    expect(view("ask_user_question", args, { cancelled: false, value: { q1: "r", why: "r", none: [] } })).toEqual({
      kind: "ask", state: "answered", questions: [{ prompt: "Where?", type: "radio", answers: ["Repo"] }, { prompt: "Why?", type: "text", answers: ["r"] }, { prompt: "More?", type: "checkbox", answers: [] }],
    });
    const state = (result: unknown, status?: ToolStatus) => (view("ask_user_question", args, result, status) as { state: string }).state;
    expect([state({ cancelled: true }), state(undefined, "running"), state(undefined)]).toEqual(["cancelled", "awaiting", "unavailable"]);
    expect(view("ask_user_question", { questions: [{ type: "slider", prompt: "x" }] })).toBeUndefined();
  });

  // parity: P08-095
  it("of a command takes Pi's exit line off its output", () => {
    expect(bashOutput("a\nb\n\nCommand exited with code 3\n")).toEqual({ body: "a\nb", exitCode: 3 });
    expect(bashOutput("Command exited with code 1")).toEqual({ body: "", exitCode: 1 });
    expect(bashOutput("echo Command exited with code 1")).toEqual({ body: "echo Command exited with code 1" });
    expect([lineCount(""), lineCount("a\nb")]).toEqual([0, 2]);
  });
});
