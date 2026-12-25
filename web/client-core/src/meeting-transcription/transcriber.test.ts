/** A run from the Host's request to its report, with Groq on this computer and the audio made up (`PickyMeetingTranscriptionFlowTests`). */
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MeetingCommandSchema } from "@src/host/meeting-protocol";
import { PROTOCOL_VERSION } from "@src/protocol-base";
import type { HostCommand } from "../host/host-client";
import { silentLog } from "../log";
import { FakeClock } from "../voice/testing/fake-clock";
import { FakeSpeechServer, readForm } from "../voice/testing/fake-speech-server";
import { GroqAudioBudget, groqUsageFile } from "./groq-budget";
import { GroqClient } from "./groq-client";
import { GroqProgressStore } from "./groq-progress";
import { MeetingTranscriber } from "./transcriber";
import { TranscriptionProblem, type MeetingMix, type TranscribedLine, type TranscriptionRequest, type VoiceTurn } from "./types";
import { TranscriptionWorker } from "./worker";

const [LOUD, QUIET] = [0.04, 1e-9];
const minutes = (count: number, level: number): number[] => Array<number>(count * 600).fill(level);
const answer = (text: string, more = {}) => ({ chunks: [JSON.stringify({ text, segments: [{ start: 1, end: 3, text: ` ${text}`, ...more }] })] });

let server: FakeSpeechServer;
let supportDir: string;
beforeEach(async () => {
  server = await FakeSpeechServer.start();
  server.script = [answer("안녕하세요")];
  supportDir = await mkdtemp(join(tmpdir(), "picky-transcription-"));
});
afterEach(async () => {
  await server.stop();
  await rm(supportDir, { recursive: true, force: true });
});

class World {
  readonly clock = new FakeClock();
  readonly settings = { key: "gsk_test" as string | undefined, language: undefined as string | undefined };
  /** Loudness by 100 ms; two minutes of one speaker unless a test says otherwise. */
  mix: Pick<MeetingMix, "mix" | "tracks"> = { mix: minutes(2, LOUD), tracks: {} };
  audioBytes = 1_000;
  readonly encoded: string[] = [];
  readonly recognized: number[] = [];
  local: TranscribedLine[] = [];
  voices: () => Promise<VoiceTurn[]> = () => Promise.resolve([]);
  openMixes = 0;
  readonly reports: HostCommand[] = [];
  readonly waiting: (number | undefined)[] = [];
  readonly budget = new GroqAudioBudget(groqUsageFile(supportDir), silentLog, this.clock.date());
  readonly progress = GroqProgressStore.in(supportDir, silentLog);
  readonly worker = new TranscriptionWorker({
    transcriber: new MeetingTranscriber({
      audio: {
        mix: () => {
          this.openMixes += 1;
          return Promise.resolve({
            ...this.mix, durationMs: this.mix.mix.length * 100,
            encode: (start, end) => { this.encoded.push(`${start.toFixed(1)}-${end.toFixed(1)}`); return Promise.resolve(new Uint8Array(this.audioBytes)); },
            dispose: () => { this.openMixes -= 1; return Promise.resolve(); },
          });
        },
        recognize: (_mix, startSeconds) => { this.recognized.push(startSeconds); return Promise.resolve(this.local); },
        voiceTurns: () => this.voices(),
      },
      groq: { baseURL: new URL(server.url), apiKey: () => Promise.resolve(this.settings.key), languageSetting: () => this.settings.language, appLanguage: () => "en-US" },
      client: new GroqClient(this.clock), budget: this.budget, progress: this.progress, clock: this.clock, log: silentLog,
    }),
    progress: this.progress,
    send: (command) => { this.reports.push(command); return Promise.resolve(); },
    onWaiting: (_meetingId, finishedMs) => this.waiting.push(finishedMs),
    log: silentLog,
  });

  /** Asks for a run and gives its report, which has to be one the Host takes. */
  async run(more: Partial<TranscriptionRequest> = {}): Promise<HostCommand> {
    const count = this.reports.length;
    const done = this.worker.requested(request(more));
    // Requests to the server take real time, the waits between them only the clock's.
    const timer = setInterval(() => void this.clock.pass(15), 5);
    await done.finally(() => clearInterval(timer));
    expect(this.openMixes).toBe(0);
    expect(this.reports).toHaveLength(count + 1);
    const report = this.reports[count]!;
    expect(MeetingCommandSchema.safeParse({ id: "c", protocolVersion: PROTOCOL_VERSION, ...report }).error).toBeUndefined();
    return report;
  }
}
const request = (more: Partial<TranscriptionRequest> = {}): TranscriptionRequest => ({ meetingId: "m_1", generation: 1, runId: "run-1", transcriber: "groq:whisper-large-v3", audio: [], vocabulary: [], ...more });
const texts = (report: HostCommand) => (report.segments as TranscribedLine[]).map(({ text }) => text);
const sentFields = (index: number) => Object.fromEntries(readForm(server.requests[index]!).fields);

