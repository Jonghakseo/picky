import { describe, expect, it } from "vitest";
import { ARCHIVE_MODE_REQUIRED_MESSAGE, ARCHIVE_UNSUPPORTED_MESSAGE } from "@src/domain/archive-refusals";
import type { PickySessionMessage, PickySessionProjectionMutation } from "@src/protocol";
import type { InProcessPage } from "../bridge/in-process";
import type { CommandArgs, CommandName } from "../page/protocol";
import { memoryStores } from "../stores";
import { FAST, fakeHost, listed, openSession, run, settled, startCore, state } from "../testing/core-page";
import { until, type FakeHost, type SentCommand } from "../testing/fake-host";
import { QUERY_TIMEOUT_MS } from "./repository";

const AT = "2026-12-01T00:00:00.000Z";
const ID = "a";

/** One Pickle on a Host that answers the given commands with an event that carries the command's id, then the ack. */
async function pickleOn(answers: Record<string, (command: SentCommand) => Record<string, unknown> | undefined>, session: Parameters<FakeHost["add"]>[0] = { id: ID }, options: Parameters<typeof startCore>[1] = {}) {
  const host = await fakeHost();
  host.add(session);
  const page = startCore(host, options);
  await listed(page);
  host.answer = (command, reply) => {
    const event = answers[command.type]?.(command);
    if (event) reply({ requestId: command.id, sessionId: command.sessionId, ...event });
    return undefined;
  };
  return { host, page };
}

const refuse = (host: FakeHost, type: string, code: string) => {
  host.answer = (command, reply) => {
    if (command.type !== type) return undefined;
    reply({ type: "error", code, message: "no", commandId: command.id });
    return "handled";
  };
};
const draftText = (page: InProcessPage) => page.client.state(`draft/${ID}`)?.text;
const message = (id: string, kind: PickySessionMessage["kind"] = "user_text", text = id): PickySessionMessage => ({ id, kind, createdAt: AT, text });

