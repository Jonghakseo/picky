import type { AgentSessionServices } from "@earendil-works/pi-coding-agent";

/**
 * The main agent is a conversation the user returns to every few minutes, not a burst of back-to-back calls.
 * With the default 5-minute prompt cache, every turn after a short pause rewrites the whole 50-80k token prefix.
 * Across 694 main-agent requests (2026-10-26 to 2026-11-02), the 15 Anthropic requests that came 5 or more minutes
 * after the previous one paid 43% of the Anthropic cost. Asking for Pi's "long" retention (Anthropic 1 h TTL;
 * providers without a long tier keep their default) turns most of those rewrites into cache reads.
 *
 * Applied per model request on this runtime only, so Pickles and the user's own Pi keep their retention.
 * A caller's explicit choice wins: Pi's compaction summaries ask for "none" and must stay uncached.
 */
type ModelRuntime = AgentSessionServices["modelRuntime"];
type StreamSimple = ModelRuntime["streamSimple"];

const APPLIED = Symbol("picky.mainAgentPromptCache");

export function applyMainAgentPromptCacheRetention(runtime: ModelRuntime | undefined): void {
  if (typeof runtime?.streamSimple !== "function") return;
  const marked = runtime as ModelRuntime & { [APPLIED]?: true };
  if (marked[APPLIED]) return;
  marked[APPLIED] = true;
  const original: StreamSimple = runtime.streamSimple.bind(runtime);
  runtime.streamSimple = ((model, context, callOptions) =>
    original(model, context, callOptions?.cacheRetention ? callOptions : { ...callOptions, cacheRetention: "long" })) as StreamSimple;
}
