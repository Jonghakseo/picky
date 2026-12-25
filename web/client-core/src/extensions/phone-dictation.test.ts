/** `PickyRemoteProtocolTests` (readiness) and `PickyRemoteHubTests` (dictation), on client-core's side: which service writes a phone's recording down. */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { HostCommand } from "../host/host-client";
import { silentLog } from "../log";
import { fakeHost, listed, settled, startCore } from "../testing/core-page";
import { FakeShell } from "../testing/fake-shell";
import { until } from "../testing/fake-host";
import { systemClock, type Clock } from "../voice/ports";
import { wavFile } from "../voice/speech-audio";
import { FakeClock } from "../voice/testing/fake-clock";
import { FakeRecognizer, FakeSecrets, tone } from "../voice/testing/fake-ports";
import { FakeSpeechServer, readForm } from "../voice/testing/fake-speech-server";
import { runtimeSettings } from "../voice/testing/settings";
import type { VoiceSettings } from "../voice/voice-settings";
import type { VoiceLanguage } from "../voice/voice-text";
import { PhoneDictation } from "./phone-dictation";

let server: FakeSpeechServer;
let folder: string;
let settings: VoiceSettings;
let keys: Record<string, string>;
let sent: HostCommand[];
let billed: number[];
let recognizer: FakeRecognizer | undefined;
let decoded: string[];
let clock: Clock;
let language: VoiceLanguage;
let isDamaged: boolean;
let dictation: PhoneDictation;

beforeEach(async () => {
  server = await FakeSpeechServer.start();
  server.script = [{ chunks: ['{"text":" Ship it on Friday "}'] }];
  folder = await mkdtemp(join(tmpdir(), "picky-phone-dictation-"));
  settings = runtimeSettings({ sttProvider: "openai", openAISTTBaseURL: server.url, openAISTTModel: "gpt-4o-transcribe" });
  keys = { OPENAI_STT_API_KEY: "sk-test" };
  [sent, billed, decoded, recognizer] = [[], [], [], undefined];
  [clock, language, isDamaged] = [systemClock, "en", false];
  dictation = new PhoneDictation({
    settings: () => settings, hasKey: (account) => account in keys, secrets: { read: (account) => new FakeSecrets(keys).read(account) }, environment: {}, clock: { now: () => clock.now(), date: () => clock.date(), after: (seconds, run) => clock.after(seconds, run) }, language: () => language, agentName: () => "Lumi",
    onDevice: () => recognizer && { recognizer, files: { decode: async (path) => { decoded.push(path); if (isDamaged) throw new Error("0xC00D36C4"); return tone(0.5); } } },
    onGroqAudio: (seconds) => billed.push(seconds), send: (command) => sent.push(command), log: silentLog,
  });
});
afterEach(async () => {
  await server.stop();
  await rm(folder, { recursive: true, force: true });
});

const reports = () => sent.filter(({ type }) => type === "reportRemoteDictation").map(({ readiness }) => readiness);
/** A phone's recording, up to the answer the Host gets. */
async function record(bytes: Uint8Array, mime: string): Promise<{ filePath: string; outcome: unknown }> {
  const filePath = join(folder, "recording");
  await writeFile(filePath, bytes);
  dictation.receive({ type: "remoteDictationRequested", requestId: "d1", filePath, mime });
  await until("it was answered", () => sent.some(({ type }) => type === "answerRemoteDictation") || recognizer?.listener !== undefined);
  recognizer?.listener?.final("Said here");
  await until("the answer", () => sent.some(({ type }) => type === "answerRemoteDictation"));
  const answer = sent.find(({ type }) => type === "answerRemoteDictation")!;
  expect(answer.requestId).toBe("d1");
  return { filePath, outcome: answer.outcome };
}

// parity: P24-045
it("says whether the chosen service could do it, once per change, and only to a Host that runs remote access", () => {
  dictation.refresh();
  expect(reports()).toEqual([]);
  dictation.served();
  dictation.refresh();
  expect(reports()).toEqual(["ready"]);
  keys = {};
  dictation.refresh();
  settings = runtimeSettings({ sttProvider: "azure", azureOpenAIEndpoint: "https://a.openai.azure.com" });
  keys = { AZURE_OPENAI_API_KEY: "k" };
  dictation.refresh();
  // The recognizer of this computer: there is none without the helper, and nobody is asked for anything.
  settings = runtimeSettings({ sttProvider: "local" });
  dictation.refresh();
  recognizer = new FakeRecognizer();
  dictation.refresh();
  expect(reports()).toEqual(["ready", "macService", "macUnavailable", "ready"]);
  dictation.disconnected();
  dictation.served();
  expect(reports()).toHaveLength(5);
});

// parity: P24-044
it("sends the recording as the phone made it, with the settings' model and the agent's name", async () => {
  const { outcome } = await record(Buffer.from("aac"), "audio/mp4");
  expect(outcome).toEqual({ ok: true, text: "Ship it on Friday" });
  const { file, fields } = readForm(server.requests[0]!);
  expect([file.filename, file.type, file.data.toString()]).toEqual(["picky-voice.m4a", "audio/mp4", "aac"]);
  expect(JSON.stringify(fields)).toMatch(/gpt-4o-transcribe.*Lumi/);
});

