import {
  cleanPickleTitle, PICKLE_TITLE_MAX_TOKENS, PICKLE_TITLE_SYSTEM_PROMPT, pickleTitlePrompt,
  type PickleTitleSource, type PickleTitleSuggestion,
} from "../../domain/pickle-title.js";

export interface PickleTitleCompleter {
  complete(input: { system: string; prompt: string; maxTokens?: number; signal?: AbortSignal }): Promise<string>;
}

export interface PickleTitleServiceOptions {
  completer: PickleTitleCompleter;
  /** `pickleAgent.autoName`, read on every request. */
  enabled: () => boolean;
}

/** The primary's side of Pickle naming. Message text never reaches a log. */
export class PickleTitleService implements PickleTitleSource {
  constructor(private readonly options: PickleTitleServiceOptions) {}

  async suggest(message: string, signal?: AbortSignal): Promise<PickleTitleSuggestion> {
    if (!this.options.enabled()) return { skipped: "disabled" };
    const reply = await this.options.completer.complete({
      system: PICKLE_TITLE_SYSTEM_PROMPT,
      prompt: pickleTitlePrompt(message),
      maxTokens: PICKLE_TITLE_MAX_TOKENS,
      ...(signal ? { signal } : {}),
    });
    const title = cleanPickleTitle(reply);
    if (!title) throw new Error("The model answered without a name.");
    return { title };
  }
}
