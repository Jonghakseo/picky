import { getPromptCacheTtlMs } from "@earendil-works/pi-ai";
import type { AgentSessionServices } from "@earendil-works/pi-coding-agent";

/**
 * Reports when the provider prompt cache entry of each finished model request lapses, so a Pickle the user returns
 * to after a long pause can say that its next message rereads the whole conversation uncached.
 *
 * The lifetime is Pi's (`getPromptCacheTtlMs`: the model's `promptCache` tier for the retention the request used), so
 * a 1-hour retention, a 30-minute OpenAI default, and Pi's idle cache warming all count: a warm request passes through
 * the same model runtime and moves the expiry like a turn does. Requests that ask for no caching (compaction
 * summaries) and models without a known lifetime report nothing. A request that failed or was aborted reports
 * nothing either; the provider may still have written an entry, and the earlier expiry is the safe one to keep.
 *
 * Install it innermost, before the wrappers that change the request's retention, so it reads the final options.
 */

type ModelRuntime = AgentSessionServices["modelRuntime"];
type StreamSimple = ModelRuntime["streamSimple"];

export interface PromptCacheWrite {
  /** When the request started; providers count an entry's lifetime from its request. */
  usedAt: number;
  expiresAt: number;
  /** Provider of the model that answered, for per-provider compaction rules. */
  provider: string;
}

const TRACKED = Symbol("picky.promptCacheLifetime");

export function trackPromptCacheLifetime(
  runtime: ModelRuntime | undefined,
  onWrite: (write: PromptCacheWrite) => void,
  now: () => number = Date.now,
): void {
  if (typeof runtime?.streamSimple !== "function") return;
  const marked = runtime as ModelRuntime & { [TRACKED]?: true };
  if (marked[TRACKED]) return;
  marked[TRACKED] = true;
  const original: StreamSimple = runtime.streamSimple.bind(runtime);

  runtime.streamSimple = ((model, context, callOptions) => {
    const usedAt = now();
    const stream = original(model, context, callOptions);
    // A virtual model has no lifetime of its own; Pi routes it through `streamSimple` again with the real one.
    const ttlMs = promptCacheTtlMs(model, callOptions);
    if (ttlMs === undefined) return stream;
    void stream.result().then(
      (message) => {
        if (message.stopReason === "error" || message.stopReason === "aborted") return;
        onWrite({ usedAt, expiresAt: usedAt + ttlMs, provider: model.provider });
      },
      () => undefined,
    );
    return stream;
  }) as StreamSimple;
}

function promptCacheTtlMs(model: Parameters<StreamSimple>[0], options: Parameters<StreamSimple>[2]): number | undefined {
  try {
    const ttlMs = getPromptCacheTtlMs(model, options);
    return ttlMs !== undefined && ttlMs > 0 ? ttlMs : undefined;
  } catch {
    return undefined;
  }
}
