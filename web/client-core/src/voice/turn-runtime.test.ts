/**
 * Whole turns from the key to the overlay, on fake ports and a fake Host. They hold what the scenarios of the pure composition cannot say:
 * what is sent, what is captured, and what the outside decides. A name in quotes is the Swift test the case was read from
 * (`PickyCompanionManagerTests` and `PickyVoiceContextCaptureCoordinatorTests`).
 */
import { describe, expect, it } from "vitest";
import { PickyContextPacketSchema } from "@src/protocol";
import type { SessionStatus } from "../page/protocol";
import { ScreensProblem } from "./ports";
import { settle } from "./testing/fake-clock";
import { MAIN_DISPLAY } from "./testing/fake-ports";
import { VoiceWorld } from "./testing/voice-world";
import type { MeetingSide } from "./turn-runtime";
import { voiceText } from "./voice-text";

const armed = { sessionId: "pickle-target", sticky: false, revision: 7 };

describe("a spoken request", () => {
  // parity: P13-046, P16-133
  it("goes to the main agent with what the user was looking at", async () => {
    const world = new VoiceWorld();
    world.context.frontApp = {
      activeApp: { bundleId: "chrome.exe", name: "Chrome" }, activeWindow: { title: "Docs" },
      browser: { url: "https://example.com/", selectedText: "on the page" }, selectedText: "elsewhere", warnings: ["w"],
    };
    await world.say("이 화면 설명해줘");
    expect(world.sentLines).toEqual(["abortMainAgent", "routeTask 이 화면 설명해줘"]);
    const packet = PickyContextPacketSchema.parse(world.host.sentOf("routeTask")[0].context);
    expect(packet).toMatchObject({
      source: "voice", transcript: "이 화면 설명해줘", cwd: "C:\\Work", activeApp: { name: "Chrome" }, activeWindow: { title: "Docs" }, browser: { url: "https://example.com/" },
      // The page knows its own selection best.
      selectedText: "on the page", warnings: ["w"], capturedAt: "2026-12-01T00:00:01.500Z",
      screenshots: [{ id: "shot-1", screenId: "screen1", path: `/shots/${packet.id}/main.jpg`, bounds: MAIN_DISPLAY.frame }],
    });
    expect(world.context.requests).toEqual([{ displayIDs: ["main"], maximumDimension: 1920, contextID: packet.id }]);
  });

  // parity: P13-046, P13-102, P13-184
  it("is answered in the bubble and aloud, with a drawing at its sentence", async () => {
    const world = new VoiceWorld();
    await world.press();
    expect(world.overlay).toMatchObject({ isVisible: true, cursor: "listening" });
    await world.release();
    await world.clock.pass(2);
    await world.say("저장 버튼 어디야?");
    expect(world.overlay).toMatchObject({ cursor: "processing", prompt: "저장 버튼 어디야?", bubble: { text: "응답 준비 중…" }, isTurnInFlight: true });
    const { id: contextId } = world.host.sentOf("routeTask")[0].context as { id: string };
    const identity = { contextId, contextGeneration: 0, turnToken: "t", segmentId: "s", ordinal: 0 };
    const request = { id: "r", mode: "append", contextId, contextGeneration: 0, screenBounds: MAIN_DISPLAY.frame, screenshotSize: { width: 1600, height: 1200 }, annotations: [{ id: "save", shape: "rect", x: 200, y: 100, w: 400, h: 200, label: " 저장 " }] };
    await world.hostSends({ type: "mainVisualNarrationSegmentPrepared", identity, visual: { kind: "annotations", request } });
    await world.hostSends({ type: "mainVisualNarrationSegmentSentence", identity, index: 0, text: "**여기**예요." });
    await world.clock.pass(1);
    expect(world.voice.spoken).toEqual(["여기예요."]);
    expect(world.overlay).toMatchObject({ cursor: "responding", bubble: { text: "**여기**예요." }, drawings: [{ id: "save", label: "저장", rect: { x: 100, y: 50, width: 200, height: 100 } }] });
    await world.hostSends({ type: "mainVisualNarrationSegmentCommitted", identity, text: "**여기**예요.", sentenceCount: 1 });
    await world.hostSends({ type: "quickReply", contextId, text: "**여기**예요.", didStreamNarration: true });
    await world.hostSends({ type: "mainTurnSettled", contextId });
    await world.voiceEnds();
    await world.clock.pass(1);
    expect(world.overlay).toMatchObject({ cursor: "idle", isTurnInFlight: false });
  });

  // parity: P20-155
  it("shows no words while they are still being recognized", async () => {
    const world = new VoiceWorld();
    await world.press();
    world.recognizer.listener?.partial("이 화면");
    expect(world.overlay).toMatchObject({ cursor: "listening", prompt: null, bubble: null });
  });

  // parity: P13-047
  it('to an armed Pickle steers it when the user chose that, and disarms it ("productionPTTWithScreenContextTargetSendsSteerWhenConfigured")', async () => {
    const world = new VoiceWorld({}, { armedPickleDispatchMode: "steer" });
    world.armed = armed;
    await world.say("방향을 바꿔줘");
    expect(world.host.sentOf("steer")).toMatchObject([{ sessionId: "pickle-target", text: "방향을 바꿔줘", visualDslEnabled: true, context: { source: "voice-follow-up", transcript: "방향을 바꿔줘", screenshots: [{ id: "shot-1" }] } }]);
    expect(world.disarmed).toEqual([{ sessionId: "pickle-target", revision: 7 }]);
    expect(world.host.sentOf("routeTask")).toEqual([]);
  });

  // parity: P13-048
  it('is not redirected by a target armed later ("armedTargetSnapshotsDispatchSemantics")', async () => {
    const world = new VoiceWorld();
    await world.press();
    world.armed = armed;
    world.settings = { ...world.settings, armedPickleDispatchMode: "steer" };
    await world.clock.pass(1);
    await world.release();
    world.recognizer.listener?.final("본체에 하는 말");
    await settle();
    expect(world.sentLines).toEqual(["abortMainAgent", "routeTask 본체에 하는 말"]);
  });

  // parity: P13-045
  it('wakes the armed Pickle at the press, and nobody for the main agent ("pushToTalkKeyDownWithAPickleTargetWakesItsChildAndMainTargetWakesNothing")', async () => {
    const world = new VoiceWorld();
    await world.press();
    await world.release();
    expect(world.warmed).toEqual([]);
    world.armed = armed;
    await world.press();
    expect(world.warmed).toEqual(["pickle-target"]);
  });

  // parity: P13-128, P14-012, P16-134
  it("warms the voice and the capture at the press, the voice only if replies are read", async () => {
    const [aloud, silent] = [new VoiceWorld(), new VoiceWorld({}, { ttsEnabled: false })];
    for (const world of [aloud, silent]) await world.press();
    expect([aloud.voice.warmed, aloud.context.warmed, silent.voice.warmed, silent.context.warmed]).toEqual([1, 1, 0, 1]);
  });

});

