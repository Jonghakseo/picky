import {
  PICKLE_TITLE_MAX_TOKENS, PICKLE_TITLE_TOOL, pickleTitlePrompt, pickleTitleSystemPrompt, readPickleTitleCall,
  type PickleTitleLanguage, type PickleTitleTool, type PickleTitleSource, type PickleTitleSuggestion,
} from "../../domain/pickle-title.js";

export interface PickleTitleCompleter {
  /** With `tool`, the result is the tool call's arguments as JSON text, and a reply that does not call it fails. */
  complete(input: {
    system: string; prompt: string; maxTokens?: number; signal?: AbortSignal;
    tool?: PickleTitleTool;
  }): Promise<string>;
}

export interface PickleTitleServiceOptions {
  completer: PickleTitleCompleter;
  /** `pickleAgent.autoName`, read on every request. */
  enabled: () => boolean;
  /** The app's language, for a name whose messages are too few words to tell theirs. Read on every request. */
  language: () => PickleTitleLanguage;
}

/** The primary's side of Pickle naming. Message text never reaches a log. */
export class PickleTitleService implements PickleTitleSource {
  constructor(private readonly options: PickleTitleServiceOptions) {}

  async suggest(message: string, signal?: AbortSignal, earlier: readonly string[] = []): Promise<PickleTitleSuggestion> {
    if (!this.options.enabled()) return { skipped: "disabled" };
    const reply = await this.options.completer.complete({
      system: pickleTitleSystemPrompt(this.options.language()),
      prompt: pickleTitlePrompt(message, earlier),
      maxTokens: PICKLE_TITLE_MAX_TOKENS,
      tool: PICKLE_TITLE_TOOL,
      ...(signal ? { signal } : {}),
    });
    const title = readPickleTitleCall(reply);
    return title === null ? { skipped: "unclear" } : { title };
  }
}
