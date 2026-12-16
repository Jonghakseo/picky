import { describe, expect, it } from "vitest";
import type { EventEnvelope } from "../../protocol.js";
import { formatLatencyTable, recentTurnContextIds, turnLatency } from "../debug-latency.js";

type Record = Extract<EventEnvelope, { type: "debugTrace" }>["records"][number];

let sequence = 0;
const APP_WALL_ORIGIN = Date.parse("2026-12-16T04:00:00.000Z");
/** App clock: monotonic starts near 0 at app launch. */
const app = (name: string, monotonicMs: number, fields: Partial<Record> = {}): Record => ({
  source: "app", name, monotonicMs, timestamp: new Date(APP_WALL_ORIGIN + monotonicMs).toISOString(),
  sequence: ++sequence, receivedAt: new Date(APP_WALL_ORIGIN + monotonicMs + 5).toISOString(), ...fields,
});
/** Daemon clock: a different monotonic origin; `wallSkewMs` moves its wall clock against the app's. */
const daemon = (name: string, monotonicMs: number, fields: Partial<Record> = {}, wallSkewMs = 0): Record => ({
  source: "daemon", name, monotonicMs, timestamp: new Date(APP_WALL_ORIGIN - 400_000 + monotonicMs + wallSkewMs).toISOString(),
  sequence: ++sequence, receivedAt: new Date(APP_WALL_ORIGIN - 400_000 + monotonicMs).toISOString(), ...fields,
});

/** One voice turn: PTT released at app 10_000; the daemon accepts it at daemon 410_950 (= app 10_950). */
function voiceTurn(contextId: string, inputId: string, wallSkewMs = 0): Record[] {
  const turn = { contextId, inputId: "main-turn-7" };
  return [
    app("interaction.voicePressed", 8_000, { inputId, modality: "audio" }),
    app("interaction.voiceReleased", 10_000, { inputId, modality: "audio" }),
    app("interaction.transcriptFinal", 10_870, { inputId, modality: "audio", textLength: 12 }),
    app("interaction.voiceContextCaptured", 10_880, { inputId, contextId, modality: "audio" }),
    app("agent.submit.sent", 10_900, { contextId }),
    daemon("main.input.accepted", 410_950, { contextId, modality: "audio" }, wallSkewMs),
    daemon("main.turn.started", 410_952, turn, wallSkewMs),
    daemon("main.prompt.delivered", 411_000, turn, wallSkewMs),
    daemon("main.model.started", 411_010, { ...turn, target: "model#4" }, wallSkewMs),
    daemon("main.model.firstEvent", 411_840, { ...turn, target: "model#4", durationMs: 830 }, wallSkewMs),
    daemon("main.tool.started", 413_420, { ...turn, target: "bash" }, wallSkewMs),
    daemon("main.model.settled", 413_410, { ...turn, target: "model#4", durationMs: 2_400, outcome: "toolUse" }, wallSkewMs),
    daemon("main.tool.finished", 413_740, { ...turn, target: "bash", durationMs: 320, outcome: "succeeded" }, wallSkewMs),
    daemon("main.model.started", 413_750, { ...turn, target: "model#5" }, wallSkewMs),
    daemon("main.model.firstEvent", 414_650, { ...turn, target: "model#5", durationMs: 900 }, wallSkewMs),
    daemon("main.response.firstDelta", 414_700, turn, wallSkewMs),
    daemon("main.reply.emitted", 415_300, { ...turn, textLength: 40, outcome: "emitted" }, wallSkewMs),
    daemon("main.model.settled", 415_350, { ...turn, target: "model#5", durationMs: 1_600, outcome: "stop" }, wallSkewMs),
    daemon("main.turn.settled", 415_400, { ...turn, outcome: "completed" }, wallSkewMs),
    app("interaction.quickReply", 5_310 + 10_000, { contextId, textLength: 40 }),
    app("interaction.speechStarted", 15_320, { contextId, target: "speech-1" }),
    app("speech.synthesisFinished", 16_200, { contextId, outcome: "edge", target: "speech-1" }),
    app("speech.audioStarted", 16_230, { contextId, outcome: "edge", target: "speech-1" }),
  ];
}

