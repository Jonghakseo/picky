/** The Hub's Meetings, Calendar, Inbox, and Conversation pages on a scripted Host. */
import { describe, expect, it, vi } from "vitest";
import type { CommandArgs, CommandName } from "./page/protocol";
import { PROTOCOL_VERSION } from "@src/protocol-base";
import { memoryStores } from "./stores";
import { FAST, fakeHost, listed, run, settled, startCore, state } from "./testing/core-page";
import { until, type FakeHost, type SentCommand } from "./testing/fake-host";
import { FakeShell } from "./testing/fake-shell";

const AT = "2026-12-01T00:00:00.000Z";
const LATER = "2026-12-01T00:01:00.000Z";
const COUNTS = { total: 0, open: 0, handing: 0, running: 0, done: 0 };
const SETTINGS = { transcriber: "apple", calendarSync: true, briefings: true, briefingAuto: false, briefingLeadMinutes: 10, briefingInstructions: "", detectCalls: true, liveCandidates: true };
const meeting = (id: string, part: object = {}) => ({ id, title: id, source: "recorded", status: "ready", attendees: [], interrupted: false, actionCounts: COUNTS, notesUnread: false, hasNotes: true, autoRecord: false, liveCandidates: [], bytes: 0, createdAt: AT, updatedAt: AT, ...part });
const detail = (id: string, part: object = {}) => ({ ...meeting(id), audio: [], folder: "/m", actions: [], runs: [], materials: [], ...part });
const item = (id: string, part: object = {}) => ({ id, title: id, source: { kind: "main" }, state: "new", createdAt: AT, updatedAt: AT, attachmentCount: 0, updates: 0, ...part });
const USAGE = { items: 1, maxItems: 500, attachmentBytes: 0, maxAttachmentBytes: 1_000 };
const listOf = (revision: number, meetings: object[], part: object = {}) => ({ type: "meetingsSnapshot", revision, meetings, settings: SETTINGS, personas: [], ...part });

type Answers = Record<string, (command: SentCommand) => Record<string, unknown> | undefined>;
/** Answers the named commands with an event of their own before the ack. */
function answerWith(host: FakeHost, answers: Answers): void {
  host.answer = (command, reply) => {
    const event = answers[command.type]?.(command);
    if (event?.type === "error") {
      reply({ ...event, commandId: command.id });
      return "handled";
    }
    if (event) reply({ commandId: command.id, ...event });
    return undefined;
  };
}
async function started(options: Parameters<typeof startCore>[1] = {}) {
  const host = await fakeHost();
  host.add({ id: "p1", title: "Fix it", status: "running", notifyMacOSOnCompletion: true });
  const page = startCore(host, options);
  await listed(page);
  // The client asks for the conversation as it connects, and the Host's answer is an empty one: a conversation that a test
  // broadcasts must come after it. Once the Host has the question its answer is on the way, before anything sent later.
  await until("the Host was asked for the conversation", () => host.commandsOf("listMainMessages").length > 0);
  for (const topic of ["meetings", "mailbox", "handedPickles", "cronJobs"] as const) page.client.subscribe(topic, () => {});
  return { host, page };
}
const DAILY = { id: "j", name: "daily-brief", displayName: "daily-brief", status: "active", enabled: true, hasGuard: false, schedule: "0 9 * * *", nextRunAt: LATER, session: { id: "pi-1", pickleSessionId: "p1" } };
const cronJobs = (jobs: object[], part: object = {}) => ({ type: "cronJobsSnapshot", id: "e", protocolVersion: PROTOCOL_VERSION, timestamp: AT, state: "jobs", cronDir: "/cron", scheduler: "host", jobs, ...part });
const result = (part: object) => ({ type: "meetingCommandResult", ...part });

