/**
 * Which secret accounts a desktop client may ask the Host for. Names only, with no store behind them: the settings protocol, which
 * browser code loads for its types, builds its schemas from this list and must not pull in the system's secret store.
 */
import type { PickySecretAccount } from "./swift-enums.generated.js";

/**
 * The keys a desktop client may read and write through the Host: those of the speech services it calls itself. A fixed list, so an account
 * added to the store later is not handed out by itself. Not here on purpose: `TELEGRAM_BOT_TOKEN`, which only the Host's remote access uses.
 */
export const SPEECH_SECRET_ACCOUNTS = [
  "GROQ_STT_API_KEY",
  "AZURE_OPENAI_API_KEY",
  "AZURE_OPENAI_TTS_API_KEY",
  "OPENAI_TTS_API_KEY",
  "OPENAI_STT_API_KEY",
  "ELEVENLABS_TTS_API_KEY",
  "ELEVENLABS_STT_API_KEY",
] as const satisfies readonly (typeof PickySecretAccount)[number][];
export type SpeechSecretAccount = (typeof SPEECH_SECRET_ACCOUNTS)[number];
