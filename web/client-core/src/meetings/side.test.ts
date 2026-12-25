/** The Host's meeting worker on a computer answered by hand (PickyMeetingCoordinatorTests, PickyMeetingCoordinatorConversationTests, PickyConversationEngineTests, PickyConversationListenerTests). */
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { settle } from "../voice/testing/fake-clock";
import { FakeSecrets } from "../voice/testing/fake-ports";
import { FakeSpeechServer } from "../voice/testing/fake-speech-server";
import { GroqBudgetProblem, MeetingProblem } from "./ports";
import { captured, MeetingWorld } from "./testing/fake-meetings";

/** The sentence being said is heard. */
const sounding = async (world: MeetingWorld) => { await world.clock.pass(0.1); };
async function talking(more: Parameters<MeetingWorld["talk"]>[1] = {}, options?: ConstructorParameters<typeof MeetingWorld>[0]): Promise<MeetingWorld> {
  const world = new MeetingWorld(options);
  await world.talk("start", more);
  world.sent.length = 0;
  return world;
}

describe("a recording", () => {
  // parity: P23-256, P17-135, P23-258
  it("is started, paused, resumed, and ended as the Host asks, and each is reported", async () => {
    const world = new MeetingWorld();
    for (const action of ["start", "pause", "resume", "stop"]) await world.record(action);
    expect(world.ports.calls).toEqual(["record /m/r", "pause", "resume", "stop /m/r"]);
    expect(world.sent.map(({ state }) => state)).toEqual(["started", "paused", "resumed", "finished"]);
    expect(world.sent.at(-1)).toMatchObject({ type: "reportMeetingCapture", meetingId: "r", generation: 1, interrupted: false, files: captured().files });
    // A second stop says nothing twice.
    await world.record("stop");
    expect(world.sent).toHaveLength(4);
  });

  // parity: P17-177
  it("is saved before the next one starts, whatever the first still does", async () => {
    const world = new MeetingWorld();
    await world.record("start", "a");
    const release = world.ports.hold("stop");
    void world.record("stop", "a");
    await world.record("start", "b");
    expect(world.ports.calls).toEqual(["record /m/a", "stop /m/a"]);
    release();
    await settle();
    expect(world.sent.map(({ meetingId, state }) => `${meetingId} ${state}`)).toEqual(["a started", "a finished", "b started"]);
  });

  // parity: P17-022
  it("that cannot start fails in the words the pages know; one that breaks off is kept as interrupted", async () => {
    const world = new MeetingWorld();
    world.ports.problems.set("record", new MeetingProblem("microphoneDenied"));
    await world.record("start");
    expect(world.sent[0]).toMatchObject({ state: "failed", error: expect.stringContaining("Microphone access is off") as never });
    await world.record("start", "b");
    world.ports.recorderListener!({ type: "stopped", message: "the device is gone" });
    await settle();
    expect(world.sent.at(-1)).toMatchObject({ meetingId: "b", state: "finished", interrupted: true });
  });

  // parity: P17-114, P17-028
  it("shows its clock and words while it runs, and goes on without live words or a Host", async () => {
    const world = new MeetingWorld();
    await world.record("start");
    const { recorderListener: hear } = world.ports;
    hear!({ type: "elapsed", ms: 61_900 });
    hear!({ type: "text", text: "Hello", isFinal: true, speaker: "them" });
    expect(world.live.live).toMatchObject({ elapsed: 61, health: "listening", lines: [{ id: "0", text: "Hello", speaker: "them", atMs: 61_900 }] });
    hear!({ type: "liveUnavailable", reason: "x" });
    expect(world.live.live?.health).toBe("unavailable");
    world.side.disconnected();
    await settle();
    expect(world.live.live).not.toBeNull();
    // The Host asks for it back when it returns: it is still running here.
    world.sent.length = 0;
    await world.recover("r", 1);
    expect([world.sent, world.ports.calls]).toEqual([[], ["record /m/r"]]);
  });

  // parity: P23-268
  it("sends its settled lines after two minutes, only while the user wants suggestions", async () => {
    const world = new MeetingWorld();
    world.liveCandidates = false;
    await world.record("start");
    world.ports.recorderListener!({ type: "text", text: "I'll send it", isFinal: true, speaker: "me" });
    await world.clock.pass(200);
    expect(world.sent).toHaveLength(1);
    world.liveCandidates = true;
    await world.clock.pass(20);
    expect(world.sent.at(-1)).toMatchObject({ type: "reportMeetingLiveText", meetingId: "r", generation: 1, lines: [{ atMs: 0, speaker: "me", text: "I'll send it" }] });
    await world.record("stop");
    const { length } = world.sent;
    await world.clock.pass(400);
    expect(world.sent).toHaveLength(length);
  });

  // parity: P23-259, P17-026, P17-027
  it("left by an earlier run is recovered, or fails when nothing is there", async () => {
    const world = new MeetingWorld();
    await world.recover("old", 3);
    expect(world.sent[0]).toMatchObject({ meetingId: "old", generation: 3, state: "failed", error: "Nothing could be recovered from this recording." });
    world.ports.recovered = captured();
    await world.recover("old", 3);
    expect(world.sent[1]).toMatchObject({ state: "finished", interrupted: true });
  });

  // parity: P17-010, P17-049
  it("and a conversation refuse each other, in either order", async () => {
    const world = new MeetingWorld();
    await world.record("start");
    await world.talk("start");
    expect(world.sent.at(-1)).toMatchObject({ meetingId: "v", state: "failed" });
    const other = await talking();
    await other.record("start");
    expect(other.sent.at(-1)).toMatchObject({ meetingId: "r", state: "failed" });
    expect(other.ports.calls).not.toContain("record /m/r");
  });
});

