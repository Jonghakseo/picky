import path from "node:path";
import { resolveCliModel, type InlineExtension, type ModelRuntime } from "@earendil-works/pi-coding-agent";
import { copyEnvironment, joinPathList, pathOf, setPath, splitPathList } from "../../platform/env.js";
import { folderKey } from "../../platform/paths.js";
import { ENV_TASK_APP_SUPPORT_DIR, ENV_TASK_INBOX_KEY, ENV_TASK_SCHEDULED_RUN, ENV_TASK_VAULT_KEY, ENV_WORKER_MARKER } from "./protocol.js";
import { createRpcWorker, resolveWorkerExtensionPath } from "./rpc-worker.js";
import { buildTaskConfig, DEFAULT_TASK_TIER, resolveDefaultPresets, type TaskPresetOverrides } from "./routing/config.js";
import type { EvaluationContext, EvaluationResult, ModelSelection, TaskConfig, TaskContextSnapshot, TaskRecord, TaskTier, TaskWorker, ThinkingLevel, WorkerEvents, WorkerFactory } from "./types.js";

/**
 * Interactive tools that cannot work in an unattended worker. A worker that asks the user directly
 * would only be cancelled; it reports a blocked status instead and Picky asks.
 */
export const WORKER_UNATTENDED_EXCLUDED_TOOLS = ["ask_user_question"] as const;

/**
 * The worker's environment: the daemon's own, minus every `PICKY_*` variable (the daemon token,
 * app-support pointers, launcher flags), with the internal `picky` CLI folder first on PATH. The
 * wrapper there carries its own app-support pointer, so the worker reaches this Picky without the
 * daemon's variables; the CLI then refuses everything outside the worker's allowance
 * (`domain/task-worker-cli-policy.ts`). Provider credentials the user configured through the
 * environment stay available to the worker's Pi.
 */
export function taskWorkerEnvironment(env: NodeJS.ProcessEnv, internalBinDir: string): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(copyEnvironment(env))) {
    if (value === undefined || key.startsWith("PICKY_")) continue;
    result[key] = value;
  }
  const bin = path.resolve(internalBinDir);
  const others = splitPathList(pathOf(result)).filter((entry) => folderKey(path.resolve(entry)) !== folderKey(bin));
  setPath(result, joinPathList([bin, ...others]));
  return result;
}

/** Issues the key a worker process presents with its Vault or inbox tools, and ends it with the process (`TaskVaultCalls.open`, `TaskInboxCalls.open`). */
export interface TaskWorkerKeys {
  open(taskId: string): { key: string; close(): void };
}
export type TaskWorkerVault = TaskWorkerKeys;

/**
 * The environment of a command the primary runs for a worker (`vault_run_command`, docs/vault-implementation.md 15): what the worker's
 * own shell would give it. None of the daemon's `PICKY_*` variables, and the worker's mark, so a `picky` call inside the command keeps
 * to a worker's allowance.
 */
export function taskWorkerCommandEnvironment(env: NodeJS.ProcessEnv, internalBinDir: string): NodeJS.ProcessEnv {
  return { ...taskWorkerEnvironment(env, internalBinDir), [ENV_WORKER_MARKER]: "1" };
}

export interface PickyTaskWorkerOptions {
  /** `<app support>/bin`, where agentd installs the internal `picky` wrapper. */
  internalBinDir: string;
  /** Gives the worker Vault tools (the main agent's Tasks and scheduled jobs' runs). Without it the worker has none (a meeting's Task). */
  vault?: TaskWorkerVault;
  /**
   * A scheduled job's runs (`application/scheduled-tasks.ts`): the worker is told so (`PICKY_TASK_SCHEDULED_RUN`, for Gmail's reading
   * tools) and gets a key for its inbox tools from `scheduled.inbox`. Absent for the main agent's and meetings' Tasks.
   */
  scheduled?: { inbox?: TaskWorkerKeys };
  /** This Picky's app support directory, where the worker's Google tools find the daemon. Without it they look in the default place. */
  appSupportDir?: string;
  env?: NodeJS.ProcessEnv;
  nodePath?: string;
}

/**
 * The worker's MCP: the CLI's built-in MCP is off and `worker-mcp` connects the main agent's
 * servers with Picky's credential store instead.
 */
