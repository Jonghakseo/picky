/** The session list and the dock around the moments when the Host is late, away, or says something odd. */
import { describe, expect, it } from "vitest";
import type { AsyncTask } from "@src/domain/async-task-contract";
import type { PickySessionMessage } from "@src/protocol";
import { connectInProcess, type InProcessPage } from "./bridge/in-process";
import { SESSION_COMMAND_TIMEOUT_MS } from "./commands/context";
import { memoryStores } from "./stores";
import { FAST, fakeHost, listed, openSession, rowIds, run, settled, startCore, state, status } from "./testing/core-page";
import { until, type FakeHost } from "./testing/fake-host";

const AT = "2026-12-01T00:00:00.000Z";
const later = (seconds: number): string => new Date(Date.parse(AT) + seconds * 1_000).toISOString();
const text = (id: string, words: string, kind: PickySessionMessage["kind"] = "agent_text"): PickySessionMessage => ({ id, kind, createdAt: AT, text: words });
const patch = (change: object) => [{ type: "metaPatch", patch: change } as never];
const order = (page: InProcessPage) => state(page, "dock").entries.map((entry) => (entry.kind === "session" ? entry.id : `${entry.group.id}[${entry.group.memberIds.join()}]`));
const messagesOf = (page: InProcessPage, topic: string): number => page.received.filter((sent) => (JSON.parse(sent) as { topic?: string }).topic === topic).length;
/** Answers a type of command never, or later through what it returns. */
function holding(host: FakeHost, type: string): Array<(frame: Record<string, unknown>) => void> {
  const held: Array<(frame: Record<string, unknown>) => void> = [];
  host.answer = (command, reply) => {
    if (command.type !== type) return undefined;
    held.push((frame) => reply({ commandId: command.id, ...frame }));
    return "handled";
  };
  return held;
}

describe("the first list", () => {
  // parity: P21-096
  it("is waited for: until then the dock is loading, not empty", async () => {
    const host = await fakeHost();
    host.add({ id: "a" });
    host.holdsHello = true;
    const page = startCore(host, { timing: { ...FAST, stepTimeoutMs: 60_000 } });
    await until("the client connected", () => host.connections.length === 1);
    expect(state(page, "connection").everLoaded).toBe(false);
    host.greet();
    await listed(page);
    expect(state(page, "connection").everLoaded).toBe(true);
    expect(rowIds(page)).toEqual(["a"]);
  });

  // parity: P21-097
  it("does not hide the dock for ever when it never comes", async () => {
    const host = await fakeHost();
    host.answer = (command) => (command.type === "registerAppCapabilities" ? "handled" : undefined);
    const page = startCore(host, { timing: { ...FAST, registrationIdleMs: 60_000 } });
    await until("the client registered", () => host.commandsOf("registerAppCapabilities").length === 1);
    const registered = Date.now();
    expect(state(page, "connection").everLoaded).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 3_300));
    expect(state(page, "connection").everLoaded).toBe(false);
    while (!state(page, "connection").everLoaded && Date.now() - registered < 20_000) await new Promise((resolve) => setTimeout(resolve, 20));
    const waited = Date.now() - registered;
    expect([state(page, "connection").everLoaded, waited > 3_700 && waited < 6_000]).toEqual([true, true]);
    expect(state(page, "connection").sessions).toBe("pending");
  }, 30_000);

  // parity: P22-010
  it("finds the layout of the last run in the dock before the Host sends one, and gives it back to a Host that lost it", async () => {
    const host = await fakeHost();
    for (const id of ["a", "b", "c", "new"]) host.add({ id });
    const stores = memoryStores();
    const layout = { entries: [{ kind: "session", id: "c" }, { kind: "group", group: { id: "g", name: "Work", colorRaw: 2, isCollapsed: false, memberSessionIDs: ["a"] } }, { kind: "session", id: "b" }] };
    const first = startCore(host, { stores });
    await listed(first);
    host.broadcast({ type: "dockLayoutSnapshot", revision: 3, seeded: true, layout });
    await until("the layout shows", () => order(first)[0] === "c");
    await first.core.stop();

    const second = startCore(host, { stores, seedHostStores: true });
    await listed(second);
    expect(order(second)).toEqual(["c", "g[a]", "b", "new"]);
    expect(state(second, "dock").canEdit).toBe(false);
    host.broadcast({ type: "dockLayoutSnapshot", revision: 0, seeded: false, layout: { entries: [] } });
    await until("the Host was given it", () => host.commandsOf("seedDockLayout").length === 1);
    expect(host.commandsOf("seedDockLayout")[0]).toMatchObject({ layout, appendOrder: ["new"] });
    expect(order(second)).toEqual(["c", "g[a]", "b", "new"]);
  });
});

