import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { connectionInfoPath } from "@src/connection-info-store";
import type { LogFields } from "../log";
import { edgeEndpoint, EdgeVoice, listEdgeVoices, readEdgeEndpoint } from "./edge-voice";
import { Player } from "./player";
import { systemClock } from "./ports";
import { makeSpeechVoice, speechRequest } from "./speech-services";
import type { SpeechListener, SpeechVoice } from "./speech-voice";
import { FallbackVoice, SilentVoice, SystemVoice } from "./speech-voice";
import { StreamedVoice } from "./streamed-voice";
import { FakeClock, settle } from "./testing/fake-clock";
import { FakePlayback, FakeSecrets, FakeSystemVoice } from "./testing/fake-ports";
import { FakeSpeechServer } from "./testing/fake-speech-server";
import { FakeVoice } from "./testing/fake-voice";
import { runtimeSettings } from "./testing/settings";
import type { VoiceSettings } from "./voice-settings";

let server: FakeSpeechServer;
let playback: FakePlayback;
let systemVoice: FakeSystemVoice;
let clock: FakeClock;
let said: boolean[];
let logged: { readonly event: string; readonly fields?: LogFields }[];
let log: (event: string, fields?: LogFields) => void;
let listener: SpeechListener;

beforeEach(async () => {
  server = await FakeSpeechServer.start();
  playback = new FakePlayback();
  systemVoice = new FakeSystemVoice();
  clock = new FakeClock();
  // Its own for every test: a download that one leaves behind must not write into the next.
  const [saidNow, loggedNow]: [typeof said, typeof logged] = [[], []];
  [said, logged] = [saidNow, loggedNow];
  log = (event, fields) => void loggedNow.push({ event, fields });
  listener = { over: (isSaid) => void saidNow.push(isSaid), started: (service) => log("heard", { service }) };
});
afterEach(() => server.stop());

const ELEVEN: Partial<VoiceSettings> = { ttsProvider: "elevenLabs", elevenLabsTTSVoiceID: "voice-ko" };
const KEYS = { ELEVENLABS_TTS_API_KEY: "el-test", OPENAI_TTS_API_KEY: "sk-test", AZURE_OPENAI_TTS_API_KEY: "azure-test" };

function pcm(size: number, offset = 0): Buffer {
  return Buffer.from(Array.from({ length: size }, (_, index) => (index + offset) % 256));
}

/** The factory's voice. Services without an address of their own in Settings get the fake server's by the environment. */
function voiceOf(changes: Partial<VoiceSettings>, keys: Readonly<Record<string, string>> = KEYS): SpeechVoice {
  const settings = { openAITTSBaseURL: server.url, elevenLabsTTSBaseURL: server.url, azureOpenAITTSEndpoint: `${server.url}/openai/deployments/tts/audio/speech?api-version=2025-04-01-preview` };
  return makeSpeechVoice(runtimeSettings({ ...settings, ...changes }), {
    secrets: new FakeSecrets(keys), environment: {}, player: new Player(playback), systemVoice, clock, log,
    edgeEndpoint: async () => ({ base: new URL(server.url), token: "daemon-token" }),
  });
}

const sentTexts = (): string[] => server.requests.map(({ body }) => (JSON.parse(body.toString("utf8")) as { text: string }).text);
const isEnded = () => expect.poll(() => playback.last?.isEnded).toBe(true);

