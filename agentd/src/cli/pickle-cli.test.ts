import { describe, expect, it } from "vitest";
import { registerPickleInputCommands } from "./pickle-cli.js";
import { PickyCliServerError } from "./ws-client.js";
import { runFakeCli, session, sessionHandlers, type FakeHandler } from "./__tests__/fake-cli-deps.js";

const NOW = new Date(2026, 10, 20, 9, 0, 0, 0);
const running = session({ id: "p-1", title: "Release audit", status: "running", createdAt: "2026-11-20T06:00:00.000Z", updatedAt: "2026-11-20T08:00:00.000Z" });
const other = session({ id: "p-2", title: "Release notes", status: "completed", createdAt: "2026-11-20T05:00:00.000Z", updatedAt: "2026-11-20T07:00:00.000Z" });

function run(argv: string[], handlers: Record<string, FakeHandler> = {}, options: Parameters<typeof runFakeCli>[3] = {}) {
  return runFakeCli(registerPickleInputCommands, argv, { ...sessionHandlers([running, other]), ...handlers }, { now: NOW, ...options });
}

const updated = (overrides: Partial<typeof running> = {}): FakeHandler => (frame) => ({ type: "pickleSessionUpdated", session: { ...running, id: String(frame.sessionId), ...overrides } });

describe("naming a Pickle in pickle-steer and pickle-followup", () => {
  it("finds the Pickle by latest or by title and sends to its id", async () => {
    const latest = await run(["pickle-steer", "latest", "focus on tests"], { controlPickle: updated() });
    expect(latest.frames.at(-1)).toEqual({ type: "controlPickle", pickleAction: "steer", sessionId: "p-1", text: "focus on tests" });

    const byTitle = await run(["pickle-followup", "release NOTES", "again"], { controlPickle: updated() });
    expect(byTitle.frames.at(-1)).toMatchObject({ pickleAction: "followUp", sessionId: "p-2" });
    expect(byTitle.out).toBe("Queued follow-up for p-2\n");
  });

  it("says on standard error which Pickle latest or a title named, and nothing for an id", async () => {
    const latest = await run(["pickle-steer", "latest", "x"], { controlPickle: updated() });
    expect(latest.notes).toEqual(["picky: latest is p-1 (Release audit)"]);
    const byTitle = await run(["pickle-steer", "notes", "x"], { controlPickle: updated() });
    expect(byTitle.notes).toEqual(['picky: "notes" is p-2 (Release notes)']);
    const mainAgent = await run(["pickle-steer", "Release audit", "x"], { controlPickle: updated() }, { mainAgent: true });
    expect(mainAgent.notes).toEqual(['picky: "Release audit" is p-1 (Release audit)']);
    const byId = await run(["pickle-steer", "p-1", "x"], { controlPickle: updated() });
    expect(byId.notes).toEqual([]);
    expect(byId.out).toBe(latest.out);
  });

  it("lists the candidates and sends nothing when a title matches several Pickles", async () => {
    const result = await run(["pickle-followup", "release", "again"], { controlPickle: updated() });
    expect(result.failure).toEqual({ code: 1, message: 'Several Pickles match "release"; pass one of these ids:\np-1\tRelease audit\np-2\tRelease notes' });
    expect(result.frames.map((frame) => frame.type)).toEqual(["listPickles"]);
  });

  it("lets the main agent use an id with one getPickle, and falls back to the list only when the daemon does not know it", async () => {
    const byId = await run(["pickle-steer", "p-1", "x"], { controlPickle: updated() }, { mainAgent: true });
    expect(byId.frames.map((frame) => frame.type)).toEqual(["getPickle", "controlPickle"]);

    const byTitle = await run(["pickle-steer", "Release audit", "x"], { controlPickle: updated() }, { mainAgent: true });
    expect(byTitle.frames.map((frame) => [frame.type, frame.sessionId])).toEqual([["getPickle", "Release audit"], ["listPickles", undefined], ["getPickle", "p-1"], ["controlPickle", "p-1"]]);

    const missing = await run(["pickle-steer", "nothing-like-it", "x"], {}, { mainAgent: true });
    expect(missing.failure).toBeUndefined();
    expect(missing.error?.message).toBe("Pickle session not found: nothing-like-it. Archived Pickles are named by session id; `picky pickle-list --archived` lists them.");
  });

  it("refuses latest when it is the calling Pickle, though its id and title still name it", async () => {
    const env = { PICKY_AGENTD_SESSION_ID: "p-1" };
    const latest = await run(["pickle-followup", "latest", "again"], { controlPickle: updated() }, { env });
    expect(latest.failure).toEqual({ code: 1, message: "latest is the Pickle this command runs in (p-1); name another Pickle by its id or title." });
    expect(latest.frames.map((frame) => frame.type)).not.toContain("controlPickle");
    const byTitle = await run(["pickle-followup", "Release audit", "again"], { controlPickle: updated() }, { env });
    expect(byTitle.frames.at(-1)).toMatchObject({ pickleAction: "followUp", sessionId: "p-1" });
  });

  it("asks to restore an archived Pickle first, naming the kind of message that was refused", async () => {
    const archived = session({ id: "p-old", title: "Old work", status: "completed", archived: true });
    const handlers = sessionHandlers([running, other, archived]);
    const steer = await runFakeCli(registerPickleInputCommands, ["pickle-steer", "p-old", "x"], { ...handlers, controlPickle: updated() }, { now: NOW });
    expect(steer.failure?.message).toBe("Pickle session p-old is archived; restore it from the Picky dock or with `picky pickle-unarchive p-old` before sending a steer.");
    expect(steer.frames.map((frame) => frame.type)).not.toContain("controlPickle");
    const followUp = await runFakeCli(registerPickleInputCommands, ["pickle-followup", "p-old", "x"], { ...handlers, controlPickle: updated() }, { now: NOW });
    expect(followUp.failure?.message).toBe("Pickle session p-old is archived; restore it from the Picky dock or with `picky pickle-unarchive p-old` before sending a follow-up.");
  });

  it("reads the text from standard input with --stdin, and refuses both sources or an empty one", async () => {
    const piped = await run(["pickle-followup", "p-1", "--stdin"], { controlPickle: updated() }, { stdin: "line one\nline two\n" });
    expect(piped.frames.at(-1)).toMatchObject({ text: "line one\nline two" });

    expect((await run(["pickle-followup", "p-1", "text", "--stdin"], {}, { stdin: "x" })).failure?.code).toBe(64);
    expect((await run(["pickle-steer", "p-1", "--stdin"], {}, { stdin: "\n" })).failure?.code).toBe(64);
    expect((await run(["pickle-steer", "p-1"])).failure?.code).toBe(64);
  });
});

