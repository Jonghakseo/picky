/** The speech-to-text services and how each wants its request: `OpenAITranscriptionProvider` (Groq too), `AzureOpenAITranscriptionProvider`, `ElevenLabsTranscriptionProvider`. */
import type { RecognizerPort } from "./ports";
import { httpProblem, identityOf, parseRateLimit, rateLimitMessage, VoiceProblem } from "./provider-errors";
import type { Transcriber, UploadOptions, UploadService } from "./transcription";
import { OnDeviceTranscriber, UploadTranscriber } from "./transcription";
import type { TranscriptionChoice, VoiceSettings } from "./voice-settings";
import { azureMissing, azureURL, serviceURL, transcriptionChoice } from "./voice-settings";
import { keyterms, transcriptionPrompt } from "./vocabulary";
import type { VoiceLanguage } from "./voice-text";

export interface TranscriptionServiceOptions extends UploadOptions {
  readonly language: () => VoiceLanguage;
  /** Whose app the prompt names; this computer's by default. */
  readonly platform?: NodeJS.Platform;
  /**
   * Seconds that Groq bills for a dictation, at least 10. Its limits are shared with meetings, so whoever keeps
   * `Groq/audio-usage.json` adds them there (`PickyGroqAudioBudget`).
   */
  readonly onGroqAudio?: (billedSeconds: number) => void;
}

type CloudChoice = Exclude<TranscriptionChoice, { service: "onDevice" }>;
type Fields = ReturnType<UploadService["fields"]>;

const MINIMUM_BILLED_SECONDS = 10;

function languageField(name: string, language: string | undefined): Fields {
  return language === undefined ? [] : [[name, language]];
}

export function uploadService(choice: CloudChoice, settings: VoiceSettings, options: TranscriptionServiceOptions): UploadService {
  const prompt = (hints: Parameters<UploadService["fields"]>[0]): Fields => [["prompt", transcriptionPrompt(options.language(), keyterms(hints, settings), options.platform)]];
  switch (choice.service) {
    case "azure":
      return {
        logName: "azure",
        url: azureURL(choice.azure, "audio/transcriptions") ?? "",
        key: choice.key,
        missingKey: azureMissing(choice.azure, false) ?? "",
        noAudio: "No audio was captured for Azure OpenAI transcription.",
        authorization: (key) => ({ "api-key": key }),
        // The deployment is the model.
        fields: (hints) => [...languageField("language", choice.language), ...prompt(hints)],
        problem: ({ status }, body) => httpProblem("Azure OpenAI", status, body),
      };
    case "elevenLabs":
      return {
        logName: "elevenlabs",
        url: serviceURL(choice.base, "v1/speech-to-text").href,
        key: choice.key,
        missingKey: "ElevenLabs transcription provider is missing: api key.",
        noAudio: "No audio was captured for ElevenLabs transcription.",
        authorization: (key) => ({ "xi-api-key": key }),
        // It takes no spelling hints.
        fields: () => [["model_id", choice.model], ...languageField("language_code", choice.language)],
        problem: ({ status }, body) => httpProblem("ElevenLabs", status, body),
      };
    case "openai":
    case "groq": {
      const identity = identityOf(choice.base);
      return {
        logName: identity.logName,
        url: serviceURL(choice.base, "v1/audio/transcriptions").href,
        key: choice.key,
        missingKey: choice.service === "groq" ? "Groq speech recognition is missing: api key." : "OpenAI audio provider is missing: api key.",
        noAudio: "No audio was captured for OpenAI transcription.",
        authorization: (key) => ({ Authorization: `Bearer ${key}` }),
        fields: (hints) => [["model", choice.model], ...languageField("language", choice.language), ...prompt(hints)],
        problem: ({ status, headers }, body) => {
          if (status !== 429) return httpProblem(identity.displayName, status, body);
          const limit = parseRateLimit(headers, body, identity, options.clock.date());
          return new VoiceProblem("rateLimited", rateLimitMessage(options.language(), identity.displayName, limit.retryAfter), status, limit);
        },
        ...(choice.service === "groq" ? { onAccepted: (seconds: number) => options.onGroqAudio?.(Math.max(MINIMUM_BILLED_SECONDS, seconds)) } : {}),
      };
    }
  }
}

export function makeTranscriber(settings: VoiceSettings, recognizer: RecognizerPort, options: TranscriptionServiceOptions): Transcriber {
  const choice = transcriptionChoice(settings, options.environment);
  if (choice.service === "onDevice") return new OnDeviceTranscriber(recognizer);
  const service = uploadService(choice, settings, options);
  if (choice.service !== "azure" || service.url !== "") return new UploadTranscriber(service, options);
  return {
    start: async () => {
      const hasKey = (await options.secrets.read("AZURE_OPENAI_API_KEY")) !== undefined;
      throw new VoiceProblem("notConfigured", azureMissing(choice.azure, hasKey) ?? "");
    },
  };
}
