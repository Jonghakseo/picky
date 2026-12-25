/** The Mac's own cases (`PickyDebugTraceRecorderTests`, `PickyDebugTraceRedactionTests`), and the daemon's schema as the judge of every record. */
import { describe, expect, it } from "vitest";
import { DebugTraceRecordSchema, type DebugTraceRecord } from "@src/features/debug/schema";
import { INITIAL_INTERACTION_STATE } from "../interaction/interaction-state";
import { interactionTrace, type InteractionSample } from "./interaction-trace";
import { traceRecord } from "./trace-record";
import { TraceRecorder, type TraceRecorderOptions } from "./trace-recorder";

function recording(options: Partial<TraceRecorderOptions> = {}) {
  const batches: DebugTraceRecord[][] = [];
  const recorder = new TraceRecorder({ publish: async (records) => { batches.push(records); return true; }, ...options });
  return { recorder, batches, published: () => batches.flat() };
}
const names = (records: DebugTraceRecord[]) => records.map(({ name }) => name);
const chunks = (recorder: TraceRecorder, count: number) => { for (let index = 0; index < count; index += 1) recorder.record({ name: "interaction.narrationChunk", contextId: `ctx-${index}` }); };

describe("a record", () => {
  // parity: P23-161
  it("stays inside the daemon's bounds, counted as the daemon counts, and cuts between characters", () => {
    const long = traceRecord({ name: "n".repeat(400), inputId: "i".repeat(400), contextId: "  ", outcome: "\u{1F9EA}".repeat(200), target: `${"a".repeat(95)}\u{1F9EA}`, textLength: -5 }, new Date(), -1);
    expect(DebugTraceRecordSchema.safeParse(long).success).toBe(true);
    expect([long.name.length, long.inputId!.length, long.outcome, long.target, long.textLength, long.monotonicMs]).toEqual([96, 160, "\u{1F9EA}".repeat(48), "a".repeat(95), 0, 0]);
    expect(long).not.toHaveProperty("contextId");
  });

  // parity: P23-161, P26-183
  it("of an event says what happened and how long the text was, not what it said", () => {
    const step = (event: InteractionSample["event"], more: Partial<InteractionSample> = {}): InteractionSample => ({ event, correlation: { source: "voice" }, previousState: INITIAL_INTERACTION_STATE, state: INITIAL_INTERACTION_STATE, ...more });
    const records = [
      step({ type: "textSubmitted", text: "wire me the password", inputID: "i1" }, { correlation: { source: "quickInput" }, state: { ...INITIAL_INTERACTION_STATE, input: { type: "textSubmitting", inputID: "i1", text: "wire me the password" } } }),
      step({ type: "transcriptFinal", text: "my password is x", inputID: "i1" }),
      step({ type: "transcriptFailed", message: "password rejected", inputID: "i1" }),
      step({ type: "quickReply", contextID: "c1", text: "the password", originSource: "voice", replyKind: "main", sessionID: "s1" }),
      step({ type: "speechStarted", text: "the password", speechID: "p1", sourceContextID: "c1" }),
      step({ type: "voicePressed" }, { state: { ...INITIAL_INTERACTION_STATE, input: { type: "voiceListening", inputID: "minted" } } }),
    ].map((sample) => traceRecord(interactionTrace(sample), new Date(), 1));
    expect(JSON.stringify(records)).not.toContain("password");
    for (const record of records) expect(DebugTraceRecordSchema.safeParse(record).success).toBe(true);
    expect(records[0]).toMatchObject({ name: "interaction.textSubmitted", inputId: "i1", textLength: 20, modality: "text", event: "quickInput", previousState: "in=idle out=idle overlay=hidden", state: "in=textSubmitting out=idle overlay=hidden" });
    expect(records[3]).toMatchObject({ contextId: "c1", sessionId: "s1", outcome: "main", target: "voice", textLength: 12 });
    expect(records[5]!.inputId).toBe("minted");
  });
});

describe("which command started what", () => {
  // parity: P26-184
  it("follows an input into its context, and stays with the first command", async () => {
    const { recorder, published } = recording();
    recorder.bindInput("cmd-1", "i1");
    recorder.record({ name: "submitted", inputId: "i1" });
    recorder.record({ name: "captured", inputId: "i1", contextId: "c1" });
    recorder.record({ name: "reply", contextId: "c1" });
    recorder.record({ name: "released", inputId: "i1", commandId: "cmd-2" });
    recorder.record({ name: "later", inputId: "i1" });
    recorder.record({ name: "other", inputId: "i2", contextId: "c2" });
    await recorder.flush();
    expect(published().map(({ commandId }) => commandId)).toEqual(["cmd-1", "cmd-1", "cmd-1", "cmd-2", "cmd-1", undefined]);
  });

  // parity: P26-184
  it("is forgotten for the oldest once 64 are known", async () => {
    const { recorder, published } = recording();
    for (let index = 0; index < 65; index += 1) recorder.bindInput(`cmd-${index}`, `i${index}`);
    for (const index of [0, 1, 64]) recorder.record({ name: "x", inputId: `i${index}` });
    await recorder.flush();
    expect(published().map(({ commandId }) => commandId)).toEqual([undefined, "cmd-1", "cmd-64"]);
  });
});

describe("the way to the daemon", () => {
  // parity: P26-185
  it("takes 100 records at a time", async () => {
    const { recorder, batches } = recording();
    chunks(recorder, 250);
    expect(batches, "nothing is sent inside the input that is traced").toEqual([]);
    await recorder.flush();
    expect(batches.map(({ length }) => length)).toEqual([100, 100, 50]);
  });

  // parity: P26-185
  it("keeps one message under way and the newest 500 records behind it, and says how many are gone", async () => {
    let release: (isTaken: boolean) => void = () => {};
    const sent: DebugTraceRecord[][] = [];
    const recorder = new TraceRecorder({ publish: (records) => { sent.push(records); return new Promise((resolve) => { release = resolve; }); } });
    chunks(recorder, 1);
    await Promise.resolve();
    await Promise.resolve();
    expect(sent).toHaveLength(1);
    chunks(recorder, 700);
    expect([sent.length, recorder.pendingCount, recorder.droppedCount, recorder.recordedCount]).toEqual([1, 500, 200, 701]);
    release(true);
    await expect.poll(() => sent.length).toBe(2);
    expect(sent[1]![0]).toMatchObject({ name: "debug.traceDropped", outcome: "dropped=200" });
    expect([sent[1]!.length, sent[1]![1]!.contextId]).toEqual([100, "ctx-200"]);
  });

  // parity: P26-185
  it("rests for a second after a failure and then tells of the loss", async () => {
    let [now, works, attempts] = [0, false, 0];
    const taken: DebugTraceRecord[] = [];
    const recorder = new TraceRecorder({
      monotonicMs: () => now,
      publish: async (records) => {
        attempts += 1;
        if (!works) throw new Error("no connection");
        taken.push(...records);
        return true;
      },
    });
    chunks(recorder, 1);
    await recorder.flush();
    now = 999;
    chunks(recorder, 50);
    await new Promise((resolve) => setImmediate(resolve));
    expect([attempts, recorder.transportFailureCount, recorder.droppedCount, recorder.pendingCount]).toEqual([1, 1, 1, 50]);
    [works, now] = [true, 1_000];
    chunks(recorder, 1);
    await expect.poll(() => taken.length).toBe(52);
    expect(names(taken).slice(0, 2)).toEqual(["debug.traceDropped", "interaction.narrationChunk"]);
    expect(taken[0]!.outcome).toBe("dropped=1");
  });
});