describe("pickle-followup --wait and --at/--in", () => {
  it("sends the follow-up, then waits on the same connection and prints the final answer", async () => {
    const result = await run(["pickle-followup", "p-1", "finish it", "--wait"], {
      controlPickle: updated({ status: "running" }),
      awaitPickleSessionTerminal: updated({ status: "completed", finalAnswer: "All green." }),
    });
    expect(result.frames.slice(-2).map((frame) => frame.type)).toEqual(["controlPickle", "awaitPickleSessionTerminal"]);
    expect(result.out).toBe("p-1\tcompleted\nAll green.\n");
  });

  it("does not wait when the follow-up's own answer is already final, and exits 1 for a failed Pickle", async () => {
    const result = await run(["pickle-followup", "p-1", "/name x", "--wait", "--json"], {
      controlPickle: updated({ status: "failed", lastSummary: "Gave up." }),
    });
    expect(result.frames.map((frame) => frame.type)).not.toContain("awaitPickleSessionTerminal");
    expect(JSON.parse(result.out)).toEqual({ schemaVersion: 1, id: "p-1", status: "failed", reply: "Gave up." });
    expect(result.failure?.code).toBe(1);
  });

  it("schedules the message with its delay instead of sending it, and refuses --wait with a time", async () => {
    const result = await run(["pickle-followup", "p-1", "check the PRs", "--at", "10:30"], { scheduleMessage: () => ({ type: "ack" }) });
    expect(result.frames.at(-1)).toEqual({ type: "scheduleMessage", sessionId: "p-1", text: "check the PRs", delayMs: 90 * 60_000 });
    expect(result.out).toBe("Scheduled a follow-up for p-1 at 10:30\n");

    expect((await run(["pickle-followup", "p-1", "x", "--in", "10m", "--wait"])).failure?.code).toBe(64);
    expect((await run(["pickle-followup", "p-1", "x", "--at", "08:00"])).failure?.code).toBe(64);
  });

  it("counts the delay from when the message is sent, after the text is read and the Pickle found", async () => {
    const times = [new Date(2026, 10, 20, 9, 0), new Date(2026, 10, 20, 10, 31)];
    const clock = () => times.length > 1 ? times.shift()! : times[0]!;
    const late = await run(["pickle-followup", "p-1", "x", "--at", "10:30"], { scheduleMessage: () => ({ type: "ack" }) }, { now: clock });
    expect(late.failure?.code).toBe(64);
    expect(late.frames.map((frame) => frame.type)).not.toContain("scheduleMessage");

    // Midnight passes between reading --at and sending: the moment stays the one read, which has now passed.
    const midnight = [new Date(2026, 10, 20, 23, 58), new Date(2026, 10, 21, 0, 0, 10)];
    const crossed = await run(["pickle-followup", "p-1", "x", "--at", "23:59"], { scheduleMessage: () => ({ type: "ack" }) }, { now: () => midnight.length > 1 ? midnight.shift()! : midnight[0]! });
    expect(crossed.failure).toEqual({ code: 64, message: "23:59 has already passed" });
    expect(crossed.frames.map((frame) => frame.type)).not.toContain("scheduleMessage");

    const later = [new Date(2026, 10, 20, 9, 0), new Date(2026, 10, 20, 9, 5)];
    const relative = await run(["pickle-followup", "p-1", "x", "--in", "10m", "--json"], { scheduleMessage: () => ({ type: "ack" }) }, { now: () => later.length > 1 ? later.shift()! : later[0]! });
    expect(JSON.parse(relative.out)).toEqual({ schemaVersion: 1, id: "p-1", dueAt: new Date(2026, 10, 20, 9, 15).toISOString() });
  });

  it("says which plugin a scheduled follow-up needs when it is not installed", async () => {
    const missing = () => new PickyCliServerError("delayedActionUnavailable", "The delayed action plugin is not installed for this session");
    const result = await run(["pickle-followup", "p-1", "x", "--in", "10m"], { scheduleMessage: missing });
    expect(result.failure).toEqual({ code: 1, message: "Scheduled follow-ups need the delayed action plugin. Install it in Picky's Hub (Plugins > Extensions), then run this again." });
  });

  it("refuses to make the main agent wait", async () => {
    const result = await run(["pickle-followup", "p-1", "x", "--wait"], {}, { mainAgent: true });
    expect(result.failure?.code).toBe(64);
    expect(result.frames).toEqual([]);
  });
});

