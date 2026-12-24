/**
 * Which voice services the settings ask for: `PickyVoiceProviderSettings`, `BuddyTranscriptionProviderFactory` and
 * `PickySpeechPlaybackProviderFactory`, without building anything. A value typed in Settings wins, then the environment variable,
 * then the default. The Mac's combined Keychain entry for developers (`AZURE_OPENAI_VOICE_CONFIG`) is not read here.
 */
import type { AppSettings } from "@src/features/app-settings/catalog.generated";
import type { PickySecretAccount } from "@src/features/app-settings/swift-enums.generated";
import { presentText } from "../interaction/text";

export type VoiceSettings = Pick<
  AppSettings,
  | "sttProvider" | "ttsProvider" | "ttsEnabled" | "ttsSkipWhileMuted" | "edgeTTSVoice"
  | "azureOpenAIEndpoint" | "azureOpenAITTSEndpoint" | "azureOpenAITTSVoice" | "azureSTTPreferredLanguage"
  | "openAITTSVoice" | "openAITTSModel" | "openAISTTModel" | "openAISTTPreferredLanguage" | "openAITTSBaseURL" | "openAISTTBaseURL"
  | "elevenLabsTTSVoiceID" | "elevenLabsTTSModel" | "elevenLabsTTSOutputFormat" | "elevenLabsTTSBaseURL" | "elevenLabsSTTModel" | "elevenLabsSTTLanguage"
  | "groqSTTModel" | "groqSTTLanguage" | "sttVocabulary" | "sttIncludesContextTerms"
>;

export type VoiceEnvironment = Readonly<Record<string, string | undefined>>;
export type VoiceSecretAccount = (typeof PickySecretAccount)[number];

/** `PickySecretStoring`. The key is read for each use, handed to one request, and kept nowhere. */
export interface SecretPort {
  read(account: VoiceSecretAccount): Promise<string | undefined>;
}

/** Where a service's key may be, best first. */
export interface KeySource {
  readonly accounts: readonly VoiceSecretAccount[];
  readonly variable?: string;
}

export async function readKey(source: KeySource, secrets: SecretPort, environment: VoiceEnvironment): Promise<string | undefined> {
  for (const account of source.accounts) {
    const key = presentText(await secrets.read(account));
    if (key !== undefined) return key;
  }
  return source.variable === undefined ? undefined : valueOf(environment, source.variable);
}

function valueOf(environment: VoiceEnvironment, ...names: readonly string[]): string | undefined {
  for (const name of names) {
    const value = presentText(environment[name]);
    if (value !== undefined) return value;
  }
  return undefined;
}

// Addresses.

function urlOf(text: string | undefined): URL | undefined {
  const address = presentText(text);
  if (address === undefined || !URL.canParse(address)) return undefined;
  const url = new URL(address);
  return url.host === "" ? undefined : url;
}

/** A server typed as `…/v1` is meant without it: every request adds its own. */
export function parseBaseURL(text: string | undefined): URL | undefined {
  const url = urlOf(text);
  if (url) url.pathname = url.pathname.replace(/\/v1\/?$/, "");
  return url;
}

