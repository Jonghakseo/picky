/**
 * The primary's side of a Task worker's Vault tools (docs/vault-implementation.md 15).
 *
 * A worker is a separate Pi process with no link to the Host and no screen. Its three Vault tools (`worker-vault.ts`) are stand-ins
 * that send the call here, and the primary runs the real tool for it:
 *
 * - as the main agent. A Task is the main agent's own work, so an item the main agent may use is one its Tasks may use, and the Host
 *   applies the main agent's rules. The Task's title travels with the request, for the user to read on the card and in the use log.
 * - asking in the main conversation. A use that needs the user's answer becomes the main agent's pending question, behind whatever
 *   question is already there (`MainQuestionQueue`).
 * - running a command itself. For `vault_run_command` the token stays in this process and the command's environment; nothing with the
 *   value goes back to the worker, and the session endpoint the worker called on carries no value.
 *
 * Who may call: the worker process the key was made for. The key is random, lives in that process's environment, and stops working
 * when the process ends. It is not a wall against the worker's own model (which can read its environment), only against another
 * local process that holds the session endpoint's token.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Value } from "typebox/value";
import { VAULT_MAIN_SESSION_ID, type VaultAccess } from "../../domain/vault.js";
import { PickyExtensionUiPresentationSchema, type PickyExtensionUiRequest } from "../../protocol.js";
import { normalizeAskUserQuestionRequest, type AskUserQuestionRequest } from "../extension-ui-bridge.js";
import { createPickyVaultTools, TASK_VAULT_TOOL_NAMES, type TaskVaultToolName, type VaultCommandRunner } from "../picky-vault-extension.js";
import { runVaultCommand } from "../vault-command-runner.js";

/** What the primary knows of the Task a call is for, read when the call arrives. */
export interface TaskVaultTask {
  title: string;
  /** The Task's working folder; a command runs there. */
  cwd: string;
  /** The Task was created or instructed in a turn that began from outside text (`TaskRecord.external`): every use is asked. */
  external: boolean;
}

export interface TaskVaultCall {
  taskId: string;
  key: string;
  /** The worker's tool call id. */
  callId: string;
  tool: string;
  params: unknown;
}

export interface TaskVaultCallsOptions {
  /** The Task behind an id, or undefined when this daemon has none. */
  task(taskId: string): TaskVaultTask | undefined;
  /** The Host's Vault, spoken to as the main agent on behalf of `task`. */
  access(task: TaskVaultTask): VaultAccess;
  /**
   * Puts a question to the user in the main conversation and resolves with a client's answer, or `{ cancelled: true }` once `signal`
   * aborts. `build` is called for each showing (`MainQuestionQueue.ask`).
   */
  ask(build: () => PickyExtensionUiRequest, signal?: AbortSignal): Promise<unknown>;
  /** The environment a worker's command starts with (`taskWorkerCommandEnvironment`). */
  commandEnvironment(): NodeJS.ProcessEnv;
  /** The session the question is shown for. */
  questionSessionId: string;
  runCommand?: VaultCommandRunner;
  now?: () => Date;
}

/** Why a call was not run at all. The message is for the worker's model. */
export class TaskVaultRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TaskVaultRefused";
  }
}

const NO_ACCESS = "This Task cannot use the Vault right now. Report status blocked with what you need.";
/** The Host takes call ids of at most this many characters (7.2). */
const CALL_ID_MAX = 128;

interface OpenWorker {
  key: string;
  calls: Set<AbortController>;
}

export class TaskVaultCalls {
  private readonly workers = new Map<string, OpenWorker>();

  constructor(private readonly options: TaskVaultCallsOptions) {}

  /**
   * A worker process is starting for `taskId`: the key its Vault tools present. `close` ends it: later calls are refused and the ones
   * in flight stop (a countdown, a ticket, or a use waiting for the value goes no further). A Task that runs again in a new process
   * gets a new key.
   */
  open(taskId: string): { key: string; close(): void } {
    const worker: OpenWorker = { key: randomBytes(32).toString("base64url"), calls: new Set() };
    this.workers.set(taskId, worker);
    return {
      key: worker.key,
      close: () => {
        if (this.workers.get(taskId) === worker) this.workers.delete(taskId);
        for (const call of worker.calls) call.abort();
      },
    };
  }

