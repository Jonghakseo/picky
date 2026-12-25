import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LogFields } from "../log";
import type { VoiceProblem } from "./provider-errors";
import { FakeRecognizer, FakeSecrets, tone } from "./testing/fake-ports";
import type { SeenRequest } from "./testing/fake-speech-server";
import { FakeSpeechServer, readForm } from "./testing/fake-speech-server";
import { runtimeSettings } from "./testing/settings";
import { systemClock } from "./ports";
import type { UploadService } from "./transcription";
import { checkTranscription, OnDeviceTranscriber, UploadTranscriber } from "./transcription";
import { makeTranscriber, uploadService } from "./transcription-services";
import type { VoiceEnvironment, VoiceSettings } from "./voice-settings";
import { transcriptionChoice } from "./voice-settings";

const HINTS = { agentName: "루미", contextTerms: ["Xcode"] };
const KEYS = { GROQ_STT_API_KEY: "gsk_test", OPENAI_STT_API_KEY: "sk-test", AZURE_OPENAI_API_KEY: "azure-test", ELEVENLABS_STT_API_KEY: "el-test" } as const;

let server: FakeSpeechServer;
let logged: { readonly event: string; readonly fields?: LogFields }[];
let billed: number[];

beforeEach(async () => {
  server = await FakeSpeechServer.start();
  server.script = [{ chunks: ['{"text":" 안녕하세요 "}'] }];
  logged = [];
  billed = [];
});
afterEach(() => server.stop());

interface Setup {
  readonly keys?: Readonly<Record<string, string>>;
  readonly environment?: VoiceEnvironment;
  readonly timeoutSeconds?: number;
}

function options({ keys = KEYS, environment = {}, timeoutSeconds }: Setup) {
  return {
    secrets: new FakeSecrets(keys), environment, clock: systemClock, timeoutSeconds,
    log: (event: string, fields?: LogFields) => void logged.push({ event, fields }), language: () => "ko" as const, platform: "darwin" as const, onGroqAudio: (seconds: number) => void billed.push(seconds),
  };
}

/** The service of the settings, with its real path and query, on the fake server. */
function onServer(settings: VoiceSettings, setup: Setup): { readonly service: UploadService; readonly real: URL } {
  const choice = transcriptionChoice(settings, setup.environment);
  if (choice.service === "onDevice") throw new Error("not a network service");
  const service = uploadService(choice, settings, options(setup));
  const real = new URL(service.url);
  return { service: { ...service, url: `${server.url}${real.pathname}${real.search}` }, real };
}

type Heard = { readonly text: string } | { readonly error: VoiceProblem };

async function dictate(changes: Partial<VoiceSettings>, setup: Setup & { readonly audio?: Uint8Array } = {}): Promise<{ readonly heard: Heard; readonly real: URL }> {
  const { service, real } = onServer(runtimeSettings(changes), setup);
  const heard = await new Promise<Heard>((resolve, reject) => {
    new UploadTranscriber(service, options(setup))
      .start(HINTS, { partial: () => {}, final: (text) => resolve({ text }), failed: (error) => resolve({ error: error as VoiceProblem }) })
      .then((session) => {
        expect(session.fallbackSeconds).toBe(12);
        const audio = setup.audio ?? tone(0.5);
        // In two pieces, as a microphone gives them.
        session.append(audio.subarray(0, 640));
        session.append(audio.subarray(640));
        session.finish();
      }, reject);
  });
  return { heard, real };
}

async function problemOf(changes: Partial<VoiceSettings>, setup: Setup = {}): Promise<VoiceProblem> {
  const { heard } = await dictate(changes, setup);
  if (!("error" in heard)) throw new Error(`heard ${heard.text}`);
  return heard.error;
}

function expectWav(request: SeenRequest, audio: Uint8Array): void {
  const { file } = readForm(request);
  expect(file).toMatchObject({ field: "file", filename: "picky-voice.wav", type: "audio/wav" });
  const { data } = file;
  expect([data.toString("ascii", 0, 4), data.toString("ascii", 8, 16), data.readUInt16LE(22), data.readUInt32LE(24), data.readUInt16LE(34)]).toEqual(["RIFF", "WAVEfmt ", 1, 16_000, 16]);
  expect(data.subarray(44).equals(audio)).toBe(true);
}

const KOREAN_PROMPT = /^이 음성은 Picky macOS 앱을 조작하는 한국어\/영어 혼합 명령입니다\.\n[\s\S]*그대로 전사하세요\.\n주요 용어: 루미, Picky, Pickle, Xcode\.$/;