describe("a conversation by talk key", () => {
  // parity: P17-097, P23-287, P23-289
  it("takes a spoken and a typed turn and says what the other side was heard saying, sentence by sentence", async () => {
    const world = await talking();
    expect([world.floor, world.silenced]).toEqual(["waitingForKey", 1]);
    await world.press("What if we raise it?", 2);
    expect(world.sent[0]).toMatchObject({ type: "submitMeetingUtterance", meetingId: "v", generation: 2, turn: 1, text: "What if we raise it?", startMs: 0, endMs: 2_000, typed: false });
    expect(world.floor).toBe("thinking");
    for (const [index, words] of ["One.", "Two.", "Three.", "Four."].entries()) await world.reply(1, index, words);
    // The next three are made while the first is said.
    expect(world.systemVoice.said).toEqual(["One.", "Two.", "Three.", "Four."]);
    expect(world.floor).toBe("speaking");
    world.ports.positionMs = 4_000;
    world.ports.playback.drain();
    await sounding(world);
    expect(world.sent[1]).toMatchObject({ type: "reportMeetingSpoken", turn: 1, text: "One.", startMs: 2_000, endMs: 4_000, interrupted: false });
    expect(world.words).toEqual(["What if we raise it?", "One. Two."]);
    expect(world.side.say("v", "  wait ")).toBe(true);
    await settle();
    expect(world.report.slice(2)).toEqual(["heard 1 cut: Two.", "cancel 1", "said 2: wait"]);
    expect(world.sent.at(-1)).toMatchObject({ typed: true, startMs: 4_000, endMs: 4_000 });
    expect(world.side.say("other", "x")).toBe(false);
  });

  // parity: P17-087, P17-086
  it("opens the microphone only while the key is held, and takes a short press for a slip", async () => {
    const world = await talking();
    world.side.talkKey.talkKey(true);
    await settle();
    expect([world.floor, world.ports.calls.at(-1)]).toEqual(["listening", "mic on"]);
    world.recognizer.listener!.partial("oops");
    await world.clock.pass(0.2);
    world.side.talkKey.talkKey(false);
    await settle();
    expect([world.floor, world.ports.calls.at(-1), world.sent, world.words]).toEqual(["waitingForKey", "mic off", [], []]);
  });

  // parity: P17-090
  it("feeds the recognizer what the microphone heard while it was still starting, and waits for its last words", async () => {
    const world = await talking();
    world.side.talkKey.talkKey(true);
    world.ports.audio!.frames(new Uint8Array(320));
    await settle();
    world.ports.audio!.frames(new Uint8Array(320));
    expect(world.recognizer.heardBytes).toBe(640);
    await world.clock.pass(1);
    world.recognizer.listener!.partial("so far");
    world.side.talkKey.talkKey(false);
    await settle();
    // A press meanwhile is not a new one.
    world.side.talkKey.talkKey(true);
    await world.clock.pass(1.7);
    expect(world.sent).toEqual([]);
    await world.clock.pass(0.2);
    expect(world.report).toEqual(["said 1: so far"]);
  });

  // parity: P17-084, P17-091, P17-158
  it("says once that listening failed, and hears the next press", async () => {
    const world = await talking();
    const { open } = world.recognizer;
    world.recognizer.open = () => Promise.reject(new Error("no engine"));
    world.side.talkKey.talkKey(true);
    await settle();
    expect([world.told, world.floor]).toEqual([["listening"], "waitingForKey"]);
    world.side.talkKey.talkKey(false);
    world.recognizer.open = open;
    await world.press("again");
    expect(world.report).toEqual(["said 1: again"]);
  });

  // parity: P17-151
  it("shows on the card that an answer was not heard, until the next words", async () => {
    const world = await talking();
    world.side.say("v", "question");
    await world.reply(1, 0, "why", "error");
    expect([world.live.live?.failure, world.floor, world.told]).toEqual(["reply", "waitingForKey", []]);
    world.side.say("v", "again");
    world.systemVoice.refuses = true;
    await world.reply(2, 0, "Unsayable.");
    expect(world.live.live?.failure).toBe("voice");
  });

  // parity: P17-046, P17-094
  it("speaks also with spoken replies off, and never with Picky's voice at the same time", async () => {
    const world = new MeetingWorld();
    world.settings = { ...world.settings, ttsEnabled: false, ttsProvider: "openai" };
    await world.talk("start", { replyPending: true });
    await world.reply(0, 0, "Shall we begin?");
    expect([world.systemVoice.said, world.floor]).toEqual([["Shall we begin?"], "speaking"]);
  });

  it("ends a sentence where the sound was dropped by a device change", async () => {
    const world = await talking({ replyPending: true });
    await world.reply(0, 0, "Changing devices.");
    await world.reply(0, 1);
    world.ports.positionMs = 1_700;
    world.ports.playback.emit({ type: "cut", id: world.ports.playback.last!.id, playedMs: 900 });
    await settle();
    expect([world.report, world.floor]).toEqual([["heard 0 cut: Changing devices."], "waitingForKey"]);
  });
});

