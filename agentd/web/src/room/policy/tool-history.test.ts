/**
 * The tool history sheet's rows and ranges, against the Mac's rules (`PickyToolHistoryRenderer`,
 * `PickyToolHistoryPresentation`, `PickyToolDescriptorRegistry`, `PickyToolHistoryScopePolicy`), and how a detail answer
 * or its absence reads.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { PickySessionMessage } from "../../../../src/protocol";
import type { RemoteToolHistoryEntry } from "../../../../src/remote/protocol";
import { setLocale } from "../i18n";
import { mergeTurnActivitySnapshots } from "./message";
import { detailState, durationText, inputText, parseToolHistory, toolHistoryRow } from "./tool-history";
import { activityRange, currentTurnRange } from "./tool-history-scope";

// Tests run without the bundled tables, so catalog copy reads as its key.
beforeAll(() => setLocale("en"));

function entry(name: string, args: unknown, extra: Partial<RemoteToolHistoryEntry> = {}): RemoteToolHistoryEntry {
  return { toolCallId: `${name}-1`, name, status: "succeeded", argsPreview: typeof args === "string" ? args : JSON.stringify(args), ...extra };
}

describe("a call as a row", () => {
  it("names a file tool by its file, with the parent folder dimmed and the home folder as ~", () => {
    const row = toolHistoryRow(entry("read", { path: "/Users/someone/project/src/App.tsx", offset: 1 }, { durationMs: 840 }));
    expect(row).toMatchObject({ displayName: "read", title: "App.tsx", context: "~/project/src", filePath: "/Users/someone/project/src/App.tsx", category: "read", icon: "read" });
    expect(durationText(row.durationMs)).toBe("0.8s");
  });

  it("reads a file path from a preview cut mid-JSON", () => {
    const row = toolHistoryRow(entry("edit", '{"path":"src/queue.ts","oldText":"const a = 1;\\nconst b', { status: "failed" }));
    expect(row).toMatchObject({ title: "queue.ts", context: "src", filePath: "src/queue.ts", status: "failed" });
  });

  it("titles a shell call by its title, else the command's first line", () => {
    expect(toolHistoryRow(entry("bash", { command: "pnpm test\n--watch=false", title: "Run tests" })).title).toBe("Run tests");
    expect(toolHistoryRow(entry("bash", { command: "pnpm test\n--watch=false" })).title).toBe("pnpm test");
    // A command typed in the composer is previewed as `$ command`.
    expect(toolHistoryRow(entry("bash", "$ ls -la")).title).toBe("ls -la");
  });

  it("shows an MCP tool by its own name with the server as context, and its identifying argument", () => {
    const row = toolHistoryRow(entry("mcp__linear__get_issue", { fields: "summary", issue_key: "COM-1" }));
    expect(row).toMatchObject({ displayName: "get_issue", context: "linear", title: "COM-1" });
  });

  it("uses the registered summary of known tools and keeps an unknown tool's name", () => {
    expect(toolHistoryRow(entry("grep", { pattern: "TODO", path: "docs" })).title).toBe("TODO in docs");
    expect(toolHistoryRow(entry("web_search", { queries: ["picky pwa", "preact"] })).title).toBe("picky pwa +1");
    expect(toolHistoryRow(entry("fetch_content", { url: "https://example.com/a" })).title).toBe("example.com/a");
    expect(toolHistoryRow(entry("something_new", { title: "free text" })).title).toBe("something_new");
  });

  it("names todo, question and subagent calls as the Mac does", () => {
    expect(toolHistoryRow(entry("todo_write", { op: "patch", set: [{ id: "1", status: "completed" }] }))).toMatchObject({ displayName: "todo", title: "hud.toolHistory.todo.updated" });
    expect(toolHistoryRow(entry("ask_user_question", { questions: [{ prompt: "Ship it?\nmore" }] }))).toMatchObject({ displayName: "ask", title: "Ship it?" });
    expect(toolHistoryRow(entry("subagent", { command: 'subagent run searcher --fork -- "find the tests"' })).title).toBe("find the tests");
    expect(toolHistoryRow(entry("subagent", {}, { subagentAction: "batch", subagentAgents: ["a", "b"] })).title).toBe("a, b");
  });

  it("formats durations as the Mac's trailing column", () => {
    expect(durationText(12_400)).toBe("12s");
    expect(durationText(125_000)).toBe("2m 05s");
    expect(durationText(undefined)).toBeUndefined();
  });

  it("reads the gateway's answer and leaves malformed calls out", () => {
    const parsed = parseToolHistory({ entries: [entry("read", { path: "a" }), { name: "x" }, null], omitted: 3, cwd: "/w" });
    expect(parsed.rows.map((row) => row.id)).toEqual(["read-1"]);
    expect(parsed).toMatchObject({ omitted: 3, cwd: "/w" });
    expect(parseToolHistory(undefined)).toEqual({ rows: [], omitted: 0 });
    // A session whose snapshot left its calls out: not "no calls", but on the Mac, with the calls held since kept.
    expect(parseToolHistory({ entries: [], toolsIncomplete: true })).toEqual({ rows: [], omitted: 0, toolsIncomplete: true });
    expect(parseToolHistory({ entries: [entry("read", { path: "a" })], toolsIncomplete: true }).rows).toHaveLength(1);
  });
});

describe("one call's input and output", () => {
  it("shows a shell call's input as its command, anything else as saved", () => {
    const shell = toolHistoryRow(entry("bash", { command: "ls" }));
    expect(inputText(shell, '{\n  "command": "echo <b>hi</b>"\n}')).toBe("echo <b>hi</b>");
    const read = toolHistoryRow(entry("read", { path: "a" }));
    expect(inputText(read, '{\n  "path": "a"\n}')).toBe('{\n  "path": "a"\n}');
  });

  it("says why the original is missing, and passes a cut output on with its mark", () => {
    expect(detailState({ ok: true, data: { status: "ready", text: "<script>x</script>", truncated: true } })).toEqual({
      kind: "ready",
      text: "<script>x</script>",
      truncated: true,
      attachmentsOmitted: false,
    });
    expect(detailState({ ok: false, error: { code: "macOffline" } })).toEqual({ kind: "note", note: "macOffline" });
    expect(detailState({ ok: false, error: { code: "timeout" } })).toEqual({ kind: "note", note: "failed" });
    expect(detailState({ ok: true, data: { status: "pending" } })).toEqual({ kind: "note", note: "pending" });
    expect(detailState({ ok: true, data: { status: "whatever" } })).toEqual({ kind: "note", note: "unavailable" });
  });
});

function message(id: string, kind: PickySessionMessage["kind"], minute: number, extra: Partial<PickySessionMessage> = {}): PickySessionMessage {
  return { id, kind, createdAt: `2026-12-12T10:${String(minute).padStart(2, "0")}:00.000Z`, ...extra } as PickySessionMessage;
}

const snapshot = { read: 1, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 };

describe("which calls a tap opens", () => {
  it("the current request: everything since the latest request", () => {
    const messages = [message("u1", "user_text", 1), message("a1", "agent_text", 2), message("u2", "user_text", 5)];
    expect(currentTurnRange(messages)).toEqual({ start: "2026-12-12T10:05:00.000Z" });
    expect(currentTurnRange([])).toEqual({});
  });

  it("an activity summary: its whole turn, from the request up to the turn's last summary, a slash command mid-request not splitting it", () => {
    const messages = [
      message("u1", "user_text", 1),
      message("c1", "command_receipt", 2),
      message("s1", "agent_activity", 3, { activitySnapshot: snapshot }),
      message("u2", "user_text", 4),
      message("s2", "agent_activity", 6, { activitySnapshot: snapshot }),
      message("s3", "agent_activity", 8, { activitySnapshot: snapshot }),
      message("c2", "command_receipt", 9),
      message("s4", "agent_activity", 10, { activitySnapshot: snapshot }),
    ];
    expect(activityRange("s1", messages)).toEqual({ start: "2026-12-12T10:01:00.000Z", end: "2026-12-12T10:03:00.000Z" });
    const wholeTurn = { start: "2026-12-12T10:04:00.000Z", end: "2026-12-12T10:08:00.000Z" };
    expect(activityRange("s2", messages)).toEqual(wholeTurn);
    expect(activityRange("s3", messages)).toEqual(wholeTurn);
    // The room draws one summary per turn, summed into the last: the same range.
    expect(activityRange("s3", mergeTurnActivitySnapshots(messages))).toEqual(wholeTurn);
    // A command after a finished turn starts its own range.
    expect(activityRange("s4", messages)).toEqual({ start: "2026-12-12T10:09:00.000Z", end: "2026-12-12T10:10:00.000Z" });
    expect(activityRange("missing", messages)).toEqual({});
  });
});