describe("the context of a spoken request", () => {
  // parity: P13-098, P13-101, P16-145
  it('has the displays chosen by the key\'s release ("productionPTTPreservesDisplayOverridesAcrossReleaseAndFallbackCapture", "displaySelectionSnapshotIsPassedToCaptureAndRejectsLaterEnumeratedDisplays")', async () => {
    const second = { id: "second", frame: { x: 800, y: 0, width: 800, height: 600 } };
    const overrides = new Map([["main", "excluded"], ["second", "included"]] as const);
    const world = new VoiceWorld({ takeScreenChoice: () => ({ overrides }) });
    world.context.all = [MAIN_DISPLAY, second];
    world.context.hold();
    await world.press();
    await world.clock.pass(1);
    await world.release();
    world.context.all = [MAIN_DISPLAY, second, { id: "late", frame: { x: 1600, y: 0, width: 800, height: 600 } }];
    world.context.release?.();
    world.recognizer.listener?.final("이 화면만");
    await settle();
    expect(world.context.requests[0].displayIDs).toEqual(["second"]);
    expect(world.host.sentOf("routeTask")[0].context).toMatchObject({ screenshots: [{ label: "second", screenId: "screen1" }] });
  });

  it('is taken before the words are there ("preparedCaptureCollectsContextBeforeTranscriptArrives")', async () => {
    const world = new VoiceWorld();
    await world.press();
    await world.clock.pass(1);
    await world.release();
    expect(world.context.requests).toHaveLength(1);
    world.context.frontApp = { activeApp: { name: "Too late" }, warnings: [] };
    world.recognizer.listener?.final("아까 그 앱");
    await settle();
    expect(world.context.requests).toHaveLength(1);
    expect(world.host.sentOf("routeTask")[0].context).toMatchObject({ activeApp: { name: "Notes" }, transcript: "아까 그 앱" });
  });

  it("is not taken for a slip of the finger, and given up when its request ends", async () => {
    const world = new VoiceWorld();
    await world.press();
    await world.clock.pass(0.5);
    await world.release();
    expect(world.context.requests).toEqual([]);
    world.context.hold();
    for (const _ of [1, 2]) {
      await world.press();
      await world.clock.pass(1);
      await world.release();
      world.recognizer.listener?.failed("engine lost");
      await settle();
    }
    expect(world.context.signals.map(({ aborted }) => aborted)).toEqual([true, true]);
    await world.say("하나");
    expect(world.context.signals[2].aborted).toBe(false);
    await world.press();
    expect(world.context.signals[2].aborted).toBe(true);
  });

  it('has no screenshot without ink when the user wants that ("attachScreenshotsOnlyWhenInked_onWithoutInk_dropsScreenshotsBeforeAssembly", "attachScreenshotsOnlyWhenInked_keepsOnlyTheInkedDisplay")', async () => {
    const world = new VoiceWorld({}, { attachScreenshotsOnlyWhenInked: true });
    await world.say("그림 없이");
    expect(world.context.requests).toEqual([]);
    expect(world.host.sentOf("routeTask")[0].context).toMatchObject({ screenshots: [], transcript: "그림 없이" });
    const mark = { id: "m", source: "voice" as const, kind: "freehand-highlight", points: [{ x: 1, y: 1 }], bounds: MAIN_DISPLAY.frame, strokeWidth: 2, opacity: 1 };
    const drawn = new VoiceWorld({ takeScreenChoice: () => ({ ink: { points: [{ x: 5, y: 5 }], marksOn: (_, screenId) => [{ ...mark, screenId }] } }) }, { attachScreenshotsOnlyWhenInked: true });
    await drawn.say("여기");
    expect(PickyContextPacketSchema.parse(drawn.host.sentOf("routeTask")[0].context)).toMatchObject({ screenshots: [{ screenId: "screen1" }], inkMarks: [{ id: "m", screenId: "screen1" }] });
  });

  it.each(["permissionDenied", "noDisplay"] as const)('that cannot be taken (%s) names the cause ("voiceInputWhoseScreenCaptureIsRefusedNamesThePermission")', async (code) => {
    const world = new VoiceWorld();
    world.context.problem = new ScreensProblem(code);
    await world.say("이 화면 설명해줘");
    const text = voiceText("ko", `error.screenCapture.${code}`);
    expect(world.overlay.bubble?.text).toBe(text);
    expect(world.voice.spoken).toEqual([text]);
    expect(world.host.sentOf("routeTask")).toEqual([]);
  });

});

