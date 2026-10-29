import { createAgentSessionServices, getAgentDir } from "@earendil-works/pi-coding-agent";
import type { AgentSessionServices } from "@earendil-works/pi-coding-agent";
import type { ThinkingLevel } from "../protocol-base.js";
import { logAgentd } from "../local-log.js";
import { modelFromServices, scopedModelsFromServices } from "./pi-model-resolution.js";
import type { RuntimeTextCompleter } from "./types.js";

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
  /** Upper bound on `maxTokens`. Defaults to the classification budget. */
  maxTokensCap?: number;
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

export class PiTextCompleter implements RuntimeTextCompleter {
  constructor(private readonly options: PiTextCompleterOptions = {}) {}

  async complete(input: { system: string; prompt: string; maxTokens?: number; signal?: AbortSignal }): Promise<string> {
    const services = await this.createServices();
    const selection = this.options.modelSelection;
    let model;
    let reasoning: Exclude<ThinkingLevel, "off"> | undefined;
    if (typeof selection === "function") {
      const choice = selection();
      model = await modelFromServices(services, choice.pattern);
      if (!model || !services.modelRuntime.hasConfiguredAuth(model.provider)) {
        throw new Error(`The model ${choice.pattern} is not available. Sign in to its provider or choose another model in Settings.`);
      }
      reasoning = choice.thinking === "off" ? undefined : choice.thinking;
    } else {
      model = await lowCostAuthenticatedModelFromServices(services);
      if (!model) throw new Error("No authenticated text model is available for background classification");
    }
    // Never ask for more than the model can write; providers reject a ceiling above it.
    const maxTokens = Math.min(boundedMaxTokens(input.maxTokens, this.options.maxTokensCap ?? CLASSIFICATION_MAX_TOKENS), model.maxTokens || Number.MAX_SAFE_INTEGER);
    const startedAt = Date.now();
    const response = await services.modelRuntime.completeSimple(model, {
      systemPrompt: input.system,
      messages: [{ role: "user", content: [{ type: "text", text: input.prompt }], timestamp: Date.now() }],
    }, { maxTokens, signal: input.signal, ...(reasoning ? { reasoning } : {}) });
    const text = response.content
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("");
    // These calls open no session, so the session stream timing log never sees them. Record the outcome (no text).
    logAgentd("pi text completion", {
      provider: model.provider, model: model.id, reasoning: reasoning ?? "off", maxTokens,
      stopReason: response.stopReason, outputTokens: response.usage?.output, reasoningTokens: response.usage?.reasoning,
      textChars: text.length, durationMs: Date.now() - startedAt,
    });
    // An error or cut-off reply arrives as a message with little or no text; say why instead of returning it.
    if (response.stopReason === "error" || response.stopReason === "aborted") {
      throw new Error(response.errorMessage?.trim() || `The model ${model.provider}/${model.id} returned an error.`);
    }
    if (response.stopReason === "length") {
      throw new Error(`The model ${model.provider}/${model.id} reached its ${maxTokens}-token output limit before finishing.`);
    }
    return text;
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
