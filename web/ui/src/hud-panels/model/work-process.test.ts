/** PickyTests/PickyWorkProcessTimelineTests.swift and PickyToolHistoryScopePolicyTests.swift. */
import type { PickySessionMessage } from "@src/protocol";
import { beforeAll, describe, expect, it } from "vitest";
import { setLocale } from "../../i18n";
import { toolEntry, type ToolEntry } from "./tool-history";
import { activityTurn, foldedRun, thoughtLabel, workCopyText, WorkProcess, workTimeline, type WorkInput } from "./work-process";

const at = (seconds: number): string => new Date(Date.UTC(2026, 11, 6, 9, 36, seconds)).toISOString();
const message = (id: string, kind: PickySessionMessage["kind"], seconds: number, more: Partial<PickySessionMessage> = {}): PickySessionMessage => ({ id, kind, createdAt: at(seconds), ...more }) as PickySessionMessage;
const thought = (id: string, seconds: number, text = id) => message(id, "agent_thinking", seconds, { text });
const call = (id: string, seconds: number, status: "running" | "succeeded" = "succeeded"): ToolEntry => toolEntry({ toolCallId: id, name: "bash", status, argsPreview: `{"command":"${id}"}`, startedAt: at(seconds) }, {});
const input = (messages: PickySessionMessage[], entries: ToolEntry[], more: Partial<WorkInput> = {}): WorkInput => ({ messages, entries, isRunning: true, isWritingReply: false, isPreparingToolCall: false, ...more });
const shape = (items: ReturnType<typeof workTimeline>) => items.map((item) => (item.kind === "thought" ? `${item.thought.id}${item.thought.isLive ? "*" : ""}` : item.entries.map((entry) => entry.id).join("+")));

beforeAll(() => setLocale("ko"));

describe("the work process", () => {
  // parity: P08-113
  it("puts a thought before the call it led to and joins calls without one between", () => {
    const messages = [thought("old", 0), message("u", "user_text", 1), thought("t1", 3), thought("blank", 4, "  "), thought("t2", 6)];
    expect(shape(workTimeline(input(messages, [call("a", 2), call("b", 3), call("c", 5), call("d", 6)])))).toEqual(["a", "t1", "b+c", "t2", "d"]);
  });

  // parity: P08-114
  it("marks the newest thought live only while the Pickle does nothing else", () => {
    const messages = [message("u", "user_text", 0), thought("t", 1)];
    const live = (more: Partial<WorkInput>, entries: ToolEntry[] = []) => shape(workTimeline(input(messages, entries, more)));
    expect([live({}), live({ isWritingReply: true }), live({ isPreparingToolCall: true }), live({ isRunning: false }), live({}, [call("a", 2)])]).toEqual([["t*"], ["t"], ["t"], ["t"], ["t", "a"]]);
  });

  // parity: P08-115
  it("keeps thoughts the daemon dropped until the next request", () => {
    const work = new WorkProcess();
    expect(work.update(input([message("u", "user_text", 0), thought("t", 1)], [call("a", 2)]))).toBe(true);
    expect(work.update(input([message("u", "user_text", 0)], [call("a", 2)], { isRunning: false }))).toBe(false);
    expect(shape(work.items)).toEqual(["t", "a"]);
    expect(work.update(input([message("u", "user_text", 0), message("u2", "user_text", 9)], []))).toBe(true);
    expect(work.items).toEqual([]);
  });

  // parity: P08-116
  it("folds a run of more than three calls but never the running one", () => {
    const calls = [1, 2, 3, 4].map((index) => call(`c${index}`, index));
    const ids = (entries: ToolEntry[], isExpanded = false) => { const { leading, hiddenCount, running } = foldedRun(entries, isExpanded); return [leading.map((entry) => entry.id).join(), hiddenCount, running?.id]; };
    expect(ids(calls)).toEqual(["c1,c2", 2, undefined]);
    expect(ids([...calls.slice(0, 3), call("r", 9, "running")])).toEqual(["c1,c2,c3", 0, "r"]);
    expect(ids([...calls, call("r", 9, "running")])).toEqual(["c1,c2", 2, "r"]);
    expect(ids(calls, true)).toEqual(["c1,c2,c3,c4", 0, undefined]);
  });

  // parity: P08-120
  it("copies thoughts with their label and calls as a list", () => {
    const items = workTimeline(input([message("u", "user_text", 0), thought("t", 1, "hmm")], [call("ls", 2), call("pwd", 3)]));
    expect(workCopyText(items)).toBe(`${thoughtLabel({ id: "t", text: "hmm", at: at(1), isLive: false })}\nhmm\n\n- bash ls\n- bash pwd`);
  });
});

describe("the turn an activity chip sums", () => {
  const snapshot = (more: object) => ({ activitySnapshot: { edit: 0, bash: 0, thinking: 0, other: 0, ...more } }) as Partial<PickySessionMessage>;
  // parity: P08-013, P08-014, P08-010, P08-012
  it("adds its blocks up and floors its whole seconds", () => {
    const messages = [message("early", "agent_activity", 1, snapshot({ bash: 5 })), message("u", "user_text", 2), message("a", "agent_activity", 10, snapshot({ bash: 2, read: 1 })), message("b", "agent_activity", 31, snapshot({ bash: 1, subagent: 2 }))];
    messages[3]!.createdAt = new Date(Date.parse(at(31)) + 900).toISOString();
    expect(activityTurn("a", messages)).toMatchObject({ range: { start: at(2) }, elapsedSeconds: 29, summary: { bash: 3, read: 1, subagent: 2, edit: 0 } });
    expect(activityTurn("a", messages)).toEqual(activityTurn("b", messages));
    const early = activityTurn("early", messages)!;
    expect([early.range.start, early.elapsedSeconds, early.summary.bash]).toEqual([undefined, undefined, 5]);
    expect(activityTurn("u", messages)).toBeUndefined();
  });

  // parity: P08-011, P08-009
  it("starts at a request that still ran when a slash command was sent", () => {
    const messages = [message("u", "user_text", 0), message("c", "command_receipt", 5), message("a", "agent_activity", 9, snapshot({}))];
    expect(activityTurn("a", messages)?.range).toEqual({ start: at(0), end: at(9) });
  });
});
