import { createAgentSessionServices, getAgentDir } from "@earendil-works/pi-coding-agent";
import type { AgentSessionServices } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage, AssistantMessageEvent, Message } from "@earendil-works/pi-ai";
import type { ThinkingLevel } from "../protocol-base.js";
import { logAgentd } from "../local-log.js";
import { modelFromServices } from "./pi-model-resolution.js";
import type { TextCompletionModelChoice, TextCompletionUsage } from "./pi-text-completer.js";
import type { RuntimeStreamMessage, RuntimeTextStreamer } from "./types.js";

export interface PiTextStreamerOptions {
  cwd?: string;
  agentDir?: string;
  createServices?: typeof createAgentSessionServices;
  /** The model Picky chose for the work, read on every call. It may throw to say why there is none. Never Pi's default model. */
  modelSelection: () => TextCompletionModelChoice;
  /** Called with the tokens each reply spent, a failed or cancelled one included. Must not throw. */
  onUsage?: (usage: TextCompletionUsage) => void;
  /** Upper bound on `maxTokens`; the model's own maximum also applies. */
  maxTokensCap?: number;
}

const DEFAULT_MAX_TOKENS = 1_000;

type StreamModel = Parameters<AgentSessionServices["modelRuntime"]["streamSimple"]>[0];

function abortError(): Error {
  const error = new Error("The model reply was cancelled.");
  error.name = "AbortError";
  return error;
}

/** An earlier reply in the conversation, in the shape Pi's providers read. Its usage is not known here and does not matter to them. */
function assistantMessage(model: StreamModel, text: string): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: 0,
  } as AssistantMessage;
}

function contextMessages(model: StreamModel, messages: readonly RuntimeStreamMessage[]): Message[] {
  return messages.map((message): Message => message.role === "assistant"
    ? assistantMessage(model, message.text)
    : { role: "user", content: [{ type: "text", text: message.text }], timestamp: 0 });
}

/**
 * The reasoning level to ask for. Left out, it means off: the providers then turn thinking off. A model that cannot turn it off
 * (`thinkingLevelMap.off === null`) would instead get its provider's default, so it is asked for `minimal`, which Pi raises to the
 * lowest level the model has.
 */
function reasoningFor(model: StreamModel, thinking: ThinkingLevel | undefined): Exclude<ThinkingLevel, "off"> | undefined {
  if (thinking !== undefined && thinking !== "off") return thinking;
  return model.reasoning && model.thinkingLevelMap?.off === null ? "minimal" : undefined;
}

type StreamInput = Parameters<RuntimeTextStreamer["stream"]>[0];

/** What one reply did, for its log line and its ending. */
interface StreamRun {
  final?: AssistantMessage;
  firstTextMs?: number;
  textChars: number;
}

/** Hands each piece of text to `onText` (none once `signal` aborts) and keeps the reply's final message. */
async function relayText(
  events: AsyncIterable<AssistantMessageEvent>, run: StreamRun, startedAt: number, signal: AbortSignal | undefined, onText: (text: string) => void,
): Promise<void> {
  for await (const event of events) {
    if (event.type === "text_delta" && !signal?.aborted) {
      run.firstTextMs ??= Date.now() - startedAt;
      run.textChars += event.delta.length;
      onText(event.delta);
    } else if (event.type === "done") {
      run.final = event.message;
    } else if (event.type === "error") {
      run.final = event.error;
    }
  }
}

/** A reply that was cancelled, failed, or never ended throws; one that stopped at its length limit stands. */
function throwUnlessComplete(final: AssistantMessage | undefined, label: string, signal: AbortSignal | undefined): void {
  if (signal?.aborted || final?.stopReason === "aborted") throw abortError();
  if (!final) throw new Error(`The model ${label} ended its reply without finishing it.`);
  if (final.stopReason === "error") throw new Error(final.errorMessage?.trim() || `The model ${label} returned an error.`);
}

/**
 * Streams one reply with `modelRuntime.streamSimple`: no Pi session, no tools, nothing written. The agent services are made once and
 * kept, since a conversation asks again every few seconds; a model that cannot be found makes them again once, for a provider the
 * user signed in to after they were made.
 */
export class PiTextStreamer implements RuntimeTextStreamer {
  private services: Promise<AgentSessionServices> | undefined;

  constructor(private readonly options: PiTextStreamerOptions) {}

  async stream(input: StreamInput, onText: (text: string) => void): Promise<void> {
    if (input.signal?.aborted) throw abortError();
    const { services, model, reasoning } = await this.resolve();
    const cap = Math.min(input.maxTokens ?? DEFAULT_MAX_TOKENS, this.options.maxTokensCap ?? Number.MAX_SAFE_INTEGER);
    const maxTokens = Math.max(1, Math.min(cap, model.maxTokens || Number.MAX_SAFE_INTEGER));
    const startedAt = Date.now();
    const run: StreamRun = { textChars: 0 };
    try {
      const events = services.modelRuntime.streamSimple(model, { systemPrompt: input.system, messages: contextMessages(model, input.messages) }, {
        maxTokens,
        ...(input.signal ? { signal: input.signal } : {}),
        ...(reasoning ? { reasoning } : {}),
        ...(input.cacheKey ? { sessionId: input.cacheKey } : {}),
      });
      await relayText(events, run, startedAt, input.signal, onText);
    } finally {
      this.reportUsage(model, run.final);
      logAgentd("pi text stream", {
        provider: model.provider, model: model.id, reasoning: reasoning ?? "off", maxTokens,
        stopReason: run.final?.stopReason ?? (input.signal?.aborted ? "aborted" : "none"), firstTextMs: run.firstTextMs, textChars: run.textChars,
        outputTokens: run.final?.usage?.output, durationMs: Date.now() - startedAt,
      });
    }
    throwUnlessComplete(run.final, `${model.provider}/${model.id}`, input.signal);
  }

  private async resolve(): Promise<{ services: AgentSessionServices; model: StreamModel; reasoning: Exclude<ThinkingLevel, "off"> | undefined }> {
    const choice = this.options.modelSelection();
    for (let attempt = 0; ; attempt += 1) {
      this.services ??= this.createServices();
      let services: AgentSessionServices;
      try {
        services = await this.services;
      } catch (error) {
        this.services = undefined;
        throw error;
      }
      const model = await modelFromServices(services, choice.pattern);
      if (model && services.modelRuntime.hasConfiguredAuth(model.provider)) {
        return { services, model, reasoning: reasoningFor(model, choice.thinking) };
      }
      this.services = undefined;
      if (attempt >= 1) throw new Error(`The model ${choice.pattern} is not available. Sign in to its provider or choose another model in Settings.`);
    }
  }

  private createServices(): Promise<AgentSessionServices> {
    const create = this.options.createServices ?? createAgentSessionServices;
    return create({ cwd: this.options.cwd ?? process.cwd(), agentDir: this.options.agentDir ?? getAgentDir() });
  }

  private reportUsage(model: StreamModel, message: AssistantMessage | undefined): void {
    const usage = message?.usage;
    if (!this.options.onUsage || !usage) return;
    try {
      this.options.onUsage({
        provider: model.provider, model: model.id, timestamp: Date.now(),
        inputTokens: usage.input ?? 0, outputTokens: usage.output ?? 0, cacheReadTokens: usage.cacheRead ?? 0, cacheWriteTokens: usage.cacheWrite ?? 0,
        ...(typeof usage.cost?.total === "number" ? { costUsd: usage.cost.total } : {}),
      });
    } catch (error) {
      logAgentd("pi text stream usage callback failed", { error: error instanceof Error ? error.message : String(error) });
    }
  }
}