describe("a request", () => {
  // parity: P13-147, P13-150, P13-159, P13-162
  it("to OpenAI has the recording, its model, language and spelling hints", async () => {
    const { heard, real } = await dictate({ sttProvider: "openai", openAISTTPreferredLanguage: "ko" });
    expect(heard).toEqual({ text: "안녕하세요" });
    expect(real.href).toBe("https://api.openai.com/v1/audio/transcriptions");
    const [request] = server.requests;
    expect(request).toMatchObject({ method: "POST", path: "/v1/audio/transcriptions", headers: { authorization: "Bearer sk-test" } });
    expect(readForm(request).fields).toEqual([["model", "gpt-4o-transcribe"], ["language", "ko"], ["prompt", expect.stringMatching(KOREAN_PROMPT)]]);
    expectWav(request, tone(0.5));
  });

  // parity: P13-150
  it("leaves the language to the model unless one is set", async () => {
    await dictate({ sttProvider: "openai", openAISTTModel: "whisper-1" });
    expect(readForm(server.requests[0]).fields.map(([name]) => name)).toEqual(["model", "prompt"]);
  });

  // parity: P20-011
  it("to Groq names the accurate Whisper model for an empty one, and no language for an empty one", async () => {
    await dictate({ sttProvider: "groq", groqSTTModel: "", groqSTTLanguage: "" });
    const fields = Object.fromEntries(readForm(server.requests[0]!).fields);
    expect([fields.model, "language" in fields]).toEqual(["whisper-large-v3", false]);
  });

  // parity: P13-151, P13-152
  it("to Groq uses its own address, key and model, and counts what it bills", async () => {
    const { real } = await dictate({ sttProvider: "groq", groqSTTLanguage: "en" }, { audio: tone(12) });
    expect(real.href).toBe("https://api.groq.com/openai/v1/audio/transcriptions");
    const [request] = server.requests;
    expect(request.headers.authorization).toBe("Bearer gsk_test");
    expect(readForm(request).fields).toEqual([["model", "whisper-large-v3"], ["language", "en"], ["prompt", expect.stringMatching(KOREAN_PROMPT)]]);
    await dictate({ sttProvider: "groq" });
    server.script = [{ status: 500 }];
    await dictate({ sttProvider: "groq" });
    await dictate({ sttProvider: "groq" }, { audio: tone(2, 0.001) });
    // Groq bills ten seconds at least; a failure and a silent press cost nothing.
    expect(billed).toEqual([12, 10]);
  });

  // parity: P13-153, P20-010
  it("to ElevenLabs has no hints", async () => {
    const { real } = await dictate({ sttProvider: "elevenLabs", elevenLabsSTTLanguage: "ko" });
    expect(real.href).toBe("https://api.elevenlabs.io/v1/speech-to-text");
    const [request] = server.requests;
    expect(request).toMatchObject({ method: "POST", headers: { "xi-api-key": "el-test" } });
    expect(request.headers.authorization).toBeUndefined();
    expect(readForm(request).fields).toEqual([["model_id", "scribe_v2"], ["language_code", "ko"]]);
    expectWav(request, tone(0.5));
  });

  // parity: P13-154, P20-008
  it("to Azure goes to the deployment of the pasted address and names no model", async () => {
    const azureOpenAIEndpoint = "https://res.openai.azure.com/openai/deployments/whisper-stt/audio/transcriptions?api-version=2024-02-01";
    const { real } = await dictate({ sttProvider: "azure", azureOpenAIEndpoint, azureSTTPreferredLanguage: "ko" });
    expect(real.href).toBe(azureOpenAIEndpoint);
    const [request] = server.requests;
    expect(request).toMatchObject({ method: "POST", path: "/openai/deployments/whisper-stt/audio/transcriptions?api-version=2024-02-01", headers: { "api-key": "azure-test" } });
    expect(readForm(request).fields).toEqual([["language", "ko"], ["prompt", expect.stringMatching(KOREAN_PROMPT)]]);
    expectWav(request, tone(0.5));
  });

  // parity: P13-160, P13-161, P20-014
  it("keeps the agent's name when screen terms are off", async () => {
    await dictate({ sttProvider: "openai", sttIncludesContextTerms: false });
    expect(readForm(server.requests[0]).fields.at(-1)?.[1]).toMatch(/주요 용어: 루미, Picky, Pickle\.$/);
  });
});