describe("commands that pass a choice on", () => {
  // parity: P22-131, P22-132, P22-178, P22-179, P21-114, P02-189, P22-018, P22-032, P22-117, P22-130, P22-171, P22-172, P21-129, P21-195
  // parity: P23-033, P23-039, P23-041, P23-174, P23-178, P23-228, P23-229
  it.each<{ [N in CommandName]: [N, CommandArgs<N>, Record<string, unknown>] }[CommandName]>([
    ["session.setModel", { sessionId: ID, provider: "p", modelId: "m" }, { type: "setSessionModel", sessionId: ID, provider: "p", modelId: "m" }],
    ["session.setThinking", { sessionId: ID, level: "high" }, { type: "setSessionThinkingLevel", sessionId: ID, thinkingLevel: "high" }],
    ["session.setFast", { sessionId: ID, enabled: true }, { type: "setSessionFastMode", sessionId: ID, enabled: true }],
    ["session.setNotify", { sessionId: ID, channel: "main", enabled: true }, { type: "setNotifyMainOnCompletion", sessionId: ID, enabled: true }],
    ["session.setNotify", { sessionId: ID, channel: "system", enabled: false }, { type: "setNotifyMacOSOnCompletion", sessionId: ID, enabled: false }],
    ["session.setNotify", { sessionId: ID, channel: "marksUnread", enabled: false }, { type: "setMuteCompletionUnread", sessionId: ID, enabled: true }],
    ["session.queue.remove", { sessionId: ID, itemId: "q" }, { type: "removeQueuedInput", sessionId: ID, itemId: "q" }],
    ["session.queue.edit", { sessionId: ID, itemId: "q", text: "new" }, { type: "editQueuedFollowUp", sessionId: ID, itemId: "q", text: "new" }],
    ["session.queue.sendNow", { sessionId: ID, itemId: "q" }, { type: "sendQueuedFollowUpNow", sessionId: ID, itemId: "q" }],
    ["session.queue.clear", { sessionId: ID, kind: "steering" }, { type: "clearQueue", sessionId: ID, kind: "steering" }],
    ["session.schedule", { sessionId: ID, text: "later", delayMs: 60_000 }, { type: "scheduleMessage", sessionId: ID, text: "later", delayMs: 60_000 }],
    ["session.scheduled.edit", { sessionId: ID, scheduledId: "s", text: "new" }, { type: "editScheduledMessage", sessionId: ID, scheduledId: "s", text: "new" }],
    ["session.scheduled.cancel", { sessionId: ID, scheduledId: "s" }, { type: "cancelScheduledMessage", sessionId: ID, scheduledId: "s" }],
    ["session.scheduled.sendNow", { sessionId: ID, scheduledId: "s" }, { type: "sendScheduledMessageNow", sessionId: ID, scheduledId: "s" }],
    ["dock.createGroup", { groupId: "g", memberIds: [ID] }, { type: "createDockGroup", groupId: "g", memberSessionIds: [ID] }],
    ["dock.renameGroup", { groupId: "g", name: "Work" }, { type: "renameDockGroup", groupId: "g", name: "Work" }],
    ["dock.setGroupColor", { groupId: "g", colorRaw: 3 }, { type: "setDockGroupColor", groupId: "g", colorRaw: 3 }],
    ["dock.setGroupCollapsed", { groupId: "g", isCollapsed: true }, { type: "setDockGroupCollapsedDefault", groupId: "g", isCollapsed: true }],
    ["dock.removeGroup", { groupId: "g" }, { type: "removeDockGroup", groupId: "g" }],
    ["dock.addToGroup", { groupId: "g", sessionIds: [ID] }, { type: "addDockGroupMembers", groupId: "g", sessionIds: [ID] }],
    ["dock.removeFromGroups", { sessionIds: [ID] }, { type: "removeDockGroupMembers", sessionIds: [ID] }],
    ["dock.moveGroup", { groupId: "g", placement: { kind: "end" } }, { type: "moveDockGroup", groupId: "g", placement: { kind: "end" } }],
    ["folders.pin", { cwd: "/f" }, { type: "pinPickleFolder", cwd: "/f" }],
    ["folders.unpin", { cwd: "/f" }, { type: "unpinPickleFolder", cwd: "/f" }],
    ["folders.reorderPinned", { cwds: ["/f", "/g"] }, { type: "reorderPinnedPickleFolders", cwds: ["/f", "/g"] }],
    ["folders.removeRecent", { cwd: "/f" }, { type: "removeRecentPickleFolder", cwd: "/f" }],
    ["folders.forgetFrequent", { cwd: "/f" }, { type: "forgetFrequentPickleFolder", cwd: "/f" }],
    ["session.cycleModel", { sessionId: ID, direction: "backward" }, { type: "cycleSessionModel", sessionId: ID, direction: "backward" }],
    ["session.cycleThinking", { sessionId: ID }, { type: "cycleSessionThinkingLevel", sessionId: ID }],
    ["models.setScope", { mode: "exact", patterns: ["x/y"], expectedRevision: "r1" }, { type: "setGlobalModelScope", mode: "exact", patterns: ["x/y"], expectedRevision: "r1" }],
    ["session.recoverFolder", { sessionId: ID, cwd: "/new" }, { type: "recoverWorkingDirectory", sessionId: ID, cwd: "/new" }],
    ["session.rewind", { sessionId: ID, entryId: "e1" }, { type: "rewindSession", sessionId: ID, entryId: "e1" }],
    ["alarm.dismiss", { alarmId: "x" }, { type: "removeAlarm", alarmId: "x" }],
    ["alarm.snooze", { alarmId: "x", minutes: 5 }, { type: "snoozeAlarm", alarmId: "x", minutes: 5 }],
    ["inbox.markOpened", { itemId: "i" }, { type: "markInboxItemOpened", itemId: "i" }],
    ["vault.resolveNotice", { noticeId: "n", action: "useNow" }, { type: "resolveVaultNotice", noticeId: "n", action: "useNow" }],
    ["github.setAutoManage", { sessionId: ID, repo: "o/r", number: 1, note: "" }, { type: "githubSetAutoManage", sessionId: ID, repo: "o/r", number: 1, note: "" }],
    ["github.unlink", { sessionId: ID, repo: "o/r", number: 1 }, { type: "githubUnlink", sessionId: ID, repo: "o/r", number: 1 }],
    ["github.relink", { sessionId: ID, repo: "o/r", number: 1 }, { type: "githubRelink", sessionId: ID, repo: "o/r", number: 1 }],
    ["github.handOff", { sessionId: ID, repo: "o/r", number: 1, styleId: "ask" }, { type: "githubHandOff", sessionId: ID, repo: "o/r", number: 1, styleId: "ask" }],
    ["github.dismissActivity", { sessionId: ID, repo: "o/r", number: 1 }, { type: "githubDismissActivity", sessionId: ID, repo: "o/r", number: 1 }],
    ["github.closeDetail", { sessionId: ID, repo: "o/r", number: 1 }, { type: "githubPullRequestDetail", sessionId: ID, repo: "o/r", number: 1, open: false }],
  ])("%s", async (name, args, command) => {
    const { host, page } = await pickleOn({});
    expect(await page.client.command(name as "session.rewind", args as never)).toEqual({ ok: true, value: null });
    const { id: _id, protocolVersion: _version, ...sent } = host.commandsOf(command.type as string).at(-1)!;
    expect(sent).toEqual(command);
    refuse(host, command.type as string, "someReason");
    expect(await page.client.command(name as "session.rewind", args as never)).toEqual({ ok: false, error: { code: "someReason", message: "no", uncertain: false } });
  });

  // parity: P02-167, P02-168
  it("puts attached files under the words, and accepts files alone but not nothing", async () => {
    const { host, page } = await pickleOn({});
    const send = (text: string, attachments?: string[]) => page.client.command("session.send", { sessionId: ID, kind: "followUp", text, ...(attachments ? { attachments } : {}) });
    await send("look", ["/a.png", "/b.txt"]);
    await send("", ["/a.png"]);
    await send("!ls", ["/a.png"]);
    expect(host.commandsOf("followUp").map(({ text }) => text)).toEqual(["look\n/a.png\n/b.txt", "/a.png", "/a.png\n!ls"]);
    // parity: P21-132
    expect(await send("")).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(await send(" \n ")).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(host.commandsOf("followUp")).toHaveLength(3);
    await send("  hi \n");
    expect(host.commandsOf("followUp").at(-1)).toMatchObject({ text: "hi" });
    await run(page, "session.schedule", { sessionId: ID, text: "later", attachments: ["/a.png"], delayMs: 1_000 });
    expect(host.commandsOf("scheduleMessage")[0]).toMatchObject({ text: "later\n/a.png" });
    await run(page, "main.send", { text: "main", attachments: ["/a.png"] });
    expect(host.commandsOf("routeTask")[0]).toMatchObject({ context: { transcript: "main\n/a.png" } });
  });

  // parity: P22-116
  it("refuses an edit that leaves nothing of a queued or timed message", async () => {
    const { host, page } = await pickleOn({});
    expect(await page.client.command("session.queue.edit", { sessionId: ID, itemId: "q", text: " \n" })).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(await page.client.command("session.scheduled.edit", { sessionId: ID, scheduledId: "s", text: "  " })).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(host.commandsOf("editQueuedFollowUp").concat(host.commandsOf("editScheduledMessage"))).toEqual([]);
  });
});

