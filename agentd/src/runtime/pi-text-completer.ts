import { createAgentSessionServices, getAgentDir } from "@earendil-works/pi-coding-agent";
import type { AgentSessionServices } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { ThinkingLevel } from "../protocol-base.js";
import { logAgentd } from "../local-log.js";
import { modelFromServices, scopedModelsFromServices } from "./pi-model-resolution.js";
import type { RuntimeCompletionTool, RuntimeTextCompleter } from "./types.js";

const CLASSIFICATION_MAX_TOKENS = 300;

export interface PiTextCompleterOptions {
  cwd?: string;
  agentDir?: string;
  createServices?: typeof createAgentSessionServices;
  getAgentDir?: typeof getAgentDir;
  /**
   * `lowCost` (the default) picks the cheapest authenticated model, for short background classification.
   * A function names the model Picky chose for the work, read on every call. It never falls back to Pi's
   * default model: Picky's model settings are its own. The function may throw to explain why no model is chosen.
   */
  modelSelection?: "lowCost" | (() => TextCompletionModelChoice);
  /** Upper bound on `maxTokens`. Defaults to the classification budget. `"model"` sets no bound of Picky's own: the model's maximum. */
  maxTokensCap?: number | "model";
}

interface LowCostModel {
  id: string;
  provider: string;
  input: readonly string[];
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

/**
 * Opens no Pi session and writes no transcript. It resolves only authenticated
 * models and uses Pi's published per-million-token price metadata to avoid a
 * user's expensive default model for background classification.
 */
/** A model pattern as Picky's settings store it (`provider/id`), and the thinking level to ask for. */
export interface TextCompletionModelChoice {
  pattern: string;
  thinking?: ThinkingLevel;
}

interface CompletionInput {
  system: string;
  prompt: string;
  maxTokens?: number;
  signal?: AbortSignal;
  /** See `PiTextCompleter.complete`. */
  tool?: RuntimeCompletionTool;
}

/** The one tool, strict where the provider supports it; Pi drops `strict` for a model that cannot take it. */
function strictTool(tool: RuntimeCompletionTool) {
  return {
    name: tool.name,
    description: tool.description,
    parameters: Type.Unsafe(tool.parameters),
    constrainedSampling: { type: "json_schema" as const, strict: "prefer" as const },
  };
}

function readReply(response: Awaited<ReturnType<AgentSessionServices["modelRuntime"]["completeSimple"]>>, toolName: string | undefined) {
  const text = response.content.filter((part) => part.type === "text").map((part) => part.text).join("");
  const toolCall = toolName === undefined
    ? undefined
    : response.content.flatMap((part) => (part.type === "toolCall" && part.name === toolName ? [part] : []))[0];
  return { text, toolCall };
}

/** An error or cut-off reply arrives as a message with little or no text; say why instead of returning it. */
function replyOrThrow(
  response: { stopReason: string; errorMessage?: string },
  reply: ReturnType<typeof readReply>,
  label: string,
  maxTokens: number,
  toolName: string | undefined,
): string {
  if (response.stopReason === "error" || response.stopReason === "aborted") {
    throw new Error(response.errorMessage?.trim() || `The model ${label} returned an error.`);
  }
  if (response.stopReason === "length") {
    const error = new Error(`The model ${label} reached its ${maxTokens}-token output limit before finishing.`);
    error.name = "OutputLimitError"; // memory cleanup splits its input and retries on this
    throw error;
  }
  if (toolName === undefined) return reply.text;
  if (!reply.toolCall) throw new Error(`The model ${label} answered without calling ${toolName}.`);
  if (reply.toolCall.argumentsError) throw new Error(`The model ${label} sent invalid ${toolName} arguments: ${reply.toolCall.argumentsError}`);
  return JSON.stringify(reply.toolCall.arguments);
}

export class PiTextCompleter implements RuntimeTextCompleter {
  constructor(private readonly options: PiTextCompleterOptions = {}) {}