describe("the meetings topic", () => {
  // parity: P11-014, P11-174, P23-280, P17-162, P17-163
  it("tells an empty list from one that has not come, and follows the Host's list, settings, and personas", async () => {
    const { host, page } = await started();
    expect(host.commandsOf("registerAppCapabilities")[0]!.capabilities).toContain("meetings");
    expect(state(page, "meetings")).toMatchObject({ loaded: false, settings: null });
    host.broadcast(listOf(2, [meeting("a"), meeting("b", { notesUnread: true })], { personas: [{ id: "p", name: "Devil" }] }));
    await until("it came", () => state(page, "meetings").loaded);
    expect(state(page, "meetings")).toMatchObject({ meetings: { items: [{ id: "a" }, { id: "b" }], more: 0 }, unreadNotes: 1, settings: SETTINGS, personas: [{ name: "Devil" }] });
    // Notes that are written again are not there to be read, whatever the Host still marks.
    host.broadcast(listOf(3, [meeting("a", { status: "summarizing", notesUnread: true }), meeting("b", { status: "failed", notesUnread: true })]));
    await until("they are being written", () => state(page, "meetings").meetings.items[0]?.status === "summarizing");
    expect(state(page, "meetings").unreadNotes).toBe(0);
    host.broadcast(listOf(1, []));
    await settled(page);
    expect(state(page, "meetings").meetings.items).toHaveLength(2);
    host.dropClients();
    await until("the list is unknown again", () => !state(page, "meetings").loaded);
    await listed(page);
    // Another Host counts from the start.
    host.broadcast(listOf(1, [meeting("c")]));
    await until("the new Host's list counts", () => state(page, "meetings").meetings.items[0]?.id === "c");
  });

  it("carries the first of a long list, pages through the rest, and says when a page is out of date", async () => {
    const { host, page } = await started();
    const many = Array.from({ length: 1_000 }, (_, index) => meeting(`m${index}`));
    host.broadcast(listOf(1, many));
    await until("the first ones came", () => state(page, "meetings").loaded);
    const { items, more, moreVersion } = state(page, "meetings").meetings;
    const ids = items.map(({ id }) => id);
    expect(more).toBe(1_000 - ids.length);
    while (ids.length < 1_000) {
      const next = await run(page, "meeting.list", { from: ids.length });
      expect(next.items.length).toBeGreaterThan(0);
      ids.push(...next.items.map(({ id }) => id));
    }
    expect(ids).toEqual(many.map(({ id }) => id));
    host.broadcast(listOf(2, many.map((one) => (one.id === "m0" ? { ...one, title: "new" } : one))));
    await until("a shown one changed", () => state(page, "meetings").meetings.items[0]?.title === "new");
    expect(state(page, "meetings").meetings.moreVersion).toBe(moreVersion);
    host.broadcast(listOf(3, many.slice(0, -1)));
    await until("the rest changed", () => state(page, "meetings").meetings.moreVersion !== moreVersion);
  });

  it("sends a page only the meeting that changed", async () => {
    const { host, page } = await started();
    const patches: string[] = [];
    host.broadcast(listOf(1, [meeting("a", { title: "untouched" }), meeting("b")]));
    await until("it came", () => state(page, "meetings").loaded);
    const raw = page.core.connectPage({ send: (text) => void patches.push(text), bufferedBytes: () => 0 });
    raw.receive(JSON.stringify({ type: "subscribe", topic: "meetings" }));
    patches.length = 0;
    host.broadcast(listOf(2, [meeting("new"), meeting("a", { title: "untouched" }), meeting("b")]));
    await until("a patch came", () => patches.length > 0);
    expect(patches.join()).toContain('"new"');
    expect(patches.join()).not.toContain("untouched");
    raw.close();
  });
});