describe("questions to a Pickle", () => {
  // parity: P23-034, P20-209
  it("reads what the model picker offers", async () => {
    const options = { models: [{ provider: "p", modelId: "m", displayName: "M", pattern: "p/m" }], thinkingLevels: ["low", "high"], currentModel: { provider: "p", modelId: "m" } };
    const { page } = await pickleOn({ listSessionRuntimeOptions: () => ({ type: "sessionRuntimeOptionsSnapshot", ...options }) });
    expect(await run(page, "session.runtimeOptions", { sessionId: ID })).toEqual(options);
  });

  it("ends without doubt when no answer comes, and at once when the page no longer waits", async () => {
    const { host, page } = await pickleOn({});
    host.answer = (command) => (command.type === "listRewindTargets" ? "handled" : undefined);
    expect(await page.client.command("session.rewindTargets", { sessionId: ID })).toMatchObject({ ok: false, error: { code: "noAnswer", uncertain: false } });
    const controller = new AbortController();
    const waiting = page.client.command("session.rewindTargets", { sessionId: ID }, controller.signal);
    await until("the question left", () => host.commandsOf("listRewindTargets").length === 2);
    controller.abort();
    expect(await waiting).toMatchObject({ ok: false, error: { code: "cancelled" } });
  });

  // parity: P22-134, P22-135, P22-136, P22-137, P21-142
  it("asks for slash commands once, and again after the folder or the plugins changed, never by itself", async () => {
    let round = 0;
    const { host, page } = await pickleOn({ listSlashCommands: () => ({ type: "slashCommandsSnapshot", commands: [{ name: `r${(round += 1)}`, source: "prompt" }] }) });
    const view = openSession(page, ID);
    const names = async () => (await run(page, "session.slashCommands", { sessionId: ID })).commands.map(({ name }) => name);
    expect(await Promise.all([names(), names()])).toEqual([["r1"], ["r1"]]);
    expect(await names()).toEqual(["r1"]);
    const before = view().resourcesRevision!;
    host.commit(ID, [{ type: "metaPatch", patch: { cwd: "/elsewhere" } }]);
    await until("the page hears of it", () => view().resourcesRevision! > before);
    expect(host.commandsOf("listSlashCommands")).toHaveLength(1);
    expect(await names()).toEqual(["r2"]);
    host.broadcast({ type: "sessionResourcesReloaded", sessionId: ID });
    await settled(page);
    expect(await names()).toEqual(["r3"]);
    host.broadcast({ type: "pluginsReloaded", pickyReloaded: true, pickleReloadedCount: 1, pickleAbortedCount: 0, pickleDeferredCount: 0 });
    await settled(page);
    refuse(host, "listSlashCommands", "failed");
    expect(await page.client.command("session.slashCommands", { sessionId: ID })).toMatchObject({ ok: false, error: { code: "failed" } });
    host.answer = (command, reply) => { if (command.type === "listSlashCommands") reply({ type: "slashCommandsSnapshot", requestId: command.id, sessionId: ID, commands: [] }); };
    expect(await names()).toEqual([]);
  });

  // parity: P22-135
  it("does not hand out slash commands that changed while they were read", async () => {
    const { host, page } = await pickleOn({});
    const answers: Array<(name: string) => void> = [];
    host.answer = (command, reply) => {
      if (command.type !== "listSlashCommands") return undefined;
      answers.push((name) => {
        reply({ type: "slashCommandsSnapshot", requestId: command.id, sessionId: ID, commands: [{ name, source: "prompt" }] });
        reply({ type: "ack", commandId: command.id });
      });
      return "handled";
    };
    const waiting = run(page, "session.slashCommands", { sessionId: ID });
    await until("the question left", () => answers.length === 1);
    host.broadcast({ type: "sessionResourcesReloaded", sessionId: ID });
    await settled(page);
    answers[0]!("old");
    await until("it asked again", () => answers.length === 2);
    answers[1]!("new");
    expect(await waiting).toMatchObject({ commands: [{ name: "new" }] });
  });

  // parity: P21-145, P23-072
  it("asks for suggestions again when the Pi session behind the Pickle changed, without an error", async () => {
    let generation = 1;
    const text = { lines: ["look at @src"], cursorLine: 0, cursorCol: 12 };
    const item = { value: "@src/a.ts", label: "a.ts" };
    const { host, page } = await pickleOn({});
    host.answer = (command, reply) => {
      const answer = (event: Record<string, unknown>) => reply({ requestId: command.id, sessionId: ID, ...event });
      if (command.type === "getAutocompleteCapabilities") answer({ type: "autocompleteCapabilitiesSnapshot", generation, triggerCharacters: ["@"] });
      if (command.type !== "autocompleteQuery" && command.type !== "autocompleteApply") return undefined;
      if (command.generation !== generation) {
        reply({ type: "error", code: "stale_autocomplete_generation", message: "old", commandId: command.id });
        return "handled";
      }
      answer(command.type === "autocompleteQuery" ? { type: "autocompleteSuggestionsSnapshot", generation, prefix: "@src", items: [item] } : { type: "autocompleteCompletionApplied", generation, lines: ["look at @src/a.ts "], cursorLine: 0, cursorCol: 18 });
      return undefined;
    };
    expect(await run(page, "session.autocomplete.capabilities", { sessionId: ID })).toEqual({ triggerCharacters: ["@"] });
    const query = () => run(page, "session.autocomplete.query", { sessionId: ID, ...text });
    expect(await query()).toEqual({ generation: 1, prefix: "@src", items: [item] });
    expect(host.commandsOf("getAutocompleteCapabilities")).toHaveLength(1);
    generation = 2;
    const found = await query();
    expect(found.generation).toBe(2);
    const apply = (from: number) => page.client.command("session.autocomplete.apply", { sessionId: ID, ...text, generation: from, item, prefix: "@src" });
    expect(await apply(2)).toEqual({ ok: true, value: { lines: ["look at @src/a.ts "], cursorLine: 0, cursorCol: 18 } });
    // The item was found in another Pi session: choosing it there again is the page's to decide.
    expect(await apply(1)).toMatchObject({ ok: false, error: { code: "stale_autocomplete_generation" } });
  });

  // parity: P23-061, P21-211, P22-141, P22-142
  it("reads one tool call page by page from the file the Pickle has now", async () => {
    const { host, page } = await pickleOn(
      { getToolHistoryDetail: ({ cursor }) => ({ type: "toolHistoryDetailResult", status: "ready", ...(cursor ? { text: "end" } : { text: "start", nextCursor: "c1" }) }) },
      { id: ID, piSessionFilePath: "/pi/one.jsonl", archived: true, tools: [{ toolCallId: "t", name: "bash", status: "succeeded" }] },
    );
    const read = (toolCallId: string, cursor?: string) => page.client.command("session.toolDetail", { sessionId: ID, toolCallId, part: "result", ...(cursor ? { cursor } : {}) });
    expect(await read("t")).toEqual({ ok: true, value: { status: "ready", text: "start", nextCursor: "c1" } });
    expect(await read("t", "c1")).toEqual({ ok: true, value: { status: "ready", text: "end" } });
    expect(host.commandsOf("getToolHistoryDetail")[0]).toMatchObject({ expectedSessionFile: "/pi/one.jsonl", part: "result" });
    expect(await read("not shown")).toMatchObject({ ok: false, error: { code: "notFound" } });
    let release = (): void => {};
    host.answer = (command, reply) => {
      if (command.type !== "getToolHistoryDetail") return undefined;
      release = () => {
        reply({ type: "toolHistoryDetailResult", requestId: command.id, status: "ready", text: "of the old file" });
        reply({ type: "ack", commandId: command.id });
      };
      return "handled";
    };
    const waiting = read("t");
    await until("the question left", () => host.commandsOf("getToolHistoryDetail").length === 3);
    host.commit(ID, [{ type: "metaPatch", patch: { piSessionFilePath: "/pi/two.jsonl" } }]);
    await settled(page);
    release();
    expect(await waiting).toEqual({ ok: true, value: { status: "sourceChanged" } });
  });
});