// parity: P22-019
it("the dock can be changed only while a Host with a layout is connected", async () => {
  const host = await fakeHost();
  host.add({ id: "a" });
  const page = startCore(host);
  await listed(page);
  const can = () => state(page, "dock").canEdit;
  expect(can()).toBe(false);
  host.broadcast({ type: "dockLayoutSnapshot", revision: 1, seeded: true, layout: { entries: [{ kind: "session", id: "a" }] } });
  await until("it has a layout", can);
  host.holdsHello = true;
  host.dropClients();
  await until("the connection is gone", () => status(page) !== "connected");
  expect([can(), order(page)]).toEqual([false, ["a"]]);
});

describe("what the Host says", () => {
  // parity: P21-102, P23-015
  it("is left out when it cannot be read, and the rest goes on", async () => {
    const host = await fakeHost();
    host.add({ id: "a", messages: [text("m", "one")] });
    const page = startCore(host);
    await listed(page);
    const view = openSession(page, "a");
    host.answer = (command, reply) => {
      if (command.type !== "getSessionProjectionSnapshot" || command.sessionId === "a") return undefined;
      reply({ type: "error", code: "failed", message: "There is no such Pickle.", commandId: command.id });
      return "handled";
    };
    host.broadcast({ ...host.snapshot("a"), projection: { id: "another" } });
    host.broadcast({ type: "sessionProjectionTransaction", sessionId: "unknown", epoch: host.epoch, baseRevision: 0, revision: 1, mutations: patch({ title: "nobody" }) });
    // A replaced message keeps its id: this one would put a second message in the place of the first.
    host.sessions.get("a")!.projection.messages = [text("m", "two")];
    host.commit("a", [{ type: "messageReplace", messageId: "m", message: text("other", "wrong") }]);
    host.commit("a", patch({ title: "after" }));
    await until("a snapshot repaired it", () => view().messages?.items[0]?.text === "two");
    expect(view().messages!.items.map(({ id }) => id)).toEqual(["m"]);
    expect(rowIds(page)).toEqual(["a"]);
    expect(status(page)).toBe("connected");
  });

  const task = (more: Partial<AsyncTask> = {}): AsyncTask => ({
    sessionId: "a", piSessionId: "p", runtimeInstanceId: "r", providerId: "v", providerInstanceId: "i", taskId: "t", rootTaskId: "t", kind: "bash", title: "Build", execution: "running", presence: "active",
    registration: "spawned", providerRevision: 1, controlGeneration: 1, createdAt: AT, updatedAt: AT, ...more,
  });

  // parity: P22-053
  it("about the progress of a background task changes that task and nothing else of the card, and not the dock", async () => {
    const host = await fakeHost();
    host.add({ id: "a", status: "running", messages: [text("m", "one")], asyncTasks: [task()], completionTickets: [] });
    const page = startCore(host);
    await listed(page);
    const view = openSession(page, "a");
    const [{ messages, meta }, dockMessages] = [view(), messagesOf(page, "dock")];
    for (const progress of ["10%", "20%", "30%"]) host.commit("a", [{ type: "asyncTaskDetailSet", detail: { tasks: [task({ progress })], tickets: [] } }]);
    await until("the last one came", () => view().backgroundTasks?.items[0]?.progress === "30%");
    // The same objects: nothing that draws them has a reason to draw again.
    expect([view().messages === messages, view().meta === meta, messagesOf(page, "dock")]).toEqual([true, true, dockMessages]);
  });

  // parity: P23-182, P23-183
  it.each([
    ["a state this build does not know", [task({ execution: "perfected" as never })]],
    ["the same task twice", [task(), task()]],
    ["a task without its root", [task({ rootTaskId: "gone" })]],
    ["a title over 500", [task({ title: "x".repeat(501) })]],
    ["progress over 4,096 units", [task({ progress: "x".repeat(4_097) })]],
    ["details over 16 KB", [task({ details: { log: "x".repeat(16_400) } })]],
  ])("never shows background work with %s", async (_what, tasks) => {
    const host = await fakeHost();
    host.add({ id: "a", status: "running" });
    host.add({ id: "b", status: "running", asyncTasks: tasks.map((one) => ({ ...one, sessionId: "b" })), completionTickets: [] });
    const page = startCore(host);
    await listed(page);
    const [live, first] = [openSession(page, "a"), openSession(page, "b")];
    host.commit("a", [{ type: "asyncTaskDetailSet", detail: { tasks: [task()], tickets: [] } }]);
    await until("good work shows", () => live().backgroundTasks?.items.length === 1);
    Object.assign(host.sessions.get("a")!.projection, { asyncTasks: [task({ title: "Repaired" })], completionTickets: [] });
    host.commit("a", [{ type: "asyncTaskDetailSet", detail: { tasks, tickets: [] } }]);
    host.commit("a", patch({ title: "after" }));
    await until("a snapshot repaired it", () => live().backgroundTasks?.items[0]?.title === "Repaired");
    expect(first().backgroundTasks).toBeNull();
    expect(first().incomplete).toContain("asyncTasks");
  });

  // parity: P21-138
  it("of an extension that only notifies shows nothing and holds nothing up", async () => {
    const host = await fakeHost();
    host.add({ id: "a", status: "running" });
    const page = startCore(host);
    await listed(page);
    const view = openSession(page, "a");
    page.client.subscribe("draft/a", () => {});
    const before = JSON.stringify([view(), state(page, "dock"), state(page, "ui"), state(page, "draft/a")]);
    for (const method of ["notify", "setStatus", "setWidget", "setTitle"]) host.broadcast({ type: "extensionUiRequest", request: { id: method, sessionId: "a", method, title: "T", text: "words", createdAt: AT } });
    await settled(page);
    expect(JSON.stringify([view(), state(page, "dock"), state(page, "ui"), state(page, "draft/a")])).toBe(before);
    expect(host.commandsOf("answerExtensionUi")).toEqual([]);
  });

  // parity: P21-154, P22-159
  it("no to a command of the dock, the inbox, GitHub, the Vault or the repository goes to who asked, not to the Pickle or the main agent", async () => {
    const host = await fakeHost();
    host.add({ id: "a", cwd: host.supportDir });
    const page = startCore(host);
    await listed(page);
    const view = openSession(page, "a");
    const before = JSON.stringify([view(), state(page, "main"), state(page, "dock")]);
    host.answer = (command, reply) => {
      if (command.type === "registerAppCapabilities") return undefined;
      reply({ type: "error", code: "refused", message: `no ${command.type}`, commandId: command.id });
      return "handled";
    };
    const said = async (outcome: Promise<unknown>) => ((await outcome) as { error?: { message: string } }).error?.message;
    expect(await said(page.client.command("dock.renameGroup", { groupId: "g", name: "x" }))).toBe("no renameDockGroup");
    expect(await said(page.client.command("github.refresh", { sessionId: "a" }))).toBe("no githubTrackSessions");
    expect(await said(page.client.command("inbox.markOpened", { itemId: "i" }))).toMatch(/^no /);
    expect(await said(page.client.command("vault.resolveNotice", { noticeId: "n", action: "useNow" }))).toBe("no resolveVaultNotice");
    expect(await said(page.client.command("repository.query", { cwd: host.supportDir, query: { kind: "summary" } }))).toBe("no queryRepository");
    // Nobody waits for this one any more.
    host.broadcast({ type: "error", code: "failed", message: "late", commandId: "a-question-that-was-given-up" });
    host.answer = undefined;
    await settled(page);
    expect(JSON.stringify([view(), state(page, "main"), state(page, "dock")])).toBe(before);
  });

  // parity: P22-120, P23-038
  it("about the queue's delivery holds also when the queue itself was left out, and without a word it is one at a time", async () => {
    const host = await fakeHost();
    host.add({ id: "a", steeringMode: "all", followUpMode: "all" }, ["queuedSteers", "queuedFollowUps"]);
    host.add({ id: "mixed", steeringMode: "all", followUpMode: "one-at-a-time" });
    host.add({ id: "plain" });
    const page = startCore(host);
    await listed(page);
    const view = openSession(page, "a");
    expect(view()).toMatchObject({ queue: null, steeringMode: "all", followUpMode: "all" });
    // Each queue has its own.
    expect(openSession(page, "mixed")()).toMatchObject({ steeringMode: "all", followUpMode: "one-at-a-time" });
    expect(openSession(page, "plain")()).toMatchObject({ steeringMode: "one-at-a-time", followUpMode: "one-at-a-time" });
  });

  // parity: P22-054
  it("twice under one id shows twice", async () => {
    const host = await fakeHost();
    const one = { runId: 1, invocationId: "i", agent: "worker", status: "completed" };
    host.add({ id: "a", subagentRuns: [{ ...one, resultText: "old" }, { ...one, resultText: "new" }] as never });
    const page = startCore(host);
    await listed(page);
    expect(openSession(page, "a")().subagentRuns!.items.map((item) => item.resultText)).toEqual(["old", "new"]);
  });
});

