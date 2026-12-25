/** The working line of an open conversation: what it says for each state, and how long it says it (P01-116 to P01-124). */
import { describe, expect, it } from "vitest";
import type { PickyAgentSession, PickyToolActivity } from "@src/protocol";
import type { PresenceLine } from "../page/protocol";
import { fakeHost, listed, openSession, startCore } from "../testing/core-page";
import { until } from "../testing/fake-host";
import { HeldLine, type LiveLine } from "./presence-line";

const live = (phase: PresenceLine["phase"], detail?: string): LiveLine => ({ line: { phase, ...(detail ? { detail } : {}) } });

/** Says what shows at each moment, and lets the line ask again as its timer would. */
function play(steps: ReadonlyArray<readonly [at: number, live: LiveLine]>, until_: number): Array<[at: number, text: string]> {
  const held = new HeldLine();
  const shown: Array<[number, string]> = [];
  const note = (at: number, { phase, detail }: PresenceLine): void => {
    const text = detail ? `${phase} ${detail}` : phase;
    if (shown.at(-1)?.[1] !== text) shown.push([at, text]);
  };
  for (const [index, [at, target]] of steps.entries()) {
    const end = steps[index + 1]?.[0] ?? until_;
    for (let now = at; now < end;) {
      const { line, again } = held.update(target, now);
      note(now, line);
      if (again === undefined) break;
      now += again;
    }
  }
  return shown;
}

describe("the line over time", () => {
  // parity: P01-122
  it("keeps each wording for 1.5 s and then shows only the latest change", () => {
    expect(play([[0, live("working", "a")], [300, live("working", "b")], [600, live("readingFile", "c")], [5_000, live("editingFile", "d")]], 9_000))
      .toEqual([[0, "working a"], [1_500, "readingFile c"], [5_000, "editingFile d"]]);
  });

  // parity: P01-123
  it("goes back to thinking only after 5 s without a step", () => {
    expect(play([[0, live("working", "a")], [2_000, live("thinking")], [6_000, live("working", "b")], [6_500, live("thinking")]], 20_000))
      .toEqual([[0, "working a"], [6_000, "working b"], [11_500, "thinking"]]);
  });

  // parity: P01-121
  it("starts and stops waiting for the user at once", () => {
    expect(play([[0, live("working", "a")], [100, live("waitingForInput")], [200, live("thinking")]], 9_000)).toEqual([[0, "working a"], [100, "waitingForInput"], [200, "thinking"]]);
  });

  // parity: P01-117
  it("says for 5 s that a step ended, unless a new one starts", () => {
    const after = (endedAt?: number): LiveLine => ({ ...live("thinking"), finished: { toolCallId: "t", ...(endedAt === undefined ? {} : { endedAt }), line: { phase: "workCompleted", detail: "a" } } });
    expect(play([[0, live("working", "a")], [3_000, after(2_900)]], 20_000)).toEqual([[0, "working a"], [3_000, "workCompleted a"], [7_900, "thinking"]]);
    expect(play([[0, live("working", "a")], [3_000, after()], [4_600, live("working", "b")]], 20_000)).toEqual([[0, "working a"], [3_000, "workCompleted a"], [4_600, "working b"]]);
  });
});