export function taskWorkerMcpArgs(): string[] {
  return [
    // Keep `--no-mcp`, even though workers do use MCP. It turns off only the CLI's built-in MCP
    // extension; `worker-mcp` below provides MCP, and the CLI's codemode and tool_search are
    // separate built-ins that stay loaded. The built-in MCP must never run in a worker: it uses
    // Pi's default credential store, which moves URL-keyed OAuth entries in `mcp-auth.json` and
    // signs an older Pi CLI out of every OAuth server (`picky-mcp-credentials.ts`).
    // Without the flag, Pi still drops the built-in only because `worker-mcp` registers `/mcp`
    // too (with a startup warning). If `worker-mcp` ever failed to load, the built-in would
    // silently take over with that credential store. With the flag, that failure means no MCP.
    "--no-mcp",
    "--extension",
    resolveWorkerExtensionPath("worker-mcp", "MCP"),
  ];
}

/** The worker's memory: Picky's own tools and index, on the same files as its other sessions (`worker-memory`). */
export function taskWorkerMemoryArgs(): string[] {
  return ["--extension", resolveWorkerExtensionPath("worker-memory", "memory")];
}

/** The worker's Google tools: the ones that only read, with tokens asked of the primary per call (`worker-google`). */
export function taskWorkerGoogleArgs(): string[] {
  return ["--extension", resolveWorkerExtensionPath("worker-google", "Google")];
}

/** The worker's Vault tools, run by the primary for it (`worker-vault`). They register only in a worker that was given a key. */
export function taskWorkerVaultArgs(): string[] {
  return ["--extension", resolveWorkerExtensionPath("worker-vault", "Vault")];
}

/** The inbox tools of a scheduled job's run, run by the primary for it (`worker-inbox`). They register only in a worker that was given a key. */
export function taskWorkerInboxArgs(): string[] {
  return ["--extension", resolveWorkerExtensionPath("worker-inbox", "inbox")];
}

/** Every private extension a worker is started with, besides the bridge. */
export function taskWorkerExtensionArgs(): string[] {
  return [...taskWorkerMcpArgs(), ...taskWorkerMemoryArgs(), ...taskWorkerGoogleArgs(), ...taskWorkerVaultArgs(), ...taskWorkerInboxArgs()];
}

/**
 * What a worker process starts with: `taskWorkerEnvironment`, plus where its Google tools find this Picky, and for a scheduled job's
 * run the mark that it is one.
 */
export function taskWorkerProcessEnvironment(env: NodeJS.ProcessEnv, options: Pick<PickyTaskWorkerOptions, "internalBinDir" | "appSupportDir" | "scheduled">): NodeJS.ProcessEnv {
  return {
    ...taskWorkerEnvironment(env, options.internalBinDir),
    ...(options.appSupportDir ? { [ENV_TASK_APP_SUPPORT_DIR]: options.appSupportDir } : {}),
    ...(options.scheduled ? { [ENV_TASK_SCHEDULED_RUN]: "1" } : {}),
  };
}

/**
 * Workers run agentd's bundled Pi CLI with the same agent directory, credentials, resources, and
 * MCP servers as the main Picky agent.
 */
export function createPickyTaskWorkerFactory(options: PickyTaskWorkerOptions): WorkerFactory {
  return (workerOptions, events) => createWorkerWithVault(options.vault, workerOptions.taskId, events, (vaultEnv, vaultEvents) =>
    createWorkerWithKey(options.scheduled?.inbox, ENV_TASK_INBOX_KEY, workerOptions.taskId, vaultEvents, (inboxEnv, workerEvents) => createRpcWorker({
      ...workerOptions,
      env: { ...taskWorkerProcessEnvironment(options.env ?? process.env, options), ...vaultEnv, ...inboxEnv },
      ...(options.nodePath ? { nodePath: options.nodePath } : {}),
      excludeTools: [...WORKER_UNATTENDED_EXCLUDED_TOOLS],
      extraArgs: taskWorkerExtensionArgs(),
    }, workerEvents)));
}

/**
 * Makes a worker whose Vault key lives exactly as long as its process: the key is made first and handed to `create` as the
 * environment the process needs, and it ends when the process ends, by itself (`onExit`) or stopped by the manager. Without a Vault
 * the worker is made as it is, with nothing added.
 */