describe("one meeting in full", () => {
  // parity: P11-056, P22-197, P17-166
  it("is read when a page opens it and again when the Host changed it, not for a read mark", async () => {
    const { host, page } = await started();
    let memo = "first";
    let updatedAt = AT;
    answerWith(host, { getMeeting: ({ meetingId }) => result({ meeting: detail(meetingId as string, { memo, updatedAt }) }) });
    page.client.subscribe("meeting/a", () => {});
    expect(state(page, "meeting/a")).toEqual({ availability: "loading" });
    host.broadcast(listOf(1, [meeting("a", { notesUnread: true }), meeting("b")]));
    await until("it is here", () => state(page, "meeting/a").availability === "ready");
    expect(state(page, "meeting/a")).toMatchObject({ meeting: { memo: "first", notesUnread: true } });
    host.broadcast(listOf(2, [meeting("a", { notesUnread: false }), meeting("b")]));
    await until("the mark is gone", () => { const held = state(page, "meeting/a"); return held.availability === "ready" && !held.meeting.notesUnread; });
    expect(host.commandsOf("getMeeting")).toHaveLength(1);
    [memo, updatedAt] = ["second", LATER];
    host.broadcast(listOf(3, [meeting("a", { updatedAt }), meeting("b")]));
    await until("the change is here", () => { const held = state(page, "meeting/a"); return held.availability === "ready" && held.meeting.memo === "second"; });
    host.broadcast(listOf(4, [meeting("b")]));
    await until("it is gone", () => state(page, "meeting/a").availability === "missing");
    expect(host.commandsOf("getMeeting").map(({ meetingId }) => meetingId)).toEqual(["a", "a"]);
  });

  it("says that it could not be read, asks once, and tries again for the next page that opens it", async () => {
    const { host, page } = await started();
    answerWith(host, { getMeeting: () => ({ type: "error", code: "meetingsUnavailable", message: "no" }) });
    host.broadcast(listOf(1, [meeting("a")]));
    const close = page.client.subscribe("meeting/a", () => {});
    await until("it failed", () => state(page, "meeting/a").availability === "failed");
    await settled(page);
    expect(host.commandsOf("getMeeting")).toHaveLength(1);
    close();
    await settled(page);
    answerWith(host, { getMeeting: () => result({ meeting: detail("a") }) });
    page.client.subscribe("meeting/a", () => {});
    await until("it is here", () => page.client.state("meeting/a")?.availability === "ready");
  });
});

