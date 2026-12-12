import { createAgentSessionFromServices, createAgentSessionServices, getAgentDir, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import type { AgentSessionServices, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { ThinkingLevel } from "../protocol-base.js";
import { logAgentd } from "../local-log.js";
import { modelFromServices, scopedModelsFromServices } from "./pi-model-resolution.js";
import type { RuntimeCompletionTool, RuntimeHelperTool, RuntimeTextCompleter } from "./types.js";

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
  /** Called with the tokens each model reply spent, including a reply that failed or was cut off. Must not throw. */
  onUsage?: (usage: TextCompletionUsage) => void;
  /** Upper bound on `maxTokens`. Defaults to the classification budget. `"model"` sets no bound of Picky's own: the model's maximum. */
  maxTokensCap?: number | "model";
}

/** What one model reply spent. */
export interface TextCompletionUsage {
  provider: string;
  model: string;
  timestamp: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Pi's price for the reply in US dollars (`usage.cost.total`), when it recorded one. */
  costUsd?: number;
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

/**
 * The reasoning level to ask for. Left out, it means off: the providers then turn thinking off. A model that cannot turn it off
 * (`thinkingLevelMap.off === null`, such as GPT-6.3 Astra) would instead get its provider's default, so it is asked for `minimal`,
 * which Pi raises to the lowest level the model has.
 */
export function reasoningFor(
  model: { reasoning?: boolean; thinkingLevelMap?: Partial<Record<ThinkingLevel, string | null>> },
  thinking: ThinkingLevel | undefined,
): Exclude<ThinkingLevel, "off"> | undefined {
  if (thinking !== undefined && thinking !== "off") return thinking;
  return model.reasoning && model.thinkingLevelMap?.off === null ? "minimal" : undefined;
}

interface CompletionInput {
  system: string;
  prompt: string;
  maxTokens?: number;
  signal?: AbortSignal;
  /** See `PiTextCompleter.complete`. */
  tool?: RuntimeCompletionTool;
  /** Read-only tools the model may use before calling `tool`. Requires `tool`. See `PiTextCompleter.completeWithHelpers`. */
  helpers?: readonly RuntimeHelperTool[];
  /** Model turns allowed with `helpers`; after them the helpers refuse and ask for `tool`. Default 8. */
  maxTurns?: number;
}

interface ReplyUsage { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } }

const DEFAULT_MAX_TURNS = 8;
/** Turns past `maxTurns` the model gets to call `tool` before the run is stopped. */
const SUBMIT_GRACE_TURNS = 2;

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
    if (input.helpers?.length && input.tool) return await this.completeWithHelpers(input, input.tool, input.helpers);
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
    this.reportUsage(model, response.usage);
    const reply = readReply(response, input.tool?.name);
    // These calls open no session, so the session stream timing log never sees them. Record the outcome (no text).
    logAgentd("pi text completion", {
      provider: model.provider, model: model.id, reasoning: reasoning ?? "off", maxTokens,
      stopReason: response.stopReason, outputTokens: response.usage?.output, reasoningTokens: response.usage?.reasoning,
      textChars: reply.text.length, toolCalled: input.tool ? (reply.toolCall ? 1 : 0) : undefined, durationMs: Date.now() - startedAt,
    });
    return replyOrThrow(response, reply, `${model.provider}/${model.id}`, maxTokens, input.tool?.name);
  }

  /**
   * A short Pi agent run in memory: the same agent loop as a Pickle or Task, but with Pi's built-in tools, extensions,
   * skills, MCP, prompt templates, and context files all off, so the model can call only `helpers` and `tool`. Calling
   * `tool` ends the run and its arguments are the result. Nothing is written: the session lives in memory and settings
   * are an in-memory copy, so the run cannot change the user's Pi defaults.
   */
  private async completeWithHelpers(input: CompletionInput, tool: RuntimeCompletionTool, helpers: readonly RuntimeHelperTool[]): Promise<string> {
    const cwd = this.options.cwd ?? process.cwd();
    const agentDir = this.options.agentDir ?? (this.options.getAgentDir ?? getAgentDir)();
    const createServices = this.options.createServices ?? createAgentSessionServices;
    const services = await createServices({
      cwd, agentDir,
      settingsManager: SettingsManager.inMemory({}),
      resourceLoaderOptions: {
        noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
        systemPrompt: input.system,
      },
    });
    const { model, reasoning } = await this.resolveModel(services);
    const maxTurns = input.maxTurns ?? DEFAULT_MAX_TURNS;
    let turns = 0;
    let helperCalls = 0;
    let submitted: string | undefined;
    const helperTools: ToolDefinition[] = helpers.map((helper) => ({
      name: helper.name,
      label: helper.name,
      description: helper.description,
      parameters: Type.Unsafe(helper.parameters),
      execute: async (_id, params, signal) => {
        helperCalls += 1;
        const text = turns >= maxTurns
          ? `No turns left. Call ${tool.name} now with what you have verified.`
          : await helper.execute(params as Record<string, unknown>, signal);
        return { content: [{ type: "text" as const, text }], details: {} };
      },
    }));
    const submitTool: ToolDefinition = {
      name: tool.name,
      label: tool.name,
      description: tool.description,
      parameters: Type.Unsafe(tool.parameters),
      constrainedSampling: { type: "json_schema", strict: "prefer" },
      execute: async (_id, params) => {
        submitted = JSON.stringify(params);
        return { content: [{ type: "text" as const, text: "Submitted." }], details: {}, terminate: true };
      },
    };
    const { session } = await createAgentSessionFromServices({
      services,
      sessionManager: SessionManager.inMemory(cwd),
      model,
      thinkingLevel: reasoning ?? "off",
      tools: [...helpers.map((helper) => helper.name), tool.name],
      customTools: [...helperTools, submitTool],
    });
    const startedAt = Date.now();
    let lastStop: { stopReason: string; errorMessage?: string } | undefined;
    const unsubscribe = session.subscribe((event) => {
      if (event.type !== "turn_end") return;
      turns += 1;
      const message = event.message as { role?: string; stopReason?: string; errorMessage?: string };
      if (message.role === "assistant") this.reportUsage(model, (message as { usage?: ReplyUsage }).usage);
      if (message.role === "assistant") lastStop = { stopReason: message.stopReason ?? "", errorMessage: message.errorMessage };
      if (submitted === undefined && turns > maxTurns + SUBMIT_GRACE_TURNS) void session.abort();
    });
    const onAbort = () => { void session.abort(); };
    input.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      await session.prompt(input.prompt);
    } finally {
      input.signal?.removeEventListener("abort", onAbort);
      unsubscribe();
      session.dispose();
    }
    const label = `${model.provider}/${model.id}`;
    logAgentd("pi agent completion", {
      provider: model.provider, model: model.id, reasoning: reasoning ?? "off", turns, helperCalls,
      submitted: submitted === undefined ? 0 : 1, stopReason: lastStop?.stopReason, durationMs: Date.now() - startedAt,
    });
    if (submitted !== undefined) return submitted;
    throw unsubmittedError({ aborted: input.signal?.aborted === true, overTurns: turns > maxTurns + SUBMIT_GRACE_TURNS, lastStop, label, maxTokens: model.maxTokens, maxTurns, toolName: tool.name });
  }

  private reportUsage(model: { provider: string; id: string }, usage: ReplyUsage | undefined): void {
    if (!this.options.onUsage || !usage) return;
    try {
      this.options.onUsage({
        provider: model.provider,
        model: model.id,
        timestamp: Date.now(),
        inputTokens: usage.input ?? 0,
        outputTokens: usage.output ?? 0,
        cacheReadTokens: usage.cacheRead ?? 0,
        cacheWriteTokens: usage.cacheWrite ?? 0,
        ...(typeof usage.cost?.total === "number" ? { costUsd: usage.cost.total } : {}),
      });
    } catch (error) {
      logAgentd("pi text completion usage callback failed", { error: error instanceof Error ? error.message : String(error) });
    }
  }

  private async resolveModel(services: AgentSessionServices) {
    const selection = this.options.modelSelection;
    if (typeof selection !== "function") {
      const model = await lowCostAuthenticatedModelFromServices(services);
      if (!model) throw new Error("No authenticated text model is available for background classification");
      return { model, reasoning: reasoningFor(model, undefined) };
    }
    const choice = selection();
    const model = await modelFromServices(services, choice.pattern);
    if (!model || !services.modelRuntime.hasConfiguredAuth(model.provider)) {
      throw new Error(`The model ${choice.pattern} is not available. Sign in to its provider or choose another model in Settings.`);
    }
    return { model, reasoning: reasoningFor(model, choice.thinking) };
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

/** Why an agent run ended without calling its submit tool. */
function unsubmittedError(run: {
  aborted: boolean; overTurns: boolean; lastStop: { stopReason: string; errorMessage?: string } | undefined;
  label: string; maxTokens: number; maxTurns: number; toolName: string;
}): Error {
  if (run.aborted) return new Error("The run was cancelled.");
  if (run.overTurns) return new Error(`The model ${run.label} did not call ${run.toolName} within ${run.maxTurns + SUBMIT_GRACE_TURNS} turns.`);
  try {
    replyOrThrow({ stopReason: run.lastStop?.stopReason ?? "stop", errorMessage: run.lastStop?.errorMessage }, { text: "", toolCall: undefined }, run.label, run.maxTokens, run.toolName);
    return new Error(`The model ${run.label} answered without calling ${run.toolName}.`);
  } catch (error) {
    return error as Error;
  }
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