describe("a spoken request that comes to nothing", () => {
  // parity: P13-063
  it("because the Host is gone says so, and is not sent again", async () => {
    const world = new VoiceWorld();
    world.host.refuse = ({ type }) => (type === "routeTask" ? "not connected" : undefined);
    await world.say("부탁");
    expect(world.overlay.bubble?.text).toBe("I captured that, but the local agent client is not ready yet.");
    expect(world.host.sentOf("routeTask")).toHaveLength(1);
  });

  // parity: P13-006
  it("because the Host turns it down later ends the wait with the reason, in silence", async () => {
    const world = new VoiceWorld();
    await world.say("부탁");
    expect(world.overlay.cursor).toBe("processing");
    world.host.refuseLast("no model");
    await settle();
    expect(world.overlay).toMatchObject({ cursor: "idle", bubble: { text: "no model" }, isTurnInFlight: false });
    expect(world.voice.spoken).toEqual([]);
  });

  // parity: P13-058, P13-146
  it("for want of words says so and leaves the Pickle armed", async () => {
    const world = new VoiceWorld();
    world.armed = armed;
    await world.say(" ");
    expect(world.overlay.bubble?.text).toBe(voiceText("ko", "dictation.noSpeech"));
    expect([world.armed, world.host.sentOf("followUp")]).toEqual([armed, []]);
  });
});

