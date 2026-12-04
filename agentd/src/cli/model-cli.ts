import type { Command } from "commander";
import { ThinkingLevelSchema, type ThinkingLevel } from "../protocol-base.js";
import type { EventEnvelope, PickyMainAgentModelOption, PickyAgentSession } from "../protocol.js";
import { matchAck, printResult, type CliDeps } from "./cli-deps.js";
import { findPickle, getPickleSession } from "./pickle-lookup.js";

/** `picky model-list` and `picky pickle-model`, and the model and thinking-level choice `pickle-create --model/--thinking` makes. */

/** A model change acts on the Pickle's runtime, which may have to start first. */
const RUNTIME_ACTION_TIMEOUT_MS = 60_000;

type RuntimeOptionsSnapshot = Extract<EventEnvelope, { type: "sessionRuntimeOptionsSnapshot" }>;

export class ModelChoiceError extends Error {}

/**
 * The one model `name` means: equal to its `pattern`, to `provider/modelId`, to `modelId`, or to its display name, ignoring case.
 * `models` first; `fallback` (every model, not only the scoped ones) only when `models` has no match.
 */
export function resolveModelName(name: string, models: readonly PickyMainAgentModelOption[], fallback: readonly PickyMainAgentModelOption[] = []): PickyMainAgentModelOption {
  const wanted = name.trim().toLowerCase();
  if (!wanted) throw new ModelChoiceError("--model cannot be empty");
  for (const list of [models, fallback]) {
    const matches = uniqueModels(list.filter((model) => modelNames(model).includes(wanted)));
    if (matches.length === 1) return matches[0]!;
    if (matches.length > 1) throw new ModelChoiceError(`Several models match "${name}"; pass one of:\n${matches.map(describeModel).join("\n")}`);
  }
  const known = uniqueModels([...models, ...fallback]);
  throw new ModelChoiceError(`No model matches "${name}". Models:\n${known.length > 0 ? known.map(describeModel).join("\n") : "(none)"}`);
}

/**
 * The model `name` means for one Pickle. A Pickle whose session has a model scope (the models enabled in Picky's settings) takes
 * only those, whatever else is signed in; without a scope it takes any model.
 */
export function resolveSessionModel(name: string, snapshot: Pick<RuntimeOptionsSnapshot, "models" | "allModels">): PickyMainAgentModelOption {
  if (snapshot.models.length === 0) return resolveModelName(name, snapshot.allModels ?? []);
  try {
    return resolveModelName(name, snapshot.models);
  } catch (error) {
    if (!(error instanceof ModelChoiceError) || error.message.startsWith("Several")) throw error;
    throw new ModelChoiceError(`"${name}" is not one of the models enabled for Pickles in Picky's settings. Models:\n${snapshot.models.map(describeModel).join("\n")}`);
  }
}

export async function fetchSessionRuntimeOptions(deps: Pick<CliDeps, "send">, sessionId: string): Promise<RuntimeOptionsSnapshot> {
  return await deps.send(
    { type: "listSessionRuntimeOptions", sessionId },
    (event, commandId) => (event.type === "sessionRuntimeOptionsSnapshot" && event.requestId === commandId ? event : null),
    { timeoutMs: RUNTIME_ACTION_TIMEOUT_MS },
  );
}

function modelNames(model: PickyMainAgentModelOption): string[] {
  return [model.pattern, `${model.provider}/${model.modelId}`, model.modelId, model.displayName].map((value) => value.toLowerCase());
}