describe("the voice services of the settings", () => {
  // parity: P17-088
  it("hear the user, and the system's recognizer does where the chosen one is not set up", async () => {
    const setUp = await talking({}, { secrets: new FakeSecrets({ OPENAI_STT_API_KEY: "sk" }) });
    const bare = await talking();
    for (const world of [setUp, bare]) {
      world.settings = { ...world.settings, sttProvider: "openai" };
      await world.talk("stop");
      await world.talk("start");
      world.side.talkKey.talkKey(true);
      await settle();
    }
    expect([setUp.recognizer.listener, setUp.floor]).toEqual([undefined, "listening"]);
    expect(bare.recognizer.listener).toBeDefined();
  });

  // parity: P17-093
  it("speak for the other side, and the system's voice takes over when they fail", async () => {
    const server = await FakeSpeechServer.start();
    server.script = [{ chunks: [new Uint8Array(480)] }, { status: 500 }];
    const world = new MeetingWorld({ secrets: new FakeSecrets({ OPENAI_TTS_API_KEY: "sk" }) });
    world.settings = { ...world.settings, ttsProvider: "openai", openAITTSBaseURL: server.url };
    await world.talk("start", { replyPending: true });
    await world.reply(0, 0, "Paid for.");
    await expect.poll(() => world.ports.playback.last?.isEnded).toBe(true);
    expect([world.ports.playback.last?.format, world.systemVoice.said]).toEqual([{ encoding: "pcm16", sampleRate: 24_000 }, []]);
    world.ports.playback.drain();
    await world.reply(0, 1, "Refused.");
    await expect.poll(() => world.systemVoice.said, { timeout: 4_000 }).toEqual(["Refused."]);
    await server.stop();
  });
});