describe("pickle-wait", () => {
  it("waits without a deadline by default, and with --timeout for that long", async () => {
    const terminal = { awaitPickleSessionTerminal: updated({ status: "completed", finalAnswer: "Done." }) };
    const open = await run(["pickle-wait", "p-1"], terminal);
    expect(open.out).toBe("p-1\tcompleted\nDone.\n");
    expect(open.sendOptions.at(-1)).toEqual({ timeoutMs: null });

    const bounded = await run(["pickle-wait", "latest", "--timeout", "1h30m"], terminal);
    expect(bounded.sendOptions.at(-1)).toEqual({ timeoutMs: 90 * 60_000 });
  });

  it("says before waiting what a Pickle that is not running waits for, and nothing for a running one", async () => {
    const terminal = { awaitPickleSessionTerminal: updated({ status: "completed" }) };
    const asking = session({ id: "p-ask", status: "waiting_for_input", pendingExtensionUiRequest: { id: "req-1", sessionId: "p-ask", method: "confirm", title: "Go?", createdAt: NOW.toISOString() } });
    const blank = session({ id: "p-blank", status: "waiting_for_input" });
    const handlers = { ...sessionHandlers([running, asking, blank]), ...terminal };
    const question = await runFakeCli(registerPickleInputCommands, ["pickle-wait", "p-ask"], handlers, { now: NOW });
    expect(question.notes).toEqual(["picky: p-ask waits for an answer and will not finish until it gets one (`picky pickle-show p-ask` shows the question)."]);
    const idle = await runFakeCli(registerPickleInputCommands, ["pickle-wait", "p-blank"], handlers, { now: NOW });
    expect(idle.notes).toEqual(["picky: p-blank has nothing to do until it gets a message."]);
    expect((await runFakeCli(registerPickleInputCommands, ["pickle-wait", "p-1"], handlers, { now: NOW })).notes).toEqual([]);
    expect(question.frames.at(-1)).toEqual({ type: "awaitPickleSessionTerminal", sessionId: "p-ask" });
  });

  it("exits 1 for a cancelled Pickle and refuses the main agent", async () => {
    const cancelled = await run(["pickle-wait", "p-1"], { awaitPickleSessionTerminal: updated({ status: "cancelled" }) });
    expect(cancelled.out).toBe("p-1\tcancelled\n");
    expect(cancelled.failure?.code).toBe(1);
    expect((await run(["pickle-wait", "p-1"], {}, { mainAgent: true })).failure?.code).toBe(64);
  });
});