describe("picky-debug latency", () => {
  it("lays one voice turn from PTT release to first sound on a single timeline without mixing monotonic clocks", () => {
    const report = turnLatency(voiceTurn("ctx-a", "input-a"), "ctx-a");

    expect(report.alignment).toEqual({ method: "wallClock", daemonOffsetMs: 950, earliestMs: 900, latestMs: 960 });
    expect(report.stages.map((stage) => [stage.stage, stage.label, stage.atMs])).toEqual([
      ["pttReleased", undefined, 0],
      ["transcriptFinal", undefined, 870],
      ["contextCaptured", undefined, 880],
      ["packetSent", undefined, 900],
      ["inputAccepted", undefined, 950],
      ["promptDelivered", undefined, 1_000],
      ["model", "model#4", 1_010],
      ["tool", "bash", 3_420],
      ["model", "model#5", 3_750],
      ["firstDelta", undefined, 4_700],
      ["replyEmitted", undefined, 5_300],
      ["firstQuickReply", undefined, 5_310],
      ["speechRequested", undefined, 5_320],
      ["turnSettled", undefined, 5_400],
      ["ttsSynthFinished", undefined, 6_200],
      ["firstSound", undefined, 6_230],
    ]);
    expect(report.stages.find((stage) => stage.label === "model#4")).toMatchObject({ firstEventMs: 830, durationMs: 2_400, outcome: "toolUse" });
    expect(report.stages.find((stage) => stage.label === "bash")).toMatchObject({ durationMs: 320, outcome: "succeeded" });
    expect(report.summary).toMatchObject({
      sttMs: 870, packetSentMs: 900, promptToFirstDeltaMs: 3_700, modelCalls: 2, modelMs: 4_000, toolCalls: 1, toolMs: 320,
      firstReplyMs: 5_310, firstSoundMs: 6_230, turnSettledMs: 5_400,
    });
    expect(report).toMatchObject({ contextId: "ctx-a", modality: "audio", anchor: "pttReleased" });
  });

  it("clamps the daemon into the submit and reply round trip when the wall clock stepped mid-turn", () => {
    // The daemon's wall clock reads 2 s early: taken at face value it accepted before the app sent.
    const report = turnLatency(voiceTurn("ctx-b", "input-b", -2_000), "ctx-b");
    expect(report.alignment).toEqual({ method: "wallClockClamped", daemonOffsetMs: 900, earliestMs: 900, latestMs: 960, wallClockDisagreementMs: -1_950 });
    expect(report.stages.find((stage) => stage.stage === "promptDelivered")?.atMs).toBe(950);
  });

  it("keeps the next turn's records out when its input shares nothing but a later reply", () => {
    const first = voiceTurn("ctx-c", "input-c");
    const next = [
      app("interaction.voiceReleased", 20_000, { inputId: "input-d" }),
      // A reply for ctx-c landing while the next input is live carries that input id.
      app("interaction.narrationChunk", 20_100, { contextId: "ctx-c", inputId: "input-d" }),
      app("interaction.voiceContextCaptured", 20_500, { inputId: "input-d", contextId: "ctx-d" }),
    ];
    const report = turnLatency([...first, ...next], "ctx-c");
    expect(report.stages.find((stage) => stage.stage === "pttReleased")?.atMs).toBe(0);
    expect(report.stages.filter((stage) => stage.stage === "pttReleased")).toHaveLength(1);
    expect(recentTurnContextIds([...first, ...next], 1)).toEqual(["ctx-d"]);
    expect(recentTurnContextIds([...first, ...next], 5)).toEqual(["ctx-c", "ctx-d"]);
  });

  it("says a context has no records instead of calling it app-only", () => {
    const report = turnLatency(voiceTurn("ctx-f", "input-f"), "ctx-typo");
    expect(report).toMatchObject({ anchor: "none", alignment: { method: "noRecords" }, stages: [] });
    expect(formatLatencyTable([report])).toContain("context ctx-typo · from none · no records for this context in the retained trace");
  });

  it("prints a readable table with the alignment and per-call detail", () => {
    const table = formatLatencyTable([turnLatency(voiceTurn("ctx-e", "input-e"), "ctx-e")]);
    expect(table).toContain("context ctx-e · audio · from pttReleased · daemon placed by wall clock (bounds 900..960 ms)");
    expect(table).toMatch(/model#4\s+1010\s+10\s+daemon\s+first event 830 ms, took 2400 ms, toolUse/);
    expect(table).toMatch(/firstSound\s+6230\s+30\s+app/);
    expect(table).toContain("summary sttMs=870 packetSentMs=900");
  });
});