describe("a conversation in hands-free", () => {
  const free = () => talking({ mode: "handsFree" });
  const hear = (world: MeetingWorld, text: string, isFinal: boolean) => world.ports.handsFree!.heard({ text, isFinal, startMs: 1_000, endMs: 2_000, heardAtMs: 2_000 });

  // parity: P17-075, P17-080, P23-283
  it("shows words while they are said and ends the turn by itself", async () => {
    const world = await free();
    hear(world, "I would", false);
    expect([world.floor, world.words]).toEqual(["listening", ["I would"]]);
    hear(world, "I would wait", true);
    await world.clock.pass(1.5);
    expect(world.sent[0]).toMatchObject({ turn: 1, text: "I would wait", startMs: 1_000, endMs: 2_000 });
    // Words over the answer cut it; a breath does not.
    await world.reply(1, 0, "Why?");
    hear(world, ".", true);
    expect(world.floor).toBe("speaking");
    hear(world, "because", false);
    await settle();
    expect(world.report.slice(1)).toEqual(["heard 1 cut: Why?", "cancel 1"]);
  });

  // parity: P17-053, P23-290
  it("asks the Host for a pause after five quiet minutes, and follows it", async () => {
    const world = await free();
    await world.clock.pass(301);
    expect(world.sent).toEqual([{ type: "pauseMeetingRecording", meetingId: "v", reason: "silence" }]);
    expect(world.floor).toBe("listening");
    await world.talk("pause", { mode: "handsFree" });
    expect([world.live.live?.floor, world.ports.handsFree, world.ports.calls.at(-1)]).toEqual([undefined, undefined, "audio pause"]);
  });

  it("does not listen while the talk key is Picky's, and plays an answer that waited", async () => {
    const world = await talking({ mode: "handsFree", turn: 1, replyPending: true });
    expect(world.side.talkKey.conversation).toBe("handsFree");
    hear(world, "hey", false);
    await world.reply(1, 0, "The sample is small.");
    expect(world.floor).toBe("listening");
    world.side.talkKey.holdListening(true);
    await settle();
    expect([world.ports.handsFree, world.floor, world.sent]).toEqual([undefined, "speaking", []]);
    world.side.talkKey.holdListening(false);
    expect(world.ports.handsFree).toBeDefined();
  });

  // parity: P17-136, P17-044, P17-045
  it("says that it gets ready, and an end meanwhile does not wait for the download", async () => {
    const world = new MeetingWorld();
    world.ports.hold("prepare");
    await world.talk("start", { mode: "handsFree" });
    expect([world.floor, world.sent]).toEqual(["preparing", []]);
    await world.talk("stop", { mode: "handsFree" });
    expect(world.sent).toMatchObject([{ state: "finished", files: [], interrupted: false }]);
    expect(world.live.live).toBeNull();
  });
});