describe("pickle-queue", () => {
  const queued = session({
    id: "p-q",
    queuedSteers: [{ id: "s-1", text: "<envelope>", displayText: "steer text", enqueuedAt: "2026-11-20T00:01:00.000Z" }],
    queuedFollowUps: [{ id: "f-1", text: "follow up", enqueuedAt: "2026-11-20T00:02:00.000Z" }],
    scheduledMessages: [{ id: "m-1", text: "later", dueAt: "2026-11-20T00:30:00.000Z", createdAt: "2026-11-20T00:00:00.000Z" }],
  });
  const runQueue = (argv: string[]) => runFakeCli(registerPickleInputCommands, ["pickle-queue", "p-q", ...argv], {
    ...sessionHandlers([queued]),
    cancelScheduledMessage: () => ({ type: "ack" }),
    removeQueuedInput: () => ({ type: "ack" }),
    sendScheduledMessageNow: () => ({ type: "ack" }),
    sendQueuedFollowUpNow: () => ({ type: "ack" }),
    clearQueue: () => ({ type: "ack" }),
  });

  it("lists the user's text of queued items and the scheduled messages", async () => {
    const result = await runQueue(["--json"]);
    expect(JSON.parse(result.out)).toEqual({
      schemaVersion: 1,
      id: "p-q",
      queuedSteers: [{ id: "s-1", text: "steer text", enqueuedAt: "2026-11-20T00:01:00.000Z" }],
      queuedFollowUps: [{ id: "f-1", text: "follow up", enqueuedAt: "2026-11-20T00:02:00.000Z" }],
      scheduledMessages: [{ id: "m-1", text: "later", dueAt: "2026-11-20T00:30:00.000Z" }],
    });
  });

  it("sends the command that fits the item, and refuses sending a steer now or an unknown id", async () => {
    expect((await runQueue(["--cancel", "m-1"])).frames.at(-1)).toEqual({ type: "cancelScheduledMessage", sessionId: "p-q", scheduledId: "m-1" });
    expect((await runQueue(["--cancel", "s-1"])).frames.at(-1)).toEqual({ type: "removeQueuedInput", sessionId: "p-q", itemId: "s-1" });
    expect((await runQueue(["--send-now", "m-1"])).frames.at(-1)).toEqual({ type: "sendScheduledMessageNow", sessionId: "p-q", scheduledId: "m-1" });
    const promoted = await runQueue(["--send-now", "f-1"]);
    expect(promoted.frames.at(-1)).toEqual({ type: "sendQueuedFollowUpNow", sessionId: "p-q", itemId: "f-1" });
    expect(promoted.out).toBe("Moved queued follow-up f-1 of p-q ahead; the Pickle takes it at its next step\n");
    expect((await runQueue(["--clear"])).frames.at(-1)).toEqual({ type: "clearQueue", sessionId: "p-q", kind: "all" });

    const steer = await runQueue(["--send-now", "s-1"]);
    expect(steer.failure?.code).toBe(64);
    const unknown = await runQueue(["--cancel", "nope"]);
    expect(unknown.failure?.code).toBe(1);
    expect([...steer.frames, ...unknown.frames].map((frame) => frame.type)).toEqual(["listPickles", "listPickles"]);
    expect((await runQueue(["--clear", "--cancel", "m-1"])).failure?.code).toBe(64);
  });
});