describe("a sentence's request", () => {
  // parity: P13-135
  it("to OpenAI asks for raw samples", async () => {
    server.script = [{ chunks: [pcm(480)] }];
    expect(voiceOf({ ttsProvider: "openai", openAITTSVoice: "coral" }).speak(" 오픈에이아이 문장 ", listener)).toBe(true);
    await isEnded();
    const [request] = server.requests;
    expect(request).toMatchObject({ method: "POST", path: "/v1/audio/speech", headers: { authorization: "Bearer sk-test", "content-type": "application/json" } });
    expect(JSON.parse(request.body.toString("utf8"))).toEqual({ model: "gpt-4o-mini-tts", input: "오픈에이아이 문장", voice: "coral", response_format: "pcm" });
    expect(playback.last?.format).toEqual({ encoding: "pcm16", sampleRate: 24_000 });
  });

  // parity: P13-136, P14-009
  it("to Azure goes to the deployment, which is also the model", async () => {
    server.script = [{ chunks: [pcm(480)] }];
    voiceOf({ ttsProvider: "azure" }).speak("애저 문장", listener);
    await isEnded();
    const [request] = server.requests;
    expect(request).toMatchObject({ method: "POST", path: "/openai/deployments/tts/audio/speech?api-version=2025-04-01-preview", headers: { "api-key": "azure-test", "content-type": "application/json" } });
    expect(JSON.parse(request.body.toString("utf8"))).toEqual({ model: "tts", input: "애저 문장", voice: "nova", response_format: "pcm" });
  });

  // parity: P13-137, P13-138, P14-010
  it("to ElevenLabs uses speech for most models and dialogue for v4", async () => {
    server.script = [{ chunks: [pcm(480)] }];
    voiceOf({ ...ELEVEN, elevenLabsTTSModel: "eleven_turbo_v2" }).speak("안녕하세요", listener);
    await isEnded();
    voiceOf({ ...ELEVEN, elevenLabsTTSModel: " eleven_v4 ", elevenLabsTTSOutputFormat: "pcm_16000" }).speak("안녕하세요", listener);
    await expect.poll(() => server.requests).toHaveLength(2);
    const [speech, dialogue] = server.requests;
    expect(speech).toMatchObject({ method: "POST", path: "/v1/text-to-speech/voice-ko/stream?output_format=pcm_24000", headers: { "xi-api-key": "el-test", "content-type": "application/json" } });
    expect(JSON.parse(speech.body.toString("utf8"))).toEqual({ text: "안녕하세요", model_id: "eleven_flash_v2_5" });
    expect(dialogue).toMatchObject({ path: "/v1/text-to-dialogue/stream?output_format=pcm_16000" });
    expect(JSON.parse(dialogue.body.toString("utf8"))).toEqual({ inputs: [{ text: "안녕하세요", voice_id: "voice-ko" }], model_id: "eleven_v4" });
    expect(playback.last?.format).toEqual({ encoding: "pcm16", sampleRate: 16_000 });
  });

  it("carries the instructions of the environment", () => {
    const base = new URL("https://api.openai.com");
    const { body } = speechRequest({ service: "openai", base, model: "m", voice: "v", instructions: "차분하게", key: { accounts: [] } }, "k", "x");
    expect(JSON.parse(String(body))).toMatchObject({ instructions: "차분하게" });
  });

  // parity: P14-008
  it("falls back to the key of the speech recognition", async () => {
    server.script = [{ chunks: [pcm(480)] }];
    voiceOf(ELEVEN, { ELEVENLABS_STT_API_KEY: "shared" }).speak("하나", listener);
    await isEnded();
    expect(server.requests[0].headers["xi-api-key"]).toBe("shared");
  });
});