describe("a key", () => {
  // parity: P13-151, P13-163
  it("is read for every request, from Settings first and then from the environment", async () => {
    await dictate({ sttProvider: "groq" }, { environment: { GROQ_API_KEY: "from-env" } });
    await dictate({ sttProvider: "groq" }, { keys: {}, environment: { GROQ_API_KEY: " from-env " } });
    expect(server.requests.map(({ headers }) => headers.authorization)).toEqual(["Bearer gsk_test", "Bearer from-env"]);
  });

  it("that is missing is told before anything is recorded or sent", async () => {
    await expect(dictate({ sttProvider: "groq" }, { keys: {} })).rejects.toMatchObject({ code: "notConfigured", message: "Groq speech recognition is missing: api key." });
    await expect(dictate({ sttProvider: "elevenLabs" }, { keys: {} })).rejects.toThrow("ElevenLabs transcription provider is missing: api key.");
    expect(server.requests).toEqual([]);
  });

  it("never reaches the log", async () => {
    await dictate({ sttProvider: "openai" });
    server.script = [{ status: 401, chunks: ['{"error":"Incorrect API key provided: sk-test"}'] }];
    await dictate({ sttProvider: "openai" });
    expect(JSON.stringify(logged)).not.toContain("sk-test");
    expect(logged.map(({ event }) => event)).toEqual(["sttRequestStarted", "sttRequestFinished", "sttRequestStarted", "sttRequestFailed"]);
  });

  // parity: P13-154
  it("does not help an Azure address without a deployment", async () => {
    const transcriber = makeTranscriber(runtimeSettings({ sttProvider: "azure", azureOpenAIEndpoint: "https://res.openai.azure.com" }), new FakeRecognizer(), options({}));
    const start = transcriber.start(HINTS, { partial: () => {}, final: () => {}, failed: () => {} });
    await expect(start).rejects.toThrow("Azure OpenAI audio provider is missing: deployment name, api version.");
  });
});

describe("silence", () => {
  // parity: P13-148
  it("is not sent and counts as nothing said, whatever the service", async () => {
    const azureOpenAIEndpoint = "https://res.openai.azure.com/openai/deployments/a/audio/transcriptions?api-version=1";
    for (const sttProvider of ["groq", "openai", "azure", "elevenLabs"] as const) {
      expect((await dictate({ sttProvider, azureOpenAIEndpoint }, { audio: tone(1.5, 0.001) })).heard).toEqual({ text: "" });
    }
    expect(server.requests).toEqual([]);
  });

  // parity: P13-149
  it.each([["시청해 주셔서 감사합니다!", ""], ["영상 끝에 시청해주셔서 감사합니다 문구를 넣어 줘", "영상 끝에 시청해주셔서 감사합니다 문구를 넣어 줘"]])("that the model turns into %s becomes %j", async (text, kept) => {
    server.script = [{ chunks: [JSON.stringify({ text })] }];
    expect((await dictate({ sttProvider: "groq" })).heard).toEqual({ text: kept });
  });

  it("without a single frame is a failure", async () => {
    const { heard } = await dictate({ sttProvider: "elevenLabs" }, { audio: new Uint8Array() });
    expect(heard).toMatchObject({ error: { code: "noAudio", message: "No audio was captured for ElevenLabs transcription." } });
  });
});