const event = { title: "Sync", start: AT, attendees: [], origin: "google" as const, ref: "google:1" };
describe("what a button of the meetings and the calendar sends", () => {
  // parity: P11-016, P11-036, P11-058, P11-074, P11-075, P11-079, P11-082, P11-093, P11-098, P11-104, P11-105, P11-126, P11-130, P11-131, P11-135, P11-138, P11-148, P11-149, P11-152, P11-168, P11-170, P11-188
  // parity: P23-256, P23-265, P23-270, P23-271, P23-272, P23-275, P23-276, P23-277, P23-278, P23-282, P23-285, P23-291
  it.each<{ [N in CommandName]: [N, CommandArgs<N>, Record<string, unknown>] }[CommandName]>([
    ["meeting.edit", { meetingId: "a", title: "New", speakerCount: 0 }, { type: "editMeeting", meetingId: "a", title: "New", speakerCount: 0 }],
    ["meeting.retranscribe", { meetingId: "a", transcriber: "apple" }, { type: "retranscribeMeeting", meetingId: "a", transcriber: "apple" }],
    ["meeting.useTranscript", { meetingId: "a", runId: "r" }, { type: "useMeetingTranscript", meetingId: "a", runId: "r" }],
    ["meeting.summarize", { meetingId: "a", scheduledOnly: true }, { type: "summarizeMeeting", meetingId: "a", scheduledOnly: true }],
    ["meeting.nameVoice", { meetingId: "a", runId: "r", voice: 1, name: "Maya", me: false }, { type: "setMeetingVoiceName", meetingId: "a", runId: "r", voice: 1, name: "Maya", me: false }],
    ["meeting.setContext", { meetingId: "a", text: "c" }, { type: "setMeetingContext", meetingId: "a", text: "c" }],
    ["meeting.setMemo", { meetingId: "a", text: "m", base: "b" }, { type: "setMeetingMemo", meetingId: "a", text: "m", base: "b" }],
    ["meeting.addMaterial", { meetingId: "a", content: "https://x" }, { type: "addMeetingMaterial", meetingId: "a", content: "https://x" }],
    ["meeting.removeMaterial", { meetingId: "a", materialId: "x" }, { type: "removeMeetingMaterial", meetingId: "a", materialId: "x" }],
    ["meeting.rereadMaterial", { meetingId: "a", materialId: "x" }, { type: "rereadMeetingMaterial", meetingId: "a", materialId: "x" }],
    ["meeting.setMaterialText", { meetingId: "a", materialId: "x", text: "t" }, { type: "setMeetingMaterialText", meetingId: "a", materialId: "x", text: "t" }],
    ["meeting.setActionDone", { meetingId: "a", number: 1, done: true }, { type: "setMeetingActionDone", meetingId: "a", number: 1, done: true }],
    ["meeting.removeAction", { meetingId: "a", number: 1 }, { type: "removeMeetingAction", meetingId: "a", number: 1 }],
    ["meeting.handOff", { meetingId: "a", numbers: [1, 2], mode: "group", cwd: "/w" }, { type: "handOffMeetingActions", meetingId: "a", numbers: [1, 2], mode: "group", cwd: "/w" }],
    ["meeting.linkEvent", { meetingId: "a", event }, { type: "linkMeetingEvent", meetingId: "a", event }],
    ["meeting.unlinkEvent", { meetingId: "a" }, { type: "unlinkMeetingEvent", meetingId: "a" }],
    ["meeting.plan", { event }, { type: "planMeeting", event }],
    ["meeting.startRecording", { event, switchRecording: true }, { type: "startMeetingRecording", event, switchRecording: true }],
    ["meeting.setAutoRecord", { meetingId: "a", on: true }, { type: "setMeetingAutoRecord", meetingId: "a", on: true }],
    ["meeting.writeBriefing", { meetingId: "a", deliverAt: AT }, { type: "writeMeetingBriefing", meetingId: "a", deliverAt: AT }],
    ["meeting.delete", { meetingId: "a" }, { type: "deleteMeeting", meetingId: "a" }],
    ["meeting.deleteAudio", { meetingId: "a" }, { type: "deleteMeetingAudio", meetingId: "a" }],
    ["meeting.setSeriesExcluded", { seriesRef: "google:s", excluded: true, title: "Weekly" }, { type: "setMeetingSeriesExcluded", seriesRef: "google:s", excluded: true, title: "Weekly" }],
    ["meeting.startVirtual", { title: "Price", mode: "pushToTalk", contextText: "c" }, { type: "startVirtualMeeting", title: "Price", mode: "pushToTalk", contextText: "c" }],
    ["meeting.continueVirtual", { meetingId: "a" }, { type: "continueVirtualMeeting", meetingId: "a" }],
    ["meeting.savePersona", { personaId: "p", persona: { name: "D", description: "d", opens: "me", feedback: "" } }, { type: "saveMeetingPersona", personaId: "p", persona: { name: "D", description: "d", opens: "me", feedback: "" } }],
    ["meeting.deletePersona", { personaId: "p" }, { type: "deleteMeetingPersona", personaId: "p" }],
    ["meeting.changeSettings", { briefingAuto: true }, { type: "setMeetingSettings", briefingAuto: true }],
    ["meeting.pauseRecording", { meetingId: "a" }, { type: "pauseMeetingRecording", meetingId: "a" }],
    ["meeting.resumeRecording", { meetingId: "a" }, { type: "resumeMeetingRecording", meetingId: "a" }],
    ["meeting.stopRecording", { meetingId: "a" }, { type: "stopMeetingRecording", meetingId: "a" }],
    ["meeting.addMemo", { meetingId: "a", text: "VAT", atMs: 252_000 }, { type: "addMeetingMemo", meetingId: "a", text: "VAT", atMs: 252_000 }],
    ["meeting.finishTranscript", { meetingId: "a" }, { type: "finishMeetingTranscriptWithApple", meetingId: "a" }],
    ["meeting.markNotesRead", { meetingId: "a" }, { type: "markMeetingNotesRead", meetingId: "a" }],
  ])("%s", async (name, args, sent) => {
    const { host, page } = await started();
    answerWith(host, { [sent.type as string]: () => result({ meeting: detail("a", { status: "summarizing" }) }) });
    expect(await run(page, name, args as never)).toEqual({ meeting: { meetingId: "a", status: "summarizing" } });
    const { id: _id, protocolVersion: _version, ...command } = host.commandsOf(sent.type as string)[0]!;
    expect(command).toEqual(sent);
  });

  // parity: P11-009, P23-009, P23-281
  it("tells a refusal, silence, and a lost connection apart, and lets no page speak for a session", async () => {
    const { host, page } = await started();
    answerWith(host, { deleteMeeting: () => ({ type: "error", code: "meetingWrongState", message: "recording" }) });
    expect(await page.client.command("meeting.delete", { meetingId: "a" })).toMatchObject({ ok: false, error: { code: "meetingWrongState", uncertain: false } });
    const forged = { meetingId: "a", callerContext: { sessionId: "p1" } } as CommandArgs<"meeting.delete">;
    expect(await page.client.command("meeting.delete", forged)).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(host.commandsOf("deleteMeeting")).toHaveLength(1);
    host.answer = ({ type }) => (type === "deleteMeeting" ? "handled" : undefined);
    const waiting = page.client.command("meeting.delete", { meetingId: "a" });
    await until("it was sent", () => host.commandsOf("deleteMeeting").length === 2);
    host.dropClients();
    expect(await waiting).toMatchObject({ ok: false, error: { code: "noAnswer", uncertain: true, noAnswer: "disconnected" } });
  });

  // parity: P11-010, P17-164
  it("gives up on a command after 90 seconds without an answer, and at once on one that cannot be sent", async () => {
    const { host, page } = await started();
    host.answer = ({ type }) => (type === "deleteMeeting" ? "handled" : undefined);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let outcome: unknown;
      void page.client.command("meeting.delete", { meetingId: "a" }).then((came) => { outcome = came; });
      while (host.commandsOf("deleteMeeting").length === 0) await new Promise((resolve) => setImmediate(resolve));
      await vi.advanceTimersByTimeAsync(89_000);
      expect(outcome).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1_100);
      while (outcome === undefined) await new Promise((resolve) => setImmediate(resolve));
      expect(outcome).toMatchObject({ ok: false, error: { code: "noAnswer", uncertain: true } });
    } finally {
      vi.useRealTimers();
    }
    host.broadcast(listOf(1, []));
    await until("the list came", () => state(page, "meetings").loaded);
    host.refuseWith = 503;
    host.dropClients();
    await until("the Host is gone", () => !state(page, "meetings").loaded);
    expect(await page.client.command("meeting.delete", { meetingId: "a" })).toMatchObject({ ok: false, error: { code: "notConnected", uncertain: false } });
  });

  // parity: P17-165
  it("sends commands in the order they were given, and each gets its own answer", async () => {
    const { host, page } = await started();
    const replies: (() => void)[] = [];
    host.answer = (command, reply) => {
      if (command.type !== "setMeetingAutoRecord") return undefined;
      replies.push(() => { reply({ ...result({ meeting: detail(command.meetingId as string) }), commandId: command.id }); reply({ type: "ack", commandId: command.id }); });
      return "handled";
    };
    const asked = ["a", "b", "c"].map((meetingId) => run(page, "meeting.setAutoRecord", { meetingId, on: true }));
    await until("all were sent", () => replies.length === 3);
    expect(host.commandsOf("setMeetingAutoRecord").map(({ meetingId }) => meetingId)).toEqual(["a", "b", "c"]);
    for (const answer of replies.reverse()) answer();
    expect((await Promise.all(asked)).map(({ meeting: held }) => held?.meetingId)).toEqual(["a", "b", "c"]);
  });

  // parity: P11-018, P11-039, P11-055, P11-108, P23-266
  it("answers what the page asks: search, a transcript, the calendar, an import", async () => {
    const { host, page } = await started();
    const segments = [{ startMs: 0, endMs: 1, text: "hello" }];
    answerWith(host, {
      searchMeetings: () => result({ hits: [{ meetingId: "a", meetingTitle: "A", runId: "r", segment: segments[0] }] }),
      getMeetingTranscript: () => result({ segments }),
      listCalendarEvents: () => result({ calendarEvents: { state: "notConnected", events: [] } }),
      importMeeting: () => result({ meeting: detail("old"), duplicate: true }),
    });
    expect((await run(page, "meeting.search", { query: "hel" })).hits[0]?.segment.text).toBe("hello");
    expect(await run(page, "meeting.transcript", { meetingId: "a", runId: "r" })).toEqual({ segments });
    expect(await run(page, "calendar.events", { from: AT, to: LATER })).toEqual({ state: "notConnected", events: [] });
    expect(await run(page, "meeting.importFile", { path: "C:\\talk.m4a" })).toEqual({ meetingId: "old", duplicate: true });
  });
});