describe("a pause, an end, and a lost Host", () => {
  // parity: P17-052, P17-050, P17-051
  it("sends the words being finished before it pauses, and waits for the reply after it", async () => {
    const world = await talking();
    world.side.talkKey.talkKey(true);
    await settle();
    await world.clock.pass(1);
    world.recognizer.listener!.partial("last words");
    const paused = world.talk("pause");
    await world.clock.pass(1.6);
    await paused;
    expect(world.report).toEqual(["said 1: last words", "paused"]);
    expect([world.side.say("v", "x"), world.side.talkKey.conversation]).toEqual([false, "none"]);
    await world.talk("resume", { turn: 0 });
    expect([world.floor, world.report.at(-1)]).toEqual(["thinking", "resumed"]);
  });

  // parity: P17-054
  it("cuts the voice at an end and reports the cut sentence before the tracks", async () => {
    const world = await talking({ replyPending: true });
    await world.reply(0, 0, "Let us begin.");
    world.ports.calls.length = 0;
    await world.talk("stop");
    expect(world.report).toEqual(["heard 0 cut: Let us begin.", "finished"]);
    expect([world.ports.playback.last?.isStopped, world.ports.calls, world.live.live]).toEqual([true, ["audio stop"], null]);
  });

  // parity: P17-058
  it("stops at once when the Host is gone, and hands everything over when it asks", async () => {
    const world = await talking({ replyPending: true });
    await world.reply(0, 0, "Let us begin.");
    world.isOffline = true;
    world.side.disconnected();
    await settle();
    expect([world.live.live, world.ports.calls.at(-1), world.sent]).toEqual([null, "audio stop", []]);
    world.isOffline = false;
    await world.recover("v", 2);
    expect(world.report).toEqual(["heard 0 cut: Let us begin.", "finished early"]);
  });

  // parity: P17-059
  it("keeps saved tracks whose report was lost, for the recovery", async () => {
    const world = await talking();
    world.lostState = "finished";
    await world.talk("stop");
    expect(world.sent).toEqual([]);
    await world.recover("v", 2);
    expect(world.report).toEqual(["finished"]);
  });

  // parity: P17-060, P17-048
  it("ends the conversation when a step fails, or its start cannot be told, and frees the microphone", async () => {
    const world = await talking();
    await world.talk("pause");
    world.ports.problems.set("audio resume", new MeetingProblem("captureFailed", "no device"));
    await world.talk("resume");
    expect(world.report).toEqual(["paused", "finished early"]);
    expect(world.side.talkKey.conversation).toBe("none");
    const mute = new MeetingWorld();
    mute.lostState = "started";
    await mute.talk("start");
    expect([mute.report, mute.ports.calls.at(-1)]).toEqual([["finished early"], "audio stop"]);
    await mute.talk("start", { meetingId: "next" });
    expect(mute.report.at(-1)).toBe("started");
  });

  // parity: P17-102, P17-158
  it("ends when the sound stops for good, and says so once outside the card", async () => {
    const world = await talking();
    world.ports.audio!.stopped("the device is gone");
    await settle();
    expect([world.told, world.report]).toEqual([["audio"], ["finished early"]]);
  });

  // parity: P17-055, P17-152
  it("goes on after what the meeting already has, with its earlier words", async () => {
    const world = await talking({ turn: 4, offsetMs: 60_000 }, { transcript: async () => [{ startMs: 1_000, endMs: 2_000, speaker: "me", text: "before" }, { startMs: 3_000, endMs: 4_000, voice: 1, text: "yes" }, { startMs: 60_000, endMs: 61_000, text: "after" }] });
    world.side.say("v", "and now");
    await settle();
    expect(world.live.live).toMatchObject({ elapsed: 60, lines: [{ speaker: "me", text: "before" }, { speaker: "them", text: "yes" }, { text: "and now" }] });
    expect(world.sent[0]).toMatchObject({ turn: 5, startMs: 60_000 });
  });

  // parity: P17-061
  it("ends as if the app had died when the Host asks for one that still runs", async () => {
    const world = await talking();
    await world.recover("v", 2);
    expect(world.sent).toMatchObject([{ state: "finished", interrupted: true }]);
  });

  it("is over with the helper that held it", async () => {
    const world = await talking();
    world.detach();
    expect([world.side.canRecord, world.live.live, world.side.talkKey.conversation]).toEqual([false, null, "none"]);
  });
});