describe("a streamed sentence", () => {
  // parity: P14-020, P14-021, P14-022
  it("is heard from its first piece, whole, and ends when the last sample was heard", async () => {
    const [first, second] = [pcm(3_001), pcm(1_999, 7)];
    server.script = [{ chunks: [first, second] }];
    voiceOf(ELEVEN).speak("첫 문장입니다.", listener);
    await isEnded();
    expect(playback.last?.data.equals(Buffer.concat([first, second]))).toBe(true);
    expect(said).toEqual([]);
    playback.drain();
    expect(said).toEqual([true]);
    expect(logged).toEqual([{ event: "heard", fields: { service: "elevenlabs" } }]);
  });

  it("starts while the rest still downloads", async () => {
    server.script = [{ chunks: [pcm(2_400)], ending: "stall" }];
    const voice = voiceOf(ELEVEN);
    voice.speak("긴 문장", listener);
    await expect.poll(() => playback.last?.data.length).toBe(2_400);
    expect(playback.last?.isEnded).toBe(false);
    voice.stop();
  });

  // parity: P14-004, P14-023, P13-125
  it("that fails before any sound is said by the system voice", async () => {
    server.script = [{ status: 401, chunks: ['{"detail":"invalid key"}'] }];
    voiceOf(ELEVEN).speak("안녕하세요.", listener);
    await expect.poll(() => logged.length).toBe(1);
    await clock.pass(0.5);
    expect(systemVoice.said).toEqual(["안녕하세요."]);
    playback.drain();
    expect(said).toEqual([true]);
    expect(logged[0]).toMatchObject({ event: "ttsRequestFailed", fields: { provider: "elevenlabs", status: 401, isHeard: false } });
  });

  // parity: P13-139
  it("without a key is said by the system voice, and nothing is sent", async () => {
    voiceOf(ELEVEN, {}).speak("열쇠가 없어요", listener);
    await settle();
    await clock.pass(0.5);
    expect(systemVoice.said).toEqual(["열쇠가 없어요"]);
    expect(server.requests).toEqual([]);
  });

  // parity: P14-024
  it("without an output is given to the other voice", async () => {
    server.script = [{ chunks: [pcm(4_800)] }];
    playback.refuses = true;
    voiceOf(ELEVEN).speak("출력 장치가 없어요.", listener);
    await settle();
    await clock.pass(0.5);
    expect(systemVoice.said).toEqual(["출력 장치가 없어요."]);
  });

  // parity: P14-023
  it("that breaks off later plays what came and is not repeated", async () => {
    server.script = [{ chunks: [pcm(4_800)], ending: "break" }];
    voiceOf(ELEVEN).speak("긴 문장이 중간에 끊깁니다.", listener);
    await isEnded();
    playback.drain();
    expect(said).toEqual([true]);
    expect(playback.last?.data).toHaveLength(4_800);
    expect(systemVoice.said).toEqual([]);
  });

  // parity: P14-029
  it("whose sound the device dropped counts as said", async () => {
    server.script = [{ chunks: [pcm(4_800)] }];
    voiceOf(ELEVEN).speak("장치가 바뀌었어요", listener);
    await isEnded();
    playback.emit({ type: "cut", id: playback.last?.id ?? "", playedMs: 40 });
    expect([said, systemVoice.said]).toEqual([[true], []]);
  });

  // parity: P14-006
  it("does not end with the sound of the one before", async () => {
    server.script = [{ chunks: [pcm(480)] }];
    const voice = voiceOf(ELEVEN);
    voice.speak("하나", listener);
    await isEnded();
    const [{ id }] = playback.sounds;
    voice.speak("둘", listener);
    playback.emit({ type: "drained", id });
    expect(said).toEqual([]);
  });

  // parity: P14-026
  it("is asked for again when the service is busy, twice at most", async () => {
    server.script = [{ status: 429 }, { status: 429 }, { chunks: [pcm(480)] }];
    voiceOf(ELEVEN).speak("잠시 붐비는 중", listener);
    await expect.poll(() => logged.length).toBe(1);
    await clock.pass(0.39);
    expect(server.requests).toHaveLength(1);
    await clock.pass(0.01);
    await expect.poll(() => logged.length).toBe(2);
    await clock.pass(1.2);
    await isEnded();
    expect([server.requests.length, systemVoice.said]).toEqual([3, []]);

    server.script = [{ status: 429 }];
    voiceOf(ELEVEN).speak("계속 붐비는 중", listener);
    for (const failures of [3, 4]) {
      await expect.poll(() => logged.filter(({ event }) => event === "ttsRequestRetried").length).toBe(failures);
      await clock.pass(1.2);
    }
    await expect.poll(() => logged.map(({ event }) => event)).toContain("ttsRequestFailed");
    expect(server.requests).toHaveLength(6);
  });

  // parity: P14-028
  it("stops at once and says nothing about it", async () => {
    server.script = [{ chunks: [pcm(4_800)], ending: "stall" }];
    const voice = voiceOf(ELEVEN);
    voice.speak("멈출 문장", listener);
    voice.prefetch("다음");
    await expect.poll(() => server.requests.length).toBe(2);
    await expect.poll(() => playback.last?.data.length).toBe(4_800);
    voice.stop();
    expect(playback.last?.isStopped).toBe(true);
    await expect.poll(() => server.open).toBe(0);
    expect(said).toEqual([]);
  });
});