export function serviceURL(base: URL, path: string): URL {
  const url = new URL(base);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/${path}`;
  return url;
}

export interface AzureEndpoint {
  readonly endpoint?: string;
  readonly deployment?: string;
  readonly apiVersion?: string;
}

function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

function withoutQuery(url: URL, path: string): string {
  const bare = new URL(url);
  bare.pathname = path;
  bare.search = "";
  bare.hash = "";
  return bare.href.replace(/\/+$/, "");
}

/** Reads the whole address the Azure portal shows. One that is only a server has no deployment, so the service counts as not set up. */
export function parseAzureEndpoint(text: string | undefined, audioPath: "transcriptions" | "speech"): AzureEndpoint {
  const url = urlOf(text);
  if (!url) return {};
  const parts = url.pathname.split("/").filter((part) => part !== "");
  const start = parts.findIndex((part) => part.toLowerCase() === "openai");
  const [, deployments, encodedName, audio, kind] = start < 0 ? [] : parts.slice(start);
  const deployment = encodedName === undefined ? undefined : presentText(decoded(encodedName));
  if (deployments?.toLowerCase() !== "deployments" || deployment === undefined || audio?.toLowerCase() !== "audio" || kind?.toLowerCase() !== audioPath) {
    return { endpoint: withoutQuery(url, url.pathname) };
  }
  const version = [...url.searchParams].find(([name]) => name.toLowerCase() === "api-version")?.[1];
  return { endpoint: withoutQuery(url, parts.slice(0, start).join("/")), deployment, apiVersion: presentText(version) };
}

export function azureURL({ endpoint, deployment, apiVersion }: AzureEndpoint, path: string): string | undefined {
  if (endpoint === undefined || deployment === undefined || apiVersion === undefined) return undefined;
  const name = encodeURI(deployment).replace(/[?#;]/g, encodeURIComponent);
  return `${endpoint.replace(/^\/+|\/+$/g, "")}/openai/deployments/${name}/${path}?api-version=${encodeURI(apiVersion).replace(/#/g, "%23")}`;
}

/** What a user still has to enter, in the words of `missingConfigurationExplanation`. `hasKey` is known only when a request is made. */
export function azureMissing({ endpoint, deployment, apiVersion }: AzureEndpoint, hasKey: boolean): string | undefined {
  const missing = [endpoint === undefined && "endpoint", !hasKey && "api key", deployment === undefined && "deployment name", apiVersion === undefined && "api version"].filter((part) => part !== false);
  return missing.length === 0 ? undefined : `Azure OpenAI audio provider is missing: ${missing.join(", ")}.`;
}

// Speech to text.

const OPENAI_BASE = "https://api.openai.com";
export const GROQ_BASE = "https://api.groq.com/openai";
const ELEVENLABS_BASE = "https://api.elevenlabs.io";

export type TranscriptionChoice =
  | { readonly service: "onDevice" }
  | { readonly service: "openai" | "groq"; readonly base: URL; readonly model: string; readonly language?: string; readonly key: KeySource }
  | { readonly service: "azure"; readonly azure: AzureEndpoint; readonly language?: string; readonly key: KeySource }
  | { readonly service: "elevenLabs"; readonly base: URL; readonly model: string; readonly language?: string; readonly key: KeySource };

/** Edge only speaks: as a recognizer it means the one on this computer. */
export function transcriptionChoice(settings: VoiceSettings, environment: VoiceEnvironment = {}): TranscriptionChoice {
  switch (settings.sttProvider) {
    case "groq":
      return {
        service: "groq",
        base: new URL(GROQ_BASE),
        model: presentText(settings.groqSTTModel) ?? "whisper-large-v3",
        language: presentText(settings.groqSTTLanguage),
        key: { accounts: ["GROQ_STT_API_KEY"], variable: "GROQ_API_KEY" },
      };
    case "openai":
      return {
        service: "openai",
        base: parseBaseURL(settings.openAISTTBaseURL) ?? parseBaseURL(valueOf(environment, "OPENAI_STT_BASE_URL")) ?? parseBaseURL(valueOf(environment, "OPENAI_BASE_URL")) ?? new URL(OPENAI_BASE),
        model: presentText(settings.openAISTTModel) ?? valueOf(environment, "OPENAI_STT_MODEL") ?? "gpt-4o-transcribe",
        language: presentText(settings.openAISTTPreferredLanguage) ?? valueOf(environment, "OPENAI_STT_LANGUAGE"),
        key: { accounts: ["OPENAI_STT_API_KEY"], variable: "OPENAI_API_KEY" },
      };
    case "azure":
      return {
        service: "azure",
        azure: parseAzureEndpoint(settings.azureOpenAIEndpoint, "transcriptions"),
        language: presentText(settings.azureSTTPreferredLanguage),
        key: { accounts: ["AZURE_OPENAI_API_KEY"] },
      };
    case "elevenLabs":
      return {
        service: "elevenLabs",
        base: new URL(ELEVENLABS_BASE),
        model: presentText(settings.elevenLabsSTTModel) ?? valueOf(environment, "ELEVENLABS_STT_MODEL") ?? "scribe_v2",
        language: presentText(settings.elevenLabsSTTLanguage) ?? valueOf(environment, "ELEVENLABS_STT_LANGUAGE"),
        key: { accounts: ["ELEVENLABS_STT_API_KEY"], variable: "ELEVENLABS_API_KEY" },
      };
    case "edge":
    case "local":
      return { service: "onDevice" };
  }
}

// Text to speech.

export type SpeechChoice =
  | { readonly service: "off" }
  | { readonly service: "system" }
  | { readonly service: "edge"; readonly voice: string }
  | { readonly service: "openai"; readonly base: URL; readonly model: string; readonly voice: string; readonly instructions?: string; readonly key: KeySource }
  | { readonly service: "azure"; readonly azure: AzureEndpoint; readonly model?: string; readonly voice: string; readonly instructions?: string; readonly key: KeySource }
  | { readonly service: "elevenLabs"; readonly base: URL; readonly model: string; readonly voice: string; readonly sampleRate: number; readonly key: KeySource };

export const DEFAULT_EDGE_VOICE = "ko-KR-SunHiNeural";
const AZURE_SPEECH_VERSION = "2025-04-01-preview";
const ELEVENLABS_MODEL = "eleven_flash_v2_5";
/** "Kyung", a Korean voice of the ElevenLabs library. */
const ELEVENLABS_VOICE = "JQaWvPoEUkcuOTfxFYpJ";
const STREAMED_RATES: ReadonlySet<number> = new Set([8_000, 16_000, 22_050, 24_000, 32_000, 44_100, 48_000]);
export const DEFAULT_SAMPLE_RATE = 24_000;

/** Speech is streamed as samples, so only `pcm_<rate>` counts; any other format, the old MP3 default too, plays at 24 kHz. */
function streamedRate(format: string | undefined): number {
  const rate = Number(/^pcm_(\d+)$/i.exec(format ?? "")?.[1]);
  return STREAMED_RATES.has(rate) ? rate : DEFAULT_SAMPLE_RATE;
}

/** With neither an address nor a key of its own in Settings, Azure speech is set up by the environment alone, its key included. */
function azureSpeech(settings: VoiceSettings, environment: VoiceEnvironment, hasOwnKey: boolean): Pick<Extract<SpeechChoice, { service: "azure" }>, "azure" | "key"> {
  const deployment = valueOf(environment, "AZURE_OPENAI_TTS_DEPLOYMENT_NAME", "AZURE_OPENAI_DEPLOYMENT_NAME");
  const typedEndpoint = presentText(settings.azureOpenAITTSEndpoint);
  if (typedEndpoint === undefined && !hasOwnKey) {
    const apiVersion = valueOf(environment, "AZURE_OPENAI_API_VERSION", "OPENAI_API_VERSION") ?? AZURE_SPEECH_VERSION;
    return { azure: { endpoint: urlOf(environment.AZURE_OPENAI_ENDPOINT)?.href, deployment, apiVersion }, key: { accounts: [], variable: "AZURE_OPENAI_API_KEY" } };
  }
  const parsed = parseAzureEndpoint(typedEndpoint, "speech");
  return {
    azure: { endpoint: parsed.endpoint, deployment: parsed.deployment ?? deployment, apiVersion: parsed.apiVersion ?? AZURE_SPEECH_VERSION },
    key: { accounts: ["AZURE_OPENAI_TTS_API_KEY", "AZURE_OPENAI_API_KEY"], variable: "AZURE_OPENAI_API_KEY" },
  };
}

type ChoiceOf<Service extends SpeechChoice["service"]> = Extract<SpeechChoice, { service: Service }>;

function openAISpeech(settings: VoiceSettings, environment: VoiceEnvironment): ChoiceOf<"openai"> {
  return {
    service: "openai",
    base: parseBaseURL(settings.openAITTSBaseURL) ?? parseBaseURL(valueOf(environment, "OPENAI_TTS_BASE_URL")) ?? parseBaseURL(valueOf(environment, "OPENAI_BASE_URL")) ?? new URL(OPENAI_BASE),
    model: presentText(settings.openAITTSModel) ?? valueOf(environment, "OPENAI_TTS_MODEL") ?? "gpt-4o-mini-tts",
    voice: presentText(settings.openAITTSVoice) ?? valueOf(environment, "OPENAI_TTS_VOICE") ?? "alloy",
    instructions: valueOf(environment, "OPENAI_TTS_INSTRUCTIONS"),
    key: { accounts: ["OPENAI_TTS_API_KEY", "OPENAI_STT_API_KEY"], variable: "OPENAI_API_KEY" },
  };
}

function elevenLabsSpeech(settings: VoiceSettings, environment: VoiceEnvironment): ChoiceOf<"elevenLabs"> {
  const model = presentText(settings.elevenLabsTTSModel) ?? valueOf(environment, "ELEVENLABS_MODEL_ID") ?? ELEVENLABS_MODEL;
  return {
    service: "elevenLabs",
    base: urlOf(presentText(settings.elevenLabsTTSBaseURL) ?? environment.ELEVENLABS_BASE_URL) ?? new URL(ELEVENLABS_BASE),
    // An older default of Picky's that ElevenLabs replaced.
    model: model.toLowerCase() === "eleven_turbo_v2" ? ELEVENLABS_MODEL : model,
    voice: presentText(settings.elevenLabsTTSVoiceID) ?? valueOf(environment, "ELEVENLABS_VOICE_ID") ?? ELEVENLABS_VOICE,
    sampleRate: streamedRate(presentText(settings.elevenLabsTTSOutputFormat) ?? valueOf(environment, "ELEVENLABS_OUTPUT_FORMAT")),
    key: { accounts: ["ELEVENLABS_TTS_API_KEY", "ELEVENLABS_STT_API_KEY"], variable: "ELEVENLABS_API_KEY" },
  };
}

/** Groq only listens: as a voice it means the system's. `hasAzureSpeechKey`: whether Settings holds a key for Azure speech alone. */
export function speechChoice(settings: VoiceSettings, environment: VoiceEnvironment = {}, hasAzureSpeechKey = false): SpeechChoice {
  if (!settings.ttsEnabled) return { service: "off" };
  switch (settings.ttsProvider) {
    case "openai":
      return openAISpeech(settings, environment);
    case "azure":
      return {
        service: "azure",
        ...azureSpeech(settings, environment, hasAzureSpeechKey),
        model: valueOf(environment, "AZURE_OPENAI_TTS_MODEL"),
        voice: presentText(settings.azureOpenAITTSVoice) ?? valueOf(environment, "AZURE_OPENAI_TTS_VOICE", "PICKY_TTS_VOICE") ?? "nova",
        instructions: valueOf(environment, "AZURE_OPENAI_TTS_INSTRUCTIONS"),
      };
    case "elevenLabs":
      return elevenLabsSpeech(settings, environment);
    case "edge":
      return { service: "edge", voice: presentText(settings.edgeTTSVoice) ?? DEFAULT_EDGE_VOICE };
    case "groq":
    case "local":
      return { service: "system" };
  }
}