describe("compacting and stopping", () => {
  // parity: P21-149
  it("compacts a Pickle that rests, the way its last turn ended, and refuses one that works", async () => {
    const { host, page } = await pickleOn({});
    const compact = () => page.client.command("session.compact", { sessionId: ID });
    expect(await compact()).toMatchObject({ ok: true });
    host.commit(ID, [{ type: "metaPatch", patch: { status: "failed" } }]);
    await settled(page);
    expect(await compact()).toMatchObject({ ok: true });
    host.commit(ID, [{ type: "metaPatch", patch: { status: "running" } }]);
    await settled(page);
    expect(await compact()).toMatchObject({ ok: false, error: { code: "busy" } });
    expect(host.commands.filter(({ text }) => text === "/compact").map(({ type }) => type)).toEqual(["followUp", "steer"]);
  });

  // parity: P21-146, P21-147, P21-184
  it("says when background work did not stop, and takes nothing to stop as stopped", async () => {
    const { host, page } = await pickleOn({});
    const stop = () => page.client.command("session.abort", { sessionId: ID, scope: "all" });
    let outcome = "settled";
    host.answer = (command, reply) => { if (command.type === "abort") reply({ type: "asyncTaskCommandResult", result: { requestId: command.id, sessionId: ID, outcome, reason: "still there" } }); };
    expect(await stop()).toEqual({ ok: true, value: null });
    outcome = "blocked_cleanup";
    expect(await stop()).toEqual({ ok: false, error: { code: "blocked_cleanup", message: "still there", uncertain: false } });
    refuse(host, "abort", "nothing_to_stop");
    expect(await stop()).toEqual({ ok: true, value: null });
  });

  // parity: P22-094, P22-095, P02-100, P02-101
  it("cancels exactly the background task the user saw", async () => {
    const owner = { sessionId: ID, piSessionId: "p", runtimeInstanceId: "r1", providerId: "x", providerInstanceId: "y" };
    const task = { ...owner, taskId: "t", rootTaskId: "t", kind: "bash", title: "server", execution: "running" as const, presence: "active" as const, registration: "spawned" as const, providerRevision: 1, controlGeneration: 1, createdAt: AT, updatedAt: AT };
    const { host, page } = await pickleOn({}, { id: ID, asyncTasks: [task, { ...task, taskId: "child", parentTaskId: "t" }], completionTickets: [] });
    const control = { type: "asyncControlContext", daemonInstanceId: "d", runtimeInstanceId: "r1", workRevision: 4, controlGeneration: 2, admissionState: "open", tracking: "ready", expectedProviders: ["x"], readyProviders: ["x"] };
    let context: Record<string, unknown> = control;
    host.answer = (command, reply) => {
      if (command.type === "getAsyncControlContext") reply({ ...context, requestId: command.id, sessionId: ID });
      if (command.type === "asyncTaskCommand") {
        const { requestId, type } = command.command as { requestId: string; type: string };
        reply({ type: "asyncTaskCommandResult", result: { requestId, outcome: "settled", ...(type === "asyncTaskDetail" ? { detail: { tasks: [task], tickets: [] } } : {}) } });
      }
    };
    const cancel = (taskId = "t", change = {}) => page.client.command("session.task.cancel", { sessionId: ID, taskId, owner: { ...owner, ...change } });
    expect(await cancel()).toEqual({ ok: true, value: null });
    expect(host.commandsOf("asyncTaskCommand")[0]).toMatchObject({ sessionId: ID, command: { type: "cancelAsyncTask", owner, taskId: "t", daemonInstanceId: "d", runtimeInstanceId: "r1", workRevision: 4, controlGeneration: 2 } });
    expect(await page.client.command("session.task.detail", { sessionId: ID, owner, taskId: "t" })).toMatchObject({ ok: true, value: { tasks: [{ taskId: "t" }] } });
    expect(await cancel("child")).toMatchObject({ ok: false, error: { code: "taskChanged" } });
    expect(await cancel("t", { runtimeInstanceId: "r0" })).toMatchObject({ ok: false, error: { code: "taskChanged" } });
    for (const changed of [{ runtimeInstanceId: "r2" }, { tracking: "reconciling" }, { readyProviders: [] }]) {
      context = { ...control, ...changed };
      expect(await cancel()).toMatchObject({ ok: false, error: { code: "taskChanged" } });
    }
    expect(host.commandsOf("asyncTaskCommand")).toHaveLength(2);
  });

  // parity: P22-089, P22-090, P22-091, P21-186
  it("deletes the whole archive, keeps what the Host refuses, and touches no active Pickle", async () => {
    const { host, page } = await pickleOn({});
    for (const id of ["old1", "old2", "busy"]) {
      host.add({ id, archived: true });
      host.broadcast(host.snapshot(id));
    }
    await until("the archive is listed", () => state(page, "dock").archived.count === 3);
    host.answer = (command, reply) => {
      if (command.type !== "deleteSession" || command.sessionId !== "busy") return undefined;
      reply({ type: "error", code: "busy", message: "still writing", commandId: command.id });
      return "handled";
    };
    expect(await run(page, "archive.deleteAll", {})).toEqual({ deleted: 2, failed: [{ sessionId: "busy", error: { code: "busy", message: "still writing", uncertain: false } }] });
    expect(state(page, "dock").archived.count).toBe(1);
    expect(state(page, "dock").rows).toHaveProperty(ID);
    expect(host.commandsOf("deleteSession").map(({ sessionId }) => sessionId)).not.toContain(ID);
  });
});