  /**
   * With `tool`, the model gets that one tool and nothing else, as a strict tool so the provider holds its arguments
   * to the schema, and the result is the tool call's arguments as JSON text. A reply that does not call it fails.
   * The call is not forced (`tool_choice` stays automatic): some models reject a forced call, and a forced call on
   * others skips thinking.
   */
  async complete(input: CompletionInput): Promise<string> {
    const services = await this.createServices();
    const { model, reasoning } = await this.resolveModel(services);
    // Never ask for more than the model can write; providers reject a ceiling above it.
    const cap = this.options.maxTokensCap ?? CLASSIFICATION_MAX_TOKENS;
    const modelMax = model.maxTokens || Number.MAX_SAFE_INTEGER;
    const maxTokens = cap === "model" ? modelMax : Math.min(boundedMaxTokens(input.maxTokens, cap), modelMax);
    const startedAt = Date.now();
    const response = await services.modelRuntime.completeSimple(model, {
      systemPrompt: input.system,
      messages: [{ role: "user", content: [{ type: "text", text: input.prompt }], timestamp: Date.now() }],
      ...(input.tool ? { tools: [strictTool(input.tool)] } : {}),
    }, { maxTokens, signal: input.signal, ...(reasoning ? { reasoning } : {}), ...(input.tool ? { toolChoice: "auto" as const } : {}) });
    const reply = readReply(response, input.tool?.name);
    // These calls open no session, so the session stream timing log never sees them. Record the outcome (no text).
    logAgentd("pi text completion", {
      provider: model.provider, model: model.id, reasoning: reasoning ?? "off", maxTokens,
      stopReason: response.stopReason, outputTokens: response.usage?.output, reasoningTokens: response.usage?.reasoning,
      textChars: reply.text.length, toolCalled: input.tool ? (reply.toolCall ? 1 : 0) : undefined, durationMs: Date.now() - startedAt,
    });
    return replyOrThrow(response, reply, `${model.provider}/${model.id}`, maxTokens, input.tool?.name);
  }

  private async resolveModel(services: AgentSessionServices) {
    const selection = this.options.modelSelection;
    if (typeof selection !== "function") {
      const model = await lowCostAuthenticatedModelFromServices(services);
      if (!model) throw new Error("No authenticated text model is available for background classification");
      return { model, reasoning: undefined };
    }
    const choice = selection();
    const model = await modelFromServices(services, choice.pattern);
    if (!model || !services.modelRuntime.hasConfiguredAuth(model.provider)) {
      throw new Error(`The model ${choice.pattern} is not available. Sign in to its provider or choose another model in Settings.`);
    }
    const reasoning: Exclude<ThinkingLevel, "off"> | undefined = choice.thinking === "off" ? undefined : choice.thinking;
    return { model, reasoning };
  }

  private async createServices(): Promise<AgentSessionServices> {
    const createServices = this.options.createServices ?? createAgentSessionServices;
    const agentDir = this.options.agentDir ?? (this.options.getAgentDir ?? getAgentDir)();
    return await createServices({ cwd: this.options.cwd ?? process.cwd(), agentDir });
  }
}

export async function lowCostAuthenticatedModelFromServices(
  services: AgentSessionServices,
  resolveScopedModels: typeof scopedModelsFromServices = scopedModelsFromServices,
) {
  const enabledModels = services.settingsManager?.getEnabledModels?.();
  const scopedModels = await resolveScopedModels(services);
  // An unmatched explicit scope is still a constraint, not permission to send
  // background work to another authenticated provider.
  const candidates = enabledModels?.length
    ? scopedModels.map((entry) => entry.model)
    : await services.modelRuntime.getAvailable();
  return selectLowCostAuthenticatedModel(candidates, (provider) => services.modelRuntime.hasConfiguredAuth(provider));
}

export function selectLowCostAuthenticatedModel<T extends LowCostModel>(
  candidates: readonly T[],
  hasConfiguredAuth: (provider: string) => boolean,
): T | undefined {
  return candidates
    .filter((model) => model.input.includes("text") && hasConfiguredAuth(model.provider))
    .sort((lhs, rhs) => (
      totalRate(lhs).localeCompare(totalRate(rhs))
      || lhs.provider.localeCompare(rhs.provider)
      || lhs.id.localeCompare(rhs.id)
    ))[0];
}

function boundedMaxTokens(requested: number | undefined, cap: number): number {
  if (!Number.isFinite(requested)) return cap;
  return Math.min(cap, Math.max(1, Math.floor(requested!)));
}

function totalRate(model: LowCostModel): string {
  // Fixed-width encoding preserves numeric order without making assumptions about
  // provider or model names. All rates are Pi's published USD-per-million values.
  const total = model.cost.input + model.cost.output + model.cost.cacheRead + model.cost.cacheWrite;
  return total.toFixed(12).padStart(24, "0");
}