describe("the sentences that wait", () => {
  // parity: P14-025
  it("are fetched in the reply's order, never more than two requests at once", async () => {
    server.script = [{ chunks: [pcm(4_800)], ending: "hold" }];
    const voice = voiceOf(ELEVEN);
    const sentences = [1, 2, 3, 4, 5, 6].map((number) => `${number}번째 문장입니다.`);
    voice.speak(sentences[0], listener);
    await expect.poll(() => server.heldCount).toBe(1);
    for (const sentence of sentences.slice(1)) voice.prefetch(sentence);
    for (let count = 2; count <= sentences.length; count += 1) {
      await expect.poll(() => server.heldCount).toBe(2);
      expect(sentTexts()).toEqual(sentences.slice(0, count));
      server.releaseLatest();
    }
    server.releaseLatest();
    await isEnded();
    for (const sentence of sentences.slice(1)) {
      playback.drain();
      voice.speak(sentence, listener);
      await isEnded();
    }
    playback.drain();
    expect([sentTexts(), server.mostOpen, said]).toEqual([sentences, 2, sentences.map(() => true)]);
    expect(playback.sounds.every(({ data }) => data.equals(pcm(4_800)))).toBe(true);
  });

  it("are at most sixteen", async () => {
    server.script = [{ chunks: [pcm(48)] }];
    const voice = voiceOf(ELEVEN);
    for (let number = 1; number <= 20; number += 1) voice.prefetch(`${number}`);
    await expect.poll(() => server.requests.length).toBe(16);
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    expect(server.requests).toHaveLength(16);
  });

  // parity: P14-027
  it("are asked for again after a failure, and dropped when the reply skips them", async () => {
    server.script = [{ status: 500 }, { chunks: [pcm(480)] }];
    const voice = voiceOf(ELEVEN);
    for (const text of ["하나", "둘", "셋"]) voice.prefetch(text);
    await expect.poll(() => server.requests.length).toBe(3);
    await expect.poll(() => server.open).toBe(0);
    voice.speak("하나", listener);
    await isEnded();
    expect(sentTexts()).toEqual(["하나", "둘", "셋", "하나"]);
    voice.speak("셋", listener);
    await isEnded();
    voice.speak("둘", listener);
    await isEnded();
    expect(sentTexts().slice(4)).toEqual(["둘"]);
  });
});

