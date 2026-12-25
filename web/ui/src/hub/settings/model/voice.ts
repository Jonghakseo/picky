/** Speech recognition and replies read aloud (`CompanionPanelSettingsView.voiceCards`, `PickySTTSettingsComponents.swift`). */
import type { SymbolName } from "../../../icon/Icon";
import { t } from "../../../i18n";
import type { TextTone } from "../../components/cards";
import type { AppSettings, SecretAccount } from "./types";

export type VoiceProvider = AppSettings["sttProvider"];
export const STT_PROVIDERS: readonly VoiceProvider[] = ["local", "groq", "openai", "azure", "elevenLabs"];
export const TTS_PROVIDERS: readonly VoiceProvider[] = ["local", "openai", "azure", "elevenLabs", "edge"];

/** The system's own speech has a name for each use, and another one on Windows. */
export function providerName(provider: VoiceProvider, use: "transcription" | "speech"): string {
  switch (provider) {
    case "local": return t(use === "transcription" ? "settings.voice.system.transcription" : "settings.voice.system.speech");
    case "openai": return "OpenAI";
    case "azure": return "Azure OpenAI";
    case "elevenLabs": return "ElevenLabs";
    case "edge": return t("settings.voice.edge.provider");
    case "groq": return t("settings.voice.groq.provider");
  }
}

/** Cost, and where the speech goes. */
export const sttNoteKey = (provider: VoiceProvider): string | undefined => ({
  local: "settings.voice.stt.caption.local", groq: "settings.voice.stt.caption.groq", openai: "settings.voice.stt.caption.openai",
  azure: "settings.voice.stt.caption.azure", elevenLabs: "settings.voice.stt.caption.elevenLabs", edge: undefined,
})[provider];

/** The box of frequent words: only for providers that take a prompt. */
export const offersVocabulary = (provider: VoiceProvider): boolean => provider === "groq" || provider === "openai" || provider === "azure";

export interface TtsParts {
  showsFields: boolean;
  /** Only paid providers look at mute; Edge and the system's voice cost nothing. */
  showsSkipWhileMuted: boolean;
  /** The system's own voice, chosen in the system's settings. */
  showsSystemVoice: boolean;
}
export function ttsParts({ ttsEnabled, ttsProvider }: Pick<AppSettings, "ttsEnabled" | "ttsProvider">): TtsParts {
  const isPaid = ttsProvider === "azure" || ttsProvider === "openai" || ttsProvider === "elevenLabs";
  return { showsFields: ttsEnabled && (isPaid || ttsProvider === "edge"), showsSkipWhileMuted: ttsEnabled && isPaid, showsSystemVoice: ttsEnabled && ttsProvider === "local" };
}

// MARK: Fields

/** Settings the voice cards edit as text. */
export type VoiceTextKey = Extract<keyof AppSettings, "azureOpenAIEndpoint" | "azureOpenAITTSEndpoint" | "azureOpenAITTSVoice" | "azureSTTPreferredLanguage" | "openAITTSVoice" | "openAITTSModel" | "openAITTSBaseURL" | "openAISTTModel" | "openAISTTPreferredLanguage" | "openAISTTBaseURL" | "elevenLabsTTSVoiceID" | "elevenLabsTTSModel" | "elevenLabsTTSOutputFormat" | "elevenLabsTTSBaseURL" | "elevenLabsSTTModel" | "elevenLabsSTTLanguage" | "sttVocabulary">;

export type VoiceField = { labelKey: string; /** Words of ours, or an example that is the same in every language. */ placeholderKey?: string; placeholder?: string; noteKey?: string } & ({ setting: VoiceTextKey } | { secret: SecretAccount });

const AUTO_LANGUAGE = "settings.voice.placeholder.languageAuto";