describe("who hears the key", () => {
  // parity: P13-010, P20-141
  it('nobody before the setup is done ("onboardingGateStopsCaptureAndVoiceBeforeAnyExternalEffect")', async () => {
    const world = new VoiceWorld({ isReady: () => false });
    await world.press();
    await world.release();
    expect([world.microphone.opened, world.host.sent, world.context.warmed]).toEqual([0, [], 0]);
    expect(await world.runtime.submitText("안녕", { isQuickInput: false })).toEqual({ isDelivered: false });
  });

  // parity: P13-039
  it('no recording starts while a typed request is on its way ("pttDoesNotOverlapAnInFlightQuickInputSubmission")', async () => {
    const world = new VoiceWorld();
    world.context.hold();
    void world.runtime.submitText("먼저 이것", { isQuickInput: true });
    await world.press();
    await world.release();
    expect(world.microphone.opened).toBe(0);
    expect(world.host.sentOf("abortMainAgent")).toEqual([]);
  });

  // parity: P13-038, P20-213
  it("a device's button works like the key, and a bounce does nothing", async () => {
    const world = new VoiceWorld();
    await world.hostSends({ type: "pushToTalkControlRequested", requestId: "1", action: "press" });
    await world.hostSends({ type: "pushToTalkControlRequested", requestId: "2", action: "press" });
    expect([world.microphone.opened, world.overlay.cursor]).toEqual([1, "listening"]);
    await world.clock.pass(1);
    await world.hostSends({ type: "pushToTalkControlRequested", requestId: "3", action: "release" });
    await world.hostSends({ type: "pushToTalkControlRequested", requestId: "4", action: "release" });
    expect(world.recognizer.isFinishing).toBe(true);
    expect(world.host.sentOf("completePushToTalkControlRequest").map(({ requestId }) => requestId)).toEqual(["1", "2", "3", "4"]);
  });

  function withMeeting(conversation: MeetingSide["conversation"]) {
    const heard: string[] = [];
    const meeting = { conversation, talkKey: (isDown: boolean) => void heard.push(isDown ? "down" : "up"), holdListening: (isHeld: boolean) => void heard.push(isHeld ? "hold" : "listen") };
    return { world: new VoiceWorld({ meeting }), meeting, heard };
  }

  // parity: P13-172, P17-085
  it('a push-to-talk meeting, while Picky only stops speaking ("aPressIntoAPushToTalkVirtualMeetingStopsTheMainPickysSpeechOnly", "aPushToTalkVirtualMeetingTakesTheShortcutAndTheMainVoiceStateIsUntouched")', async () => {
    const { world, meeting, heard } = withMeeting("pushToTalk");
    await world.hostSends({ type: "quickReply", contextId: "c", text: "말하는 중", originSource: "cli", replyKind: "main" });
    expect(world.voice.isSounding).toBe(true);
    await world.press();
    expect([world.voice.isSounding, world.microphone.opened, world.host.sentOf("abortMainAgent"), world.runtime.voiceInputs.current]).toEqual([false, 0, [], undefined]);
    meeting.conversation = "none";
    world.runtime.control("release");
    expect(heard).toEqual(["down", "up"]);
  });

  // parity: P13-173, P17-083
  it('Picky, while a hands-free meeting waits ("aHandsFreeVirtualMeetingLeavesTheShortcutToTheMainPickyAndStopsListeningMeanwhile")', async () => {
    const { world, heard } = withMeeting("handsFree");
    await world.press();
    expect([heard, world.microphone.isOpen]).toEqual([["hold"], true]);
    await world.release();
    expect(heard).toEqual(["hold", "listen"]);
  });

  // parity: P13-175
  it('the meeting until the key is lost track of ("aShortcutResetReleasesTheKeyTheVirtualMeetingHadSoTheNextPressGoesToTheMainPicky")', async () => {
    const { world, meeting, heard } = withMeeting("pushToTalk");
    await world.press();
    world.keys.send({ type: "talkReset" });
    meeting.conversation = "none";
    await world.press();
    expect([heard, world.microphone.opened]).toEqual([["down", "up"], 1]);
    // Picky's own press ends too: listening never sticks.
    world.keys.send({ type: "talkReset" });
    await settle();
    expect([world.microphone.isOpen, world.overlay.cursor]).toEqual([false, "idle"]);
  });

  // parity: P13-033
  it("nobody while a new shortcut is recorded", async () => {
    const { world, heard } = withMeeting("pushToTalk");
    await world.press();
    world.runtime.pauseKeys(true);
    expect([world.keys.isPaused, heard]).toEqual([true, ["down", "up"]]);
  });

  it("Quick Input opens unless the user speaks", async () => {
    const opened: string[] = [];
    const world = new VoiceWorld({ gesture: ({ type }) => void opened.push(type) });
    const quickInput = { type: "quickInput", at: 0, point: { x: 0, y: 0 } } as const;
    world.keys.send(quickInput);
    await world.press();
    world.keys.send(quickInput);
    world.keys.send({ type: "focusPickle", at: 0 });
    expect(opened).toEqual(["quickInput", "focusPickle"]);
  });
});

