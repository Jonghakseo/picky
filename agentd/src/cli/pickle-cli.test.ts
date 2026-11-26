import { describe, expect, it } from "vitest";
import { registerPickleInputCommands } from "./pickle-cli.js";
import { PickyCliServerError } from "./ws-client.js";
import { runFakeCli, session, sessionHandlers, type FakeHandler } from "./__tests__/fake-cli-deps.js";

const NOW = new Date(2026, 10, 20, 9, 0, 0, 0);
const running = session({ id: "p-1", title: "Release audit", status: "running", updatedAt: "2026-11-20T08:00:00.000Z" });
const other = session({ id: "p-2", title: "Release notes", status: "completed", updatedAt: "2026-11-20T07:00:00.000Z" });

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

  it("never names the calling Pickle as latest, though its id and title still name it", async () => {
    const env = { PICKY_AGENTD_SESSION_ID: "p-1" };
    const latest = await run(["pickle-followup", "latest", "again"], { controlPickle: updated() }, { env });
    expect(latest.frames.at(-1)).toMatchObject({ pickleAction: "followUp", sessionId: "p-2" });
    const byTitle = await run(["pickle-followup", "Release audit", "again"], { controlPickle: updated() }, { env });
    expect(byTitle.frames.at(-1)).toMatchObject({ pickleAction: "followUp", sessionId: "p-1" });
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
