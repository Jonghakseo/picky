import {
  parsePickleInputRoute, PICKLE_INPUT_ROUTE_MAX_TOKENS, PICKLE_INPUT_ROUTE_SYSTEM_PROMPT, pickleInputRoutePrompt,
  type PickleInputRouteSource, type PickleInputRouteSuggestion,
} from "../../domain/pickle-input-route.js";

export interface PickleInputRouteCompleter {
  complete(input: { system: string; prompt: string; maxTokens?: number; signal?: AbortSignal }): Promise<string>;
}

export interface PickleInputRouteServiceOptions {
  completer: PickleInputRouteCompleter;
  /** `pickleAgent.autoRoute`, read on every request. */
  enabled: () => boolean;
}

/** The primary's side of auto delivery. The message and the activity never reach a log. */
export class PickleInputRouteService implements PickleInputRouteSource {
  constructor(private readonly options: PickleInputRouteServiceOptions) {}

  async suggest(message: string, activity: string, signal?: AbortSignal): Promise<PickleInputRouteSuggestion> {
    if (!this.options.enabled()) return { skipped: "disabled" };
    const reply = await this.options.completer.complete({
      system: PICKLE_INPUT_ROUTE_SYSTEM_PROMPT,
      prompt: pickleInputRoutePrompt(message, activity),
      maxTokens: PICKLE_INPUT_ROUTE_MAX_TOKENS,
      ...(signal ? { signal } : {}),
    });
    return { route: parsePickleInputRoute(reply) };
  }
}