describe("the dock while a Pickle works", () => {
  // parity: P21-105, P22-056
  it("is not drawn for its words and tools, and its time moves in steps of 20 s", async () => {
    const host = await fakeHost();
    host.add({ id: "a", status: "running", updatedAt: AT, messages: [text("m", "")] });
    const page = startCore(host);
    await listed(page);
    const view = openSession(page, "a");
    const before = messagesOf(page, "dock");
    for (let step = 1; step <= 15; step += 1) {
      host.commit("a", [{ type: "messageReplace", messageId: "m", message: text("m", "word ".repeat(step)) }, { type: "metaPatch", patch: { updatedAt: later(step) } } as never]);
      host.commit("a", [{ type: "toolUpsert", tool: { toolCallId: `t${step}`, name: "bash", status: "running" } } as never]);
    }
    await until("the card has it all", () => view().tools?.items.length === 15);
    await settled(page);
    expect(messagesOf(page, "dock")).toBe(before);
    expect(state(page, "dock").rows.a!.updatedAt).toBe(AT);
    host.commit("a", patch({ updatedAt: later(25) }));
    await until("the time moved", () => state(page, "dock").rows.a!.updatedAt === later(20));
  });

  // parity: P21-106
  it("shows on its card that it writes, prepares a tool or waits to try again, and nothing of that after a restart", async () => {
    const host = await fakeHost();
    host.add({ id: "a", status: "running" });
    const page = startCore(host);
    await listed(page);
    const view = openSession(page, "a");
    host.broadcast({ type: "sessionReplyWritingUpdated", sessionId: "a", writing: true });
    host.broadcast({ type: "sessionToolCallPreparingUpdated", sessionId: "a", preparing: true });
    host.broadcast({ type: "sessionAutoRetryUpdated", sessionId: "a", retry: { attempt: 2, maxAttempts: 5, retryAt: later(30), errorMessage: "Slow down" } });
    await until("all three show", () => view().presence.writing && view().presence.preparingTool && view().presence.retry !== null);
    expect(view().presence.retry).toMatchObject({ attempt: 2, maxAttempts: 5, retryAt: later(30) });
    const again = startCore(host);
    await listed(again);
    expect(openSession(again, "a")().presence).toMatchObject({ writing: false, preparingTool: false, retry: null });
  });

  // parity: P21-126, P21-155
  it("keeps the order of creation without a layout, whoever answered last, and a Pickle that lost its runtime", async () => {
    const host = await fakeHost();
    host.add({ id: "z", createdAt: later(1) });
    host.add({ id: "b", createdAt: AT });
    host.add({ id: "a", createdAt: AT });
    const page = startCore(host);
    await listed(page);
    // Of two from the same moment the later id stands first, as in the Mac's list read from its end.
    expect(order(page)).toEqual(["b", "a", "z"]);
    host.add({ id: "a", createdAt: AT, updatedAt: later(900), status: "running" });
    host.add({ id: "b", createdAt: AT, status: "blocked", lastSummary: "Runtime session is not attached after daemon restart" });
    for (const id of ["a", "b"]) host.broadcast(host.snapshot(id));
    await until("both changed", () => state(page, "dock").rows.b!.status === "blocked");
    expect(order(page)).toEqual(["b", "a", "z"]);
  });

  // parity: P22-024, P22-025
  it("puts a new Pickle last, also after the user arranged the others, and one that comes back where it was in its group", async () => {
    const host = await fakeHost();
    host.add({ id: "a", createdAt: later(5) });
    host.add({ id: "b", createdAt: later(6) });
    host.add({ id: "member", archived: true });
    const page = startCore(host);
    await listed(page);
    host.broadcast({ type: "dockLayoutSnapshot", revision: 1, seeded: true, layout: { entries: [{ kind: "session", id: "b" }, { kind: "group", group: { id: "g", name: "", colorRaw: 0, isCollapsed: false, memberSessionIDs: ["member", "a"] } }] } });
    await until("the layout shows", () => order(page).join() === "b,g[a]");
    host.add({ id: "new", createdAt: AT });
    host.broadcast(host.snapshot("new"));
    await until("it is there", () => rowIds(page).includes("new"));
    expect(order(page)).toEqual(["b", "g[a]", "new"]);
    host.commit("member", patch({ archived: false }));
    await until("it is back", () => rowIds(page).includes("member"));
    expect(order(page)).toEqual(["b", "g[member,a]", "new"]);
  });
});

