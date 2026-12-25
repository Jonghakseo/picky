/** Meetings through the whole of client-core on a scripted Host (PickyMeetingStoreTests, PickyMeetingHUDControllerTests). */
import { describe, expect, it } from "vitest";
import { IMPORT_EXTENSIONS, TEXT_IMPORT_EXTENSIONS } from "@src/host/meeting-folders";
import type { InProcessPage } from "../bridge/in-process";
import { fakeHost, listed, run, settled, startCore, state } from "../testing/core-page";
import { until, type FakeHost } from "../testing/fake-host";
import { FakeShell } from "../testing/fake-shell";
import { MeetingWorld } from "./testing/fake-meetings";

const AT = "2026-12-01T00:00:00.000Z";
const COUNTS = { total: 0, open: 0, handing: 0, running: 0, done: 0 };
const meeting = (id: string, part: object = {}) => ({ id, title: `Meeting ${id}`, source: "recorded", status: "ready", attendees: [], interrupted: false, actionCounts: COUNTS, notesUnread: false, hasNotes: false, autoRecord: false, liveCandidates: [], bytes: 0, createdAt: AT, updatedAt: AT, ...part });
let revision = 0;
const list = (host: FakeHost, ...meetings: object[]) => host.broadcast({ type: "meetingsSnapshot", revision: (revision += 1), meetings, settings: null, personas: [] });

async function started() {
  const host = await fakeHost();
  const shell = new FakeShell();
  const page = startCore(host, { systemLanguages: () => ["en"], shell, presenter: { onUnacknowledged: () => {} } });
  await listed(page);
  for (const topic of ["meetings", "meetingLive", "meetingDesk", "meetingPlayback"] as const) page.client.subscribe(topic, () => {});
  return { host, page, shell };
}
const desk = (page: InProcessPage) => state(page, "meetingDesk");
const capabilities = (host: FakeHost) => host.commandsOf("registerAppCapabilities").at(-1)!.capabilities as string[];

describe("the worker", () => {
  // parity: P17-176, P23-257, P11-080
  it("is offered to the Host only with a helper that records, so that no request comes before it can be done", async () => {
    const { host, page } = await started();
    expect([capabilities(host).includes("meetingWorker"), state(page, "meetingLive").canRecord]).toEqual([false, false]);
    const { native, ports } = new MeetingWorld();
    const detach = page.core.nativeEvents.attach(native);
    await until("it registered as the worker", () => capabilities(host).includes("meetingWorker") && page.client.state("connection")?.status === "connected");
    host.broadcast({ type: "meetingCaptureRequested", meetingId: "r", generation: 4, action: "start", folder: "/m/r", title: "Sync" });
    await until("it records", () => state(page, "meetingLive").live?.meetingId === "r");
    expect(ports.calls).toEqual(["record /m/r"]);
    await until("the Host heard", () => host.commandsOf("reportMeetingCapture").length === 1);
    expect(host.commandsOf("reportMeetingCapture")[0]).toMatchObject({ meetingId: "r", generation: 4, state: "started" });
    detach();
    await until("it is no worker any more", () => !capabilities(host).includes("meetingWorker"));
    await until("nothing records", () => !state(page, "meetingLive").canRecord && state(page, "meetingLive").live === null);
  });

  // parity: P23-289
  it("takes a typed turn only of a conversation that runs here", async () => {
    const { host, page } = await started();
    const { native } = new MeetingWorld();
    page.core.nativeEvents.attach(native);
    await until("it is the worker", () => capabilities(host).includes("meetingWorker") && page.client.state("connection")?.status === "connected");
    host.broadcast({ type: "meetingCaptureRequested", meetingId: "v", generation: 1, action: "start", folder: "/m/v", title: "Price", conversation: { mode: "pushToTalk", personaName: "Devil", turn: 0, replyPending: false, offsetMs: 0 } });
    await until("it talks", () => state(page, "meetingLive").live?.floor === "waitingForKey");
    await run(page, "meeting.say", { meetingId: "v", text: "Hello" });
    await until("the Host heard it", () => host.commandsOf("submitMeetingUtterance").length === 1);
    expect(state(page, "meetingLive").live).toMatchObject({ floor: "thinking", lines: [{ text: "Hello", speaker: "me", isFinal: true }] });
    expect(await page.client.command("meeting.say", { meetingId: "other", text: "x" })).toMatchObject({ ok: false, error: { code: "notLive" } });
  });
});

