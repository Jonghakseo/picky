import { describe, expect, it } from "vitest";
import type { PickyExtensionUiRequest } from "../protocol.js";
import { registerPickleShowCommands } from "./pickle-show-cli.js";
import { runFakeCli, session, sessionHandlers, type FakeHandler } from "./__tests__/fake-cli-deps.js";

const NOW = new Date(2026, 10, 20, 12, 0, 0, 0);
const local = (hours: number, minutes: number) => new Date(2026, 10, 20, hours, minutes).toISOString();

const question: PickyExtensionUiRequest = {
  id: "req-1",
  sessionId: "p-1",
  method: "select",
  title: "Which environment?",
  options: ["Staging", "Production"],
  createdAt: local(11, 0),
};

const waiting = session({
  id: "p-1",
  title: "Deploy",
  status: "waiting_for_input",
  cwd: "/work",
  createdAt: local(9, 0),
  updatedAt: local(11, 0),
  unread: true,
  currentAssistantRun: { model: "anthropic/claude-sonnet", thinkingLevel: "high" },
  contextUsage: { tokens: 420, contextWindow: 1000, percent: 42 },
  pendingExtensionUiRequest: question,
  todoState: { tasks: [{ id: "t1", content: "Build", status: "completed" }, { id: "t2", content: "Ship", activeForm: "Shipping", status: "in_progress" }], updatedAt: local(11, 0) },
  changedFiles: Array.from({ length: 12 }, (_, index) => ({ path: `src/file-${index}.ts`, status: "M" })),
  artifacts: [{ id: "a1", kind: "github", title: "#5101", url: "https://github.com/example/repo/pull/5101", updatedAt: local(11, 0) }],
  finalAnswer: "x".repeat(7_000),
});

function run(argv: string[], handlers: Record<string, FakeHandler> = {}, options: Parameters<typeof runFakeCli>[3] = {}) {
  return runFakeCli(registerPickleShowCommands, argv, {
    ...sessionHandlers([waiting]),
    listDockGroups: () => ({ type: "dockGroupsSnapshot", groups: [{ id: "g-1", name: "Ops", color: 1, collapsed: false, memberSessionIds: ["p-1"] }] }),
    ...handlers,
  }, { now: NOW, ...options });
}

describe("picky pickle-show", () => {
  it("prints the state, the question with how to answer it, the work, and the final answer", async () => {
    const result = await run(["pickle-show", "latest"]);
    const lines = result.out.split("\n");
    expect(lines.slice(0, 7)).toEqual([
      "p-1\twaiting_for_input\tDeploy",
      "cwd: /work",
      "group: Ops (g-1)",
      "created: 09:00  updated: 11:00",
      "model: anthropic/claude-sonnet  thinking: high  context: 42%",
      "unread",
      "Waiting for an answer:",
    ]);
    expect(result.out).toContain("  1) Staging\n");
    expect(result.out).toContain("Answer: picky pickle-answer p-1 --request req-1 <option or number>");
    expect(result.out).toContain("todo: 1/2 done; now: Shipping\n");
    expect(result.out).toContain("changed files: 12\n");
    expect(result.out).toContain("  and 2 more\n");
    expect(result.out).toContain("  github\t#5101\thttps://github.com/example/repo/pull/5101\n");
    expect(result.out).toContain(`Final answer:\n${"x".repeat(7_000)}\n`);
  });

  it("asks for the end of the conversation and says when the Pickle keeps none", async () => {
    const conversation = session({
      ...waiting,
      messageJournalAvailable: true,
      messages: [
        { id: "m1", kind: "user_text", createdAt: local(9, 1), text: "Deploy it" },
        { id: "m2", kind: "agent_question", createdAt: local(9, 2), question },
        { id: "m3", kind: "agent_error", createdAt: local(9, 3), errorMessage: "Rate limited" },
      ],
    });
    const result = await run(["pickle-show", "p-1", "--messages", "5"], { getPickle: () => ({ type: "pickleSessionUpdated", session: conversation }) });
    expect(result.frames).toContainEqual({ type: "getPickle", sessionId: "p-1", messages: 5 });
    expect(result.out).toContain("Conversation:\n[09:01] you: Deploy it\n[09:02] pickle asked: Which environment?\n[09:03] pickle error: Rate limited\n");

    const none = await run(["pickle-show", "p-1", "--messages"], { getPickle: () => ({ type: "pickleSessionUpdated", session: { ...waiting, messageJournalAvailable: false } }) });
    expect(none.frames).toContainEqual({ type: "getPickle", sessionId: "p-1", messages: 20 });
    expect(none.out).toContain("(the conversation is not available for this Pickle)");
  });

  it("emits the documented JSON shape", async () => {
    const result = await run(["pickle-show", "p-1", "--json"]);
    const pickle = JSON.parse(result.out).pickle;
    expect(JSON.parse(result.out).schemaVersion).toBe(1);
    expect(pickle).toMatchObject({ id: "p-1", status: "waiting_for_input", unread: true, archived: false, notifications: { main: false, macos: false }, model: "anthropic/claude-sonnet", thinkingLevel: "high", dockGroup: { id: "g-1", name: "Ops" }, pendingQuestion: { id: "req-1" }, todo: { done: 1, total: 2, inProgress: "Shipping" } });
    expect(pickle).not.toHaveProperty("messages");
  });

  it("keeps the main agent's call bounded: no JSON, a cut final answer, and at most 20 messages", async () => {
    expect((await run(["pickle-show", "p-1", "--json"], {}, { mainAgent: true })).failure?.code).toBe(64);
    const text = await run(["pickle-show", "p-1"], {}, { mainAgent: true });
    expect(text.out).toContain("(1000 more characters left out)");
    expect(text.out).not.toContain("x".repeat(6_001));
    const capped = await run(["pickle-show", "p-1", "--messages", "200"], {}, { mainAgent: true });
    expect(capped.frames[0]).toEqual({ type: "getPickle", sessionId: "p-1", messages: 20 });
    expect((await run(["pickle-show", "p-1", "--messages", "0"])).failure?.code).toBe(64);
  });
});