/** Three pieces: a quiet minute before each 80 minutes' limit would be hit. */
const LONG = [...minutes(79, LOUD), ...minutes(1, QUIET), ...minutes(78, LOUD), ...minutes(1, QUIET), ...minutes(10, LOUD)];

describe("a recording that Groq writes down", () => {
  // parity: P18-018, P18-029, P18-015, P18-028
  it("goes up in one request with the names to spell, and leaves nothing behind", async () => {
    const world = new World();
    world.mix = { mix: [...minutes(1, QUIET), ...minutes(2, LOUD), ...minutes(1, QUIET)], tracks: {} };
    const report = await world.run({ vocabulary: ["김피키", "Picky", "picky"] });
    expect(report).toMatchObject({ type: "submitMeetingTranscript", meetingId: "m_1", generation: 1, runId: "run-1", durationMs: 240_000, segments: [{ startMs: 60_700, endMs: 62_700, text: "안녕하세요" }] });
    expect(report.sentSeconds).toBeCloseTo(120.6);
    expect(world.encoded).toEqual(["59.7-180.3"]);
    expect([server.requests[0]!.path, server.requests[0]!.headers.authorization]).toEqual(["/v1/audio/transcriptions", "Bearer gsk_test"]);
    expect(sentFields(0)).toEqual({ model: "whisper-large-v3", response_format: "verbose_json", temperature: "0", language: "en", prompt: "김피키, Picky" });
    expect(readForm(server.requests[0]!).file).toMatchObject({ filename: "meeting.m4a", type: "audio/mp4" });
    expect(await readdir(join(supportDir, "Meetings", "transcription-progress"))).toEqual([]);
  });

  // parity: P18-010, P18-017
  it("uses the key and the language that Settings hold when the run starts, the app's language without one", async () => {
    const world = new World();
    await world.run();
    Object.assign(world.settings, { key: "gsk_new", language: " ko " });
    await world.run();
    world.settings.language = "  ";
    await world.run();
    expect(server.requests.map(({ headers }, index) => [headers.authorization, sentFields(index).language])).toEqual([["Bearer gsk_test", "en"], ["Bearer gsk_new", "ko"], ["Bearer gsk_new", "en"]]);
  });

  // parity: P18-012, P18-011
  it("says who spoke from the louder track, and nobody for an imported file", async () => {
    const world = new World();
    server.script = [{ chunks: [JSON.stringify({ segments: [{ start: 1, end: 50, text: "a" }, { start: 70, end: 110, text: "b" }] })] }];
    const speakers = async () => ((await world.run()).segments as TranscribedLine[]).map(({ speaker }) => speaker);
    expect(await speakers()).toEqual([undefined, undefined]);
    world.mix = { ...world.mix, tracks: { mic: [...minutes(1, LOUD), ...minutes(1, LOUD / 2)], system: [...minutes(1, QUIET), ...minutes(1, LOUD / 2)] } };
    expect(await speakers()).toEqual(["me", "them"]);
  });

  // parity: P18-020
  it("is not sent when a piece is over the upload limit", async () => {
    const world = new World();
    world.audioBytes = 26_400_000;
    expect(await world.run()).toMatchObject({ type: "failMeetingTranscript", error: "A piece of audio is 26 MB, over Groq's 25 MB upload limit." });
    expect(server.requests).toHaveLength(0);
  });

  // parity: P17-195, P18-016
  it("needs a key, and a refused one is not tried again", async () => {
    const world = new World();
    world.settings.key = undefined;
    expect(await world.run()).toMatchObject({ type: "failMeetingTranscript", error: "No Groq API key is saved. Add one in Picky's settings, or transcribe with Apple instead." });
    world.settings.key = "gsk_bad";
    server.script = [{ status: 401 }];
    expect(await world.run()).toMatchObject({ error: "Groq did not accept the API key (HTTP 401)." });
    expect(server.requests).toHaveLength(1);
  });
});