describe("a typed request", () => {
  // parity: P13-086
  it("goes to the main agent with the message it answers", async () => {
    const world = new VoiceWorld();
    const replyTo = { messageId: "m1", excerpt: "아까 그 답" } as never;
    expect(await world.runtime.submitText(" 추가 요청 ", { isQuickInput: false, replyTo })).toEqual({ isDelivered: true });
    expect(world.host.sent).toMatchObject([{ type: "routeTask", context: { source: "text", transcript: "추가 요청", replyTo } }]);
  });

  // parity: P13-088, P13-089, P13-091, P20-041
  it.each([["followUp", "directMessage.followUpDelivered"], ["steer", "directMessage.steerDelivered"]] as const)('from Quick Input to a Pickle is a %s with the screens ("quickInputWithScreenContextTargetSendsFollowUpWithContextAndClearsTargetByDefault")', async (mode, receipt) => {
    const world = new VoiceWorld({}, { armedPickleDispatchMode: mode });
    world.armed = { ...armed };
    expect(await world.runtime.submitText("표시한 부분 봐줘", { isQuickInput: true, sessionId: "pickle-target" })).toEqual({ isDelivered: true });
    expect(world.host.sent).toMatchObject([{ type: mode, sessionId: "pickle-target", text: "표시한 부분 봐줘", visualDslEnabled: true, context: { source: "text-follow-up", transcript: "표시한 부분 봐줘", screenshots: [{ id: "shot-1" }] } }]);
    expect([world.armed, world.overlay.bubble?.text]).toEqual([null, voiceText("ko", receipt)]);
  });

  // parity: P13-092
  it('without screenshots does not ask for drawings ("quickInputWithScreenContextTargetDoesNotEnableVisualDslWithoutScreenshots")', async () => {
    const world = new VoiceWorld({ takeScreenChoice: () => ({ overrides: new Map([["main", "excluded"]]) }) });
    await world.runtime.submitText("텍스트만 전달", { isQuickInput: true, sessionId: "pickle-target" });
    expect(world.host.sent).toMatchObject([{ visualDslEnabled: false, context: { screenshots: [] } }]);
  });

  it('goes to the Pickle it was written to, whatever is armed later ("quickInputRecipientSnapshotSendsToOriginalPickleAfterTargetChanges")', async () => {
    const world = new VoiceWorld();
    world.context.hold();
    const outcome = world.runtime.submitText("continue", { isQuickInput: true, sessionId: "pickle-a" });
    world.armed = { sessionId: "pickle-b", sticky: false, revision: 8 };
    world.context.release?.();
    expect(await outcome).toEqual({ isDelivered: true });
    expect(world.host.sent).toMatchObject([{ sessionId: "pickle-a" }]);
    expect(world.armed.sessionId).toBe("pickle-b");
  });

  // parity: P13-087, P13-090
  it('that a Pickle refuses, or whose screens cannot be taken, tells why ("armedPickleTextWhoseScreenCaptureIsRefusedNamesThePermission", "textRequestWhoseScreenCaptureIsRefusedNamesThePermission")', async () => {
    const world = new VoiceWorld();
    world.host.refuse = () => "Unknown session";
    expect(await world.runtime.submitText("하나", { isQuickInput: true, sessionId: "gone" })).toEqual({ isDelivered: false, message: "메시지를 전송하지 못했어요: Unknown session" });
    world.context.problem = new ScreensProblem("permissionDenied");
    const message = voiceText("ko", "error.screenCapture.permissionDenied");
    expect(await world.runtime.submitText("둘", { isQuickInput: true, sessionId: "gone" })).toEqual({ isDelivered: false, message });
    expect(await world.runtime.submitText("셋", { isQuickInput: true })).toEqual({ isDelivered: false, message });
    expect(world.overlay.bubble?.text).toBe(message);
    world.context.problem = new Error("disk");
    expect(await world.runtime.submitText("넷", { isQuickInput: false })).toEqual({ isDelivered: false, message: "메시지를 전달하지 못했어요: disk" });
  });

  // parity: P13-086
  it("to a Pickle carries no message it answers: those are the main agent's", async () => {
    const world = new VoiceWorld();
    await world.runtime.submitText("하나", { isQuickInput: true, sessionId: "pickle-a", replyTo: { messageId: "m1", excerpt: "답" } as never });
    expect(world.host.sent[0].context).not.toHaveProperty("replyTo");
  });

  it("that the user stops is over", async () => {
    const world = new VoiceWorld();
    world.context.hold();
    const outcome = world.runtime.submitText("하나", { isQuickInput: true, sessionId: "pickle-a" });
    world.runtime.stopTurn();
    await settle();
    world.context.release?.();
    expect(await outcome).toMatchObject({ isDelivered: false });
    expect(world.sentLines).toEqual(["abortMainAgent", "abort pickle-a"]);
  });
});

describe("a request from elsewhere", () => {
  const packet = (id: string) => ({ id, source: "cli" as const, capturedAt: "2026-12-01T00:00:00.000Z", screenshots: [], inkMarks: [], warnings: [] });

  // parity: P13-096
  it('that creates a Pickle leaves the cursor alone ("externalCreatePickleDoesNotFlipCursorIntoWaitingForAgent")', async () => {
    const world = new VoiceWorld();
    world.runtime.externalSubmitted("createPickle", "", packet("c"));
    expect(world.overlay.cursor).toBe("idle");
    world.runtime.externalSubmitted("submitMain", "x", packet("c"));
    expect(world.overlay.cursor).toBe("processing");
  });

  // parity: P14-056
  it("made on the phone neither speaks, shows nor captures here", async () => {
    const world = new VoiceWorld();
    const before = world.overlay;
    world.runtime.remoteSubmitted(packet("phone"));
    await world.hostSends({ type: "mainNarrationChunk", contextId: "phone", text: "전화로 답해요.", originSource: "text" });
    await world.hostSends({ type: "quickReply", contextId: "phone", text: "전화로 답해요.", originSource: "text", replyKind: "main", didStreamNarration: true });
    await world.hostSends({ type: "mainTurnSettled", contextId: "phone" });
    await world.clock.pass(3);
    expect([world.voice.spoken, world.context.requests, world.host.sent, world.microphone.opened]).toEqual([[], [], [], 0]);
    expect(world.overlay).toMatchObject({ cursor: before.cursor, drawings: [], pointer: null });
  });
});