describe("a Pickle that is made while the connection breaks", () => {
  const ID = "session-00000000-0000-4000-8000-000000000001";
  // parity: P21-112
  it("waits a minute for the Host's answer", () => expect(SESSION_COMMAND_TIMEOUT_MS).toBe(60_000));

  // parity: P21-112
  it("counts as made when it is in the list, and as unknown when it is not", async () => {
    const host = await fakeHost();
    const page = startCore(host, { timing: { ...FAST, sessionCommandMs: 10_000 } });
    await listed(page);
    host.answer = (command, reply) => {
      if (command.type !== "createEmptyPickleSession") return undefined;
      host.add({ id: command.sessionId as string });
      reply(host.snapshot(command.sessionId as string));
      return "handled";
    };
    const made = page.client.command("pickle.create", { sessionId: ID });
    await until("it is in the dock", () => rowIds(page).includes(ID));
    host.dropClients();
    expect(await made).toEqual({ ok: true, value: { sessionId: ID, firstMessage: "none" } });

    host.answer = (command) => (command.type === "createEmptyPickleSession" ? "handled" : undefined);
    await until("connected again", () => status(page) === "connected");
    const lost = page.client.command("pickle.create", {});
    await until("it left", () => host.commandsOf("createEmptyPickleSession").length === 2);
    host.dropClients();
    expect(await lost).toMatchObject({ ok: false, error: { uncertain: true } });
  });
});