describe("files to import", () => {
  it("are chosen together, from everything the Host can import and nothing else", async () => {
    const { page, shell } = await started();
    shell.files = ["C:\\talk.m4a", "C:\\notes.srt"];
    expect(await run(page, "meeting.chooseFiles", {})).toEqual({ paths: ["C:\\talk.m4a", "C:\\notes.srt"] });
    const [name, { extensions, use }] = shell.calls.at(-1) as [string, { extensions: string[]; use: string }];
    expect([name, use, [...extensions].sort()]).toEqual(["chooseFiles", "meetingImport", [...IMPORT_EXTENSIONS, ...TEXT_IMPORT_EXTENSIONS].sort()]);
    shell.files = [];
    expect(await run(page, "meeting.chooseFiles", {})).toEqual({ paths: [] });
  });
});

describe("a saved recording", () => {
  // parity: P11-120
  it("falls silent when its transcript is left, and starts at the beginning when it is opened again", async () => {
    const { host, page } = await started();
    const { native, ports } = new MeetingWorld();
    ports.lengths = { "/a/mic.m4a": 60_000 };
    page.core.nativeEvents.attach(native);
    await until("it is the worker", () => capabilities(host).includes("meetingWorker") && page.client.state("connection")?.status === "connected");
    host.answer = (command, reply) => {
      if (command.type === "getMeeting") reply({ type: "meetingCommandResult", commandId: command.id, meeting: { ...meeting("a"), audio: [{ role: "mic", path: "/a/mic.m4a", bytes: 1 }], folder: "/a", actions: [], runs: [], materials: [] } });
      return undefined;
    };
    await run(page, "meetingPlayback.load", { meetingId: "a" });
    await run(page, "meetingPlayback.seek", { ms: 12_000 });
    await run(page, "meetingPlayback.play", {});
    expect(state(page, "meetingPlayback")).toMatchObject({ isPlaying: true, positionMs: 12_000 });
    await run(page, "meetingPlayback.stop", {});
    expect([state(page, "meetingPlayback").isPlaying, ports.calls.at(-1)]).toEqual([false, "close files"]);
    await run(page, "meetingPlayback.load", { meetingId: "a" });
    expect(state(page, "meetingPlayback")).toMatchObject({ meetingId: "a", isReady: true, isPlaying: false, positionMs: 0 });
  });
});