export function createWorkerWithVault(
  vault: TaskWorkerVault | undefined,
  taskId: string,
  events: WorkerEvents,
  create: (vaultEnv: NodeJS.ProcessEnv, events: WorkerEvents) => TaskWorker,
): TaskWorker {
  return createWorkerWithKey(vault, ENV_TASK_VAULT_KEY, taskId, events, create);
}

/** `createWorkerWithVault` for any key a worker's tools present: the key is put in `envName` and lives as long as the process. */
export function createWorkerWithKey(
  keys: TaskWorkerKeys | undefined,
  envName: string,
  taskId: string,
  events: WorkerEvents,
  create: (keyEnv: NodeJS.ProcessEnv, events: WorkerEvents) => TaskWorker,
): TaskWorker {
  if (!keys) return create({}, events);
  const key = keys.open(taskId);
  const worker = create({ [envName]: key.key }, { ...events, onExit: (error) => { key.close(); events.onExit(error); } });
  return {
    start: (input) => worker.start(input),
    update: (input) => worker.update(input),
    abort: () => worker.abort(),
    stop: async () => {
      try {
        return await worker.stop();
      } finally {
        key.close();
      }
    },
  };
}

/**
 * Holds the main agent's latest extension context so Task routing uses the same model registry,
 * credentials, and current model the main agent runs with, plus the user's per-tier model choices
 * from Picky's settings.
 */
export class MainTaskEvaluationContext {
  private current?: EvaluationContext;
  private presetOverrides: TaskPresetOverrides = {};

  /** Told after the main model or the user's tier choices may have changed. Subagent roles follow the tiers. */
  onTiersMayHaveChanged?: () => void;

  update(context: EvaluationContext | undefined): void {
    if (!context?.modelRegistry) return;
    this.current = context;
    this.onTiersMayHaveChanged?.();
  }

  /** Replaces the user's choices. Applies to the next evaluation; a running revision keeps its model. */
  setPresetOverrides(overrides: TaskPresetOverrides): void {
    this.presetOverrides = structuredClone(overrides);
    this.onTiersMayHaveChanged?.();
  }

  /**
   * The model and thinking level of every tier right now: the user's choice, or the automatic preset for the current
   * main model. Undefined until the main agent has started.
   */
  tierSelections(): Record<TaskTier, ModelSelection> | undefined {
    const model = this.currentModel();
    return model ? buildTaskConfig({ provider: model.provider, id: model.id }, this.presetOverrides).presets : undefined;
  }

  /**
   * What each tier uses when the user leaves it on automatic, for the current main model. Undefined
   * until the main agent has started, because the defaults follow the main model's provider.
   */
  automaticPresets(): Record<TaskTier, ModelSelection> | undefined {
    const model = this.currentModel();
    return model ? resolveDefaultPresets({ provider: model.provider, id: model.id }).presets : undefined;
  }

  /**
   * The model and thinking level the fast tier runs with right now: the user's choice for it, or its
   * automatic preset for the current main model. Undefined until the main agent has started.
   */
  fastSelection(): ModelSelection | undefined {
    const model = this.currentModel();
    return model ? buildTaskConfig({ provider: model.provider, id: model.id }, this.presetOverrides).presets.fast : undefined;
  }

  private currentModel(): EvaluationContext["model"] {
    try {
      return this.current?.model;
    } catch {
      return undefined;
    }
  }

  /** Captures the context on every main session start and turn. */
  extension(): InlineExtension {
    return {
      name: "picky-main-task-context",
      hidden: true,
      factory: (pi) => {
        pi.on("session_start", (_event, ctx) => this.update(ctx));
        pi.on("before_agent_start", (_event, ctx) => {
          this.update(ctx);
          return undefined;
        });
      },
    };
  }

