import type { AgentSessionServices } from "@earendil-works/pi-coding-agent";
import { logAgentd, type LogField } from "../local-log.js";

/**
 * Asks Anthropic, on every turn request, where this request's prompt prefix stopped matching the previous one,
 * and logs the answer beside the cache token counts. A prompt cache hit needs a byte-identical prefix, and the
 * only sign of a broken one is `cacheRead` dropping to zero; this says whether the tools, the system prompt, or
 * the history changed, or whether nothing changed and the entry had simply expired.
 * https://platform.claude.com/docs/en/build-with-claude/cache-diagnostics
 *
 * The request gains `diagnostics.previous_message_id`. Anthropic keeps hashes and token estimates for it, never
 * prompt text. One log line per request, so hit rate and the gaps between requests can be read from the log.
 *
 * Left out: cache-warming calls and requests that ask for no caching (compaction summaries). They are not part
 * of the conversation's chain, and comparing a turn against one would report a change that is none.
 */

type ModelRuntime = AgentSessionServices["modelRuntime"];
type StreamSimple = ModelRuntime["streamSimple"];
type StreamOptions = NonNullable<Parameters<StreamSimple>[2]>;
type StreamModel = Parameters<StreamSimple>[0];

const INSTRUMENTED = Symbol("picky.promptCacheDiagnostics");
/** Present on options this module already wraps: Pi routes a virtual model by calling `streamSimple` again. */
const TRACKED_OPTIONS = Symbol("picky.promptCacheDiagnostics.tracked");

/** Set when the provider refused the field. Nothing asks again until the daemon restarts. */
let refused = false;

export interface PromptCacheDiagnosticsOptions {
  sessionId: string;
  now?: () => number;
  log?: (event: string, fields: Record<string, LogField>) => void;
}

/** What the comparison said: nothing to compare with, no change, not ready in time, or the first thing that differed. */
export type PromptCacheComparison = "first" | "same" | "pending" | string;

export function instrumentPromptCacheDiagnostics(runtime: ModelRuntime | undefined, options: PromptCacheDiagnosticsOptions): void {
  if (typeof runtime?.streamSimple !== "function") return;
  const marked = runtime as ModelRuntime & { [INSTRUMENTED]?: true };
  if (marked[INSTRUMENTED]) return;
  marked[INSTRUMENTED] = true;
  const now = options.now ?? Date.now;
  const log = options.log ?? logAgentd;
  const original: StreamSimple = runtime.streamSimple.bind(runtime);
  /** The last request of this conversation that Anthropic answered. */
  let previous: { messageId: string; startedAt: number } | undefined;

  runtime.streamSimple = ((model, context, callOptions) => {
    if (refused || (callOptions && TRACKED_OPTIONS in callOptions) || !isConversationRequest(callOptions)) {
      return original(model, context, callOptions);
    }
    const startedAt = now();
    const compared = previous;
    let asked = false;
    let messageId: string | undefined;
    let comparison: PromptCacheComparison | undefined;
    let missedTokens: number | undefined;
    let streamModel: StreamModel | undefined;
    const callerPayload = callOptions?.onPayload;
    const callerEvent = callOptions?.onProviderStreamEvent;
    const tracked = {
      ...callOptions,
      [TRACKED_OPTIONS]: true,
      onPayload: async (payload, payloadModel) => {
        const changed = await callerPayload?.(payload, payloadModel);
        const body = changed === undefined ? payload : changed;
        if (!isAnthropicApi(payloadModel) || !isRecord(body)) return changed;
        asked = true;
        return { ...body, diagnostics: { previous_message_id: compared?.messageId ?? null } };
      },
      onProviderStreamEvent: (data, eventModel) => {
        if (asked && isRecord(data) && data.type === "message_start" && isRecord(data.message)) {
          streamModel = eventModel;
          if (typeof data.message.id === "string") messageId = data.message.id;
          ({ comparison, missedTokens } = readComparison(data.message.diagnostics, compared !== undefined));
        }
        return callerEvent?.(data, eventModel);
      },
    } as StreamOptions;

    const stream = original(model, context, tracked);
    void stream.result().then((message) => {
      if (!asked) return;
      if (message.stopReason === "error" && /diagnostics/i.test(message.errorMessage ?? "")) {
        refused = true;
        log("pi prompt cache diagnostics refused", { sessionId: options.sessionId, error: message.errorMessage });
        return;
      }
      if (messageId === undefined) return;
      previous = { messageId, startedAt };
      const reported = streamModel ?? model;
      log("pi prompt cache", {
        sessionId: options.sessionId,
        provider: reported.provider,
        model: reported.id,
        retention: callOptions?.cacheRetention ?? "short",
        reasoning: callOptions?.reasoning ?? "off",
        // Start to start: a cache entry's lifetime is counted from the start of the request that used it.
        sincePreviousMs: compared ? startedAt - compared.startedAt : undefined,
        comparison,
        missedTokens,
        input: message.usage.input,
        cacheRead: message.usage.cacheRead,
        cacheWrite: message.usage.cacheWrite,
        stopReason: message.stopReason,
      });
    }, () => {});
    return stream;
  }) as StreamSimple;
}

/** For tests: a refusal lasts for the process. */
export function resetPromptCacheDiagnosticsRefusal(): void {
  refused = false;
}

function readComparison(diagnostics: unknown, hadPrevious: boolean): { comparison: PromptCacheComparison; missedTokens?: number } {
  if (!isRecord(diagnostics)) return { comparison: hadPrevious ? "same" : "first" };
  const reason = diagnostics.cache_miss_reason;
  if (!isRecord(reason) || typeof reason.type !== "string") return { comparison: "pending" };
  const missed = reason.cache_missed_input_tokens;
  return { comparison: reason.type, ...(typeof missed === "number" ? { missedTokens: missed } : {}) };
}

/** Cache diagnostics exist on the Claude API only, not on Bedrock, Vertex, or a proxy that speaks the same format. */
function isAnthropicApi(model: StreamModel): boolean {
  return model.provider === "anthropic" && model.api === "anthropic-messages";
}

function isConversationRequest(options: StreamOptions | undefined): boolean {
  if (options?.cacheRetention === "none") return false;
  // Pi's cache warmer asks for one token with retries off; turn and summary requests never do both.
  return !(options?.maxTokens === 1 && options.maxRetries === 0);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