describe("archiving and restoring", () => {
  async function archivedPickle() {
    const { host, page } = await pickleOn({}, { id: ID, archived: true });
    const answers: Array<(frame: Record<string, unknown>) => void> = [];
    host.answer = (command, reply) => {
      if (command.type !== "setPickleArchived" && command.type !== "deleteSession") return undefined;
      answers.push((frame) => reply({ commandId: command.id, ...frame }));
      return "handled";
    };
    const asked = (count: number) => until(`${count} reached the Host`, () => answers.length === count);
    const send = () => page.client.command("session.send", { sessionId: ID, kind: "followUp", text: "hi" });
    return { host, page, answers, asked, send };
  }

  // parity: P21-173, P21-175, P22-086
  it("leaves a Pickle in the dock until its owner archived it, and asks for the choice background work needs", async () => {
    const { host, page } = await pickleOn({});
    const archive = (mode?: "continue") => page.client.command("session.archive", { sessionId: ID, ...(mode ? { mode } : {}) });
    const refuseWith = (text: string) => {
      host.answer = (command, reply) => {
        if (command.type !== "setPickleArchived") return undefined;
        reply({ type: "error", code: "bad_message", message: text, commandId: command.id });
        return "handled";
      };
    };
    for (const [text, code] of [[ARCHIVE_MODE_REQUIRED_MESSAGE, "archive_mode_required"], [ARCHIVE_UNSUPPORTED_MESSAGE, "unsupported"], ["disk full", "bad_message"]] as const) {
      refuseWith(text);
      expect(await archive()).toEqual({ ok: false, error: { code, message: text, uncertain: false } });
      expect(state(page, "dock").rows).toHaveProperty(ID);
    }
    host.answer = (command) => { if (command.type === "setPickleArchived") host.commit(ID, [{ type: "metaPatch", patch: { archived: true } }]); };
    expect(await archive("continue")).toMatchObject({ ok: true });
    expect(host.commandsOf("setPickleArchived").at(-1)).toMatchObject({ archived: true, archiveMode: "continue" });
    expect(state(page, "dock").rows).not.toHaveProperty(ID);
  });

  // parity: P21-180
  it("holds a message to a Pickle that is being restored until it is back, and refuses it when the restore failed", async () => {
    const { host, page, answers, asked, send } = await archivedPickle();
    const failing = page.client.command("session.restore", { sessionId: ID });
    const refused = send();
    await asked(1);
    answers[0]!({ type: "error", code: "failed", message: "no" });
    expect(await failing).toMatchObject({ ok: false });
    expect(await refused).toMatchObject({ ok: false, error: { code: "archived" } });

    const restoring = page.client.command("session.restore", { sessionId: ID });
    const sent = send();
    await asked(2);
    expect(host.commandsOf("followUp")).toEqual([]);
    host.commit(ID, [{ type: "metaPatch", patch: { archived: false } }]);
    answers[1]!({ type: "ack" });
    expect(await restoring).toMatchObject({ ok: true });
    expect(await sent).toMatchObject({ ok: true });
    expect(host.commandsOf("followUp")).toHaveLength(1);
  });

  // parity: P21-187
  it("keeps a Pickle that was restored while its deletion was on its way", async () => {
    const { host, page, answers, asked } = await archivedPickle();
    const deleting = page.client.command("session.delete", { sessionId: ID });
    await asked(1);
    host.commit(ID, [{ type: "metaPatch", patch: { archived: false } }]);
    await until("it is back in the dock", () => state(page, "dock").rows[ID] !== undefined);
    answers[0]!({ type: "ack" });
    await deleting;
    expect(state(page, "dock").rows).toHaveProperty(ID);
  });
});