export const STT_FIELDS: Record<VoiceProvider, readonly VoiceField[]> = {
  local: [],
  edge: [],
  groq: [],
  azure: [
    { setting: "azureOpenAIEndpoint", labelKey: "settings.voice.azure.stt.url", placeholder: "{endpoint}/openai/deployments/{deploymentName}/audio/transcriptions?api-version={apiVersion}" },
    { secret: "AZURE_OPENAI_API_KEY", labelKey: "settings.voice.azure.stt.apiKey", placeholderKey: "settings.voice.azure.stt.apiKey.placeholder" },
    { setting: "azureSTTPreferredLanguage", labelKey: "settings.voice.azure.stt.language", placeholderKey: AUTO_LANGUAGE },
  ],
  openai: [
    { setting: "openAISTTModel", labelKey: "settings.voice.openai.stt.model", placeholderKey: "settings.voice.openai.stt.model.placeholder" },
    { setting: "openAISTTPreferredLanguage", labelKey: "settings.voice.openai.stt.language", placeholderKey: AUTO_LANGUAGE },
    { setting: "openAISTTBaseURL", labelKey: "settings.voice.openai.stt.baseUrl", placeholderKey: "settings.voice.openai.stt.baseUrl.placeholder", noteKey: "settings.voice.openaiBaseUrlNote" },
  ],
  elevenLabs: [
    { secret: "ELEVENLABS_STT_API_KEY", labelKey: "settings.voice.elevenlabs.stt.apiKey", placeholderKey: "settings.voice.elevenlabs.stt.apiKey.placeholder" },
    { setting: "elevenLabsSTTModel", labelKey: "settings.voice.elevenlabs.stt.model", placeholderKey: "settings.voice.elevenlabs.stt.model.placeholder" },
    { setting: "elevenLabsSTTLanguage", labelKey: "settings.voice.elevenlabs.stt.language", placeholderKey: "settings.voice.placeholder.languageAutoElevenLabs" },
  ],
};

export const TTS_FIELDS: Record<VoiceProvider, readonly VoiceField[]> = {
  local: [],
  edge: [],
  groq: [],
  azure: [
    { setting: "azureOpenAITTSEndpoint", labelKey: "settings.voice.azure.tts.url", placeholder: "{endpoint}/openai/deployments/{deploymentName}/audio/speech?api-version={apiVersion}", noteKey: "settings.azure.ttsUrlNote" },
    { secret: "AZURE_OPENAI_TTS_API_KEY", labelKey: "settings.voice.azure.tts.apiKey", placeholderKey: "settings.voice.azure.tts.apiKey.placeholder" },
    { setting: "azureOpenAITTSVoice", labelKey: "settings.voice.azure.tts.voice", placeholderKey: "settings.voice.azure.tts.voice.placeholder" },
  ],
  openai: [
    { secret: "OPENAI_TTS_API_KEY", labelKey: "settings.voice.openai.tts.apiKey", placeholderKey: "settings.voice.openai.tts.apiKey.placeholder" },
    { setting: "openAITTSVoice", labelKey: "settings.voice.openai.tts.voice", placeholder: "alloy, ash, ballad, coral, echo, fable, onyx, nova, sage, shimmer, verse, marin, cedar" },
    { setting: "openAITTSModel", labelKey: "settings.voice.openai.tts.model", placeholderKey: "settings.voice.openai.tts.model.placeholder" },
    { setting: "openAITTSBaseURL", labelKey: "settings.voice.openai.tts.baseUrl", placeholderKey: "settings.voice.openai.tts.baseUrl.placeholder" },
  ],
  elevenLabs: [
    { secret: "ELEVENLABS_TTS_API_KEY", labelKey: "settings.voice.elevenlabs.tts.apiKey", placeholderKey: "settings.voice.elevenlabs.tts.apiKey.placeholder" },
    { setting: "elevenLabsTTSVoiceID", labelKey: "settings.voice.elevenlabs.tts.voiceId", placeholderKey: "settings.voice.elevenlabs.tts.voiceId.placeholder" },
    { setting: "elevenLabsTTSModel", labelKey: "settings.voice.elevenlabs.tts.model", placeholderKey: "settings.voice.elevenlabs.tts.model.placeholder" },
    { setting: "elevenLabsTTSOutputFormat", labelKey: "settings.voice.elevenlabs.tts.outputFormat", placeholderKey: "settings.voice.elevenlabs.tts.outputFormat.placeholder" },
    { setting: "elevenLabsTTSBaseURL", labelKey: "settings.voice.elevenlabs.tts.baseUrl", placeholderKey: "settings.voice.elevenlabs.tts.baseUrl.placeholder" },
  ],
};