describe("the desk", () => {
  // parity: P17-126, P17-127, P11-017
  it("remembers which meetings it saw at work, for every page, and not across the Host's own past", async () => {
    const { host, page } = await started();
    list(host, meeting("old"), meeting("a", { status: "recording" }), meeting("again", { status: "summarizing", hasNotes: true }));
    await until("it saw one", () => desk(page).observed.length > 0);
    expect(desk(page).observed).toEqual(["a"]);
    // Named speakers write the notes again: the user looks at that meeting in the Hub.
    list(host, meeting("a", { status: "summarizing", hasNotes: true }));
    await until("it let go", () => desk(page).observed.length === 0);
    list(host, meeting("t", { status: "recording", hasNotes: true, virtual: { personaName: "P", mode: "handsFree" } }));
    await until("a conversation goes on", () => desk(page).continued.includes("t"));
    list(host, meeting("t", { status: "summarizing", hasNotes: true, virtual: { personaName: "P", mode: "handsFree" } }));
    await run(page, "meetingDesk.notesSeen", { meetingId: "t" });
    expect(desk(page).continued).toEqual(["t"]);
    list(host, meeting("t", { hasNotes: true, virtual: { personaName: "P", mode: "handsFree" } }));
    await settled(page);
    await run(page, "meetingDesk.notesSeen", { meetingId: "t" });
    expect(desk(page)).toMatchObject({ continued: [], observed: ["t"] });
  });

  // parity: P17-134, P08-129, P11-068
  it("has one card, which moves to the display that asks, and closes with its meeting", async () => {
    const { host, page } = await started();
    list(host, meeting("a"), meeting("b"));
    await until("they are listed", () => state(page, "meetings").meetings.items.length === 2);
    await run(page, "meetingDesk.openCard", { meetingId: "a", display: "left" });
    await run(page, "meetingDesk.openCard", { meetingId: "a", display: "right" });
    expect(desk(page).card).toEqual({ meetingId: "a", display: "right" });
    await run(page, "meetingDesk.openCard", { meetingId: "b" });
    expect(desk(page).card).toEqual({ meetingId: "b", display: "right" });
    // The Hub's button leaves an open card on its display, also for another meeting. Only a dock takes it to itself.
    await run(page, "meetingDesk.openCard", { meetingId: "b", opensOn: "hub" });
    expect(desk(page).card).toEqual({ meetingId: "b", display: "right" });
    await run(page, "meetingDesk.openCard", { meetingId: "a", opensOn: "hub" });
    expect(desk(page).card).toEqual({ meetingId: "a", display: "right" });
    await run(page, "meetingDesk.closeCard", {});
    await run(page, "meetingDesk.openCard", { meetingId: "b", opensOn: "hub" });
    expect(desk(page).card).toEqual({ meetingId: "b", display: "hub" });
    list(host, meeting("a"), meeting("b", { status: "failed" }));
    await until("it closed", () => desk(page).card === null);
  });

  // parity: P17-155, P17-156
  it("tells first notes with a silent notice while no dock is on screen, which opens the meeting in the Hub", async () => {
    const { host, page, shell } = await started();
    const ready = (more: object = {}) => meeting("a", { notesUnread: true, hasNotes: true, actionCounts: { ...COUNTS, total: 3, open: 3 }, ...more });
    list(host, ready());
    page.core.shellEvents.dockShownChanged(false);
    list(host, ready(), meeting("b", { status: "summarizing" }));
    list(host, ready(), { ...ready(), id: "b", title: "Meeting b" });
    await until("one notice", () => shell.notices.length > 0);
    expect(shell.notices).toMatchObject([{ id: "meeting-notes:b", title: "Meeting b", subtitle: "Meetings", body: "3 to do · Ready", silent: true }]);
    page.core.shellEvents.noticeClicked("meeting-notes:b");
    expect(shell.calls.at(-1)).toEqual(["openWindow", { kind: "hub", page: "meetings", itemId: "b" }]);
    page.core.shellEvents.dockShownChanged(true);
    list(host, meeting("c", { status: "summarizing" }));
    list(host, { ...ready(), id: "c" });
    await settled(page);
    expect(shell.notices).toHaveLength(1);
  });

  // parity: P17-157
  it("says a problem outside the card, each in the place of the last", async () => {
    const { page, shell } = await started();
    for (const text of ["One.", "Two."]) await run(page, "meetingDesk.problem", { meetingId: "a", text });
    expect(shell.notices).toMatchObject([{ id: "meeting-problem", title: "Meeting recording", body: "One.", silent: true }, { id: "meeting-problem", replaces: "meeting-problem", body: "Two." }]);
  });
});

// parity: P17-196
it("plays the files the Host names for a meeting, and no others", async () => {
  const { host, page } = await started();
  const { native, ports } = new MeetingWorld();
  ports.lengths = { "/a/mic.m4a": 60_000 };
  page.core.nativeEvents.attach(native);
  await until("it is back", () => capabilities(host).includes("meetingWorker") && page.client.state("connection")?.status === "connected");
  host.answer = (command, reply) => {
    if (command.type === "getMeeting") reply({ type: "meetingCommandResult", commandId: command.id, meeting: { ...meeting("a"), audio: [{ role: "mic", path: "/a/mic.m4a", bytes: 1 }], runs: [], actions: [], materials: [], folder: "/a" } });
    return undefined;
  };
  await run(page, "meetingPlayback.load", { meetingId: "a" });
  await run(page, "meetingPlayback.play", {});
  await run(page, "meetingPlayback.seek", { ms: 5_000 });
  expect(state(page, "meetingPlayback")).toEqual({ meetingId: "a", isReady: true, isPlaying: true, positionMs: 5_000, durationMs: 60_000 });
  expect(ports.calls).toEqual(["open files /a/mic.m4a", "play 0", "play 5000"]);
});