describe("the mailbox topic", () => {
  // parity: P22-195, P22-197, P22-203, P23-247
  it("carries the Host's list without taking it from the dock's news, and forgets it with the connection", async () => {
    const { host, page } = await started();
    page.client.subscribe("inbox", () => {});
    expect(state(page, "mailbox")).toMatchObject({ loaded: false, usage: null });
    host.broadcast({ type: "inboxSnapshot", revision: 3, items: [item("later", { state: "scheduled", deliverAt: LATER }), item("i")], usage: USAGE });
    await until("it came", () => state(page, "mailbox").loaded);
    expect(state(page, "mailbox")).toMatchObject({ revision: 3, items: { items: [{ id: "later" }, { id: "i" }], more: 0 }, usage: USAGE });
    expect(state(page, "inbox")).toMatchObject({ loaded: true, newCount: 1 });
    host.dropClients();
    await until("it is unknown again", () => !state(page, "mailbox").loaded);
    expect(state(page, "mailbox").items.items).toEqual([]);
  });

  // parity: P11-199, P12-192, P23-251, P22-200, P22-201
  it("reads a body and sends each change", async () => {
    const { host, page } = await started();
    answerWith(host, { getInboxItem: () => ({ type: "inboxCommandResult", item: { ...item("i"), body: "words", attachments: [] } }) });
    expect((await run(page, "mailbox.item", { itemId: "i" })).body).toBe("words");
    // Only `inbox.markOpened` says that somebody opened it.
    expect(host.commandsOf("markInboxItemOpened")).toEqual([]);
    await run(page, "mailbox.setDone", { itemId: "i", done: true });
    await run(page, "mailbox.reschedule", { itemId: "i", deliverAt: LATER });
    await run(page, "mailbox.reschedule", { itemId: "i", now: true });
    await run(page, "mailbox.remove", { itemId: "i" });
    const { id: _id, protocolVersion: _version, ...done } = host.commandsOf("setInboxItemDone")[0]!;
    expect(done).toEqual({ type: "setInboxItemDone", itemId: "i", done: true });
    expect(host.commandsOf("rescheduleInboxItem")).toMatchObject([{ deliverAt: LATER }, { now: true }]);
    expect(host.commandsOf("removeInboxItem")).toMatchObject([{ itemId: "i" }]);
  });

  // parity: P23-254
  it("opens an item's own attachment and no other file", async () => {
    const shell = new FakeShell();
    const { host, page } = await started({ shell });
    answerWith(host, { getInboxItem: () => ({ type: "inboxCommandResult", item: { ...item("i"), body: "", attachments: [{ name: "a.pdf", path: "/kept/a.pdf", size: 1 }] } }) });
    await run(page, "mailbox.openAttachment", { itemId: "i", path: "/kept/a.pdf", reveal: true });
    expect(await page.client.command("mailbox.openAttachment", { itemId: "i", path: "/etc/passwd" })).toMatchObject({ ok: false, error: { code: "notReferenced" } });
    expect(JSON.stringify(shell)).toContain("/kept/a.pdf");
    expect(JSON.stringify(shell)).not.toContain("passwd");
  });
});