/** `GroqTranscriptionDefaults`. Any saved name that is not the accurate one's or the fast one's selects neither. */
export const GROQ_MODELS = { accurate: "whisper-large-v3", fast: "whisper-large-v3-turbo" } as const;
export const groqModel = (saved: string): string => saved.trim() || GROQ_MODELS.accurate;
export const GROQ_LANGUAGES = ["", "ko", "en", "ja", "zh"] as const;
export const groqLanguageTitle = (language: string): string => ({ ko: "\ud55c\uad6d\uc5b4", en: "English", ja: "\u65e5\u672c\u8a9e", zh: "\u4e2d\u6587" })[language] ?? t("settings.voice.stt.language.auto");
export const OPENAI_STT_MODEL = "gpt-4o-transcribe";

// MARK: Connection check

export type KeyProvider = "groq" | "openai";
export type ConnectionResult = { kind: "connected"; ms: number } | { kind: "invalidKey" } | { kind: "rateLimited" } | { kind: "failed"; status?: number };
/** Belongs to the key it was made with: `revision` changes with every edit of the field. */
export interface ConnectionCheck {
  provider: KeyProvider;
  revision: number;
  result?: ConnectionResult;
}

export const KEY_PROVIDER: Record<KeyProvider, { name: string; account: SecretAccount; consoleUrl: string; steps: readonly string[]; placeholder: string }> = {
  groq: { name: "Groq", account: "GROQ_STT_API_KEY", consoleUrl: "https://console.groq.com/keys", placeholder: "gsk_\u2026", steps: ["settings.voice.stt.keyGuide.groq.1", "settings.voice.stt.keyGuide.groq.2", "settings.voice.stt.keyGuide.groq.3"] },
  openai: { name: "OpenAI", account: "OPENAI_STT_API_KEY", consoleUrl: "https://platform.openai.com/api-keys", placeholder: "sk-\u2026", steps: ["settings.voice.stt.keyGuide.openai.1", "settings.voice.stt.keyGuide.openai.2", "settings.voice.stt.keyGuide.openai.3"] },
};

/** The check on screen: none once the key was edited or the provider changed. */
export const currentCheck = (check: ConnectionCheck | undefined, provider: KeyProvider, revision: number): ConnectionCheck | undefined => (check?.provider === provider && check.revision === revision ? check : undefined);
/** The three steps stay until there is a key that was not refused. */
export const showsKeyGuide = (hasKey: boolean, check: ConnectionCheck | undefined): boolean => !hasKey || check?.result?.kind === "invalidKey";

export function connectionText(provider: KeyProvider, result: ConnectionResult): { text: string; tone: TextTone; icon: SymbolName } {
  switch (result.kind) {
    case "connected": return { text: t("settings.voice.stt.check.connected", (result.ms / 1_000).toFixed(1)), tone: "success", icon: "checkmark.circle.fill" };
    case "invalidKey": return { text: t("settings.voice.stt.check.invalidKey", KEY_PROVIDER[provider].name), tone: "danger", icon: "xmark.octagon.fill" };
    case "rateLimited": return { text: provider === "groq" ? t("settings.voice.stt.check.rateLimited.groq") : t("settings.voice.stt.check.rateLimited.openai"), tone: "warning", icon: "exclamationmark.triangle.fill" };
    case "failed": return { text: result.status === undefined ? t("settings.voice.stt.check.failedNetwork") : t("settings.voice.stt.check.failedStatus", result.status), tone: "warning", icon: "exclamationmark.triangle.fill" };
  }
}