  /**
   * Runs one tool call and resolves with the text the worker's model reads. Rejects with the tool's own error (its message is what the
   * model is told), or `TaskVaultRefused` when the call was not run. `signal` aborts when the worker gave up on the call.
   */
  async call(input: TaskVaultCall, signal?: AbortSignal): Promise<string> {
    const worker = this.workers.get(input.taskId);
    if (!worker || !sameKey(worker.key, input.key)) throw new TaskVaultRefused(NO_ACCESS);
    const task = this.options.task(input.taskId);
    if (!task) throw new TaskVaultRefused(NO_ACCESS);
    const tool = this.tool(task, input.tool);
    if (!tool) throw new TaskVaultRefused(`${input.tool} is not available inside a Task.`);
    if (!Value.Check(tool.parameters, input.params)) throw new TaskVaultRefused(`The arguments do not match ${input.tool}'s parameters.`);

    const controller = new AbortController();
    const abort = (): void => controller.abort();
    if (signal?.aborted) abort();
    signal?.addEventListener("abort", abort, { once: true });
    worker.calls.add(controller);
    try {
      const result = await tool.execute(hostCallId(input.taskId, input.callId), input.params as never, controller.signal, undefined, this.toolContext(task));
      return result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
    } finally {
      worker.calls.delete(controller);
      signal?.removeEventListener("abort", abort);
    }
  }

  /**
   * What the Vault tools read of a context: that there is a surface to ask on, the folder a command runs in, and the dialog. The
   * primary has no Pi session for a worker's call, so the rest of a tool context does not exist here.
   */
  private toolContext(task: TaskVaultTask): ExtensionToolContext {
    const context: Pick<ExtensionToolContext, "hasUI" | "cwd"> & { ui: { askUserQuestion: ReturnType<TaskVaultCalls["questionAsker"]> } } = {
      hasUI: true,
      cwd: task.cwd,
      ui: { askUserQuestion: this.questionAsker() },
    };
    return context as never;
  }

  private tool(task: TaskVaultTask, name: string): ToolDefinition | undefined {
    if (!(TASK_VAULT_TOOL_NAMES as readonly string[]).includes(name)) return undefined;
    const run = this.options.runCommand ?? runVaultCommand;
    // A command gets what a command of the worker's own shell would: the worker's environment, not this daemon's.
    const tools = createPickyVaultTools(this.options.access(task), VAULT_MAIN_SESSION_ID, (command) => run({ ...command, baseEnv: this.options.commandEnvironment() }));
    return tools.find((tool) => tool.name === (name as TaskVaultToolName));
  }

  /**
   * The tool's dialog, shown as the main agent's pending question. The time the user has runs from the moment the tool asked, whether
   * the question was waiting behind another or on screen, as the Host's ticket does: the card keeps the first `createdAt`.
   */
  private questionAsker(): (request: AskUserQuestionRequest, options?: { signal?: AbortSignal; timeout?: number }) => Promise<unknown> {
    return async (request, options) => {
      const payload = normalizeAskUserQuestionRequest(request, options?.timeout);
      const createdAt = (this.options.now?.() ?? new Date()).toISOString();
      const build = (): PickyExtensionUiRequest => ({
        id: `task-vault-${randomUUID()}`,
        sessionId: this.options.questionSessionId,
        method: "askUserQuestion",
        ...(typeof payload.title === "string" ? { title: payload.title } : {}),
        ...(typeof payload.description === "string" ? { description: payload.description } : {}),
        questions: payload.questions as NonNullable<PickyExtensionUiRequest["questions"]>,
        presentation: PickyExtensionUiPresentationSchema.safeParse(payload.presentation).data,
        createdAt,
      });
      const controller = new AbortController();
      const abort = (): void => controller.abort();
      if (options?.signal?.aborted) abort();
      options?.signal?.addEventListener("abort", abort, { once: true });
      const timer = options?.timeout && options.timeout > 0 ? setTimeout(abort, options.timeout) : undefined;
      try {
        const answer = await this.options.ask(build, controller.signal);
        // A client's answer is `{ value }`; anything else (a "no", a timeout, a stop) is no answer.
        if (typeof answer !== "object" || answer === null || (answer as { cancelled?: unknown }).cancelled === true) return undefined;
        return (answer as { value?: unknown }).value;
      } finally {
        clearTimeout(timer);
        options?.signal?.removeEventListener("abort", abort);
      }
    };
  }
}

function sameKey(expected: string, given: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** A call id the Host can tell from the main agent's own and from another Task's: the Task and the worker's id, hashed when too long. */
function hostCallId(taskId: string, callId: string): string {
  const id = `${taskId}:${callId}`;
  return id.length <= CALL_ID_MAX ? id : `task:${createHash("sha256").update(id).digest("hex")}`;
}