it("counts what Groq bills for it", async () => {
  settings = runtimeSettings({ sttProvider: "groq" });
  keys = { GROQ_STT_API_KEY: "gsk" };
  const real = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: RequestInit) => real(server.url, init)) as typeof fetch;
  try {
    await record(Buffer.alloc(16_000 * 42), "audio/mp4");
  } finally {
    globalThis.fetch = real;
  }
  expect(billed).toEqual([42]);
});

// parity: P24-044
it("lets this computer's recognizer hear it, a WAV as it is and any other through the helper", async () => {
  settings = runtimeSettings({ sttProvider: "local" });
  recognizer = new FakeRecognizer();
  expect((await record(wavFile(tone(0.5)), "audio/wav")).outcome).toEqual({ ok: true, text: "Said here" });
  expect(decoded).toEqual([]);
  sent = [];
  recognizer = new FakeRecognizer();
  const { filePath } = await record(Buffer.from("aac"), "audio/mp4");
  expect(decoded).toEqual([filePath]);
});

it.each<[string, () => { bytes: Uint8Array; mime: string }, object]>([
  ["a silent recording is not sent", () => ({ bytes: wavFile(new Uint8Array(32_000)), mime: "audio/wav" }), { ok: false, code: "noSpeech" }],
  ["words a model makes up for silence", () => { server.script = [{ chunks: ['{"text":"Thank you for watching."}'] }]; return { bytes: Buffer.from("aac"), mime: "audio/mp4" }; }, { ok: false, code: "noSpeech" }],
  ["no key", () => { keys = {}; return { bytes: Buffer.from("aac"), mime: "audio/mp4" }; }, { ok: false, code: "macService" }],
  ["a refusal of the service", () => { server.script = [{ status: 500, chunks: ["no"] }]; return { bytes: Buffer.from("aac"), mime: "audio/mp4" }; }, { ok: false, code: "failed" }],
  ["a kind of file nobody knows", () => ({ bytes: Buffer.from("x"), mime: "video/x" }), { ok: false, code: "failed" }],
])("answers with a reason the phone knows: %s", async (_case, prepare, expected) => {
  const { bytes, mime } = prepare();
  expect((await record(bytes, mime)).outcome).toMatchObject(expected);
});

// parity: P24-047
it.each<[VoiceLanguage, string, string, string]>([
  ["en", "No speech detected. Try speaking again.", "The recording couldn't be read. Record again.", "Transcription took too long and stopped. Try a shorter recording."],
  ["ko", "음성이 감지되지 않았어요. 다시 말해 주세요.", "녹음 파일을 읽지 못했어요. 다시 녹음해 주세요.", "받아쓰기가 너무 오래 걸려 멈췄어요. 더 짧게 녹음해 다시 시도해 주세요."],
])("tells the phone in the app's language (%s) that nothing was said, that it cannot be read, or that it took over two minutes", async (spoken, noSpeech, unreadable, tooLong) => {
  language = spoken;
  expect((await record(wavFile(new Uint8Array(32_000)), "audio/wav")).outcome).toEqual({ ok: false, code: "noSpeech", message: noSpeech });
  sent = [];
  settings = runtimeSettings({ sttProvider: "local" });
  isDamaged = true;
  recognizer = new FakeRecognizer();
  expect((await record(Buffer.from("aac"), "audio/mp4")).outcome).toEqual({ ok: false, code: "failed", message: unreadable });

  sent = [];
  const time = new FakeClock();
  clock = time;
  const silent = new FakeRecognizer();
  recognizer = silent;
  const filePath = join(folder, "long");
  await writeFile(filePath, wavFile(tone(0.5)));
  dictation.receive({ type: "remoteDictationRequested", requestId: "d2", filePath, mime: "audio/wav" });
  await until("the recognizer has it all", () => silent.isFinishing);
  await time.passTo(119);
  expect(sent).toEqual([]);
  await time.passTo(120);
  await until("the answer", () => sent.length > 0);
  expect(sent).toEqual([{ type: "answerRemoteDictation", requestId: "d2", outcome: { ok: false, code: "failed", message: tooLong } }]);
});

// Not as on the Mac (contracts/windows-parity/differences.jsonl): P24-046
it("asks the user of this computer for nothing, whatever the phone sends and the system allows", async () => {
  const host = await fakeHost();
  const shell = new FakeShell();
  shell.allowed = [{ id: "microphone", isGranted: false }];
  const page = startCore(host, { shell, presenter: { onUnacknowledged: () => {} } });
  await listed(page);
  host.broadcast({ type: "remoteDictationRequested", requestId: "d1", filePath: join(folder, "none"), mime: "audio/mp4" });
  await until("it is answered", () => host.commandsOf("answerRemoteDictation").length === 1);
  await settled(page);
  expect(host.commandsOf("answerRemoteDictation")).toMatchObject([{ requestId: "d1", outcome: { ok: false } }]);
  expect([shell.calls, shell.notices]).toEqual([[], []]);
});
