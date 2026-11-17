import { createHash } from "node:crypto";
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
 * Anthropic names the part that changed, not the place. So the daemon also compares each request with the one
 * before it and logs where the system prompt first differs (`systemDiff`, the start of that line) and which
 * earlier message differs (`messagesDiff`, "index/count role"), with what stood at that place before and what
 * stands there now (`messagesWas`, `messagesNow`: the role, the kinds of its blocks, and the start of its text).
 * A message that comes and goes between requests shows as two different messages there. All of it stays on this
 * Mac, in the local log.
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
  /** The last request body sent, reduced to what a comparison needs. */
  let previousShape: RequestShape | undefined;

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
    let shape: RequestShape | undefined;
    let localDiff: RequestDiff = {};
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
        shape = requestShape(body);
        localDiff = previousShape ? diffShapes(previousShape, shape) : {};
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
      previousShape = shape;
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
        ...localDiff,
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

interface RequestShape {
  system: string;
  /** One hash and role per message, cache markers left out: Pi moves the marker to the newest message. */
  messages: Array<{ hash: string; role: string; brief: string }>;
}

interface RequestDiff {
  systemDiff?: string;
  messagesDiff?: string;
  messagesWas?: string;
  messagesNow?: string;
}

const BRIEF_TEXT_CHARS = 60;

/** A message in one short line: its role, the kinds of its blocks, and the start of its first text. */
function briefOf(message: unknown): string {
  if (!isRecord(message)) return "unknown";
  const role = typeof message.role === "string" ? message.role : "unknown";
  const blocks = typeof message.content === "string" ? [{ type: "text", text: message.content }] : Array.isArray(message.content) ? message.content.filter(isRecord) : [];
  const kinds = blocks.map((block) => {
    const kind = typeof block.type === "string" ? block.type : "?";
    return kind === "tool_use" && typeof block.name === "string" ? `tool_use:${block.name}` : kind;
  });
  // Pi marks a change of reasoning effort with an empty system message.
  const effort = isRecord(message.output_config) && typeof message.output_config.effort === "string" ? [`effort:${message.output_config.effort}`] : [];
  const text = blocks.map((block) => {
    if (typeof block.text === "string") return block.text;
    // A tool result carries its text one level down.
    if (typeof block.content === "string") return block.content;
    return Array.isArray(block.content) ? block.content.filter(isRecord).map((part) => (typeof part.text === "string" ? part.text : "")).join(" ") : "";
  }).find((value) => value.trim().length > 0) ?? "";
  const head = `${role} [${[...effort, ...kinds].join(",")}]`;
  return text ? `${head} ${text.trim().slice(0, BRIEF_TEXT_CHARS).replace(/\s+/g, " ")}` : head;
}

function requestShape(body: Record<string, unknown>): RequestShape {
  const system = Array.isArray(body.system)
    ? body.system.map((block) => isRecord(block) && typeof block.text === "string" ? block.text : "").join("\n")
    : typeof body.system === "string" ? body.system : "";
  const messages = (Array.isArray(body.messages) ? body.messages : []).map((message: unknown) => ({
    hash: createHash("sha1").update(JSON.stringify(message, (key, value: unknown) => {
      if (key === "cache_control") return undefined;
      // The newest user message is sent as one text block to carry the marker, and as a string afterwards.
      if (key === "content" && typeof value === "string") return [{ type: "text", text: value }];
      return value;
    }) ?? "").digest("hex").slice(0, 12),
    role: isRecord(message) && typeof message.role === "string" ? message.role : "unknown",
    brief: briefOf(message),
  }));
  return { system, messages };
}

function diffShapes(before: RequestShape, after: RequestShape): RequestDiff {
  const result: RequestDiff = {};
  if (before.system !== after.system) {
    let at = 0;
    while (at < before.system.length && at < after.system.length && before.system[at] === after.system[at]) at += 1;
    // Text added after a line break starts on the next line; otherwise show the line the change is in.
    const lineStart = after.system[at] === "\n" ? at + 1 : after.system.lastIndexOf("\n", Math.max(0, at - 1)) + 1;
    result.systemDiff = `${at}: ${after.system.slice(lineStart, lineStart + 80).replace(/\s+/g, " ")}`;
  }
  const shared = Math.min(before.messages.length, after.messages.length);
  const index = before.messages.slice(0, shared).findIndex((message, i) => message.hash !== after.messages[i]?.hash);
  if (index >= 0) {
    result.messagesDiff = `${index}/${before.messages.length} ${before.messages[index]?.role}`;
    result.messagesWas = before.messages[index]?.brief;
    result.messagesNow = after.messages[index]?.brief;
  } else if (after.messages.length < before.messages.length) result.messagesDiff = `${after.messages.length}/${before.messages.length} removed`;
  return result;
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
