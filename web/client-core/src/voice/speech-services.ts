/** The text-to-speech services, how each wants its request, and `PickySpeechPlaybackProviderFactory`: the voice the settings ask for, with the system's behind it. */
import type { Log } from "../log";
import type { EdgeEndpoint } from "./edge-voice";
import { EdgeVoice } from "./edge-voice";
import type { VoiceRequest } from "./http";
import type { Player } from "./player";
import type { Clock, SystemVoicePort } from "./ports";
import { VoiceProblem } from "./provider-errors";
import type { SpeechVoice } from "./speech-voice";
import { FallbackVoice, MuteGate, SilentVoice, SystemVoice } from "./speech-voice";
import { StreamedVoice } from "./streamed-voice";
import type { SecretPort, SpeechChoice, VoiceEnvironment, VoiceSettings } from "./voice-settings";
import { azureMissing, azureURL, DEFAULT_SAMPLE_RATE, readKey, serviceURL, speechChoice } from "./voice-settings";

export interface SpeechServiceOptions {
  readonly secrets: SecretPort;
  readonly environment: VoiceEnvironment;
  readonly player: Player;
  readonly systemVoice: SystemVoicePort;
  readonly edgeEndpoint: () => Promise<EdgeEndpoint>;
  readonly clock: Clock;
  readonly log: Log;
}

type PaidChoice = Extract<SpeechChoice, { service: "openai" | "azure" | "elevenLabs" }>;

const TIMEOUT_SECONDS = 30;
/** ElevenLabs offers this model only as a dialogue. Picky's has one speaker. */
const DIALOGUE_MODEL = "eleven_v4";
const PAID_SERVICES = {
  openai: { logName: "openai", displayName: "OpenAI" },
  azure: { logName: "azure", displayName: "Azure OpenAI" },
  elevenLabs: { logName: "elevenlabs", displayName: "ElevenLabs" },
} as const;

function jsonRequest(url: string, authorization: Readonly<Record<string, string>>, body: Readonly<Record<string, unknown>>): VoiceRequest {
  return { url, method: "POST", headers: { ...authorization, "Content-Type": "application/json" }, body: JSON.stringify(body), timeoutSeconds: TIMEOUT_SECONDS };
}

function elevenLabsRequest({ base, model, voice, sampleRate }: Extract<PaidChoice, { service: "elevenLabs" }>, key: string, text: string): VoiceRequest {
  const isDialogue = model.toLowerCase() === DIALOGUE_MODEL;
  const url = serviceURL(base, isDialogue ? "v1/text-to-dialogue/stream" : `v1/text-to-speech/${encodeURIComponent(voice)}/stream`);
  url.search = new URLSearchParams({ output_format: `pcm_${sampleRate}` }).toString();
  return jsonRequest(url.href, { "xi-api-key": key }, isDialogue ? { inputs: [{ text, voice_id: voice }], model_id: model } : { text, model_id: model });
}

export function speechRequest(choice: PaidChoice, key: string | undefined, text: string): VoiceRequest {
  if (choice.service === "azure") {
    const url = azureURL(choice.azure, "audio/speech");
    if (key === undefined || url === undefined) throw new VoiceProblem("notConfigured", azureMissing(choice.azure, key !== undefined) ?? "");
    const { voice, instructions } = choice;
    return jsonRequest(url, { "api-key": key }, { model: choice.model ?? choice.azure.deployment, input: text, voice, response_format: "pcm", instructions });
  }
  if (key === undefined) throw new VoiceProblem("notConfigured", choice.service === "openai" ? "OpenAI audio provider is missing: api key." : "ElevenLabs TTS provider is missing: API key.");
  if (choice.service === "elevenLabs") return elevenLabsRequest(choice, key, text);
  const { base, model, voice, instructions } = choice;
  return jsonRequest(serviceURL(base, "v1/audio/speech").href, { Authorization: `Bearer ${key}` }, { model, input: text, voice, response_format: "pcm", instructions });
}

function paidVoice(choice: PaidChoice, settings: VoiceSettings, options: SpeechServiceOptions): SpeechVoice {
  const { secrets, environment, player, clock, log } = options;
  return new StreamedVoice({
    service: PAID_SERVICES[choice.service],
    sampleRate: choice.service === "elevenLabs" ? choice.sampleRate : DEFAULT_SAMPLE_RATE,
    request: async (text) => {
      // A key of its own changes where Azure's address comes from, and keys are only read here.
      const hasOwnKey = choice.service === "azure" && (await secrets.read("AZURE_OPENAI_TTS_API_KEY")) !== undefined;
      const own = speechChoice(settings, environment, hasOwnKey);
      const current = own.service === "azure" ? own : choice;
      return speechRequest(current, await readKey(current.key, secrets, environment), text);
    },
    player,
    clock,
    log,
  });
}

/** Edge and the system cost nothing, so "skip while muted" does not hold them back. */
export function makeSpeechVoice(settings: VoiceSettings, options: SpeechServiceOptions): SpeechVoice {
  const { player, clock, log, systemVoice, edgeEndpoint, environment } = options;
  const choice = speechChoice(settings, environment);
  if (choice.service === "off") return new SilentVoice(clock);
  const system = new SystemVoice(systemVoice, player, clock);
  if (choice.service === "system") return system;
  if (choice.service === "edge") return new FallbackVoice(new EdgeVoice({ voice: choice.voice, endpoint: edgeEndpoint, player, clock, log }), system);
  const paid = paidVoice(choice, settings, options);
  return new FallbackVoice(settings.ttsSkipWhileMuted ? new MuteGate(paid, new SilentVoice(clock), () => player.isMuted) : paid, system);
}