describe("Pickles that change", () => {
  const session = (status: SessionStatus, id = "pickle-target") => ({ id, title: "조사", status });

  async function waiting() {
    const world = new VoiceWorld();
    world.armed = { ...armed, sticky: true };
    world.host.holds = ({ type }) => type === "followUp";
    await world.say("상태 알려줘");
    expect(world.overlay.cursor).toBe("processing");
    return world;
  }

  // parity: P13-024, P22-062
  it('release the cursor only when they end ("projectionSnapshotToRunningDoesNotReleaseCursor")', async () => {
    const world = await waiting();
    for (const status of ["running", "waiting_for_input", "blocked"] as const) world.runtime.sessionChanged(session(status));
    expect(world.overlay.cursor).toBe("processing");
    world.runtime.sessionChanged(session("cancelled"));
    expect([world.overlay.cursor, world.runtime.voiceInputs.target]).toEqual(["idle", undefined]);
  });

  // parity: P22-062
  it('end once: the same ending again leaves a new turn alone ("repeatedTerminalProjectionSnapshotOnlyTriggersCleanupOnce")', async () => {
    const world = new VoiceWorld();
    world.runtime.sessionChanged(session("cancelled"));
    world.armed = { ...armed, sticky: true };
    world.host.holds = ({ type }) => type === "followUp";
    await world.say("다시");
    world.runtime.sessionChanged(session("failed"));
    expect(world.overlay.cursor).toBe("processing");
    world.runtime.sessionChanged(session("running"));
    world.runtime.sessionChanged(session("failed"));
    expect(world.overlay.cursor).toBe("idle");
  });

  // parity: P13-060
  it('that another client deleted take no words meant for them ("aSessionAnotherClientDeletedInvalidatesAVoiceInputAimedAtIt")', async () => {
    const world = new VoiceWorld();
    world.armed = armed;
    await world.press();
    await world.clock.pass(1);
    await world.release();
    await world.hostSends({ type: "sessionProjectionRemoved", sessionId: "pickle-target" });
    expect(world.overlay.bubble?.text).toBe(voiceText("ko", "error.voice.targetRemoved"));
    world.recognizer.listener?.final("이어서");
    await settle();
    expect(world.sentLines).toEqual(["abortMainAgent"]);
  });

  // parity: P13-026, P13-027
  it('tell their news in the bubble, but not over a reply ("projectionMetadataSummaryIsIgnoredWhileSpokenResponseIsPlaying")', async () => {
    const world = new VoiceWorld();
    world.runtime.sessionChanged({ ...session("running"), lastSummary: "이미 있던 소식" });
    expect(world.overlay.bubble).toBeNull();
    world.runtime.sessionChanged({ ...session("running"), lastSummary: "파일을 읽는 중" });
    expect(world.overlay.bubble?.text).toBe("파일을 읽는 중");
    world.runtime.sessionChanged(session("blocked"));
    expect(world.overlay.bubble?.text).toBe(`조사 · ${voiceText("ko", "hud.conversation.status.blocked")}`);
    await world.hostSends({ type: "quickReply", contextId: "c", text: "읽는 답", originSource: "cli", replyKind: "main" });
    world.runtime.sessionChanged({ ...session("running"), lastSummary: "새 소식" });
    expect(world.overlay.bubble?.text).toBe("읽는 답");
  });
});

// parity: P13-112
it("shows what a Pickle asks", async () => {
  const world = new VoiceWorld();
  await world.hostSends({ type: "extensionUiRequest", request: { id: "q", title: "권한", prompt: "계속할까요?" } });
  expect(world.overlay.bubble?.text).toBe("계속할까요?");
});