  /**
   * The worker model for a revision: the model set for the tier the main agent chose, `balanced`
   * when it chose none. No model call is made. Without a live main context (right after a restart),
   * a resumed Task keeps its previous model rather than guessing a new one.
   */
  async evaluate(record: Readonly<TaskRecord>, _snapshot?: TaskContextSnapshot, _signal?: AbortSignal): Promise<EvaluationResult> {
    const context = this.current;
    const model = this.currentModel();
    if (!context || !model) {
      if (record.selection && record.tier) return { tier: record.tier, selection: record.selection };
      throw new Error("Picky's main model is not ready yet, so this Task could not choose a model. Ask Picky to resume it.");
    }
    const tier = record.tier ?? DEFAULT_TASK_TIER;
    const config = buildTaskConfig({ provider: model.provider, id: model.id }, this.presetOverrides);
    return { tier, selection: resolveTierSelection(context, config, tier) };
  }

  /**
   * The worker model for a model the user named outside Picky's levels: a scheduled job's `--model`, read the way `pi --model`
   * reads it (`provider/id`, a bare or partial id, an optional `:<thinking>` suffix). It has to be a catalog model with credentials,
   * since a worker can switch only to those; anything else throws why, and nothing runs on another model. Without a thinking
   * suffix the run thinks at Pi's default level.
   */
  selectionForModel(pattern: string): ModelSelection {
    const context = this.current;
    if (!context || !this.currentModel()) throw new Error(`Picky's main model is not ready yet, so the model "${pattern}" could not be looked up.`);
    const registry = context.modelRegistry;
    const resolved = resolveCliModel({ cliModel: pattern, modelRuntime: cliModelCatalog(registry) });
    if (resolved.error || !resolved.model) throw new Error(`The model "${pattern}" is not one Picky can use: ${resolved.error ?? "no model matched"}`);
    const { provider, id } = resolved.model;
    // A provider prefix with an unknown id gives a made-up model, which `pi --model` would try but a worker cannot switch to.
    const model = registry.find(provider, id);
    if (!model) throw new Error(`The model "${pattern}" (${provider}/${id}) is not in Picky's model catalog.`);
    if (!registry.hasConfiguredAuth(model)) throw new Error(`The model "${pattern}" (${provider}/${id}) has no configured credentials. Sign in to ${provider} in Picky.`);
    return { provider, model: id, thinking: resolved.thinkingLevel ?? PI_DEFAULT_THINKING_LEVEL };
  }
}

/**
 * Pi's own thinking level for a session that names none (`DEFAULT_THINKING_LEVEL` in the coding agent, not exported). A copy:
 * `src/__tests__/pi-contract.test.ts` fails when Pi's changes (agentd/docs/pi-coupling.md, T3).
 */
export const PI_DEFAULT_THINKING_LEVEL: ThinkingLevel = "medium";

/**
 * The model runtime `resolveCliModel` needs, made from the main agent's registry, which wraps the same runtime but exposes only a
 * synchronous facade. `resolveCliModel` reads only these two members; `src/__tests__/pi-contract.test.ts` fails when it reads
 * another one or resolves differently than on the runtime itself (agentd/docs/pi-coupling.md, T3).
 */
export function cliModelCatalog(registry: Pick<EvaluationContext["modelRegistry"], "getAll" | "getProviderAuthStatus">): ModelRuntime {
  const catalog: Pick<ModelRuntime, "getModels" | "hasConfiguredAuth"> = {
    getModels: () => registry.getAll(),
    hasConfiguredAuth: (provider) => registry.getProviderAuthStatus(provider).configured,
  };
  return catalog as ModelRuntime;
}

/**
 * The tier's model, if the catalog has it and it has credentials. A missing or signed-out model is a
 * settings problem the user can fix, so it fails with the tier to change instead of falling back.
 */
function resolveTierSelection(context: EvaluationContext, config: TaskConfig, tier: TaskTier): ModelSelection {
  const selection = config.presets[tier];
  const model = context.modelRegistry.find(selection.provider, selection.model);
  if (!model) {
    throw new Error(
      `The model for tier "${tier}" (${selection.provider}/${selection.model}) is not in the model catalog. Choose another model for this level under Settings > Accounts and agents > Picky > Task models.`,
    );
  }
  if (!context.modelRegistry.hasConfiguredAuth(model)) {
    throw new Error(
      `The model for tier "${tier}" (${selection.provider}/${selection.model}) has no configured credentials. Sign in to ${selection.provider}, or choose another model for this level under Settings > Accounts and agents > Picky > Task models.`,
    );
  }
  return selection;
}