describe("the voice of the settings", () => {
  // parity: P14-003
  it("is the system's for the system and for Groq, which cannot speak", async () => {
    for (const ttsProvider of ["local", "groq"] as const) expect(voiceOf({ ttsProvider })).toBeInstanceOf(SystemVoice);
  });

  // parity: P14-001, P13-122, P20-005
  it("is silent when replies are not read aloud, whatever the service", () => {
    expect(voiceOf({ ...ELEVEN, ttsEnabled: false })).toBeInstanceOf(SilentVoice);
  });

  // parity: P14-007, P13-123, P20-006
  it("sends no paid request while the output is muted, if the user wants that", async () => {
    server.script = [{ chunks: [pcm(480)] }];
    const voice = voiceOf({ ...ELEVEN, ttsSkipWhileMuted: true });
    playback.isMuted = true;
    voice.prefetch("둘째 문장");
    voice.speak("첫 문장", listener);
    await clock.pass(2.5);
    expect([server.requests.length, systemVoice.said, said]).toEqual([0, [], [true]]);
    // Audible again from the next sentence on.
    playback.isMuted = false;
    voice.speak("둘째 문장", listener);
    await isEnded();
    expect(sentTexts()).toEqual(["둘째 문장"]);
  });

  // parity: P14-007
  it("goes on paying while muted without that setting", async () => {
    server.script = [{ chunks: [pcm(480)] }];
    playback.isMuted = true;
    voiceOf(ELEVEN).speak("첫 문장", listener);
    await isEnded();
    expect(server.requests).toHaveLength(1);
  });

  // parity: P14-011, P14-007
  it("asks the daemon for Edge, also while muted", async () => {
    server.script = [{ headers: { "content-type": "audio/mpeg" }, chunks: ["mp3"] }];
    playback.isMuted = true;
    voiceOf({ ttsProvider: "edge", edgeTTSVoice: "en-US-AvaNeural", ttsSkipWhileMuted: true }).speak("Hello", listener);
    await isEnded();
    expect(server.requests[0].path).toBe("/v1/edge-tts/speech");
  });
});

describe("the voices that cost nothing", () => {
  // parity: P14-017, P14-018, P14-019
  it("the system's pauses first, refuses blank text and is replaced at once", async () => {
    const voice = new SystemVoice(systemVoice, new Player(playback), clock);
    expect(voice.speak("  ", listener)).toBe(false);
    voice.speak("하나", listener);
    await clock.pass(0.4);
    voice.speak("둘", listener);
    await clock.pass(0.2);
    expect(playback.sounds).toEqual([]);
    await clock.pass(0.3);
    expect(playback.sounds).toHaveLength(1);
    playback.drain();
    expect(said).toEqual([true]);
    voice.speak("셋", listener);
    voice.stop();
    await clock.pass(1);
    expect(playback.sounds).toHaveLength(1);
  });

  it("the system's tells when no voice can say it", async () => {
    systemVoice.refuses = true;
    new SystemVoice(systemVoice, new Player(playback), clock).speak("하나", listener);
    await settle();
    expect(said).toEqual([false]);
  });

  // parity: P14-002
  it("silence lasts as long as the reading", async () => {
    const voice = new SilentVoice(clock);
    voice.speak("가".repeat(40), listener);
    await clock.pass(3.9);
    expect(said).toEqual([]);
    await clock.pass(0.1);
    expect(said).toEqual([true]);
    voice.speak("짧게", listener);
    voice.stop();
    await clock.pass(10);
    expect(said).toEqual([true]);
  });
});

describe("one voice standing in for another", () => {
  function pair() {
    const [chosen, other] = [new FakeVoice(), new FakeVoice()];
    return { chosen, other, voice: new FallbackVoice(chosen, other) };
  }

  // parity: P14-005, P17-095
  it("keeps the rest of the reply, and the next reply tries the chosen one again", () => {
    const { chosen, other, voice } = pair();
    voice.setReply("reply-1");
    voice.speak("하나", listener);
    chosen.end(false);
    other.end();
    voice.prefetch("셋");
    voice.speak("둘", listener);
    other.end();
    voice.setReply("reply-2");
    voice.speak("넷", listener);
    expect([chosen.spoken, other.spoken, chosen.prefetched, other.prefetched, said]).toEqual([["하나", "넷"], ["하나", "둘"], [], ["셋"], [true, true]]);
  });

  // parity: P14-004
  it("takes over at once when the chosen one refuses, and reports when both do", () => {
    const { chosen, other, voice } = pair();
    chosen.refuses = true;
    expect(voice.speak("하나", listener)).toBe(true);
    other.refuses = true;
    expect(voice.speak("둘", listener)).toBe(false);
    chosen.refuses = false;
    voice.speak("셋", listener);
    chosen.end(false);
    expect(said).toEqual([false]);
  });

  // parity: P14-006
  it("does not take an old sentence's end for the new one's", () => {
    const { chosen, voice } = pair();
    let endFirst = (_: boolean): void => {};
    chosen.speak = (text, { over }) => {
      if (text === "하나") endFirst = over;
      return true;
    };
    voice.speak("하나", listener);
    voice.speak("둘", listener);
    endFirst(true);
    voice.stop();
    endFirst(false);
    expect(said).toEqual([]);
  });

  // parity: P14-013, P14-014
  it("prepares both and speaks by the sentence only if both can", () => {
    const { chosen, other, voice } = pair();
    voice.prefetch("다음");
    voice.warm();
    expect([chosen.prefetched, other.prefetched, chosen.warmed, other.warmed]).toEqual([["다음"], ["다음"], 1, 1]);
    expect(voice.isIncremental).toBe(true);
    other.isIncremental = false;
    expect(voice.isIncremental).toBe(false);
  });
});

