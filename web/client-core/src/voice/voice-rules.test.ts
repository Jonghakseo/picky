import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { httpProblem, rateLimitMessage } from "./provider-errors";
import { FakeSecrets } from "./testing/fake-ports";
import { runtimeSettings } from "./testing/settings";
import type { VoiceSettings } from "./voice-settings";
import { readKey, speechChoice, transcriptionChoice } from "./voice-settings";
import { transcriptionPrompt } from "./vocabulary";
import type { VoiceTextKey } from "./voice-text";
import { VOICE_TEXTS, voiceText } from "./voice-text";

const settings = (changes: Partial<VoiceSettings> = {}): VoiceSettings => runtimeSettings(changes);

describe("the services the settings ask for", () => {
  // parity: P13-140
  it("listen on this computer by default, and when a service that only speaks is stored", () => {
    for (const sttProvider of ["local", "edge"] as const) expect(transcriptionChoice(settings({ sttProvider }))).toEqual({ service: "onDevice" });
    // The environment alone never picks a service.
    expect(transcriptionChoice(settings(), { PICKY_STT_PROVIDER: "openai", OPENAI_API_KEY: "sk-env" })).toEqual({ service: "onDevice" });
    for (const sttProvider of ["groq", "openai", "azure", "elevenLabs"] as const) expect(transcriptionChoice(settings({ sttProvider })).service).toBe(sttProvider);
  });

  // parity: P14-008, P13-163, P20-009
  it("take a value from Settings, then from the environment, then the default", () => {
    const environment = { OPENAI_TTS_VOICE: "echo", OPENAI_TTS_MODEL: "env-model", OPENAI_BASE_URL: "https://all.test/v1", OPENAI_TTS_BASE_URL: "https://speech.test", OPENAI_STT_MODEL: "env-stt", OPENAI_STT_LANGUAGE: "en" };
    const [typed, env, none] = [
      speechChoice(settings({ ttsProvider: "openai", openAITTSVoice: " coral ", openAITTSModel: "tts-1", openAITTSBaseURL: "http://localhost:5050/v1" }), environment),
      speechChoice(settings({ ttsProvider: "openai", openAITTSBaseURL: "not an address" }), environment),
      speechChoice(settings({ ttsProvider: "openai" })),
    ];
    expect(typed).toMatchObject({ voice: "coral", model: "tts-1", base: new URL("http://localhost:5050/") });
    expect(env).toMatchObject({ voice: "echo", model: "env-model", base: new URL("https://speech.test/") });
    expect(none).toMatchObject({ voice: "alloy", model: "gpt-4o-mini-tts", base: new URL("https://api.openai.com/") });
    expect(transcriptionChoice(settings({ sttProvider: "openai" }), environment)).toMatchObject({ model: "env-stt", language: "en", base: new URL("https://all.test/") });
  });

  // parity: P14-009
  it("set Azure speech up from Settings or wholly from the environment, never half", () => {
    const environment = { AZURE_OPENAI_ENDPOINT: "https://env.test", AZURE_OPENAI_API_KEY: "env", AZURE_OPENAI_TTS_DEPLOYMENT_NAME: "env-tts", AZURE_OPENAI_TTS_VOICE: "alloy", OPENAI_API_VERSION: "2024-01-01" };
    const address = "https://res.openai.azure.com/openai/deployments/tts/audio/speech?api-version=1";
    expect(speechChoice(settings({ ttsProvider: "azure" }), environment)).toMatchObject({ azure: { endpoint: "https://env.test/", deployment: "env-tts", apiVersion: "2024-01-01" }, voice: "alloy", key: { accounts: [] } });
    expect(speechChoice(settings({ ttsProvider: "azure", azureOpenAITTSEndpoint: address, azureOpenAITTSVoice: "shimmer" }), environment)).toMatchObject({ azure: { deployment: "tts", apiVersion: "1" }, voice: "shimmer", key: { accounts: ["AZURE_OPENAI_TTS_API_KEY", "AZURE_OPENAI_API_KEY"] } });
    // A key of its own without an address: the environment gives the deployment only.
    expect(speechChoice(settings({ ttsProvider: "azure" }), environment, true)).toMatchObject({ azure: { endpoint: undefined, deployment: "env-tts" } });
  });

  // parity: P14-010, P13-137, P20-010
  it("give ElevenLabs a voice, a model and a rate", () => {
    expect(speechChoice(settings({ ttsProvider: "elevenLabs" }))).toMatchObject({ voice: "JQaWvPoEUkcuOTfxFYpJ", model: "eleven_flash_v2_5", sampleRate: 24_000, base: new URL("https://api.elevenlabs.io") });
    expect(speechChoice(settings({ ttsProvider: "elevenLabs" }), { ELEVENLABS_VOICE_ID: "v", ELEVENLABS_MODEL_ID: "m", ELEVENLABS_OUTPUT_FORMAT: "pcm_16000", ELEVENLABS_BASE_URL: "https://e.test" })).toMatchObject({ voice: "v", model: "m", sampleRate: 16_000, base: new URL("https://e.test") });
  });

  // parity: P13-127, P17-096, P20-007
  it("give Edge its Korean voice when none was chosen", () => {
    expect(speechChoice(settings({ ttsProvider: "edge", edgeTTSVoice: " " }))).toEqual({ service: "edge", voice: "ko-KR-SunHiNeural" });
  });

  // parity: P14-008, P14-009, P14-010
  it("fall back from the key for speech to the key for recognition, then to the environment", async () => {
    for (const [ttsProvider, own, shared, variable] of [["openai", "OPENAI_TTS_API_KEY", "OPENAI_STT_API_KEY", "OPENAI_API_KEY"], ["elevenLabs", "ELEVENLABS_TTS_API_KEY", "ELEVENLABS_STT_API_KEY", "ELEVENLABS_API_KEY"]] as const) {
      const choice = speechChoice(settings({ ttsProvider }));
      if (!("key" in choice)) throw new Error("no key");
      const read = (keys: Record<string, string>) => readKey(choice.key, new FakeSecrets(keys), { [variable]: "env" });
      expect([await read({ [own]: "own", [shared]: "shared" }), await read({ [own]: " ", [shared]: " shared " }), await read({})]).toEqual(["own", "shared", "env"]);
    }
  });
});

