/**
 * Meetings through the Host's session endpoint: any client (the CLI too) may send the commands and gets the result and then the ack,
 * a client that registered `meetings` is kept up to date, the app that registered `meetingWorker` is sent the capture work and is the
 * only one whose worker reports count, and a phone's gateway connection cannot start Mac capture. No daemon ever sees any of it.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeClient, FakeNetwork, FakeTopology, type FakeConnection, type FakeDaemon } from "./__tests__/session-testkit.js";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import { InboxService } from "./inbox-service.js";
import { InboxStore } from "./inbox-store.js";
import { MeetingService } from "./meeting-service.js";
import { MeetingStore } from "./meeting-store.js";
import { PickyDatabase } from "./picky-db.js";
import { SessionDirectory } from "./session-directory.js";
import { SessionEndpoint } from "./session-endpoint.js";

let root: string;
let database: PickyDatabase;
let inbox: InboxService;
let meetings: MeetingService;
let topology: FakeTopology;
let network: FakeNetwork;
let primary: ReturnType<FakeNetwork["addDaemon"]>;

function endpointWith(service: MeetingService | undefined): SessionEndpoint {
  return new SessionEndpoint({ topology, connector: network.connector, directory: new SessionDirectory("host-test"), inbox, ...(service ? { meetings: service } : {}), timing: { backoff: { initialMs: 1, maxMs: 4 } } });
}
let endpoint: SessionEndpoint;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-relay-meetings-"));
  database = new PickyDatabase(path.join(root, "Host", "picky.db"));
  inbox = new InboxService({ store: new InboxStore(database), attachmentsDir: path.join(root, "Host", "inbox-attachments") });
  meetings = new MeetingService({
    store: new MeetingStore(database),
    rootDir: path.join(root, "Host", "meetings"),
    summarizer: { summarize: () => Promise.reject(new Error("not used")) },
    mailbox: inbox,
    pickles: { create: () => Promise.reject(new Error("not used")), defaultCwd: () => root },
  });
  topology = new FakeTopology();
  network = new FakeNetwork();
  primary = network.addDaemon(1000);
  topology.setPrimary(1000);
  endpoint = endpointWith(meetings);
});
afterEach(async () => {
  meetings.stop();
  inbox.stop();
  database.close();
  await rm(root, { recursive: true, force: true });
});

function connect(target: SessionEndpoint = endpoint): { client: FakeClient; send: (frame: object) => void } {
  const client = new FakeClient();
  const connection = target.connect(client);
  return { client, send: (frame) => connection.receive(JSON.stringify(frame)) };
}

const command = (id: string, type: string, fields: object = {}) => ({ id, protocolVersion: PROTOCOL_VERSION, type, ...fields });
const register = (id: string, capabilities: string[], profile: "desktop" | "core" = "desktop") => command(id, "registerAppCapabilities", { capabilities: ["sessionProjectionV2", ...capabilities], profile });
const settled = (client: FakeClient, commandId: string) => expect.poll(() => client.frames.some((frame) => (frame.type === "ack" || frame.type === "error") && frame.commandId === commandId)).toBe(true);

describe("meetings through the session endpoint", () => {
  // parity: P17-112
  it("serves the snapshot and the capture work to the app, and answers the CLI that started a recording with the result and then the ack", async () => {
    const app = connect();
    app.send(register("r1", ["meetings", "meetingWorker"]));
    await network.quiesce();
    expect(app.client.framesOfType("meetingsSnapshot")).toMatchObject([{ meetings: [], settings: { transcriber: "apple" } }]);
    const forwarded = primary.current.frames.find((frame) => frame.type === "registerAppCapabilities");
    expect(forwarded?.capabilities).not.toContain("meetings");
    expect(forwarded?.capabilities).not.toContain("meetingWorker");

    const cli = connect();
    cli.send(command("c1", "startMeetingRecording", { title: "주간 회의" }));
    await settled(cli.client, "c1");

    expect(cli.client.frames.map((frame) => frame.type).filter((type) => type === "meetingCommandResult" || type === "ack")).toEqual(["meetingCommandResult", "ack"]);
    const meeting = cli.client.framesOfType("meetingCommandResult")[0]!.meeting as { id: string; status: string; folder: string };
    expect(meeting).toMatchObject({ status: "recording" });
    expect(app.client.framesOfType("meetingCaptureRequested")).toMatchObject([{ meetingId: meeting.id, action: "start", folder: meeting.folder, title: "주간 회의" }]);
    expect(app.client.framesOfType("meetingsSnapshot").at(-1)).toMatchObject({ meetings: [{ id: meeting.id, status: "recording" }] });
    expect(cli.client.framesOfType("meetingsSnapshot")).toEqual([]);
    expect(primary.current.frames.filter((frame) => String(frame.type).toLowerCase().includes("meeting"))).toEqual([]);
  });

  it("fails a recording command with meetingNoWorker while the app is not registered as the worker", async () => {
    const cli = connect();
    cli.send(command("c1", "startMeetingRecording"));
    await settled(cli.client, "c1");
    expect(cli.client.framesOfType("error")[0]).toMatchObject({ commandId: "c1", code: "meetingNoWorker" });
  });

  it("does not make a phone's gateway connection the worker, even when it asks for meetingWorker", async () => {
    const phone = connect();
    phone.send(register("r1", ["meetings", "meetingWorker"], "core"));
    const cli = connect();
    await network.quiesce();

    cli.send(command("c1", "startMeetingRecording"));
    await settled(cli.client, "c1");

    expect(cli.client.framesOfType("error")[0]).toMatchObject({ commandId: "c1", code: "meetingNoWorker" });
    expect(phone.client.framesOfType("meetingCaptureRequested")).toEqual([]);
  });

  it("refuses to start capture for a phone's gateway connection, which registers as a core client", async () => {
    const app = connect();
    app.send(register("r1", ["meetings", "meetingWorker"]));
    const phone = connect();
    phone.send(register("r2", ["meetings"], "core"));
    await network.quiesce();

    phone.send(command("p1", "startMeetingRecording", { title: "폰에서" }));
    phone.send(command("p2", "listMeetings"));
    await settled(phone.client, "p1");
    await settled(phone.client, "p2");

    expect(phone.client.framesOfType("error")).toMatchObject([{ commandId: "p1", code: "meetingRemoteRefused" }]);
    expect(phone.client.framesOfType("meetingCommandResult")).toMatchObject([{ commandId: "p2", meetings: [] }]);
    expect(app.client.framesOfType("meetingCaptureRequested")).toEqual([]);
  });

  it("refuses to turn on recording by itself for a phone's gateway connection, and lets it turn it off", async () => {
    const app = connect();
    app.send(register("r1", ["meetings", "meetingWorker"]));
    const phone = connect();
    phone.send(register("r2", ["meetings"], "core"));
    await network.quiesce();
    const cli = connect();
    cli.send(command("p0", "planMeeting", { event: { title: "다음 회의", start: "2026-11-06T06:30:00.000Z", origin: "google", ref: "google:t12" } }));
    await settled(cli.client, "p0");
    const planned = cli.client.framesOfType("meetingCommandResult")[0]!.meeting as { id: string };

    phone.send(command("p1", "setMeetingAutoRecord", { meetingId: planned.id, on: true }));
    await settled(phone.client, "p1");
    expect(phone.client.framesOfType("error")[0]).toMatchObject({ commandId: "p1", code: "meetingRemoteRefused" });

    cli.send(command("c1", "setMeetingAutoRecord", { meetingId: planned.id, on: true }));
    await settled(cli.client, "c1");
    expect(cli.client.framesOfType("meetingCommandResult").at(-1)?.meeting).toMatchObject({ id: planned.id, autoRecord: true });

    phone.send(command("p2", "setMeetingAutoRecord", { meetingId: planned.id, on: false }));
    await settled(phone.client, "p2");
    expect(phone.client.framesOfType("meetingCommandResult").at(-1)?.meeting).toMatchObject({ id: planned.id, autoRecord: false });
  });

  it("takes worker reports only from the connection that registered as the worker", async () => {
    const app = connect();
    app.send(register("r1", ["meetings", "meetingWorker"]));
    const cli = connect();
    await network.quiesce();
    cli.send(command("c1", "startMeetingRecording"));
    await settled(cli.client, "c1");
    const meeting = cli.client.framesOfType("meetingCommandResult")[0]!.meeting as { id: string };
    const generation = app.client.framesOfType("meetingCaptureRequested")[0]!.generation;

    cli.send(command("c2", "reportMeetingCapture", { meetingId: meeting.id, generation, state: "failed", error: "forged" }));
    await settled(cli.client, "c2");
    expect(cli.client.framesOfType("error")[0]).toMatchObject({ commandId: "c2", code: "meetingCallerRejected" });

    app.send(command("w1", "reportMeetingCapture", { meetingId: meeting.id, generation, state: "failed", error: "Screen recording permission is off." }));
    await settled(app.client, "w1");
    expect(app.client.framesOfType("meetingCommandResult")).toMatchObject([{ commandId: "w1" }]);
    expect(app.client.framesOfType("meetingsSnapshot").at(-1)).toMatchObject({ meetings: [{ id: meeting.id, status: "failed", failure: "Screen recording permission is off." }] });
  });

  it("hands a worker that registers later the meetings it must recover, and the transcription that waited for it", async () => {
    const cli = connect();
    await network.quiesce();
    const file = path.join(root, "call.m4a");
    await writeFile(file, "audio");
    cli.send(command("i1", "importMeeting", { path: file }));
    await settled(cli.client, "i1");
    expect(cli.client.framesOfType("meetingCommandResult")[0]).toMatchObject({ meeting: { status: "waitingApp", wait: { reason: "needsApp" } } });

    const app = connect();
    app.send(register("r1", ["meetings", "meetingWorker"]));
    await expect.poll(() => app.client.framesOfType("meetingTranscriptionRequested").length).toBe(1);
    expect(app.client.framesOfType("meetingTranscriptionRequested")[0]).toMatchObject({ transcriber: "apple", audio: [{ role: "original" }] });
    expect(app.client.framesOfType("meetingsSnapshot").at(-1)).toMatchObject({ meetings: [{ status: "transcribing" }] });
  });

  it("answers meetingsUnavailable when the Host has no picky.db, and does not turn the capability away", async () => {
    const without = endpointWith(undefined);
    const app = connect(without);
    app.send(register("r1", ["meetings", "meetingWorker"]));
    await network.quiesce();
    expect(app.client.framesOfType("error")).toEqual([]);
    expect(app.client.framesOfType("meetingsSnapshot")).toEqual([]);

    app.send(command("c1", "listMeetings"));
    await settled(app.client, "c1");
    expect(app.client.framesOfType("error")[0]).toMatchObject({ commandId: "c1", code: "meetingsUnavailable" });
  });
});

describe("a recording asked for by a session whose turn began on the phone", () => {
  const callerContext = (sessionId: string) => ({ bindingId: "b", sessionId, piSessionId: "p", generation: 0 });

  /** A daemon that vouches for the caller the way a real one does; the main agent's says when its turn came from the phone. */
  function vouches(daemon: FakeDaemon, kind: "picky" | "pickle", options: { remote?: boolean } = {}): void {
    daemon.onReceive = (connection: FakeConnection, frame) => {
      if (frame.type !== "whoami") return;
      const caller = frame.callerContext as { sessionId: string };
      connection.emit({
        type: "cliIdentity", commandId: frame.id,
        identity: { schemaVersion: 1, kind, id: caller.sessionId, name: "caller", status: "running", cwd: null, createdAt: null, group: null, ...(options.remote ? { remote: true } : {}) },
      });
      connection.emit({ type: "ack", commandId: frame.id });
    };
  }

  function child(sessionId: string, port: number): FakeDaemon {
    const daemon = network.addDaemon(port);
    topology.readyChild(sessionId, 1, daemon.port);
    endpoint.topologyChanged();
    return daemon;
  }

  async function withApp(): Promise<{ app: ReturnType<typeof connect>; cli: ReturnType<typeof connect> }> {
    const app = connect();
    app.send(register("r1", ["meetings", "meetingWorker"]));
    const cli = connect();
    await network.quiesce();
    return { app, cli };
  }

  it("is refused when the main agent's daemon says the turn came from the phone, and starts nothing", async () => {
    vouches(primary, "picky", { remote: true });
    const { app, cli } = await withApp();

    cli.send(command("c1", "startMeetingRecording", { title: "폰에서 시킨 회의", callerContext: callerContext("picky") }));
    await settled(cli.client, "c1");

    expect(cli.client.framesOfType("error")).toMatchObject([{ commandId: "c1", code: "meetingRemoteRefused" }]);
    expect(app.client.framesOfType("meetingCaptureRequested")).toEqual([]);
  });

  it("refuses to start or continue a virtual meeting when the main agent's turn came from the phone", async () => {
    vouches(primary, "picky", { remote: true });
    const { app, cli } = await withApp();

    cli.send(command("c1", "startVirtualMeeting", { title: "폰에서 시킨 연습", mode: "handsFree", callerContext: callerContext("picky") }));
    await settled(cli.client, "c1");
    expect(cli.client.framesOfType("error")).toMatchObject([{ commandId: "c1", code: "meetingRemoteRefused" }]);
    expect(app.client.framesOfType("meetingCaptureRequested")).toEqual([]);

    // One the Mac started: the phone's turn may not open it again (the refusal comes before its state is looked at).
    app.send(command("a1", "startVirtualMeeting", { title: "Mac에서 연 연습", mode: "pushToTalk" }));
    await settled(app.client, "a1");
    const meetingId = (app.client.framesOfType("meetingCommandResult")[0]!.meeting as { id: string }).id;
    cli.send(command("c2", "continueVirtualMeeting", { meetingId, callerContext: callerContext("picky") }));
    await settled(cli.client, "c2");
    expect(cli.client.framesOfType("error")).toMatchObject([{ commandId: "c1" }, { commandId: "c2", code: "meetingRemoteRefused" }]);
  });

  it("starts when the main agent's turn came from the Mac", async () => {
    vouches(primary, "picky");
    const { app, cli } = await withApp();

    cli.send(command("c1", "startMeetingRecording", { title: "Mac에서 시킨 회의", callerContext: callerContext("picky") }));
    await settled(cli.client, "c1");

    expect(cli.client.framesOfType("error")).toEqual([]);
    expect(app.client.framesOfType("meetingCaptureRequested")).toMatchObject([{ action: "start", title: "Mac에서 시킨 회의" }]);
  });

  it("is refused for a Pickle that a follow-up from the phone is working on, and allowed once the Mac's own follow-up replaces it", async () => {
    const kid = child("s-pay", 2000);
    vouches(kid, "pickle");
    const { app, cli } = await withApp();
    const phone = connect();
    phone.send(register("p0", ["meetings"], "core"));
    await network.quiesce();

    phone.send(command("p1", "followUp", { sessionId: "s-pay", text: "회의 녹음 시작해줘" }));
    cli.send(command("c1", "startMeetingRecording", { title: "폰에서 시킨 회의", callerContext: callerContext("s-pay") }));
    await settled(cli.client, "c1");
    expect(cli.client.framesOfType("error")).toMatchObject([{ commandId: "c1", code: "meetingRemoteRefused" }]);
    expect(app.client.framesOfType("meetingCaptureRequested")).toEqual([]);

    app.send(command("a1", "followUp", { sessionId: "s-pay", text: "Mac에서 다시 시킬게요" }));
    cli.send(command("c2", "startMeetingRecording", { title: "Mac에서 시킨 회의", callerContext: callerContext("s-pay") }));
    await settled(cli.client, "c2");
    expect(cli.client.framesOfType("error")).toHaveLength(1);
    expect(app.client.framesOfType("meetingCaptureRequested")).toMatchObject([{ action: "start", title: "Mac에서 시킨 회의" }]);
  });

  it("is allowed again after the Pickle finished the phone's turn", async () => {
    const kid = child("s-pay", 2000);
    vouches(kid, "pickle");
    const { app, cli } = await withApp();
    const phone = connect();
    phone.send(register("p0", ["meetings"], "core"));
    await network.quiesce();
    phone.send(command("p1", "steer", { sessionId: "s-pay", text: "녹음 시작" }));
    cli.send(command("c1", "startMeetingRecording", { callerContext: callerContext("s-pay") }));
    await settled(cli.client, "c1");
    expect(cli.client.framesOfType("error")).toMatchObject([{ code: "meetingRemoteRefused" }]);

    await meetings.pickleCompleted("s-pay");
    cli.send(command("c2", "startMeetingRecording", { callerContext: callerContext("s-pay") }));
    await settled(cli.client, "c2");

    expect(app.client.framesOfType("meetingCaptureRequested")).toHaveLength(1);
  });

  it("is what `picky whoami` reports for that Pickle, and nothing is said for a Pickle the Mac drives", async () => {
    const kid = child("s-pay", 2000);
    vouches(kid, "pickle");
    const { cli } = await withApp();
    const phone = connect();
    phone.send(register("p0", ["meetings"], "core"));
    await network.quiesce();

    cli.send(command("w1", "whoami", { callerContext: callerContext("s-pay") }));
    await expect.poll(() => cli.client.framesOfType("cliIdentity").length).toBe(1);
    expect(cli.client.framesOfType("cliIdentity")[0]!.identity).not.toHaveProperty("remote");

    phone.send(command("p1", "followUp", { sessionId: "s-pay", text: "hi" }));
    cli.send(command("w2", "whoami", { callerContext: callerContext("s-pay") }));
    await expect.poll(() => cli.client.framesOfType("cliIdentity").length).toBe(2);
    expect(cli.client.framesOfType("cliIdentity")[1]!.identity).toMatchObject({ id: "s-pay", remote: true });
  });

  it("refuses a resume from a Pickle whose turn began on the phone, allows the Mac's, and leaves pause and stop open", async () => {
    const kid = child("s-pay", 2000);
    vouches(kid, "pickle");
    const { app, cli } = await withApp();
    const phone = connect();
    phone.send(register("p0", ["meetings"], "core"));
    await network.quiesce();
    cli.send(command("c0", "startMeetingRecording", { title: "회의", callerContext: callerContext("s-pay") }));
    await settled(cli.client, "c0");
    cli.send(command("c1", "pauseMeetingRecording", { callerContext: callerContext("s-pay") }));
    await settled(cli.client, "c1");

    phone.send(command("p1", "followUp", { sessionId: "s-pay", text: "녹음 다시 시작해줘" }));
    cli.send(command("c2", "resumeMeetingRecording", { callerContext: callerContext("s-pay") }));
    await settled(cli.client, "c2");
    expect(cli.client.framesOfType("error")).toMatchObject([{ commandId: "c2", code: "meetingRemoteRefused" }]);
    expect(app.client.framesOfType("meetingCaptureRequested").map((frame) => frame.action)).toEqual(["start", "pause"]);

    cli.send(command("c3", "stopMeetingRecording", { callerContext: callerContext("s-pay") }));
    await settled(cli.client, "c3");
    expect(cli.client.framesOfType("error")).toHaveLength(1);
    expect(app.client.framesOfType("meetingCaptureRequested").map((frame) => frame.action)).toEqual(["start", "pause", "stop"]);
  });

  it("allows a resume from a Pickle whose turn began on the Mac", async () => {
    const kid = child("s-pay", 2000);
    vouches(kid, "pickle");
    const { app, cli } = await withApp();
    cli.send(command("c0", "startMeetingRecording", { callerContext: callerContext("s-pay") }));
    await settled(cli.client, "c0");
    cli.send(command("c1", "pauseMeetingRecording"));
    await settled(cli.client, "c1");

    app.send(command("a1", "followUp", { sessionId: "s-pay", text: "다시 녹음해줘" }));
    cli.send(command("c2", "resumeMeetingRecording", { callerContext: callerContext("s-pay") }));
    await settled(cli.client, "c2");

    expect(cli.client.framesOfType("error")).toEqual([]);
    expect(app.client.framesOfType("meetingCaptureRequested").map((frame) => frame.action)).toEqual(["start", "pause", "resume"]);
  });

  it("treats a message the phone scheduled as the phone's turn, and a queued follow-up the Mac sends now as the Mac's", async () => {
    const kid = child("s-pay", 2000);
    vouches(kid, "pickle");
    const { app, cli } = await withApp();
    const phone = connect();
    phone.send(register("p0", ["meetings"], "core"));
    await network.quiesce();

    phone.send(command("p1", "scheduleMessage", { sessionId: "s-pay", text: "회의 녹음 시작해줘", delayMs: 60_000 }));
    cli.send(command("c1", "startMeetingRecording", { callerContext: callerContext("s-pay") }));
    await settled(cli.client, "c1");
    expect(cli.client.framesOfType("error")).toMatchObject([{ commandId: "c1", code: "meetingRemoteRefused" }]);

    for (const [index, type, fields] of [
      [1, "sendScheduledMessageNow", { scheduledId: "x" }],
      [2, "sendQueuedFollowUpNow", { itemId: "x" }],
      [3, "editQueuedFollowUp", { itemId: "x", text: "고침" }],
    ] as const) {
      app.send(command(`a${index}`, type, { sessionId: "s-pay", ...fields }));
      cli.send(command(`m${index}`, "startMeetingRecording", { switchRecording: true, callerContext: callerContext("s-pay") }));
      await settled(cli.client, `m${index}`);
      expect(cli.client.framesOfType("error").filter((frame) => frame.commandId === `m${index}`)).toEqual([]);
      phone.send(command(`pp${index}`, type, { sessionId: "s-pay", ...fields }));
      cli.send(command(`n${index}`, "startMeetingRecording", { switchRecording: true, callerContext: callerContext("s-pay") }));
      await settled(cli.client, `n${index}`);
      expect(cli.client.framesOfType("error").filter((frame) => frame.commandId === `n${index}`)).toMatchObject([{ code: "meetingRemoteRefused" }]);
    }
    expect(app.client.framesOfType("meetingCaptureRequested").length).toBeGreaterThan(0);
  });

  it("refuses a text transcript import from a Pickle whose turn began on the phone, and still imports audio", async () => {
    const kid = child("s-pay", 2000);
    vouches(kid, "pickle");
    const { cli } = await withApp();
    const phone = connect();
    phone.send(register("p0", ["meetings"], "core"));
    await network.quiesce();
    const transcript = path.join(root, "notes.vtt");
    await writeFile(transcript, "WEBVTT\n\n00:00:02.000 --> 00:00:05.000\nhello\n");
    const audio = path.join(root, "call.m4a");
    await writeFile(audio, "audio bytes");

    phone.send(command("p1", "followUp", { sessionId: "s-pay", text: "이 파일 가져와" }));
    cli.send(command("c1", "importMeeting", { path: transcript, callerContext: callerContext("s-pay") }));
    cli.send(command("c2", "importMeeting", { path: audio, callerContext: callerContext("s-pay") }));
    await settled(cli.client, "c1");
    await settled(cli.client, "c2");

    expect(cli.client.framesOfType("error")).toMatchObject([{ commandId: "c1", code: "meetingRemoteRefused" }]);
    expect(cli.client.framesOfType("meetingCommandResult")).toMatchObject([{ commandId: "c2", meeting: { source: "imported" } }]);
  });

  it("does not stop a Pickle's hand-off of meeting actions, which makes no Mac capture", async () => {
    const kid = child("s-pay", 2000);
    vouches(kid, "pickle");
    const { cli } = await withApp();
    const phone = connect();
    phone.send(register("p0", ["meetings"], "core"));
    await network.quiesce();
    phone.send(command("p1", "followUp", { sessionId: "s-pay", text: "액션 넘겨줘" }));

    cli.send(command("c1", "handOffMeetingActions", { meetingId: "latest", numbers: [1], mode: "each", callerContext: callerContext("s-pay") }));
    await settled(cli.client, "c1");

    // Refused for lack of a meeting, not for where the turn came from.
    expect(cli.client.framesOfType("error")).toMatchObject([{ commandId: "c1", code: "meetingNotFound" }]);
  });
});