describe("transcribing", () => {
  const ask = (world: MeetingWorld, meetingId: string, runId: string) => world.host({ type: "meetingTranscriptionRequested", id: "e", meetingId, generation: 1, runId, transcriber: "apple", audio: [], vocabulary: ["Maya"], speakerCount: 2 });

  // parity: P17-178, P17-180, P23-263
  it("runs one after another, hands the text over, and never reports a cancelled run", async () => {
    const world = new MeetingWorld();
    await ask(world, "a", "1");
    await ask(world, "b", "1");
    await ask(world, "b", "2");
    expect(world.ports.jobs.map(({ job }) => job)).toEqual([{ meetingId: "a", runId: "1", transcriber: "apple", audio: [], vocabulary: ["Maya"], speakerCount: 2 }]);
    world.ports.jobs[0]!.done({ durationMs: 5, segments: [{ startMs: 0, endMs: 5, text: "Hi", speaker: "me" }] });
    await settle();
    expect(world.sent).toEqual([{ type: "submitMeetingTranscript", meetingId: "a", generation: 1, runId: "1", durationMs: 5, segments: [{ startMs: 0, endMs: 5, text: "Hi", speaker: "me" }] }]);
    expect(world.ports.jobs[1]!.job.runId).toBe("2");
    await world.host({ type: "meetingTranscriptionCancelled", meetingId: "b" });
    expect(world.ports.jobs[1]!.signal.aborted).toBe(true);
    world.ports.jobs[1]!.failed(new Error("aborted"));
    await settle();
    expect(world.sent).toHaveLength(1);
  });

  // parity: P17-189
  it("asks to be asked again when Groq's share is used up, and says how far it got", async () => {
    const world = new MeetingWorld();
    await ask(world, "a", "1");
    world.ports.jobs[0]!.failed(new GroqBudgetProblem("2026-12-01T06:40:00.000Z", 1_200_000));
    await settle();
    expect(world.sent[0]).toMatchObject({ type: "failMeetingTranscript", runId: "1", retryAt: "2026-12-01T06:40:00.000Z" });
    expect(world.live.groqFinishedMs).toEqual({ a: 1_200_000 });
  });
});

describe("a saved recording", () => {
  const opened = async () => {
    const world = new MeetingWorld();
    world.ports.lengths = { "/a/mic.m4a": 60_000, "/a/system.m4a": 62_000, "/b.m4a": 5_000 };
    await world.side.playback.load("a", ["/a/mic.m4a", "/a/system.m4a"]);
    return { world, player: world.side.playback, calls: world.ports.calls };
  };

  // parity: P11-117, P17-196, P17-197
  it("is one recording as long as its longer track, there once it is open, and nothing when nothing opens", async () => {
    const world = new MeetingWorld();
    world.ports.lengths = { "/a/mic.m4a": 60_000, "/a/system.m4a": 62_000 };
    const release = world.ports.hold("open files");
    const loading = world.side.playback.load("a", ["/a/mic.m4a", "/a/system.m4a"]);
    expect(world.side.playback.view).toMatchObject({ meetingId: "a", isReady: false });
    release();
    await loading;
    expect(world.side.playback.view).toEqual({ meetingId: "a", isReady: true, isPlaying: false, positionMs: 0, durationMs: 62_000 });
    await world.side.playback.load("x", ["/gone.m4a"]);
    expect(world.side.playback.view.isReady).toBe(false);
  });

  // parity: P17-198, P17-199, P11-117
  it("plays, pauses, and seeks inside itself, and starts over from its end", async () => {
    const { world, player, calls } = await opened();
    player.play();
    world.ports.player!.position(1_200);
    expect(player.view).toMatchObject({ isPlaying: true, positionMs: 1_200 });
    player.seek(90_000);
    player.seek(-5);
    player.seek(30_000);
    expect(calls.slice(-4)).toEqual(["play 0", "play 62000", "play 0", "play 30000"]);
    world.ports.positionMs = 30_400;
    await player.pause();
    expect(player.view).toMatchObject({ isPlaying: false, positionMs: 30_400 });
    // A late word about the time it played changes nothing.
    world.ports.player!.position(31_000);
    expect(player.view.positionMs).toBe(30_400);
    player.play();
    world.ports.player!.ended();
    expect(player.view).toMatchObject({ isPlaying: false, positionMs: 62_000 });
    player.play();
    expect(calls.at(-1)).toBe("play 0");
  });

  // parity: P17-200
  it("keeps its place when it is opened again, and another one starts at the beginning", async () => {
    const { player, calls } = await opened();
    player.seek(10_000);
    await player.load("a", ["/a/mic.m4a", "/a/system.m4a"]);
    expect(player.view.positionMs).toBe(10_000);
    await player.load("b", ["/b.m4a"]);
    expect([player.view.positionMs, player.view.durationMs, calls.includes("close files")]).toEqual([0, 5_000, true]);
  });
});