// parity: P21-104
it("a card that opens and a Pickle that is armed show on every display before the click is answered", async () => {
  const host = await fakeHost();
  host.add({ id: "a" });
  const page = startCore(host);
  await listed(page);
  const other = connectInProcess(page.core);
  other.client.subscribe("ui", () => {});
  state(page, "ui");
  for (const [name, args] of [["ui.openCard", { sessionId: "a" }], ["ui.toggleArmed", { sessionId: "a", sticky: true }]] as const) {
    const before = page.received.length;
    await run(page, name, args as never);
    expect(page.received.slice(before).map((sent) => (JSON.parse(sent) as { type: string }).type)).toEqual(["patch", "result"]);
    expect(other.client.state("ui")).toEqual(state(page, "ui"));
  }
  expect(other.client.state("ui")).toMatchObject({ armedTarget: { sessionId: "a" }, cardRequest: { action: "open", sessionId: "a" } });
});

describe("a restore", () => {
  async function restoring() {
    const host = await fakeHost();
    host.add({ id: "a", archived: true, archivedAt: AT });
    host.add({ id: "b" });
    const page = startCore(host, { timing: { ...FAST, sessionCommandMs: 10_000 } });
    await listed(page);
    const view = openSession(page, "a");
    const answers = holding(host, "setPickleArchived");
    const outcome = page.client.command("session.restore", { sessionId: "a" });
    await until("the Pickle is in the dock", () => rowIds(page).join() === "a,b");
    await until("the Host was asked", () => answers.length === 1);
    return { host, page, view, answers, outcome };
  }
  const archived = (page: InProcessPage) => state(page, "dock").archived.count;

  // parity: P22-087, P22-081, P21-189
  it("shows the Pickle in the dock at once; what the Host said before does not take it away, its answer decides", async () => {
    const { host, page, view, answers, outcome } = await restoring();
    expect([archived(page), view().meta.archived]).toEqual([0, false]);
    host.broadcast(host.snapshot("a"));
    host.commit("a", patch({ title: "still archived there" }));
    await until("the old state arrived", () => state(page, "dock").rows.a?.title === "still archived there");
    host.commit("a", patch({ archived: false, archivedAt: null }));
    answers[0]!({ type: "ack" });
    expect(await outcome).toMatchObject({ ok: true });
    expect([rowIds(page), archived(page)]).toEqual([["a", "b"], 0]);
  });

  // parity: P22-087
  it("that fails puts it back into the archive", async () => {
    const { page, view, answers, outcome } = await restoring();
    answers[0]!({ type: "error", code: "failed", message: "Pi did not start" });
    expect(await outcome).toMatchObject({ ok: false, error: { message: "Pi did not start" } });
    expect([rowIds(page), archived(page), view().meta.archived]).toEqual([["b"], 1, true]);
  });

  // parity: P22-087
  it("that a newer archive replaced does not bring it back", async () => {
    const { page, answers, outcome } = await restoring();
    const again = page.client.command("session.archive", { sessionId: "a" });
    await until("it left at once", () => rowIds(page).join() === "b");
    await until("the Host was asked", () => answers.length === 2);
    answers[0]!({ type: "error", code: "failed", message: "replaced" });
    answers[1]!({ type: "ack" });
    await Promise.all([outcome, again]);
    expect([rowIds(page), archived(page)]).toEqual([["b"], 1]);
  });
});

