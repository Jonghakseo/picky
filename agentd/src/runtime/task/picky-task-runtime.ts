import path from "node:path";
import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import { createRpcWorker, resolveWorkerExtensionPath } from "./rpc-worker.js";
import { buildTaskConfig, resolveDefaultPresets, type TaskPresetOverrides } from "./routing/config.js";
import { evaluateTask } from "./routing/evaluate.js";
import type { EvaluationContext, EvaluationResult, ModelSelection, TaskContextSnapshot, TaskRecord, TaskTier, WorkerFactory } from "./types.js";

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
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || key.startsWith("PICKY_")) continue;
    result[key] = value;
  }
  const bin = path.resolve(internalBinDir);
  const others = (result.PATH ?? "").split(path.delimiter).filter((entry) => entry && path.resolve(entry) !== bin);
  result.PATH = [bin, ...others].join(path.delimiter);
  return result;
}

export interface PickyTaskWorkerOptions {
  /** `<app support>/bin`, where agentd installs the internal `picky` wrapper. */
  internalBinDir: string;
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

/**
 * Workers run agentd's bundled Pi CLI with the same agent directory, credentials, resources, and
 * MCP servers as the main Picky agent.
 */
export function createPickyTaskWorkerFactory(options: PickyTaskWorkerOptions): WorkerFactory {
  return (workerOptions, events) => createRpcWorker({
    ...workerOptions,
    env: taskWorkerEnvironment(options.env ?? process.env, options.internalBinDir),
    ...(options.nodePath ? { nodePath: options.nodePath } : {}),
    excludeTools: [...WORKER_UNATTENDED_EXCLUDED_TOOLS],
    extraArgs: taskWorkerMcpArgs(),
  }, events);
}

/**
 * Holds the main agent's latest extension context so Task routing uses the same model registry,
 * credentials, and current model the main agent runs with, plus the user's per-tier model choices
 * from Picky's settings.
 */
export class MainTaskEvaluationContext {
  private current?: EvaluationContext;
  private presetOverrides: TaskPresetOverrides = {};

  update(context: EvaluationContext | undefined): void {
    if (context?.modelRegistry) this.current = context;
  }

  /** Replaces the user's choices. Applies to the next evaluation; a running revision keeps its model. */
  setPresetOverrides(overrides: TaskPresetOverrides): void {
    this.presetOverrides = structuredClone(overrides);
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
   * Chooses the worker model for a revision. Without a live main context (right after a restart),
   * a resumed Task keeps its previous model rather than guessing a new one.
   */
  async evaluate(record: Readonly<TaskRecord>, snapshot: TaskContextSnapshot, signal: AbortSignal): Promise<EvaluationResult> {
    const context = this.current;
    const model = this.currentModel();
    if (!context || !model) {
      if (record.selection && record.tier) return { tier: record.tier, selection: record.selection, evaluator: "previous selection" };
      throw new Error("Picky's main model is not ready yet, so this Task could not choose a model. Ask Picky to resume it.");
    }
    const config = buildTaskConfig({ provider: model.provider, id: model.id }, this.presetOverrides);
    return evaluateTask(record.instructions, snapshot, config, context, signal);
  }
}