describe("settings", () => {
  // parity: P13-009, P13-121
  it("of the voice replace it, stop what is said and tell the daemon", async () => {
    const world = new VoiceWorld();
    world.runtime.connectionChanged(true);
    await world.hostSends({ type: "quickReply", contextId: "c", text: "읽는 답", originSource: "cli", replyKind: "main" });
    world.settings = { ...world.settings, ttsEnabled: false };
    world.runtime.settingsChanged();
    expect(world.voice.isSounding).toBe(false);
    expect(world.host.sentOf("setMainAgentTTSEnabled").map(({ enabled }) => enabled)).toEqual([true, false]);
  });

  // parity: P13-009
  it('of anything else interrupt nothing ("mainModelSettingsChangeDoesNotInterruptActiveReply")', async () => {
    const world = new VoiceWorld();
    await world.hostSends({ type: "quickReply", contextId: "c", text: "읽는 답", originSource: "cli", replyKind: "main" });
    const silenced = world.voice.silenced;
    world.settings = { ...world.settings, screenshotQuality: "double", armedPickleDispatchMode: "steer" };
    world.runtime.settingsChanged();
    expect([world.voice.isSounding, world.voice.silenced]).toEqual([true, silenced]);
  });

  // parity: P20-012, P20-153, P20-154
  it('that rename the agent leave a recording alone, and the next one knows the name', async () => {
    let agentName = "Picky";
    const world = new VoiceWorld({ agentName: () => agentName });
    await world.press();
    expect(world.recognizer.hints).toEqual(["Picky", "Picky", "Pi", "Codex", "SwiftUI", "Xcode", "Vercel", "Next.js", "localhost"]);
    agentName = "루미";
    world.runtime.settingsChanged();
    expect(world.runtime.dictation.phase).toBe("recording");
    await world.clock.pass(1.5);
    await world.release();
    world.recognizer.listener?.final("안녕");
    await settle();
    await world.press();
    expect(world.recognizer.hints[0]).toBe("루미");
  });

  // parity: P13-009
  it("of the service end the recording that uses the old one", async () => {
    const world = new VoiceWorld();
    await world.press();
    world.settings = { ...world.settings, sttProvider: "groq" };
    world.runtime.settingsChanged();
    await settle();
    expect([world.microphone.isOpen, world.runtime.dictation.phase, world.runtime.voiceInputs.current]).toEqual([false, "idle", undefined]);
  });
});

describe("the cursor", () => {
  const hidden = { cursor: { showPiCursor: false, enableFollowSpringAnimation: true, enableIdleAnimations: true } };

  // parity: P13-017
  it("that the user turned off comes for a voice turn and leaves with it", async () => {
    const world = new VoiceWorld({}, hidden);
    expect(world.overlay.isVisible).toBe(false);
    await world.say("부탁");
    expect(world.overlay.isVisible).toBe(true);
    const { id: contextId } = world.host.sentOf("routeTask")[0].context as { id: string };
    await world.hostSends({ type: "quickReply", contextId, text: "답" });
    await world.clock.pass(1);
    expect(world.overlay).toMatchObject({ isVisible: true, cursor: "responding" });
    await world.voiceEnds();
    await world.clock.pass(0.4);
    expect(world.overlay.isVisible).toBe(false);
  });

  // parity: P13-018
  it("stays while it points, and a new press keeps it", async () => {
    const world = new VoiceWorld({}, hidden);
    const pointer = { type: "pointerOverlayRequested", request: { id: "p", x: 400, y: 150, label: "저장", screenBounds: MAIN_DISPLAY.frame, screenshotSize: { width: 1600, height: 1200 } } };
    await world.hostSends(pointer);
    expect(world.overlay).toMatchObject({ isVisible: true, bubble: { text: "가리키는 중: 저장" }, pointer: { id: "p", at: { x: 200, y: 75 }, label: "저장", seconds: 1 } });
    await world.clock.pass(5);
    expect(world.overlay.isVisible).toBe(true);
    world.runtime.pointerReturned("p");
    await settle();
    expect(world.overlay.isVisible).toBe(false);
    await world.hostSends(pointer);
    world.runtime.pointerReturned("p");
    await world.press();
    await world.clock.pass(5);
    expect(world.overlay).toMatchObject({ isVisible: true, pointer: null });
  });

  // parity: P13-013, P13-014, P13-015
  it("follows its setting at once, and no other", async () => {
    const world = new VoiceWorld();
    expect(world.overlay.isVisible).toBe(true);
    world.settings = { ...world.settings, ...hidden };
    world.runtime.settingsChanged();
    expect(world.overlay.isVisible).toBe(false);
    await world.press();
    world.settings = { ...world.settings, screenshotQuality: "double" };
    world.runtime.settingsChanged();
    expect(world.overlay.isVisible).toBe(true);
    await world.release();
    world.settings = { ...world.settings, cursor: { ...hidden.cursor, showPiCursor: true } };
    world.runtime.settingsChanged();
    await world.clock.pass(5);
    expect(world.overlay.isVisible).toBe(true);
  });
});

it("says that an overlay could not be shown", async () => {
  const world = new VoiceWorld();
  await world.hostSends({ type: "annotationOverlayRequested", request: { id: "r", mode: "replace", annotations: [{ id: "a", shape: "rect", x: 1 }], screenBounds: MAIN_DISPLAY.frame, screenshotSize: { width: 1, height: 1 } } });
  expect(world.overlay).toMatchObject({ bubble: { text: "화면에 표시하지 못했어요." }, drawings: [] });
});