describe("rewinding", () => {
  const rewound = (change: Record<string, unknown> = {}) => ({ type: "sessionRewound", sessionId: ID, editorText: "second", removedIds: ["m2", "m3"], removedMessageCount: 1, undoAvailable: true, ...change });

  async function rewoundPickle() {
    const { host, page } = await pickleOn({ listRewindTargets: () => ({ type: "rewindTargetsSnapshot", targets: [{ entryId: "e2", role: "user", preview: "second" }] }) }, { id: ID, messages: [message("m1"), message("m2"), message("m3", "agent_text")] });
    page.client.subscribe(`draft/${ID}`, () => {});
    const view = openSession(page, ID);
    await run(page, "draft.set", { draftId: ID, editorRevision: 0, text: "half a thought" });
    expect((await run(page, "session.rewindTargets", { sessionId: ID })).targets).toMatchObject([{ entryId: "e2" }]);
    host.broadcast(rewound());
    await until("the offer shows", () => view().rewindUndo !== undefined);
    return { host, page, view };
  }

  const remove = (id: string): PickySessionProjectionMutation => ({ type: "messageRemove", messageId: id });

  // parity: P21-168, P21-169, P21-170, P21-171, P22-100, P22-102, P22-128, P23-075, P23-076
  it("puts the message back behind what the user was writing, and an undo takes it out again", async () => {
    const { host, page, view } = await rewoundPickle();
    expect(view().rewindUndo).toEqual({ removedMessageCount: 1 });
    expect(draftText(page)).toBe("half a thought\n\nsecond");
    // The removal may reach the client after the event, and is no new message.
    host.commit(ID, [remove("m2"), remove("m3")]);
    await until("the messages left", () => view().messages!.items.length === 1);
    expect(view().rewindUndo).toBeDefined();
    host.answer = (command) => { if (command.type === "undoRewind") host.broadcast({ type: "sessionRewindUndone", sessionId: ID, restoredIds: ["m2", "m3"] }); };
    await run(page, "session.rewindUndo", { sessionId: ID });
    expect(view().rewindUndo).toBeUndefined();
    expect(draftText(page)).toBe("half a thought");
    // The Host's own commit has the messages, which show again in their old place.
    host.commit(ID, [message("m2"), message("m3", "agent_text")].map((back): PickySessionProjectionMutation => ({ type: "messageAppend", message: back })));
    await until("they are back", () => view().messages!.items.length === 3);
    expect(view().messages!.items.map(({ id }) => id)).toEqual(["m1", "m2", "m3"]);
  });

  // parity: P22-102
  it("leaves the draft alone when the user changed the returned words", async () => {
    const { host, page } = await rewoundPickle();
    await run(page, "draft.set", { draftId: ID, editorRevision: 2, text: "half a thought\n\nsecond, better" });
    host.broadcast({ type: "sessionRewindUndone", sessionId: ID, restoredIds: [] });
    await settled(page);
    expect(draftText(page)).toBe("half a thought\n\nsecond, better");
  });

  // parity: P22-129
  it("withdraws the offer with the next message, from anywhere, but not for thinking", async () => {
    const { host, view } = await rewoundPickle();
    host.commit(ID, [{ type: "messageAppend", message: message("thought", "agent_thinking") }]);
    await until("the thought shows", () => view().messages!.items.at(-1)?.id === "thought");
    expect(view().rewindUndo).toBeDefined();
    host.commit(ID, [{ type: "messageAppend", message: message("from the phone") }]);
    await until("the offer is gone", () => view().rewindUndo === undefined);
  });

  // parity: P21-172
  it("withdraws the offer when the daemon refuses the undo, and offers none that it did not announce", async () => {
    const { host, page, view } = await rewoundPickle();
    refuse(host, "undoRewind", "bad_message");
    expect(await page.client.command("session.rewindUndo", { sessionId: ID })).toMatchObject({ ok: false });
    expect(view().rewindUndo).toBeUndefined();
    host.broadcast(rewound({ undoAvailable: false, editorText: undefined }));
    await settled(page);
    expect(view().rewindUndo).toBeUndefined();
  });
});

