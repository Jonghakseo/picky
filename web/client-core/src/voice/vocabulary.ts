/** `PickyTranscriptionVocabulary` and the prompt that OpenAI, Azure and Groq get: which words the user is likely to say, and how to write them. */
import type { VoiceSettings } from "./voice-settings";
import type { VoiceLanguage } from "./voice-text";

export interface TranscriptionHints {
  /** Chosen by the user, so it is sent whatever the setting for screen terms says. */
  readonly agentName: string;
  /** Read from the screen. */
  readonly contextTerms: readonly string[];
}

/** The words of Picky's own field that every dictation starts with (`BuddyDictationManager.buildContextTerms`). */
export const BASE_CONTEXT_TERMS: readonly string[] = ["Picky", "Pi", "Codex", "SwiftUI", "Xcode", "Vercel", "Next.js", "localhost"];

const MAXIMUM_TERMS = 40;

function distinct(terms: Iterable<string>): string[] {
  const seen = new Map<string, string>();
  for (const term of terms) {
    const written = term.trim();
    if (written !== "" && !seen.has(written.toLowerCase())) seen.set(written.toLowerCase(), written);
  }
  return [...seen.values()];
}

export function parseTerms(text: string): string[] {
  return distinct(text.split(/[,，、;\n\r]/));
}

/** The agent's name, then the user's words, then what the screen shows: the limit cuts from the end. */
export function keyterms({ agentName, contextTerms }: TranscriptionHints, settings: Pick<VoiceSettings, "sttVocabulary" | "sttIncludesContextTerms">): string[] {
  return distinct([agentName, ...parseTerms(settings.sttVocabulary), ...(settings.sttIncludesContextTerms ? contextTerms : [])]).slice(0, MAXIMUM_TERMS);
}

const PROMPTS: Readonly<Record<VoiceLanguage, { readonly text: string; readonly terms: string }>> = {
  ko: {
    text: `이 음성은 Picky %os 앱을 조작하는 한국어/영어 혼합 명령입니다.
"Picky"는 앱 이름이며 한국어로 말하면 "피키"라고 적습니다.
"Pickle"은 Picky 안의 작업 세션 이름이며 한국어로 말하면 "피클"이라고 적습니다. "Pi"는 로컬 코딩 에이전트 이름입니다.
제품명과 개발 용어는 그대로 보존하고, 말한 내용을 요약하지 말고 그대로 전사하세요.`,
    terms: "주요 용어",
  },
  en: {
    text: `This audio is a voice command for the Picky %os app, possibly mixing English and other languages.
"Picky" is the app name.
"Pickle" is a work session inside Picky, and "Pi" is the local coding agent name.
Preserve product and developer terminology verbatim, and transcribe what is said without summarising.`,
    terms: "Key terms",
  },
};

/** `platform`: whose app the user talks to. */
export function transcriptionPrompt(language: VoiceLanguage, terms: readonly string[], platform: NodeJS.Platform = process.platform): string {
  const prompt = PROMPTS[language];
  const text = prompt.text.replace("%os", platform === "win32" ? "Windows" : "macOS");
  return terms.length === 0 ? text : `${text}\n${prompt.terms}: ${terms.join(", ")}.`;
}
