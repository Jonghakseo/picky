/** What a message to a Pickle takes along and leaves behind, and what the card and its pull request are told. */
import { describe, expect, it } from "vitest";
import type { InProcessPage } from "../bridge/in-process";
import type { GithubSession } from "../page/protocol";
import { FAST, fakeHost, listed, openSession, run, startCore, state } from "../testing/core-page";
import { until, type FakeHost } from "../testing/fake-host";

const AT = "2026-12-01T00:00:00.000Z";

async function pickles(options: Parameters<typeof startCore>[1] = {}, ...sessions: Array<Parameters<FakeHost["add"]>[0]>) {
  const host = await fakeHost();
  for (const session of sessions.length > 0 ? sessions : [{ id: "a", updatedAt: AT }, { id: "b", updatedAt: "2026-12-02T00:00:00.000Z" }]) host.add(session);
  const page = startCore(host, options);
  await listed(page);
  return { host, page };
}
const selected = (page: InProcessPage) => state(page, "ui").selectedSessionId;

describe("a message written on a card", () => {
  // parity: P21-125
  it("goes alone, also while the Pickle is armed for the next words from elsewhere", async () => {
    const { host, page } = await pickles();
    await run(page, "ui.toggleArmed", { sessionId: "a", sticky: true });
    await run(page, "session.send", { sessionId: "a", kind: "followUp", text: "hi" });
    const { id: _id, protocolVersion: _version, ...sent } = host.commandsOf("followUp")[0]!;
    expect(sent).toEqual({ type: "followUp", sessionId: "a", text: "hi" });
    expect(state(page, "ui").armedTarget).toMatchObject({ sessionId: "a", sticky: true });
  });

  // parity: P21-133
  it("makes its Pickle the selected one, and a refused one does not", async () => {
    const { host, page } = await pickles();
    expect(selected(page)).toBe("b");
    host.answer = (command, reply) => {
      if (command.type !== "followUp") return undefined;
      reply({ type: "error", code: "runtimeUnavailable", message: "no", commandId: command.id });
      return "handled";
    };
    await page.client.command("session.send", { sessionId: "a", kind: "followUp", text: "hi" });
    expect(selected(page)).toBe("b");
    host.answer = undefined;
    await run(page, "session.send", { sessionId: "a", kind: "followUp", text: "hi" });
    expect(selected(page)).toBe("a");
  });

  // parity: P23-042
  it("for later keeps text only, so what it replies to stands above it as a quotation", async () => {
    const { host, page } = await pickles();
    await run(page, "session.schedule", { sessionId: "a", text: "Yes, do it", delayMs: 60_000, replyTo: { role: "assistant", excerpt: "Shall I deploy?\nIt is late." } });
    const [sent] = host.commandsOf("scheduleMessage");
    expect(sent!.text).toMatch(/^> .*Shall I deploy\?\n> It is late\.\n\nYes, do it$/s);
    expect(sent).not.toHaveProperty("replyTo");
  });
});

// parity: P22-125
it("a name for a Pickle that is being restored or deleted is refused before it is sent", async () => {
  const { host, page } = await pickles({ timing: { ...FAST, sessionCommandMs: 10_000 } }, { id: "a", archived: true });
  const held: Array<() => void> = [];
  host.answer = (command, reply) => {
    if (command.type !== "setPickleArchived" && command.type !== "deleteSession") return undefined;
    held.push(() => reply({ type: "error", code: "failed", message: "no", commandId: command.id }));
    return "handled";
  };
  const rename = () => page.client.command("session.rename", { sessionId: "a", title: "New" });
  for (const name of ["session.restore", "session.delete"] as const) {
    const under = page.client.command(name, { sessionId: "a" });
    await until("the Host was asked", () => held.length === 1);
    expect(await rename()).toMatchObject({ ok: false, error: { code: "ownerUnavailable" } });
    held.shift()!();
    await under;
  }
  expect(host.commandsOf("renameSession")).toEqual([]);
  // Its owner is being released: only the Host knows that, and it says so with the same code.
  host.answer = (command, reply) => {
    if (command.type !== "renameSession") return undefined;
    reply({ type: "error", code: "ownerUnavailable", message: "stopping", commandId: command.id });
    return "handled";
  };
  expect(await rename()).toMatchObject({ ok: false, error: { code: "ownerUnavailable" } });
  host.answer = undefined;
  expect(await rename()).toMatchObject({ ok: true });
});

// parity: P21-143
it("a list of commands whose question was lost is asked for again, and a slow answer serves everybody who waits", async () => {
  const { host, page } = await pickles({ timing: { ...FAST, sessionCommandMs: 10_000 } });
  const held: Array<() => void> = [];
  host.answer = (command, reply) => {
    if (command.type !== "listSlashCommands") return undefined;
    held.push(() => { reply({ type: "slashCommandsSnapshot", requestId: command.id, sessionId: "a", commands: [{ name: "deploy", source: "prompt" }] }); reply({ type: "ack", commandId: command.id }); });
    return "handled";
  };
  const ask = () => page.client.command("session.slashCommands", { sessionId: "a" });
  const lost = ask();
  await until("the Host was asked", () => held.length === 1);
  host.dropClients();
  await lost;
  await until("asked again", () => { if (state(page, "connection").status === "connected" && held.length === 1) void ask(); return held.length > 1; });
  const waiting = [ask(), ask()];
  held.at(-1)!();
  for (const answer of await Promise.all(waiting)) expect(answer).toMatchObject({ ok: true, value: { commands: [{ name: "deploy" }] } });
  expect(host.commandsOf("listSlashCommands")).toHaveLength(2);
});