describe("Edge", () => {
  const endpoint = async () => ({ base: new URL(server.url), token: "daemon-token" });
  const edge = (): EdgeVoice => new EdgeVoice({ voice: "ko-KR-SunHiNeural", endpoint, player: new Player(playback), clock, log });
  const daemon = { authorization: "Bearer daemon-token", "content-type": "application/json" };

  // parity: P13-127
  it("asks the primary daemon and plays its MP3", async () => {
    server.script = [{ headers: { "content-type": "audio/mpeg" }, chunks: ["mp3 ", "bytes"] }];
    edge().speak(" 안녕하세요 ", listener);
    await isEnded();
    const [request] = server.requests;
    expect(request).toMatchObject({ method: "POST", path: "/v1/edge-tts/speech", headers: { ...daemon, accept: "audio/mpeg" } });
    expect(JSON.parse(request.body.toString("utf8"))).toEqual({ input: "안녕하세요", voice: "ko-KR-SunHiNeural" });
    expect(playback.last).toMatchObject({ format: { encoding: "mp3" }, data: Buffer.from("mp3 bytes") });
    playback.drain();
    expect(said).toEqual([true]);
  });

  // parity: P13-128, P14-012
  it("opens the daemon's connection at most every ten seconds", async () => {
    server.script = [{ status: 204 }];
    const voice = edge();
    voice.warm();
    await clock.pass(9);
    voice.warm();
    await clock.pass(1);
    voice.warm();
    await expect.poll(() => server.requests.length).toBe(2);
    expect(server.requests[0]).toMatchObject({ method: "POST", path: "/v1/edge-tts/warm", headers: daemon });
    expect(JSON.parse(server.requests[0].body.toString("utf8"))).toEqual({ voice: "ko-KR-SunHiNeural" });
  });

  // parity: P13-129
  it("keeps three sentences ready, uses them once, and drops them at a stop", async () => {
    server.script = [{ chunks: ["mp3"] }];
    const voice = edge();
    for (const text of ["하나", "둘", "셋", "넷"]) voice.prefetch(text);
    await expect.poll(() => server.requests.length).toBeGreaterThanOrEqual(3);
    voice.speak("넷", listener);
    await isEnded();
    const before = server.requests.length;
    expect(server.requests.filter(({ body }) => body.toString("utf8").includes("넷"))).toHaveLength(1);
    // Speaking stopped what was there, so this one is asked for again.
    voice.speak("셋", listener);
    await expect.poll(() => server.requests.length).toBe(before + 1);
  });

  it("says a sentence that is still being fetched without asking twice", async () => {
    server.script = [{ chunks: ["mp3"], ending: "hold" }];
    const voice = edge();
    voice.prefetch("하나");
    await expect.poll(() => server.heldCount).toBe(1);
    voice.speak("하나", listener);
    server.releaseLatest();
    await isEnded();
    expect(server.requests).toHaveLength(1);
  });

  it("fails on an error, an empty answer and a missing daemon", async () => {
    for (const answer of [{ status: 502, chunks: ["secret detail"] }, { chunks: [] }]) {
      server.script = [answer];
      const before = said.length;
      edge().speak("하나", listener);
      await expect.poll(() => said.length).toBe(before + 1);
    }
    new EdgeVoice({ voice: "v", endpoint: () => Promise.reject(new Error("gone")), player: new Player(playback), clock, log }).speak("하나", listener);
    await settle();
    expect(said).toEqual([false, false, false]);
    expect(JSON.stringify(logged)).not.toContain("secret detail");
  });

  // parity: P13-132
  it("lists its voices by locale, then name", async () => {
    const voice = (locale: string, friendlyName: string) => ({ shortName: `${locale}-${friendlyName}`, locale, gender: "Female", friendlyName });
    server.script = [{ chunks: [JSON.stringify({ voices: [voice("ko-KR", "SunHi"), voice("en-US", "Emma"), voice("en-US", "Ava")] })] }];
    const voices = await listEdgeVoices(endpoint, new AbortController().signal);
    expect(voices.map(({ friendlyName }) => friendlyName)).toEqual(["Ava", "Emma", "SunHi"]);
    expect(server.requests[0]).toMatchObject({ method: "GET", path: "/v1/edge-tts/voices", headers: { authorization: "Bearer daemon-token" } });
  });

  // parity: P13-131
  it("trusts only this computer with the token, and prefers the primary's own address", () => {
    const primary = { url: "ws://127.0.0.1:17631/?token=old", token: "t", primaryHttpUrl: "http://127.0.0.1:50123" };
    expect(edgeEndpoint(primary)).toEqual({ base: new URL("http://127.0.0.1:50123"), token: "t" });
    expect(edgeEndpoint({ ...primary, primaryHttpUrl: undefined }).base.href).toBe("http://127.0.0.1:17631/");
    for (const primaryHttpUrl of ["http://example.com:1", "ftp://127.0.0.1", "nothing"]) expect(() => edgeEndpoint({ ...primary, primaryHttpUrl })).toThrow();
  });

  it("reads the primary's address and token from the connection file, and says so when there is none", async () => {
    const folder = await mkdtemp(join(tmpdir(), "picky-edge-"));
    await expect(readEdgeEndpoint(folder)).rejects.toThrow("unavailable");
    await writeFile(connectionInfoPath(folder), JSON.stringify({ url: "ws://127.0.0.1:1", token: "t", primaryHttpUrl: "http://127.0.0.1:50123" }), { mode: 0o600 });
    expect(await readEdgeEndpoint(folder)).toEqual({ base: new URL("http://127.0.0.1:50123"), token: "t" });
    await rm(folder, { recursive: true });
  });

  // Windows keeps the file private by its folder's access list (`platform/private-directory.ts`).
  it.skipIf(process.platform === "win32")("does not use a connection file that others can read", async () => {
    const folder = await mkdtemp(join(tmpdir(), "picky-edge-"));
    const text = JSON.stringify({ url: "ws://127.0.0.1:1", token: "t" });
    await writeFile(connectionInfoPath(folder), text, { mode: 0o600 });
    expect(await readEdgeEndpoint(folder)).toMatchObject({ token: "t" });
    await rm(connectionInfoPath(folder));
    await writeFile(connectionInfoPath(folder), text, { mode: 0o644 });
    await expect(readEdgeEndpoint(folder)).rejects.toThrow("permissions are unsafe");
    await rm(folder, { recursive: true });
    await expect(readEdgeEndpoint(folder)).rejects.toThrow("unavailable");
  });
});

it("streams with the real clock's timers too", async () => {
  server.script = [{ status: 429 }, { chunks: [pcm(480)] }];
  const request = async (text: string) => ({ url: server.url, method: "POST" as const, headers: {}, body: text, timeoutSeconds: 5 });
  new StreamedVoice({ service: { logName: "x", displayName: "X" }, sampleRate: 24_000, request, player: new Player(playback), clock: systemClock, log }).speak("하나", listener);
  await expect.poll(() => playback.last?.isEnded, { timeout: 2_000 }).toBe(true);
});