describe("what the user is told", () => {
  it("is in the words of the app's catalog", () => {
    const catalog = JSON.parse(readFileSync(new URL("../../../../Picky/Resources/Localizable.xcstrings", import.meta.url), "utf8")) as { strings: Record<string, { localizations: Record<string, { stringUnit: { value: string } }> }> };
    for (const [key, texts] of Object.entries(VOICE_TEXTS)) {
      const { en, ko } = catalog.strings[key].localizations;
      expect({ key, en: en.stringUnit.value, ko: ko.stringUnit.value }).toEqual({ key, ...texts });
    }
  });

  it("takes its arguments by place or by order", () => {
    expect(voiceText("en", "error.directMessage.sendFailed", "no $& network")).toBe("Couldn’t send message: no $& network");
    expect(voiceText("ko", "dictation.rateLimited.retryHours", "Groq", 3)).toMatch(/^Groq 음성.*약 3시간 뒤/);
    expect(voiceText("ko", "agent.summary.pointingScreen" satisfies VoiceTextKey, "저장")).toBe("가리키는 중: 저장");
  });

  // parity: P13-156
  it("gives a long wait in hours and leaves an unknown one out", () => {
    expect(rateLimitMessage("en", "Groq", 3 * 3_600 - 10)).toContain("about 3 hr");
    expect(rateLimitMessage("en", "Groq", 119 * 60)).toContain("about 119 min");
    expect(rateLimitMessage("en", "Groq", undefined)).toBe(voiceText("en", "dictation.rateLimited", "Groq"));
  });

  // parity: P13-157
  it("does not repeat a key that the service quotes", () => {
    expect(httpProblem("OpenAI", 401, "Authorization: Bearer sk.secret wrong").message).toBe("OpenAI request failed with HTTP 401: <redacted> wrong");
  });
});

// parity: P13-162
it("asks for a transcription in the interface's language", () => {
  expect([transcriptionPrompt("ko", [], "darwin"), transcriptionPrompt("ko", [], "win32")].map((prompt) => prompt.split("\n")[0])).toEqual([
    "이 음성은 Picky macOS 앱을 조작하는 한국어/영어 혼합 명령입니다.",
    "이 음성은 Picky Windows 앱을 조작하는 한국어/영어 혼합 명령입니다.",
  ]);
  expect(transcriptionPrompt("en", [], "win32")).toContain("a voice command for the Picky Windows app,");
  expect(transcriptionPrompt("en", [])).toMatch(/^This audio is a voice command[\s\S]*without summarising\.$/);
  expect(transcriptionPrompt("en", ["Picky", "K8s"])).toMatch(/\nKey terms: Picky, K8s\.$/);
});