describe("a call in another app", () => {
  // parity: P17-109, P17-110, P17-139
  it("is watched for only while the user wants it, and its card goes with it or with a no", async () => {
    const world = new MeetingWorld();
    const zoom = { id: "zoom-1", appName: "Zoom" };
    const card = () => world.side.desk.state.card?.meetingId;
    world.side.listed([]);
    world.ports.callSeen!(zoom);
    expect(world.side.read("meetingLive")).toMatchObject({ call: zoom });
    world.side.desk.openCard("call:zoom-1", "main");
    world.side.listed([]);
    expect(card()).toBe("call:zoom-1");
    world.side.note("dismissed", "call:zoom-1");
    expect(card()).toBeUndefined();
    // The next call of the same app is another one.
    world.ports.callSeen!({ ...zoom, id: "zoom-2" });
    world.side.desk.openCard("call:zoom-2", "main");
    expect([card(), world.side.desk.state.dismissed]).toEqual(["call:zoom-2", ["call:zoom-1"]]);
    world.ports.callSeen!(null);
    expect(card()).toBeUndefined();
    world.ports.callSeen!(zoom);
    world.detectCalls = false;
    world.side.listed([]);
    expect([world.ports.callSeen, world.side.read("meetingLive")]).toEqual([undefined, expect.objectContaining({ call: null })]);
  });
});

it("a file to import is described by the recording itself, else by the earlier of the file's dates", async () => {
  const folder = await mkdtemp(join(tmpdir(), "picky-import-"));
  const [talk, note] = [join(folder, "talk.m4a"), join(folder, "note.txt")];
  for (const path of [talk, note]) await writeFile(path, "12345");
  await utimes(talk, new Date("2020-05-01T00:00:00Z"), new Date("2020-05-01T00:00:00Z"));
  const world = new MeetingWorld();
  world.ports.lengths = { [talk]: 61_000 };
  expect(await world.side.inspect(talk)).toEqual({ path: talk, name: "talk.m4a", bytes: 5, durationMs: 61_000, recordedAt: "2020-05-01T00:00:00.000Z" });
  world.ports.recordedAt = "2019-01-01T00:00:00.000Z";
  expect((await world.side.inspect(talk)).recordedAt).toBe("2019-01-01T00:00:00.000Z");
  expect(await world.side.inspect(note)).toEqual({ path: note, name: "note.txt", bytes: 5 });
  // Nothing here can open it: its date still finds the event it belongs to.
  world.ports.lengths = {};
  world.ports.recordedAt = undefined;
  expect(await world.side.inspect(talk)).toEqual({ path: talk, name: "talk.m4a", bytes: 5, recordedAt: "2020-05-01T00:00:00.000Z" });
  await rm(folder, { recursive: true });
});