describe("text that reaches the draft from elsewhere", () => {
  // parity: P22-101, P21-137
  it("takes an extension's text as the whole draft", async () => {
    const { host, page } = await pickleOn({});
    page.client.subscribe(`draft/${ID}`, () => {});
    await run(page, "draft.set", { draftId: ID, editorRevision: 0, text: "mine" });
    host.broadcast({ type: "extensionUiRequest", request: { id: "r", sessionId: ID, method: "set_editor_text", text: "from an extension\n", createdAt: AT } });
    await until("the draft changed", () => draftText(page) === "from an extension");
    expect(await page.client.command("draft.set", { draftId: ID, editorRevision: 1, text: "typed on the old one" })).toMatchObject({ ok: false, error: { code: "staleDraft" } });
  });

  const item = (id: string, text: string, minute: number, change = {}) => ({ id, text, enqueuedAt: `2026-12-01T00:0${minute}:00.000Z`, ...change });

  // parity: P22-111, P22-114, P21-140
  it("moves queued messages back in the order they were written, in full, before the queue is cleared", async () => {
    const long = "word ".repeat(10_000).trim();
    const stores = memoryStores();
    const { host, page } = await pickleOn({}, { id: ID, queuedSteers: [item("s", "envelope", 2, { displayText: "steer" })], queuedFollowUps: [item("f1", long, 1), item("f2", "last", 3), item("f3", "  ", 4)] }, { stores });
    page.client.subscribe(`draft/${ID}`, () => {});
    await run(page, "draft.set", { draftId: ID, editorRevision: 0, text: "mine" });
    let atClear: string | undefined;
    host.answer = (command) => { if (command.type === "clearQueue") atClear = stores.drafts.get(ID)?.text; };
    await run(page, "session.queue.toDraft", { sessionId: ID, kind: "all" });
    expect(draftText(page)).toBe(`mine\n\n${long}\n\nsteer\n\nlast`);
    expect(atClear).toBe(draftText(page));
    expect(host.commandsOf("clearQueue")).toMatchObject([{ kind: "all" }]);
    refuse(host, "clearQueue", "failed");
    expect(await page.client.command("session.queue.toDraft", { sessionId: ID, kind: "steering" })).toMatchObject({ ok: false });
    expect(draftText(page), "still queued, so not in the draft as well").toBe(`mine\n\n${long}\n\nsteer\n\nlast`);
  });

  // parity: P22-115
  it("moves nothing while any queued message carries screen images", async () => {
    const { host, page } = await pickleOn({}, { id: ID, queuedSteers: [item("s", "look here", 1, { attachedImagesCount: 1 })], queuedFollowUps: [item("f", "words", 2)] });
    page.client.subscribe(`draft/${ID}`, () => {});
    expect(await page.client.command("session.queue.toDraft", { sessionId: ID, kind: "followUp" })).toMatchObject({ ok: false, error: { code: "queuedImages" } });
    expect(draftText(page)).toBe("");
    expect(host.commandsOf("clearQueue")).toEqual([]);
  });
});

describe("repository questions", () => {
  const answerAll = (host: FakeHost) => {
    host.answer = (command, reply) => {
      if (command.type !== "queryRepository") return undefined;
      setTimeout(() => reply({ type: "repositoryResult", commandId: command.id, part: 0, final: true, body: command.fingerprintOnly ? "" : '{"kind":"x"}', fingerprint: "f" }), 20);
      return "handled";
    };
  };
  const ask = (page: InProcessPage, kind: string, signal?: AbortSignal) => page.client.command("repository.query", { cwd: "/work", query: { kind } }, signal);

  // parity: P22-153, P22-154
  it("asks the Host once for what several places want of one folder, and not across a pull", async () => {
    const { host, page } = await pickleOn({});
    answerAll(host);
    const [first, second] = await Promise.all([ask(page, "summary"), ask(page, "summary")]);
    expect(second).toEqual(first);
    expect(host.commandsOf("queryRepository")).toHaveLength(1);
    await ask(page, "summary");
    expect(host.commandsOf("queryRepository")).toHaveLength(2);
    host.answer = (command, reply) => {
      if (command.type === "queryRepository") return "handled";
      if (command.type !== "runRepositoryRemote") return undefined;
      reply({ type: "repositoryRemoteResult", commandId: command.id, exitCode: 0, output: "done" });
      return "handled";
    };
    const before = ask(page, "summary");
    expect(await run(page, "repository.remote", { cwd: "/work", action: "pull" })).toEqual({ exitCode: 0, output: "done" });
    answerAll(host);
    expect(await ask(page, "summary")).toMatchObject({ ok: true });
    expect(host.commandsOf("queryRepository")).toHaveLength(4);
    void before;
  });

  // parity: P22-151
  it("waits a minute for a small answer", () => expect(QUERY_TIMEOUT_MS).toBe(60_000));

  it("goes on for the others when one stops waiting, and stops the Host after the last", async () => {
    const { host, page } = await pickleOn({});
    const controllers = [new AbortController(), new AbortController()];
    host.answer = (command) => (command.type === "queryRepository" ? "handled" : undefined);
    const waiting = controllers.map(({ signal }) => ask(page, "probe", signal));
    await until("the question left", () => host.commandsOf("queryRepository").length === 1);
    controllers[0]!.abort();
    expect(await waiting[0]).toMatchObject({ ok: false, error: { code: "cancelled" } });
    await settled(page);
    expect(host.commandsOf("cancelRepositoryQuery")).toEqual([]);
    controllers[1]!.abort();
    expect(await waiting[1]).toMatchObject({ ok: false, error: { code: "cancelled" } });
    await until("the Host was told", () => host.commandsOf("cancelRepositoryQuery").length === 1);
  });

  it("reads a fingerprint without the document", async () => {
    const { host, page } = await pickleOn({});
    answerAll(host);
    const query = { kind: "workingTreeSummary", repository: { isGitRepository: true } };
    expect(await run(page, "repository.fingerprint", { cwd: "/work", query })).toEqual({ fingerprint: "f" });
    expect(host.commandsOf("queryRepository")[0]).toMatchObject({ fingerprintOnly: true, query });
  });
});