describe("picky pickle-answer", () => {
  const ack: FakeHandler = () => ({ type: "ack" });

  it("sends the answer as the app would and prints what was answered", async () => {
    const result = await run(["pickle-answer", "p-1", "2"], { answerExtensionUi: ack });
    expect(result.frames.at(-1)).toEqual({ type: "answerExtensionUi", sessionId: "p-1", requestId: "req-1", value: "Production" });
    expect(result.out).toBe("Answered req-1 of p-1 (Which environment?): Production\n");
    const json = await run(["pickle-answer", "p-1", "--cancel", "--json"], { answerExtensionUi: ack });
    expect(JSON.parse(json.out)).toEqual({ schemaVersion: 1, id: "p-1", requestId: "req-1", answered: { cancelled: true } });
  });

  it("prints the question and exits 64 when the answer fits nothing", async () => {
    const result = await run(["pickle-answer", "p-1", "Moon"], { answerExtensionUi: ack });
    expect(result.failure?.code).toBe(64);
    expect(result.failure?.message).toContain("Question req-1 (select): Which environment?");
    expect(result.frames.map((frame) => frame.type)).not.toContain("answerExtensionUi");
  });

  it("refuses a Pickle with no question, an approval Picky asks the user for, and a Pickle answering itself", async () => {
    const idle = session({ id: "p-idle" });
    const approval = session({ id: "p-vault", pendingExtensionUiRequest: { ...question, method: "confirm", presentation: { code: "connectorGmailSearch", params: { query: "invoices" } } } });
    const handlers = { ...sessionHandlers([waiting, idle, approval]), answerExtensionUi: ack };
    const nothing = await runFakeCli(registerPickleShowCommands, ["pickle-answer", "p-idle", "yes"], handlers);
    expect(nothing.failure).toEqual({ code: 1, message: "Pickle p-idle is not waiting for an answer." });
    const vault = await runFakeCli(registerPickleShowCommands, ["pickle-answer", "p-vault", "yes"], handlers);
    expect(vault.failure?.code).toBe(1);
    expect(vault.failure?.message).toContain("Answer it in Picky");

    const caller = { bindingId: "b", sessionId: "p-1", piSessionId: "pi-1", generation: 0 };
    const self = await runFakeCli(registerPickleShowCommands, ["pickle-answer", "p-1", "1"], handlers, { env: { PICKY_CLI_CONTEXT: JSON.stringify(caller), PI_SESSION_ID: "pi-1" } });
    expect(self.failure).toEqual({ code: 1, message: "A Pickle cannot answer its own question; this command runs inside Pickle p-1." });
    // A process the Pickle started (a subagent) inherits its binding, or only its daemon's session id: still the same Pickle.
    const inherited = await runFakeCli(registerPickleShowCommands, ["pickle-answer", "p-1", "1"], handlers, { env: { PICKY_CLI_CONTEXT: JSON.stringify(caller), PI_SESSION_ID: "pi-other" } });
    expect(inherited.failure?.message).toContain("runs inside Pickle p-1");
    const owned = await runFakeCli(registerPickleShowCommands, ["pickle-answer", "p-1", "1"], handlers, { env: { PICKY_AGENTD_SESSION_ID: "p-1" } });
    expect(owned.failure?.message).toContain("runs inside Pickle p-1");
    const other = await runFakeCli(registerPickleShowCommands, ["pickle-answer", "p-1", "1"], handlers, { env: { PICKY_AGENTD_SESSION_ID: "p-other" } });
    expect(other.failure).toBeUndefined();
    expect([...nothing.frames, ...vault.frames, ...self.frames, ...inherited.frames, ...owned.frames].map((frame) => frame.type)).not.toContain("answerExtensionUi");
  });

  it("answers only the question --request names, and prints the one pending now when it changed", async () => {
    const pinned = await run(["pickle-answer", "p-1", "--request", "req-1", "1"], { answerExtensionUi: ack });
    expect(pinned.frames.at(-1)).toMatchObject({ type: "answerExtensionUi", requestId: "req-1", value: "Staging" });
    const stale = await run(["pickle-answer", "p-1", "--request", "req-0", "1"], { answerExtensionUi: ack });
    expect(stale.failure?.code).toBe(1);
    expect(stale.failure?.message).toContain("Pickle p-1 does not wait on req-0; it asks this now:");
    expect(stale.failure?.message).toContain("Question req-1 (select): Which environment?");
    expect(stale.failure?.message).toContain("Answer: picky pickle-answer p-1 --request req-1 <option or number>");
    expect(stale.frames.map((frame) => frame.type)).not.toContain("answerExtensionUi");
  });
});
