import { describe, expect, it } from "vitest";
import type { LogField } from "../local-log.js";
import { MainTurnLatency } from "./main-turn-latency.js";

function harness() {
  let clock = 0;
  const lines: Array<{ event: string; fields: Record<string, LogField> }> = [];
  const latency = new MainTurnLatency({ now: () => clock, log: (event, fields) => lines.push({ event, fields }) });
  return { latency, lines, at: (ms: number) => { clock = ms; } };
}

describe("main turn latency summary", () => {
  it("logs one line per turn with model calls, model time, tool time, and time to first delta", () => {
    const { latency, lines, at } = harness();
    at(100); latency.begin("ctx-1", "main-turn-3", 3);
    at(150); latency.promptDelivered();
    latency.modelRequest({ type: "model_request", requestId: "model#1", phase: "started" });
    latency.modelRequest({ type: "model_request", requestId: "model#1", phase: "firstEvent", elapsedMs: 800 });
    at(2_000); latency.tool({ type: "tool", toolCallId: "call-1", name: "bash", status: "running" });
    // Streamed output repeats `running`; it must not restart the run.
    at(2_100); latency.tool({ type: "tool", toolCallId: "call-1", name: "bash", status: "running" });
    latency.modelRequest({ type: "model_request", requestId: "model#1", phase: "settled", elapsedMs: 1_900, stopReason: "toolUse" });
    at(2_300); latency.tool({ type: "tool", toolCallId: "call-1", name: "bash", status: "succeeded" });
    latency.modelRequest({ type: "model_request", requestId: "model#2", phase: "started" });
    at(3_150); latency.firstDelta();
    latency.modelRequest({ type: "model_request", requestId: "model#2", phase: "settled", elapsedMs: 1_200, stopReason: "stop" });
    at(3_600); latency.settle("completed");
    latency.settle("completed");

    expect(lines).toEqual([{ event: "main turn latency", fields: {
      contextId: "ctx-1", turnId: 3, outcome: "completed", firstDeltaMs: 3_000, turnMs: 3_500,
      modelCalls: 2, modelMs: 3_100, firstModelEventMs: 800, toolCalls: 1, toolMs: 300,
    } }]);
  });

  it("closes a turn a new input replaced and keeps its in-flight request out of the new turn", () => {
    const { latency, lines, at } = harness();
    latency.begin("ctx-old", "main-turn-1", 1);
    latency.modelRequest({ type: "model_request", requestId: "model#1", phase: "started" });
    at(500); latency.begin("ctx-new", "main-turn-2", 2);
    latency.modelRequest({ type: "model_request", requestId: "model#1", phase: "settled", elapsedMs: 700, stopReason: "aborted" });
    at(900); latency.settle("completed");

    expect(lines.map((line) => [line.fields.contextId, line.fields.outcome, line.fields.modelCalls])).toEqual([
      ["ctx-old", "superseded", 0],
      ["ctx-new", "completed", 0],
    ]);
  });
});