describe("what the Host pushes for the dock", () => {
  // parity: P23-162, P23-163
  it("shows alarms as the Host lists them", async () => {
    const { host, page } = await pickleOn({});
    page.client.subscribe("alarms", () => {});
    const alarm = { id: "x", message: "Leave", fireAt: AT, state: "ringing", createdAt: AT };
    host.broadcast({ type: "alarmsUpdated", alarms: [alarm] });
    await until("the alarm rings", () => state(page, "alarms").alarms.length === 1);
    // parity: P08-200
    await run(page, "alarm.dismiss", { alarmId: "x" });
    expect(state(page, "alarms").alarms).toEqual([alarm]);
  });

  const pull = (number: number, change = {}) => ({ repo: "o/r", number, title: "PR", reviewers: [], ci: { state: "passing" }, activity: null, ...change });
  const news = (at: string) => ({ kind: "review", at });
  const update = (full: boolean, sessions: unknown[], watching = true) => ({ type: "githubPullRequestsUpdated", revision: 1, full, watching, sessions });

  // parity: P22-163, P22-165, P22-166, P22-167
  it("keeps each Pickle's pull requests, and its dot until the user looked at that very news", async () => {
    const { host, page } = await pickleOn({});
    page.client.subscribe("github", () => {});
    const sessions = () => state(page, "github").sessions;
    host.broadcast(update(true, [{ sessionId: ID, pullRequests: [pull(1, { activity: news(AT) })], unlinked: [] }, { sessionId: "b", pullRequests: [pull(2)], unlinked: [] }]));
    await until("both show", () => Object.keys(sessions()).length === 2);
    expect([sessions().a!.unread, sessions().b!.unread]).toEqual([true, false]);
    await run(page, "github.openDetail", { sessionId: ID, repo: "o/r", number: 1 });
    expect(sessions().a!.unread).toBe(false);
    host.broadcast({ type: "githubPullRequestDetail", sessionId: ID, repo: "o/r", number: 1, threads: [], unresolvedTotal: 0, threadsTotal: 0, moreThreads: 0, ciJobs: [], passedCount: 3, checkedAt: AT });
    await until("the detail shows", () => sessions().a!.detail?.passedCount === 3);
    host.broadcast(update(false, [{ sessionId: ID, pullRequests: [pull(1, { activity: news("2026-12-02T00:00:00.000Z") })], unlinked: [] }]));
    await until("newer news shows", () => sessions().a!.unread);
    expect(Object.keys(sessions())).toEqual([ID, "b"]);
    host.broadcast(update(true, [{ sessionId: ID, pullRequests: [pull(1, { activity: news("2026-12-02T00:00:00.000Z") })], unlinked: [] }], false));
    await until("a full picture replaces all, and nobody watches", () => sessions().b === undefined && !sessions().a!.unread);
  });

  // parity: P22-164, P22-168, P21-224
  it("tells the Host which Pickles are shown, again after a reconnect, and which one to read now", async () => {
    const { host, page } = await pickleOn({});
    const tracked = () => host.commandsOf("githubTrackSessions").map(({ sessionIds }) => sessionIds);
    await until("the first list left", () => JSON.stringify(tracked().at(-1)) === '["a"]');
    host.add({ id: "Z" });
    host.broadcast(host.snapshot("Z"));
    host.commit(ID, [{ type: "metaPatch", patch: { title: "changes no list" } }]);
    await until("the new list left", () => JSON.stringify(tracked().at(-1)) === '["Z","a"]');
    await run(page, "github.refresh", { sessionId: ID });
    expect(host.commandsOf("githubTrackSessions").at(-1)).toMatchObject({ sessionId: ID, sessionIds: ["Z", "a"] });
    const before = tracked().length;
    host.dropClients();
    await until("the list left again", () => tracked().length > before);
    expect(tracked().at(-1)).toEqual(["Z", "a"]);
  });

  // parity: P22-173, P22-174, P22-175
  it("ends an action on a pull request with the Host's answer, and leaves a lost one unknown", async () => {
    const { host, page } = await pickleOn({ githubAction: () => ({ type: "githubActionResult", ok: false, message: "not mergeable" }) });
    host.answer = (command, reply) => { if (command.type === "githubAction") reply({ type: "githubActionResult", commandId: command.id, ok: false, message: "not mergeable" }); };
    const merge = () => page.client.command("github.action", { sessionId: ID, repo: "o/r", number: 1, kind: "merge", method: "squash", headSha: "abcdef1" });
    expect(await merge()).toEqual({ ok: true, value: { ok: false, message: "not mergeable" } });
    expect(host.commandsOf("githubAction")[0]).toMatchObject({ kind: "merge", method: "squash", headSha: "abcdef1" });
    host.answer = (command) => (command.type === "githubAction" ? "handled" : undefined);
    const lost = merge();
    await until("it reached the Host", () => host.commandsOf("githubAction").length === 2);
    host.dropClients();
    expect(await lost).toMatchObject({ ok: false, error: { code: "noAnswer", uncertain: true } });
  });
});

it("keeps what pages store for a display, apart for each and within a limit", async () => {
  const host = await fakeHost();
  const page = startCore(host, { timing: FAST });
  page.client.subscribe("display/left", () => {});
  await run(page, "display.set", { display: "left", key: "openCard", value: ID });
  await run(page, "display.set", { display: "left", key: "folds", value: { g1: true } });
  await run(page, "display.set", { display: "right", key: "openCard", value: "b" });
  expect(state(page, "display/left")).toEqual({ values: { openCard: ID, folds: { g1: true } } });
  await run(page, "display.set", { display: "left", key: "openCard" });
  expect(state(page, "display/left")).toEqual({ values: { folds: { g1: true } } });
  expect(await page.client.command("display.set", { display: "left", key: "big", value: "x".repeat(70_000) })).toMatchObject({ ok: false, error: { code: "tooLarge" } });
});