// parity: P13-179
it("shows each display its own drawings", async () => {
  const second = { id: "second", frame: { x: 800, y: -100, width: 1000, height: 500 } };
  const world = new VoiceWorld();
  world.context.all = [MAIN_DISPLAY, second];
  const annotations = [{ id: "line", shape: "line", x1: 0, y1: 0, x2: 100, y2: 50 }, { id: "path", shape: "path", commands: [{ type: "move", x: 0, y: 0 }, { type: "cubic", c1x: 1, c1y: 1, c2x: 2, c2y: 2, x: 10, y: 10 }] }];
  await world.hostSends({ type: "annotationOverlayRequested", request: { id: "r", mode: "replace", contextId: "c", contextGeneration: 1, annotations, screenBounds: second.frame, screenshotSize: { width: 500, height: 250 } } });
  await world.hostSends({ type: "mainTurnSettled", contextId: "c" });
  await world.clock.pass(3);
  expect(world.overlay).toMatchObject({ drawings: [], bubble: { text: "Showing 2 screen annotations." } });
  expect(world.runtime.overlay("second")?.drawings).toMatchObject([
    { id: "line", point: { x: 0, y: 0 }, endPoint: { x: 200, y: 100 } },
    { id: "path", pathCommands: [{ type: "move", to: { x: 0, y: 0 } }, { type: "cubic", to: { x: 20, y: 20 }, control1: { x: 2, y: 2 }, control2: { x: 4, y: 4 } }] },
  ]);
  expect(world.runtime.overlay("unplugged")).toBeUndefined();
});

it("does nothing after it was stopped", async () => {
  const world = new VoiceWorld();
  await world.press();
  world.runtime.stop();
  await world.clock.pass(5);
  await world.hostSends({ type: "quickReply", contextId: "c", text: "늦은 답", originSource: "cli", replyKind: "main" });
  expect([world.microphone.isOpen, world.voice.spoken, world.overlay.isVisible]).toEqual([false, [], false]);
});

describe("Picky at work in an app", () => {
  // parity: P16-032, P23-090
  it("keeps the stop pill for as long as the run lasts, over the ends of turns, and is stopped by it", async () => {
    const world = new VoiceWorld();
    const pill = () => [world.overlay.isTurnInFlight, world.overlay.deviceControl?.label];
    expect(pill()).toEqual([false, undefined]);
    let stops = 0;
    world.runtime.deviceRunChanged({ app: "Notes", label: "Notes 조작 중", stop: () => { stops += 1; } });
    expect(pill()).toEqual([true, "Notes 조작 중"]);
    await world.hostSends({ type: "mainActivityUpdated" });
    await world.hostSends({ type: "mainTurnSettled", contextId: "c", isFinal: true });
    expect(pill()).toEqual([true, "Notes 조작 중"]);
    world.runtime.stopTurn();
    await settle();
    expect(stops).toBe(1);
    world.runtime.deviceRunChanged(undefined);
    expect(pill()).toEqual([false, undefined]);
  });

  // parity: P16-032, P23-089
  it("is not what listening alone is, while an activity, a wait and a reply are", async () => {
    const world = new VoiceWorld();
    const isUp = () => world.overlay.isTurnInFlight;
    await world.press();
    expect([world.overlay.cursor, isUp()]).toEqual(["listening", false]);
    world.keys.talk(false);
    await settle();
    await world.clock.pass(5);
    await world.hostSends({ type: "mainActivityUpdated", activity: { kind: "thinking" } });
    expect(isUp()).toBe(true);
    await world.hostSends({ type: "mainActivityUpdated" });
    expect([world.overlay.cursor, isUp()]).toEqual(["idle", false]);
    await world.say("안녕");
    expect([world.overlay.cursor, isUp()]).toEqual(["processing", true]);
  });
});

// parity: P16-052
it("a stop reaches the Pickle a request is still on its way to, and a later one leaves the finished Pickle alone", async () => {
  const world = new VoiceWorld();
  world.armed = { sessionId: "p", sticky: false, revision: 1 };
  await world.say("고쳐줘");
  // Every press stops what the main agent does; only a Pickle that still waits for its request is stopped with it.
  const aborts = () => world.sentLines.filter((line) => line === "abort p").length;
  expect(aborts()).toBe(0);
  world.runtime.stopTurn();
  await settle();
  expect(aborts()).toBe(1);
  world.runtime.sessionChanged({ id: "p", title: "P", status: "completed" });
  await world.clock.pass(5);
  await world.press();
  expect([aborts(), world.sentLines.at(-1)]).toEqual([1, "abortMainAgent"]);
});