// parity: P22-152
it("asks the Host nothing about a folder that is not a whole path", async () => {
  const { host, page } = await pickles();
  for (const cwd of ["shop", "./shop", "~/shop"]) for (const kind of ["summary", "pullRequest"]) expect(await page.client.command("repository.query", { cwd, query: { kind } })).toMatchObject({ ok: false, error: { code: "invalid" } });
  expect(host.commandsOf("queryRepository")).toEqual([]);
});

// parity: P23-022
it("carries each of the seven states, and a context whose use nobody knows", async () => {
  const states = ["queued", "running", "waiting_for_input", "blocked", "completed", "failed", "cancelled"] as const;
  const { page } = await pickles({}, ...states.map((status) => ({ id: status, status })), { id: "used", contextUsage: { tokens: 84_000, contextWindow: 200_000, percent: 42 } }, { id: "unknown", contextUsage: { tokens: null, contextWindow: 200_000, percent: null } });
  const { rows } = state(page, "dock");
  expect(states.map((status) => rows[status]!.status)).toEqual(states);
  expect([openSession(page, "used")().meta.contextUsage, openSession(page, "unknown")().meta.contextUsage]).toEqual([{ tokens: 84_000, contextWindow: 200_000, percent: 42 }, { tokens: null, contextWindow: 200_000, percent: null }]);
});

// parity: P23-164
it("keeps the alarms when one of them is in a state this build does not know", async () => {
  const { host, page } = await pickles();
  page.client.subscribe("alarms", () => {});
  const alarm = (id: string, now: string) => ({ id, message: id, fireAt: AT, state: now, createdAt: AT });
  host.broadcast({ type: "alarmsUpdated", alarms: [alarm("a", "dreaming"), alarm("b", "scheduled")] });
  await until("both are there", () => state(page, "alarms").alarms.length === 2);
  expect(state(page, "alarms").alarms.map(({ id }) => id)).toEqual(["a", "b"]);
});

describe("followed pull requests", () => {
  type Pull = GithubSession["pullRequests"][number];
  const pull = (number: number, more: object = {}): Pull => ({
    repo: "o/r", number, title: `PR ${number}`, url: `https://github.com/o/r/pull/${number}`, state: "open", isDraft: false, headRef: "feat", baseRef: "main", headSha: "abcdef1", reviewDecision: "none", reviewers: [], requestedReviewers: [], threads: { unresolved: 0, total: 0 },
    ci: { state: "passing", total: 1, passed: 1, failing: 0, running: 0 }, mergeStateStatus: "CLEAN", autoMerge: null, repository: { mergeMethods: ["squash"], defaultMergeMethod: "squash", deleteBranchOnMerge: true, autoMergeAllowed: false }, viewerCanWrite: true, origin: "auto",
    autoManage: false, responseStyleId: "ask", responseStyleName: "Ask", autoManagePaused: false, activity: null, checkedAt: AT, ...more,
  }) as Pull;
  const update = (full: boolean, ...sessions: Array<[string, Pull[]]>) => ({ type: "githubPullRequestsUpdated", revision: 1, full, watching: true, sessions: sessions.map(([sessionId, pullRequests]) => ({ sessionId, pullRequests, unlinked: [] })) });

  // parity: P23-217, P23-218
  it("come whole at first, then by Pickle, and an empty entry takes one away", async () => {
    const { host, page } = await pickles();
    page.client.subscribe("github", () => {});
    const shown = () => Object.entries(state(page, "github").sessions).map(([id, session]) => `${id} ${session.pullRequests.map(({ number }) => number).join()}`);
    const first = pull(1);
    host.broadcast(update(true, ["a", [first]], ["b", [pull(2)]]));
    await until("both", () => shown().join(";") === "a 1;b 2");
    expect(state(page, "github").sessions.a!.pullRequests).toEqual([first]);
    host.broadcast(update(false, ["a", [pull(3)]]));
    await until("one changed", () => shown().join(";") === "a 3;b 2");
    host.broadcast(update(false, ["b", []]));
    await until("one left", () => shown().join(";") === "a 3");
    host.broadcast(update(true));
    await until("none", () => shown().length === 0);
  });

  // parity: P23-219
  it("read a word of a newer Host as the nearest one this build knows", async () => {
    const { host, page } = await pickles();
    page.client.subscribe("github", () => {});
    host.broadcast(update(true, ["a", [pull(1, {
      state: "parked", reviewDecision: "vetoed", mergeStateStatus: "QUEUED", origin: "dream", ci: { state: "paused", total: 2, passed: 0, failing: 0, running: 0 }, reviewers: [{ login: "kim", verdict: "waved", reviewedBeforeHead: false, isBot: false }],
      activity: { kind: "reaction", counts: { reviews: 1 }, at: AT, handling: "pondering" },
    })]]));
    await until("it is there", () => state(page, "github").sessions.a !== undefined);
    host.broadcast({ type: "githubPullRequestDetail", sessionId: "a", repo: "o/r", number: 1, threads: [], unresolvedTotal: 0, threadsTotal: 0, moreThreads: 0, ciJobs: [{ name: "lint", state: "sleeping" }], passedCount: 0, checkedAt: AT });
    await until("its jobs", () => state(page, "github").sessions.a!.detail !== undefined);
    const { pullRequests: [shown], detail } = state(page, "github").sessions.a!;
    expect(shown).toMatchObject({ state: "open", reviewDecision: "none", mergeStateStatus: "UNKNOWN", origin: "auto", ci: { state: "none", total: 2 }, reviewers: [{ login: "kim", verdict: "commented" }] });
    expect(shown!.activity).toEqual({ kind: "comment", handling: "none", at: AT, counts: { reviews: 1, comments: 0, ciFailures: 0, approvals: 0, ciPasses: 0, conflicts: 0 } });
    expect(detail!.ciJobs).toEqual([{ name: "lint", state: "running" }]);
  });
});