describe("a failure", () => {
  // parity: P13-156
  it("for the usage limit names the service and the wait, and is not tried again", async () => {
    const body = "Rate limit reached in organization `org_01abc` on requests per day (RPD): Limit 100. Please try again in 2m59.5s.";
    server.script = [{ status: 429, headers: { "retry-after": "170", "x-ratelimit-remaining-requests": "0" }, chunks: [body] }];
    const { message, code } = await problemOf({ sttProvider: "groq" });
    expect(code).toBe("rateLimited");
    expect(message).toMatch(/^Groq 음성 인식 사용 한도에 도달해 입력하지 못했어요\. 약 3분 뒤/);
    expect(message).not.toContain("org_01abc");
    expect(logged.at(-1)).toMatchObject({ event: "sttRequestFailed", fields: { provider: "groq", status: 429, limit: "rpd", retryAfter: 170, rateLimit: "remaining-requests=0" } });
    expect(server.requests).toHaveLength(1);
  });

  // parity: P13-157
  it("of another kind has the number and a short, redacted answer", async () => {
    server.script = [{ status: 401, chunks: [`{"apiKey":"leaked", "detail":"${"x".repeat(300)}"}`] }];
    const { message } = await problemOf({ sttProvider: "elevenLabs" });
    expect(message).toMatch(/^ElevenLabs request failed with HTTP 401: \{<redacted>, "detail":"x+…$/);
    expect(message.length).toBeLessThan(260);
    server.script = [{ status: 500 }];
    const azureOpenAIEndpoint = "https://res.openai.azure.com/openai/deployments/a/audio/transcriptions?api-version=1";
    expect((await problemOf({ sttProvider: "azure", azureOpenAIEndpoint })).message).toBe("Azure OpenAI request failed with HTTP 500.");
  });

  // parity: P13-147
  it("is a service that says nothing for too long", async () => {
    server.script = [{ ending: "hold" }];
    expect(await problemOf({ sttProvider: "openai" }, { timeoutSeconds: 0.1 })).toMatchObject({ code: "timeout" });
    server.script = [{ chunks: ['{"te'], ending: "stall" }];
    expect(await problemOf({ sttProvider: "openai" }, { timeoutSeconds: 0.1 })).toMatchObject({ code: "timeout" });
  });

  it("is not one that is slow but keeps sending", async () => {
    server.script = [{ chunks: [...'{"text":"느린 답"}'], ending: "slow" }];
    const { heard } = await dictate({ sttProvider: "openai" }, { timeoutSeconds: 0.4 });
    expect(heard).toEqual({ text: "느린 답" });
  });

  it("is a broken connection or an answer without text", async () => {
    server.script = [{ chunks: ['{"te'], ending: "break" }];
    expect(await problemOf({ sttProvider: "openai" })).toMatchObject({ code: "network" });
    for (const answer of ["<html>", "{}", "null"]) {
      server.script = [{ chunks: [answer] }];
      expect(await problemOf({ sttProvider: "openai" })).toMatchObject({ code: "unreadable" });
    }
  });
});

it("hears nothing of a request that was cancelled", async () => {
  server.script = [{ ending: "hold" }];
  const { service } = onServer(runtimeSettings({ sttProvider: "openai" }), {});
  const told: string[] = [];
  const session = await new UploadTranscriber(service, options({})).start(HINTS, { partial: () => told.push("partial"), final: () => told.push("final"), failed: () => told.push("failed") });
  session.append(tone(0.5));
  session.finish();
  await expect.poll(() => server.heldCount).toBe(1);
  session.cancel();
  await expect.poll(() => server.open).toBe(0);
  server.releaseLatest();
  await new Promise((resolve) => { setTimeout(resolve, 30); });
  expect(told).toEqual([]);
});

describe("checking the connection", () => {
  // parity: P13-158
  it.each([
    [{ chunks: ['{"text":""}'] }, { result: "connected", milliseconds: expect.any(Number) }],
    [{ status: 401 }, { result: "invalidKey" }],
    [{ status: 403 }, { result: "invalidKey" }],
    [{ status: 429 }, { result: "rateLimited" }],
    [{ status: 500 }, { result: "failed", status: 500 }],
    [{ ending: "break" as const, status: 200 }, { result: "failed" }],
  ])("answers %j with %j", async (answer, result) => {
    server.script = [answer];
    const { service } = onServer(runtimeSettings({ sttProvider: "groq", groqSTTLanguage: "ko" }), {});
    expect(await checkTranscription(service, options({}), new AbortController().signal)).toEqual(result);
    const { fields, file } = readForm(server.requests[0]);
    expect(fields).toEqual([["model", "whisper-large-v3"]]);
    // One second of silence.
    expect(file.data.subarray(44).equals(Buffer.alloc(32_000))).toBe(true);
  });

  it("without a key asks nobody", async () => {
    const { service } = onServer(runtimeSettings({ sttProvider: "groq" }), {});
    expect(await checkTranscription(service, options({ keys: {} }), new AbortController().signal)).toEqual({ result: "invalidKey" });
    expect(server.requests).toEqual([]);
  });
});

describe("the engine on this computer", () => {
  async function listen() {
    const recognizer = new FakeRecognizer();
    const told: (readonly [string, string])[] = [];
    const session = await new OnDeviceTranscriber(recognizer).start(HINTS, { partial: (text) => told.push(["partial", text]), final: (text) => told.push(["final", text]), failed: ({ message }) => told.push(["failed", message]) });
    return { listener: recognizer.listener!, recognizer, session, told };
  }

  it("hears the words while they are spoken, with the hints", async () => {
    const { recognizer, session, listener, told } = await listen();
    session.append(tone(0.1));
    listener.partial("설정");
    listener.partial("설정 열어");
    session.finish();
    listener.final("설정 열어 줘");
    expect(recognizer).toMatchObject({ heardBytes: 3_200, hints: ["루미", "Xcode"], isFinishing: true });
    expect(told).toEqual([["partial", "설정"], ["partial", "설정 열어"], ["final", "설정 열어 줘"]]);
    expect(session.fallbackSeconds).toBe(1.8);
  });

  // parity: P13-142, P20-143
  it("that breaks off after the release still gives what it had understood", async () => {
    const { session, listener, told } = await listen();
    listener.partial("설정 열어");
    listener.partial("  ");
    session.finish();
    listener.failed("engine lost");
    expect(told.at(-1)).toEqual(["final", "설정 열어"]);
  });

  it("that breaks off while listening, or without a word, fails", async () => {
    const early = await listen();
    early.listener.partial("설정");
    early.listener.failed("engine lost");
    expect(early.told.at(-1)).toEqual(["failed", "engine lost"]);
    const empty = await listen();
    empty.session.finish();
    empty.listener.failed("engine lost");
    expect(empty.told).toEqual([["failed", "engine lost"]]);
  });
});