describe("Groq's limits", () => {
  // parity: P18-021, P18-024, P18-026, P17-189
  it("make a long meeting wait, and it goes on after its last finished piece", async () => {
    const world = new World();
    world.mix = { mix: LONG, tracks: {} };
    server.script = [answer("one"), answer("two"), answer("three")];
    const started = world.clock.date().getTime();
    const waits = await world.run();
    expect(waits).toMatchObject({ type: "failMeetingTranscript", error: expect.stringMatching(/^Groq's hourly share for meetings is used up until .+\.$/) });
    // The first piece took most of the hour's 4,800 s, so the next fits once it is an hour old.
    const retryAt = Date.parse(waits.retryAt as string);
    expect(retryAt - started).toBeGreaterThanOrEqual(3_600_000);
    expect(retryAt - started).toBeLessThan(3_700_000);
    expect([server.requests.length, world.waiting]).toEqual([1, [3_000]]);

    await world.clock.passTo((retryAt - started) / 1_000);
    expect(await world.run()).toMatchObject({ type: "failMeetingTranscript", retryAt: expect.any(String) });
    // Another process, as after a restart, finds what was finished and what was used.
    const later = new World();
    await later.clock.passTo(world.clock.now() + 3_700);
    later.mix = world.mix;
    const report = await later.run();
    expect(texts(report)).toEqual(["one", "two", "three"]);
    expect(report.sentSeconds).toBeCloseTo((79 + 78 + 10) * 60 + 0.3 * 2);
    expect([server.requests.length, [...world.encoded, ...later.encoded].length, later.waiting]).toEqual([3, 3, [undefined]]);
  });

  // parity: P18-023, P17-194
  it("that Groq itself reports in the middle of a run keep what is finished", async () => {
    const world = new World();
    world.mix = { mix: [...minutes(30, LOUD), ...minutes(20, QUIET)], tracks: {} };
    server.script = [{ status: 429, headers: { "retry-after": "1800" } }];
    const before = world.clock.date().getTime();
    const waits = await world.run();
    expect(Date.parse(waits.retryAt as string) - before).toBeGreaterThanOrEqual(1_800_000);
    expect(server.requests).toHaveLength(1);
    // A short one is waited for here.
    server.script = [{ status: 429, headers: { "retry-after": "30" } }, { status: 429 }, answer("done")];
    const from = world.clock.now();
    expect(texts(await world.run())).toEqual(["done"]);
    expect(world.clock.now() - from).toBeGreaterThanOrEqual(50);
  });

  // parity: P18-022
  it("ask again in an hour when no time can be told", async () => {
    const world = new World();
    world.budget.meetingRoom = () => 0;
    world.budget.meetingTimeFor = () => undefined;
    const before = world.clock.date().getTime();
    const wait = Date.parse((await world.run()).retryAt as string) - before;
    expect(wait).toBeGreaterThanOrEqual(3_600_000);
    expect(wait).toBeLessThan(3_660_000);
  });

  // parity: P18-024, P18-025
  it("cost no audio twice after a failure, but another model starts over", async () => {
    const world = new World();
    world.mix = { mix: [...minutes(79, LOUD), ...minutes(1, QUIET), ...minutes(1, LOUD)], tracks: {} };
    world.budget.meetingRoom = () => 4_800;
    server.script = [answer("one"), { status: 500, chunks: ["down"] }];
    expect(await world.run()).toMatchObject({ type: "failMeetingTranscript", error: "Groq answered HTTP 500: down" });
    server.script = [answer("two")];
    expect(texts(await world.run())).toEqual(["one", "two"]);
    expect(world.encoded).toHaveLength(3);

    server.script = [answer("one"), { status: 500 }];
    await world.run();
    server.script = [answer("other")];
    expect(texts(await world.run({ transcriber: "groq:whisper-large-v3-turbo" }))).toEqual(["other", "other"]);
  });

  // parity: P17-188
  it("are shared with dictation in one file, in which a request costs ten seconds at least", async () => {
    const world = new World();
    world.mix = { mix: Array<number>(30).fill(LOUD), tracks: {} };
    world.budget.record(5_000, "dictation", world.clock.date());
    await world.run();
    expect(new GroqAudioBudget(groqUsageFile(supportDir), silentLog, world.clock.date()).meetingRoom(world.clock.date())).toBe(2_190);
    // The Mac app reads whole seconds only.
    const { entries } = JSON.parse(await readFile(groqUsageFile(supportDir), "utf8")) as { entries: { time: string }[] };
    expect(entries.map(({ time }) => /T\d\d:\d\d:\d\dZ$/.test(time))).toEqual([true, true]);
  });
});

describe("a run finished on this computer", () => {
  const spoken = (startMs: number, text: string): TranscribedLine => ({ startMs, endMs: startMs + 1_000, text, suspect: false, words: [{ startMs, endMs: startMs + 1_000, text }] });

  // parity: P18-015, P17-190
  it("keeps what Groq wrote, does only the rest, and counts Groq's seconds", async () => {
    const world = new World();
    world.mix = { mix: LONG, tracks: {} };
    await world.run();
    world.local = [spoken(2_000, "rest")];
    const report = await world.run({ remainder: "apple" });
    expect(world.recognized[0]).toBeCloseTo(4_740);
    expect(report).toMatchObject({ segments: [{ startMs: 1_000, text: "안녕하세요" }, { startMs: 4_742_000, endMs: 4_743_000, text: "rest" }] });
    expect(report.sentSeconds).toBeCloseTo(4_740);
    expect(await world.progress.read("run-1")).toBeUndefined();
    // Nothing saved, and a run that was never Groq's: all of it is done here.
    expect(await world.run({ remainder: "apple" })).toMatchObject({ sentSeconds: 0, segments: [{ startMs: 2_000 }] });
    expect(await world.run({ transcriber: "apple" })).toMatchObject({ sentSeconds: 0 });
    expect(world.recognized.slice(1)).toEqual([0, 0]);
  });

  // parity: P18-014
  it("has nothing left to do when a second or less follows Groq's last piece", async () => {
    const world = new World();
    world.local = [spoken(0, "noise")];
    const save = (end: string) => world.progress.save("run-1", { model: "m", plan: [`0.0-${end}`], finishedChunks: 1, sentSeconds: 119, segments: [{ startMs: 0, endMs: 5, text: "all", suspect: true }] });
    await save("119.0");
    expect(await world.run({ remainder: "apple" })).toMatchObject({ sentSeconds: 119, segments: [{ text: "all", suspect: true }] });
    expect(world.recognized).toEqual([]);
    await save("118.9");
    expect(texts(await world.run({ remainder: "apple" }))).toEqual(["all", "noise"]);
  });
});

describe("the voices", () => {
  // parity: P18-032, P18-033
  it("are added whoever wrote the text, and a transcript goes out without them when they cannot be had", async () => {
    const world = new World();
    world.voices = () => Promise.resolve([{ startMs: 0, endMs: 60_000, voice: 7 }]);
    expect(await world.run()).toMatchObject({ segments: [{ voice: 1 }] });
    world.voices = () => Promise.reject(new Error("no models"));
    const report = await world.run();
    expect([report.type, (report.segments as TranscribedLine[])[0]!.voice]).toEqual(["submitMeetingTranscript", undefined]);
  });
});

describe("runs", () => {
  // parity: P17-180, P18-034
  it("that the Host cancelled or replaced report nothing", async () => {
    const world = new World();
    let entered = (): void => {};
    const running = new Promise<void>((resolve) => { entered = resolve; });
    let release = (_turns: VoiceTurn[]): void => {};
    world.voices = () => { entered(); return new Promise((resolve) => { release = resolve; }); };
    const first = world.worker.requested(request());
    const other = world.worker.requested(request({ meetingId: "m_2", runId: "run-2" }));
    await running;
    world.worker.cancelled({ meetingId: "m_2" });
    world.voices = () => Promise.reject(new TranscriptionProblem("failed", "none"));
    const second = world.worker.requested(request({ runId: "run-3" }));
    release([]);
    const timer = setInterval(() => void world.clock.pass(15), 5);
    await Promise.all([first, other, second]).finally(() => clearInterval(timer));
    expect(world.reports.map(({ runId }) => runId)).toEqual(["run-3"]);
    expect(world.openMixes).toBe(0);
  });

  it("keep their pieces when the Host could not be told", async () => {
    const world = new World();
    let isAway = true;
    const worker = new TranscriptionWorker({
      transcriber: { transcribe: () => Promise.resolve({ durationMs: 1, sentSeconds: 0, lines: [] }) }, progress: world.progress, log: silentLog,
      send: () => (isAway ? Promise.reject(new Error("away")) : Promise.resolve()),
    });
    await world.progress.save("run-1", { model: "m", plan: [], finishedChunks: 0, sentSeconds: 0, segments: [] });
    await worker.requested(request());
    expect(await world.progress.read("run-1")).toBeDefined();
    isAway = false;
    await worker.requested(request());
    expect(await world.progress.read("run-1")).toBeUndefined();
  });
});