describe("scheduled jobs", () => {
  // parity: P11-191, P23-165
  it("deletes one and passes the daemon's reason on", async () => {
    const { host, page } = await started();
    answerWith(host, { removeCronJob: ({ cronJobId }) => ({ type: "cronJobCommandResult", ...(cronJobId === "busy" ? { ok: false, errorCode: "running", errorMessage: "It runs." } : { ok: true }) }) });
    expect(await run(page, "cron.remove", { jobId: "j" })).toBeNull();
    expect(await page.client.command("cron.remove", { jobId: "busy" })).toMatchObject({ ok: false, error: { code: "running", message: "It runs." } });
  });

  it("are unknown until a Host sends them", async () => {
    const { host, page } = await started();
    expect(state(page, "cronJobs")).toEqual({ snapshot: null });
    host.broadcast(cronJobs([{ ...DAILY, displayName: "Morning brief", lastRunAt: LATER, lastRunStartedAt: AT, blocker: { reason: "failingGuard", guard: "./check.sh", streak: 3, since: AT } }]));
    await until("they came", () => state(page, "cronJobs").snapshot !== null);
    expect(state(page, "cronJobs").snapshot).toEqual({ state: "jobs", folder: "/cron", jobs: [{
      id: "j", name: "daily-brief", promptTitle: "Morning brief", status: "active", isEnabled: true, hasGuard: false, schedule: "0 9 * * *", nextRunAt: Date.parse(LATER), lastRunAt: Date.parse(LATER), lastRunStartedAt: Date.parse(AT),
      session: { sessionId: "pi-1", pickleId: "p1" }, blocker: { reason: "failingGuard", guardCommand: "./check.sh", streak: 3, since: Date.parse(AT) },
    }] });
  });

  // parity: P22-214
  it("are marked on the dock's row of the Pickle they go to, but not when they will not run", async () => {
    const { host, page } = await started();
    page.client.subscribe("dock", () => {});
    const off = [{ ...DAILY, id: "off", enabled: false, status: "disabled" }, { ...DAILY, id: "done", status: "completed" }, { ...DAILY, id: "elsewhere", session: { id: "pi-2" } }, { ...DAILY, id: "user", session: undefined }];
    host.broadcast(cronJobs([DAILY, { ...DAILY, id: "once", schedule: undefined, nextRunAt: undefined, runAt: AT }, ...off]));
    await until("the row has them", () => state(page, "dock").rows.p1?.cronRuns !== undefined);
    expect(state(page, "dock").rows.p1!.cronRuns).toEqual([{ id: "j", name: "daily-brief", nextRunAt: LATER, schedule: "0 9 * * *" }, { id: "once", name: "daily-brief", nextRunAt: AT, once: true }]);
    // A half-written file keeps the last good marks: the Host sends the jobs along.
    host.broadcast(cronJobs([DAILY], { state: "malformed" }));
    await until("one is left", () => state(page, "dock").rows.p1?.cronRuns?.length === 1);
    host.broadcast(cronJobs([], { state: "empty" }));
    await until("none is left", () => state(page, "dock").rows.p1?.cronRuns === undefined);
  });

  it("ask the Host under its own command names and pass its refusals on", async () => {
    const { host, page } = await started();
    answerWith(host, {
      readCronRuns: ({ start, end }) => ({ type: "cronJobsResult", result: { kind: "runs", jobs: [{ id: `${start as string} ${end as string}`, executions: [{ at: AT, exitCode: null }, { at: LATER, exitCode: 2 }], historyTruncated: true }] } }),
      readCronJobInstructions: ({ runAt }) => ({ type: "cronJobsResult", result: runAt === undefined ? { kind: "instructions", state: "tooLarge", isHistorical: false } : { kind: "instructions", state: "loaded", text: "# Then", isHistorical: true } }),
      createCronJobFolder: () => ({ type: "error", code: "cronJobFolderIsFile", message: "There is a file at this path." }),
    });
    expect(await run(page, "cron.runs", { from: AT, to: LATER })).toEqual({ jobs: [{ jobId: `${AT} ${LATER}`, executions: [{ at: Date.parse(AT) }, { at: Date.parse(LATER), exitCode: 2 }], isTruncated: true }] });
    expect(await run(page, "cron.instructions", { jobId: "j" })).toEqual({ state: "tooLarge" });
    expect(await run(page, "cron.instructions", { jobId: "j", ranAt: AT })).toEqual({ state: "loaded", text: "# Then", isHistorical: true });
    expect(await page.client.command("cron.createFolder", { jobId: "j" })).toMatchObject({ ok: false, error: { code: "cronJobFolderIsFile" } });
  });
});