describe("an archive", () => {
  const TRACKED = { asyncWorkSummary: { tracking: "ready", activeRootCount: 0, pendingCompletionCount: 0, uncertainExecutionCount: 0, attentionCount: 0, workRevision: 1, canReleaseRuntime: true } } as never;
  async function archiving(more: object = {}) {
    const host = await fakeHost();
    host.add({ id: "a", ...more });
    host.add({ id: "earlier", archived: true, archivedAt: AT });
    const page = startCore(host, { timing: { ...FAST, sessionCommandMs: 10_000 } });
    await listed(page);
    const answers = holding(host, "setPickleArchived");
    const list = async () => (await run(page, "archive.list", {})).rows.map(({ id, archivedAt }) => [id, archivedAt]);
    return { host, page, answers, list };
  }

  // parity: P22-083, P22-080, P22-078
  it("of a Pickle whose work is tracked waits for the Host: a refusal leaves it in the dock, a yes puts it first in the list with the Host's time", async () => {
    const { host, page, answers, list } = await archiving(TRACKED);
    const failed = page.client.command("session.archive", { sessionId: "a" });
    await until("the Host was asked", () => answers.length === 1);
    expect(rowIds(page)).toEqual(["a"]);
    answers[0]!({ type: "error", code: "failed", message: "disk full" });
    expect(await failed).toMatchObject({ ok: false, error: { message: "disk full" } });
    expect(rowIds(page)).toEqual(["a"]);
    const worked = page.client.command("session.archive", { sessionId: "a" });
    await until("the Host was asked again", () => answers.length === 2);
    host.commit("a", patch({ archived: true, archivedAt: later(60) }));
    answers[1]!({ type: "ack" });
    await worked;
    expect(rowIds(page)).toEqual([]);
    expect(await list()).toEqual([["a", later(60)], ["earlier", AT]]);
  });

  // parity: P22-083, P22-080, P22-081, P22-078
  it("of any other leaves the dock at once and is first in the list, whatever the Host said before; a refusal brings it back", async () => {
    const { host, page, answers, list } = await archiving();
    const view = openSession(page, "a");
    const failed = page.client.command("session.archive", { sessionId: "a" });
    await until("the Host was asked", () => answers.length === 1);
    host.broadcast(host.snapshot("a"));
    await settled(page);
    expect([rowIds(page), view().meta.archived, (await list()).map(([id]) => id)]).toEqual([[], true, ["a", "earlier"]]);
    expect(Math.abs(Date.now() - Date.parse((await list())[0]![1]!))).toBeLessThan(60_000);
    answers[0]!({ type: "error", code: "failed", message: "disk full" });
    expect(await failed).toMatchObject({ ok: false });
    expect([rowIds(page), view().meta.archived === true]).toEqual([["a"], false]);
    const worked = page.client.command("session.archive", { sessionId: "a" });
    await until("the Host was asked again", () => answers.length === 2);
    host.commit("a", patch({ archived: true, archivedAt: later(60) }));
    answers[1]!({ type: "ack" });
    await worked;
    expect([rowIds(page), await list()]).toEqual([[], [["a", later(60)], ["earlier", AT]]]);
  });

  // parity: P22-080
  it("that a newer restore replaced does not decide any more when it fails", async () => {
    const { page, answers } = await archiving();
    const first = page.client.command("session.archive", { sessionId: "a" });
    await until("it left", () => rowIds(page).length === 0);
    const second = page.client.command("session.restore", { sessionId: "a" });
    await until("it is back", () => rowIds(page).join() === "a");
    await until("the Host was asked twice", () => answers.length === 2);
    answers[0]!({ type: "error", code: "failed", message: "replaced" });
    answers[1]!({ type: "ack" });
    await Promise.all([first, second]);
    expect(rowIds(page)).toEqual(["a"]);
  });

  // parity: P21-189
  it("is not undone by a snapshot from before it, but by one that repairs a gap", async () => {
    const host = await fakeHost();
    host.add({ id: "a" }, ["messages"]);
    const page = startCore(host, { timing: { ...FAST, recoveryDeadlineMs: 5_000 } });
    await listed(page);
    const before = { ...host.snapshot("a") };
    const held: Array<(frame: Record<string, unknown>) => void> = [];
    const ids: string[] = [];
    host.answer = (command, reply) => {
      if (command.type !== "getSessionProjectionSnapshot") return undefined;
      ids.push(command.requestId as string);
      held.push(reply);
      return "handled";
    };
    page.client.subscribe("session/a", () => {});
    await until("the left out list was asked for", () => held.length === 1);
    host.commit("a", patch({ archived: true, archivedAt: AT }));
    await until("it is archived", () => rowIds(page).length === 0);
    held[0]!({ ...before, requestId: ids[0] });
    await settled(page);
    expect(rowIds(page)).toEqual([]);
    host.commit("a", patch({ title: "lost" }), { lost: true });
    host.commit("a", patch({ title: "after the gap" }));
    await until("a repair was asked for", () => held.length === 2);
    held[1]!(host.snapshot("a", ids[1]));
    await until("the repair decided", () => rowIds(page).join() === "a");
  });
});

// parity: P22-147
it("arms nothing after a restart, and only one Pickle at a time", async () => {
  const host = await fakeHost();
  host.add({ id: "a", title: "Old name" });
  host.add({ id: "b", title: "" });
  const stores = memoryStores();
  const page = startCore(host, { stores });
  await listed(page);
  await run(page, "ui.toggleArmed", { sessionId: "a", sticky: true });
  await run(page, "ui.toggleArmed", { sessionId: "b", sticky: true });
  expect(state(page, "ui").armedTarget).toEqual({ sessionId: "b", sticky: true, revision: expect.any(Number) });
  await page.core.stop();
  const again = startCore(host, { stores });
  await listed(again);
  expect(state(again, "ui")).toMatchObject({ armedTarget: null, selectedSessionId: "b" });
});