function uniqueModels(models: readonly PickyMainAgentModelOption[]): PickyMainAgentModelOption[] {
  const seen = new Set<string>();
  return models.filter((model) => {
    const key = `${model.provider}/${model.modelId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** `pattern`, display name, and `fast` when the model has a fast mode: one model per line of `model-list`. */
export function describeModel(model: PickyMainAgentModelOption): string {
  return `${model.pattern}\t${model.displayName}${model.fastModeSupported ? "\tfast" : ""}`;
}

export function resolveThinkingLevel(raw: string, levels: readonly string[] = ThinkingLevelSchema.options): ThinkingLevel {
  const wanted = raw.trim().toLowerCase();
  const level = levels.find((candidate) => candidate === wanted);
  if (!level) throw new ModelChoiceError(`--thinking must be one of ${levels.join(", ")}`);
  return level as ThinkingLevel;
}

export function parseFastOption(raw: string): boolean {
  const value = raw.trim().toLowerCase();
  if (value === "on" || value === "true") return true;
  if (value === "off" || value === "false") return false;
  throw new ModelChoiceError("--fast must be on or off");
}

export async function fetchMainAgentModels(deps: Pick<CliDeps, "send">): Promise<PickyMainAgentModelOption[]> {
  // The snapshot carries no command id; the first one this connection receives is the answer.
  const snapshot = await deps.send({ type: "listMainAgentModels" }, (event) => (event.type === "mainAgentModelsSnapshot" ? event : null), { timeoutMs: 30_000 });
  return snapshot.models;
}

/** Sets the model and the thinking level of a Pickle, in that order. Each change waits for the daemon's ack. */
export async function applySessionRuntimeChoice(deps: Pick<CliDeps, "send">, sessionId: string, choice: { model?: PickyMainAgentModelOption | undefined; thinkingLevel?: ThinkingLevel | undefined; fast?: boolean | undefined }): Promise<string[]> {
  const changed: string[] = [];
  if (choice.model) {
    await deps.send({ type: "setSessionModel", sessionId, provider: choice.model.provider, modelId: choice.model.modelId }, matchAck, { timeoutMs: RUNTIME_ACTION_TIMEOUT_MS });
    changed.push("model");
  }
  if (choice.thinkingLevel) {
    await deps.send({ type: "setSessionThinkingLevel", sessionId, thinkingLevel: choice.thinkingLevel }, matchAck, { timeoutMs: RUNTIME_ACTION_TIMEOUT_MS });
    changed.push("thinkingLevel");
  }
  if (choice.fast !== undefined) {
    await deps.send({ type: "setSessionFastMode", sessionId, enabled: choice.fast }, matchAck, { timeoutMs: RUNTIME_ACTION_TIMEOUT_MS });
    changed.push("fastMode");
  }
  return changed;
}

function choiceInput<T>(deps: CliDeps, read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof ModelChoiceError) deps.fail(error.message, 64);
    throw error;
  }
}

function runtimeLines(session: PickyAgentSession): string[] {
  return [
    `model: ${session.currentAssistantRun?.model ?? "(default)"}`,
    `thinking: ${session.currentAssistantRun?.thinkingLevel ?? "(default)"}`,
    `fast: ${session.fastMode === true ? "on" : "off"}`,
  ];
}

interface PickleModelOptions {
  model?: string;
  thinking?: string;
  fast?: string;
  json?: boolean;
}

async function runPickleModel(deps: CliDeps, reference: string, options: PickleModelOptions): Promise<void> {
  if (options.fast !== undefined && deps.isMainAgent()) deps.fail("Fast mode costs more, so only the user changes it; --fast is not available from the Picky main agent", 64);
  const session = await findPickle(deps, reference);
  const snapshot = await fetchSessionRuntimeOptions(deps, session.id);
  const { model, thinkingLevel, fast } = choiceInput(deps, () => ({
    model: options.model === undefined ? undefined : resolveSessionModel(options.model, snapshot),
    thinkingLevel: options.thinking === undefined ? undefined : resolveThinkingLevel(options.thinking, snapshot.thinkingLevels),
    fast: options.fast === undefined ? undefined : parseFastOption(options.fast),
  }));
  if (!model && !thinkingLevel && fast === undefined) {
    printRuntimeOptions(deps, session, snapshot, options.json);
    return;
  }
  const changed = await applySessionRuntimeChoice(deps, session.id, { model, thinkingLevel, fast });
  // The Pickle's last run still names the model it ran with until its next request, so a value just chosen wins.
  const after = await getPickleSession(deps, session.id);
  const result = { id: after.id, ...runtimeAfterChange(after, model, thinkingLevel), fastMode: after.fastMode === true, changed };
  printResult(deps, options.json, result, [`Updated ${after.id}: ${changed.join(", ")}`, `model: ${result.model ?? "(default)"}`, `thinking: ${result.thinkingLevel ?? "(default)"}`, `fast: ${result.fastMode ? "on" : "off"}`]);
}

function runtimeAfterChange(after: PickyAgentSession, model: PickyMainAgentModelOption | undefined, thinkingLevel: ThinkingLevel | undefined): { model: string | null; thinkingLevel: string | null } {
  return {
    model: model ? `${model.provider}/${model.modelId}` : after.currentAssistantRun?.model ?? null,
    thinkingLevel: thinkingLevel ?? after.currentAssistantRun?.thinkingLevel ?? null,
  };
}

function printRuntimeOptions(deps: CliDeps, session: PickyAgentSession, snapshot: RuntimeOptionsSnapshot, json: boolean | undefined): void {
  const current = { model: session.currentAssistantRun?.model ?? null, thinkingLevel: session.currentAssistantRun?.thinkingLevel ?? null, fastMode: session.fastMode === true };
  printResult(deps, json, { id: session.id, ...current, changed: [], models: snapshot.models, thinkingLevels: snapshot.thinkingLevels }, [
    session.id,
    ...runtimeLines(session),
    "models:",
    ...snapshot.models.map((option) => `  ${describeModel(option)}`),
    `thinking levels: ${snapshot.thinkingLevels.join(", ")}`,
  ]);
}

export function registerModelCommands(program: Command, deps: CliDeps): void {
  program
    .command("model-list")
    .description("List the models Picky can use: what settings-set mainAgent.model and pickleAgent.model take. A Pickle takes the ones enabled in Picky's settings, which picky pickle-model <pickle> prints.")
    .option("--json", "Emit { schemaVersion: 1, models } to stdout")
    .addHelpText("after", `
Output: one model per line, "<pattern>\\t<display name>", and "\\tfast" when the
model has a fast mode. Pass the pattern (or provider/model id, model id, or display name).
`)
    .action(async (options: { json?: boolean }) => {
      await deps.run(async () => {
        const models = await fetchMainAgentModels(deps);
        printResult(deps, options.json, { models }, models.length > 0 ? models.map(describeModel) : "(no models; sign in to a provider in Picky's settings)");
      });
    });

  program
    .command("pickle-model <pickle>")
    .description("Show or change the model, thinking level, and fast mode a Pickle runs with. <pickle> is a session id, latest, or a title.")
    .option("--model <name>", "Model pattern, provider/model id, model id, or display name (see the choices this prints)")
    .option("--thinking <level>", "Thinking level, one of the choices this prints")
    .option("--fast <on|off>", "Provider fast mode, where the model has one (costs more; not available to the main agent)")
    .option("--json", "Emit { schemaVersion: 1, id, model, thinkingLevel, fastMode, changed } (and models, thinkingLevels when nothing changed)")
    .addHelpText("after", `
Without an option it prints the current model, thinking level, and fast mode, then
the choices. Changes apply from the Pickle's next request: model, then thinking, then fast.

Examples:
  $ picky pickle-model pickle-abc
  $ picky pickle-model latest --model anthropic/claude-sonnet-5-5 --thinking high
`)
    .action(async (reference: string, options: PickleModelOptions) => {
      await deps.run(() => runPickleModel(deps, reference, options));
    });
}