describe("the conversation page", () => {
  // parity: P11-077, P11-201, P12-203, P23-047, P17-150
  it("sends words about a meeting or an inbox item with its id and title only", async () => {
    const { host, page } = await started();
    await run(page, "main.send", { text: "What was decided?", meeting: { id: "a", title: "x".repeat(300) } });
    await run(page, "main.send", { text: "Go on", inboxItem: { id: "i", title: "Post" } });
    await run(page, "session.send", { sessionId: "p1", kind: "followUp", text: "Go on", inboxItem: { id: "i", title: "Post" } });
    const [about, item] = host.commandsOf("routeTask").map(({ context }) => context as Record<string, unknown>);
    expect(about).toMatchObject({ source: "text", transcript: "What was decided?", meeting: { id: "a", title: "x".repeat(200) }, screenshots: [] });
    expect(item).toMatchObject({ inboxItem: { id: "i", title: "Post" } });
    expect(host.commandsOf("followUp")[0]).toMatchObject({ text: "Go on", context: { source: "text-follow-up", inboxItem: { id: "i", title: "Post" } } });
  });

  // parity: P12-219, P12-223
  it("follows the Pickles its decisions name", async () => {
    const { host, page } = await started();
    const decision = (id: string, sessionId: string) => ({ id, state: "pickle", title: id, instructions: "", createdAt: AT, updatedAt: AT, pickle: { state: "created", sessionId } });
    host.broadcast({ type: "mainTasksUpdated", tasks: [], decisions: [decision("d", "p1"), decision("e", "gone")] });
    await until("the card has its Pickle", () => "p1" in state(page, "handedPickles").pickles);
    expect(state(page, "handedPickles").pickles).toEqual({ p1: { title: "Fix it", status: "running", archived: false, notifies: true } });
    host.commit("p1", [{ type: "metaPatch", patch: { status: "completed", lastSummary: "Done" } }]);
    await until("it finished", () => state(page, "handedPickles").pickles.p1?.status === "completed");
    expect(state(page, "handedPickles").pickles.p1?.lastSummary).toBe("Done");
  });

  // parity: P23-091
  it("gives the command that continues it in a terminal, once Pi has a session", async () => {
    const { host, page } = await started();
    expect(await page.client.command("main.resumeCommand", {})).toMatchObject({ ok: false, error: { code: "notFound" } });
    host.broadcast({ type: "mainAgentSessionInfoUpdated", sessionFilePath: "/pi/main.jsonl", cwd: "/work" });
    await settled(page);
    expect((await run(page, "main.resumeCommand", {})).command).toContain("/pi/main.jsonl");
  });

  it("pages back through a conversation that is too long for one message", async () => {
    const { host, page } = await started();
    const messages = Array.from({ length: 10 }, (_, index) => ({ role: "assistant", text: `${index} ${"x".repeat(40_000)}`, createdAt: AT }));
    host.broadcast({ type: "mainMessagesSnapshot", messages });
    await until("the newest came", () => state(page, "main").messages.items.length > 0);
    const held = [...state(page, "main").messages.items];
    let { older } = state(page, "main").messages;
    expect(older).toBeGreaterThan(0);
    while (older > 0) {
      const next = await run(page, "main.messages", { before: held[0]!.id });
      held.unshift(...next.items);
      older = next.older;
    }
    expect(held.map(({ text }) => text.split(" ")[0])).toEqual(messages.map((_, index) => String(index)));
  });

  // parity: P12-216
  it("keeps the unsent words while Picky runs, not after a restart", async () => {
    const stores = memoryStores();
    const { host, page } = await started({ stores });
    page.client.subscribe("draft/main", () => {});
    await run(page, "draft.set", { draftId: "main", editorRevision: 0, text: "half a sentence" });
    expect(state(page, "draft/main").text).toBe("half a sentence");
    expect(stores.drafts.ids()).toEqual([]);
    await page.core.stop();
    const again = startCore(host, { stores, timing: FAST });
    again.client.subscribe("draft/main", () => {});
    expect(state(again, "draft/main").text).toBe("");
  });
});