describe("the line of a Pickle", () => {
  const AT = "2026-12-01T00:00:00.000Z";
  const tool = (name: string, args: Record<string, unknown>, more: Partial<PickyToolActivity> = {}): PickyToolActivity => ({ toolCallId: "t", name, status: "running", argsPreview: JSON.stringify(args), startedAt: AT, ...more } as PickyToolActivity);

  async function lineOf(session: Partial<PickyAgentSession>): Promise<PresenceLine | null> {
    const host = await fakeHost();
    host.add({ id: "a", status: "running", messages: [{ id: "m", kind: "user_text", createdAt: AT, text: "go" }], ...session });
    const page = startCore(host);
    await listed(page);
    return openSession(page, "a")().presence.line!;
  }

  // parity: P01-115, P01-116, P08-106
  it.each<[string, PickyToolActivity, Partial<PresenceLine>]>([
    ["the file that is read", tool("read", { path: "/shop/cart.ts" }), { phase: "readingFile", detail: "cart.ts", path: "/shop/cart.ts" }],
    ["the file of several edits", tool("multiedit", { file_path: "/shop/cart.ts" }), { phase: "editingFile", detail: "cart.ts", path: "/shop/cart.ts" }],
    ["the file that is written", tool("write", { path: "C:/shop/cart.ts" }), { phase: "writingFile", detail: "cart.ts", path: "C:/shop/cart.ts" }],
    ["a file by its name", tool("edit", { path: "C:\\work\\a b.ts" }), { phase: "editingFile", detail: "a b.ts", path: "C:\\work\\a b.ts" }],
    ["a skill by its name", tool("read", { path: "/x/skills/perf/SKILL.md" }), { phase: "working", skill: "perf" }],
    ["also with a Windows path", tool("read", { path: "C:\\x\\skills\\perf\\SKILL.md" }), { phase: "working", skill: "perf" }],
    ["a command by its title, even when the arguments are cut", tool("bash", {}, { argsPreview: '{"title":"Run \\"all\\" tests\\nnow","command":"rm -r' }), { phase: "working", detail: 'Run "all" tests' }],
    ["a command without a title not at all", tool("bash", { command: "rm -rf /" }), { phase: "working" }],
    ["delegated agents", tool("subagent", {}, { subagentSummary: { action: "run", agents: ["worker", " "] } as never }), { phase: "working", agents: ["worker"] }],
  ])("names %s", async (_name, activity, line) => {
    expect(await lineOf({ tools: [activity] })).toEqual({ ...line, startedAt: AT });
  });

  // parity: P22-050
  it("counts from the request that was confirmed last, and not at all once the Pickle rests", async () => {
    const asked = (id: string, createdAt: string) => ({ id, kind: "user_text" as const, createdAt, text: id });
    const later = "2026-12-01T00:05:00.000Z";
    expect(await lineOf({ messages: [asked("first", AT), { id: "r", kind: "agent_text", createdAt: AT, text: "ok" }, asked("second", later)] })).toEqual({ phase: "thinking", startedAt: later });
    expect(await lineOf({ status: "completed", messages: [asked("first", AT)] })).toBeNull();
  });

  // parity: P01-118
  it("calls no launched background work done", async () => {
    const ended = { status: "succeeded" as const, endedAt: new Date().toISOString() };
    expect(await lineOf({ tools: [tool("grep", {}, ended)] })).toMatchObject({ phase: "workCompleted" });
    expect(await lineOf({ tools: [tool("grep", {}, { ...ended, status: "failed" })] })).toMatchObject({ phase: "workFailed" });
    for (const name of ["bash_async", "subagent", "ask_user_question"]) expect((await lineOf({ tools: [tool(name, {}, ended)] }))?.phase).toBe("thinking");
    expect(await lineOf({ tools: [tool("bash", {}, { ...ended, resultPreview: '{"content":[],"details":{"jobId":"j","status":"runn' })] })).toMatchObject({ phase: "thinking" });
    expect(await lineOf({ tools: [tool("bash", {}, { ...ended, resultPreview: '{"details":{"jobId":"j","status":"succeeded"}}' })] })).toMatchObject({ phase: "workCompleted" });
  });

  // parity: P01-117
  it("calls no file that was read or written a step that is done", async () => {
    for (const name of ["read", "edit", "multiedit", "write"]) expect((await lineOf({ tools: [tool(name, { path: "/shop/cart.ts" }, { status: "succeeded", endedAt: new Date().toISOString() })] }))?.phase).toBe("thinking");
  });

  // parity: P01-124
  it("is gone when the agent has answered, restarts, or does not run", async () => {
    const cycle = { cycleId: "c", runtimeInstanceId: "r", phase: "settled", controlGeneration: 1 } as never;
    expect(await lineOf({ agentCycle: cycle })).toBeNull();
    expect(await lineOf({ runtimeRecovery: { phase: "restarting" } as never })).toBeNull();
    expect(await lineOf({ status: "completed" })).toBeNull();
  });

  // parity: P01-113, P01-114
  it.each([["sessionReplyWritingUpdated", { writing: true }, "writing"], ["sessionToolCallPreparingUpdated", { preparing: true }, "preparing"]] as const)("says what %s reports", async (type, change, phase) => {
    const host = await fakeHost();
    host.add({ id: "a", status: "running", messages: [{ id: "m", kind: "user_text", createdAt: AT, text: "go" }] });
    const page = startCore(host);
    await listed(page);
    const view = openSession(page, "a");
    expect(view().presence.line?.phase).toBe("thinking");
    host.broadcast({ type, sessionId: "a", ...change });
    await until("it says so", () => view().presence.line?.phase === phase);
    expect(view().presence.line).toEqual({ phase, startedAt: AT });
  });

  // parity: P01-119, P01-120, P01-122, P23-024, P23-026
  it("follows the live signals, and changes later by itself when it had to wait", async () => {
    const host = await fakeHost();
    host.add({ id: "a", status: "running" });
    const page = startCore(host);
    await listed(page);
    const view = openSession(page, "a");
    const line = () => view().presence.line;
    const retry = (change: object) => host.broadcast({ type: "sessionAutoRetryUpdated", sessionId: "a", retry: { attempt: 2, maxAttempts: 5, errorCode: "429", errorMessage: "slow down\nplease", retryAt: AT, ...change } });
    expect(line()).toEqual({ phase: "thinking" });
    host.broadcast({ type: "sessionReplyWritingUpdated", sessionId: "a", writing: true });
    await until("the signal is there", () => view().presence.writing);
    expect(line()?.phase).toBe("thinking");
    retry({});
    await until("the latest change shows", () => line()?.phase !== "thinking");
    expect(line()).toEqual({ phase: "retrying", attempt: 2, maxAttempts: 5, retryAt: AT, detail: "429 · slow down" });
    retry({ waitingForNetwork: true });
    await until("it waits for the network", () => line()?.phase === "waitingForNetwork");
  });
});
