import { defineTool, type ExtensionContext, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { type Static, Type } from "typebox";
import type { DelegationDecisionRecord, DelegationWorktree } from "../domain/main-task-policy.js";
import type { TaskRecord, TaskTier } from "./task/types.js";
import type { MainTaskEvaluationContext } from "./task/picky-task-runtime.js";
import { DEFAULT_TASK_TIER, TIER_CRITERIA } from "./task/routing/config.js";
import { resolveAskUserQuestion } from "./extension-ui-bridge.js";

/** The main-task service surface the tools use. Implemented by `application/main-task-service.ts`. */
export interface MainTaskToolPort {
  createTask(input: { title?: string; instruction: string; cwd?: string; readonly?: boolean; tier?: TaskTier; branch?: readonly unknown[] }): TaskRecord;
  reviseTask(taskId: string, instruction: string, tier?: TaskTier): Promise<TaskRecord>;
  resumeTask(taskId: string, instruction?: string, tier?: TaskTier): Promise<TaskRecord>;
  stopTask(taskId: string): Promise<TaskRecord>;
  listTasks(): TaskRecord[];
  getTask(taskId: string): TaskRecord;
  createDecision(input: { title: string; instructions: string; cwd?: string; question?: string; fromTaskId?: string; group?: string; contextFree?: boolean; branch?: readonly unknown[]; worktree?: DelegationWorktree }): DelegationDecisionRecord;
  createDirectPickle(input: { title?: string; instructions?: string; cwd?: string; group?: string; empty?: boolean; contextFree?: boolean; fromTaskId?: string; branch?: readonly unknown[]; callId?: string; worktree?: DelegationWorktree }): Promise<DelegationDecisionRecord>;
  resolveDecision(decisionId: string, choice: "pickle" | "task" | "cancel", actor: "form" | "model"): Promise<DelegationDecisionRecord>;
  getDecision(decisionId: string): DelegationDecisionRecord;
  listDecisions(): DelegationDecisionRecord[];
  /** Called after Tasks or decisions change, from any path (form, app, phone, model). */
  onChange(listener: () => void): () => void;
}

export const MAIN_TASK_TOOL = "Task";
export const PICKLE_DELEGATION_TOOL = "pickle_delegation";

/** A Task announced before the call would otherwise be announced twice, and Picky speaks both. */
const ANNOUNCE = "If you have not told the user yet, say in one short sentence that it is running; if you already did, end your reply without repeating it.";

type ToolText = { content: Array<{ type: "text"; text: string }>; details: Record<string, unknown> };
const result = (text: string, details: Record<string, unknown> = {}): ToolText => ({ content: [{ type: "text", text }], details });
const failure = (error: unknown): ToolText & { isError: true } => ({ ...result(error instanceof Error ? error.message : String(error), { error: true }), isError: true });

function branchOf(ctx: ExtensionContext): readonly unknown[] {
  try {
    return ctx.sessionManager.getBranch();
  } catch {
    return [];
  }
}

function describeTask(record: TaskRecord): string {
  const tier = record.tier ? ` [${record.tier}]` : "";
  const head = `${record.id} r${record.revision} "${record.title}"${tier}: ${record.status}`;
  const report = record.report ? `\n${record.report.status}: ${record.report.summary}` : record.error ? `\n${record.error}` : "";
  return `${head} (${record.cwd})${report}`;
}

const TaskParams = Type.Object({
  action: Type.Optional(Type.Union([
    Type.Literal("create"), Type.Literal("revise"), Type.Literal("resume"), Type.Literal("stop"), Type.Literal("list"), Type.Literal("detail"),
  ], { description: "create (default), revise a running or finished Task, resume a stopped one, stop on the user's request, list, or detail." })),
  title: Type.Optional(Type.String({ description: "Short label the user sees for a new Task, in the user's language." })),
  task: Type.Optional(Type.String({ description: "The instruction for create, or the added instruction for revise/resume. Include the goal, constraints, known paths or URLs, and the expected result." })),
  taskId: Type.Optional(Type.String()),
  cwd: Type.Optional(Type.String({ description: "Absolute folder the work is about, such as a repository root or the folder that holds the files. Omit to start in the user's home folder." })),
  readonly: Type.Optional(Type.Boolean({ description: "Investigate without changing files. An instruction to the worker, not a sandbox." })),
  tier: Type.Optional(Type.Union([Type.Literal("fast"), Type.Literal("balanced"), Type.Literal("powerful")], {
    description: `How capable a model the worker needs; pick the cheapest that can do the work. fast: ${TIER_CRITERIA.fast} balanced: ${TIER_CRITERIA.balanced} powerful: ${TIER_CRITERIA.powerful} Omitted: ${DEFAULT_TASK_TIER} for create, the current tier for revise and resume.`,
  })),
});

/**
 * `Task`: run multi-step work in a Picky-owned background worker that belongs to the main
 * conversation. Creation returns at once; the result arrives later as its own message.
 */
export function createMainTaskTool(port: MainTaskToolPort, evaluation: MainTaskEvaluationContext): ToolDefinition {
  return defineTool({
    name: MAIN_TASK_TOOL,
    label: "Task",
    description:
      "Run multi-step work in the background as a Picky Task: finding, editing, or opening files, researching several sources, one-off scripts, finding out why something does not work and fixing it, installing or building something, and other everyday procedures. Create returns a Task ID immediately and the final result arrives automatically as a later message; do not poll. Revise adds an instruction to the same worker. Stop shuts the worker and its background jobs down; use it only when the user asks. Production-level code work needs pickle_delegation first.",
    promptSnippet: "Task: run multi-step work in a background worker; the result arrives later as a message.",
    promptGuidelines: [
      "Use Task for work that needs several tool calls or one call that may take long; answer directly only when one or two calls that each finish in a few seconds are enough.",
      "When four calls of your own have not produced the answer, create a Task with what you found instead of making a fifth. The user cannot reach you while you run tools.",
      "Give each Task a short title in the user's language and a self-contained instruction; the worker cannot see your conversation beyond a snapshot.",
      "Do not poll list/detail to wait. Results arrive automatically. Stop a Task only when the user asks.",
      "Workers share the file system. Give parallel Tasks separate files or folders to change.",
      `Choose tier when you create a Task: fast, balanced, or powerful by how hard the work is. When unsure, use ${DEFAULT_TASK_TIER}. Change it on revise or resume only when the work became easier or harder.`,
    ],
    parameters: TaskParams,
    execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
      evaluation.update(ctx);
      try {
        const action = params.action ?? "create";
        if (action === "list") {
          const records = port.listTasks().sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)).slice(0, 20);
          return result(records.map(describeTask).join("\n\n") || "No Tasks.", { taskIds: records.map((record) => record.id) });
        }
        if (action === "create") {
          if (!params.task?.trim()) throw new Error("task is required to create a Task");
          const record = port.createTask({ title: params.title, instruction: params.task, cwd: params.cwd, readonly: params.readonly, tier: params.tier, branch: branchOf(ctx) });
          return result(`${describeTask(record)}\nAccepted. The result will arrive automatically as a later message; do not poll. ${ANNOUNCE}`, { taskId: record.id });
        }
        if (!params.taskId) throw new Error("taskId is required");
        if (action === "detail") {
          const record = port.getTask(params.taskId);
          return result(JSON.stringify({ ...record, sessionFile: undefined, contextFile: undefined }, null, 2), { taskId: record.id });
        }
        if (action === "stop") {
          const record = await port.stopTask(params.taskId);
          const note = record.cleanup === "uncertain" ? " Picky could not confirm that the worker exited." : "";
          return result(`${describeTask(record)}${note}`, { taskId: record.id });
        }
        if (action === "resume") {
          const record = await port.resumeTask(params.taskId, params.task, params.tier);
          return result(`${describeTask(record)}\nResumed in the same worker session. The result will arrive automatically as a later message. ${ANNOUNCE}`, { taskId: record.id });
        }
        if (!params.task?.trim()) throw new Error("task is required to revise a Task");
        const record = await port.reviseTask(params.taskId, params.task, params.tier);
        return result(`${describeTask(record)}\nRevision accepted. The result will arrive automatically as a later message. ${ANNOUNCE}`, { taskId: record.id });
      } catch (error) {
        return failure(error);
      }
    },
  });
}

const DelegationParams = Type.Object({
  action: Type.Union([Type.Literal("create"), Type.Literal("ask"), Type.Literal("resolve"), Type.Literal("cancel"), Type.Literal("list")], {
    description: "create a Pickle the user explicitly asked for, right away; ask the user before production-level code work; resolve or cancel a pending decision from the user's reply; list decisions.",
  }),
  title: Type.Optional(Type.String({ description: "Short label of the work, in the user's language." })),
  instructions: Type.Optional(Type.String({ description: "Self-contained brief for whoever does the work: goal, constraints, key paths or URLs, expected result." })),
  cwd: Type.Optional(Type.String({ description: "Absolute working folder of the work, such as the repository root." })),
  question: Type.Optional(Type.String({ description: "A yes/no question in the user's language asking whether to hand the work to a Pickle, for example \"이 수정은 피클로 맡길까요?\". Never mention Task: users do not know that term. Picky shows the answer choices itself." })),
  fromTaskId: Type.Optional(Type.String({ description: "The Task this Pickle takes over, for create or ask. It is stopped before the Pickle starts, and its findings are carried over." })),
  group: Type.Optional(Type.String({ description: "Dock group name for create or ask. The group is created when it does not exist." })),
  context: Type.Optional(Type.Union([Type.Literal("current"), Type.Literal("none")], {
    description: "current (default): the Pickle receives the user's current request and the desktop context captured with it. none: the Pickle gets only your instructions; use it for self-contained work or when the current desktop is unrelated.",
  })),
  empty: Type.Optional(Type.Boolean({ description: "create only: a blank Pickle that waits for the user's first message. Give no instructions; nothing is run." })),
  worktree: Type.Optional(Type.Object({
    repo: Type.String({ description: "Absolute path of the git repository (or any worktree of it)." }),
    branch: Type.Optional(Type.String({ description: "New branch name. Defaults to a slug of the title. An existing branch is an error." })),
    base: Type.Optional(Type.String({ description: "Start point. Defaults to origin's default branch after a fetch, else HEAD." })),
  }, { description: "For create or ask, instead of cwd: Picky creates a new git worktree of repo at ~/.worktrees/<repository name>/<last branch segment> when the Pickle is created (for ask, only after the user picks a Pickle) and starts the Pickle there. If the Pickle was certainly not created, the worktree and branch are removed; if that is unknown (a timeout), they are kept and the error says so." })),
  decisionId: Type.Optional(Type.String()),
  choice: Type.Optional(Type.Union([Type.Literal("pickle"), Type.Literal("task")])),
});

function describeDecision(decision: DelegationDecisionRecord): string {
  if (decision.direct) return describeDirectPickle(decision);
  if (decision.state === "pending") return `Decision ${decision.id} "${decision.title}" is pending. Nothing has started.`;
  if (decision.state === "cancelled") return `Decision ${decision.id} "${decision.title}" was cancelled. Nothing runs.`;
  if (decision.state === "task") return `Decision ${decision.id}: the user chose a Task. Task ${decision.taskId} runs this scope; do not ask about a Pickle again for it.`;
  const pickle = decision.pickle;
  if (pickle?.state === "created") return `Decision ${decision.id}: handed to Pickle ${pickle.sessionId}.${worktreeNote(decision)} Progress is in the Picky dock.`;
  if (pickle?.state === "failed") return `Decision ${decision.id}: creating the Pickle failed (${pickle.error ?? "unknown error"}). Nothing else started. The user can retry or choose a Task.`;
  return `Decision ${decision.id}: the Pickle is being created.`;
}

function describeDirectPickle(decision: DelegationDecisionRecord): string {
  const pickle = decision.pickle;
  if (decision.state === "cancelled") return `Request ${decision.id} was cancelled. Nothing runs.`;
  if (pickle?.state === "created") return `Created Pickle ${pickle.sessionId} for request ${decision.id}.${worktreeNote(decision)} It is shown in this conversation and the Picky dock. Do not create it again.`;
  if (pickle?.state === "failed") return `Creating the Pickle failed (${pickle.error ?? "unknown error"}). Nothing else started. Tell the user; they can retry from the card in Picky. Do not call create again for the same request.`;
  return `The Pickle for request ${decision.id} is being created. Do not create it again.`;
}

function worktreeNote(decision: DelegationDecisionRecord): string {
  const worktree = decision.worktree;
  if (!worktree?.path) return "";
  const base = worktree.baseRef ? ` from ${worktree.baseRef}` : "";
  const warnings = worktree.warnings?.length ? ` Tell the user: ${worktree.warnings.join(" ")}` : "";
  return ` It works in the new worktree ${worktree.path} on branch ${worktree.branch ?? "(unknown)"}${base}.${warnings}`;
}

function choiceFrom(answer: unknown): "pickle" | "task" | undefined {
  const value = answer && typeof answer === "object" && !Array.isArray(answer) ? (answer as Record<string, unknown>).choice : undefined;
  const picked = Array.isArray(value) ? value[0] : value;
  return picked === "pickle" || picked === "task" ? picked : undefined;
}

/**
 * `pickle_delegation`: the main agent's only way to create a Pickle, and the way production-level
 * code work reaches a Pickle or a Task after a question. `create` runs on the user's own explicit
 * request; `ask` executes the choice here, from the user's form answer, and a closed form leaves
 * the decision pending and starts nothing. Both record the request in the conversation.
 */
export function createPickleDelegationTool(port: MainTaskToolPort): ToolDefinition {
  return defineTool({
    name: PICKLE_DELEGATION_TOOL,
    label: "Pickle delegation",
    description:
      "Create a Pickle (a visible, persistent session in the Picky dock) and keep its card in this conversation. Action create makes one right away when the user explicitly asked for a Pickle or a separate session. Action ask first asks the user whether production-level code work (maintained product code that needs verification and Git tracking) should go to a Pickle or run as a Picky Task, and carries out the answer. Do not start the work, create worktrees, or create Pickles before the user answers an ask. A closed question leaves the decision pending and nothing runs. Resolve a pending decision only when the user's own reply clearly answers it.",
    promptSnippet: "pickle_delegation: create a Pickle the user asked for, or ask Pickle-or-Task before production-level code work.",
    promptGuidelines: [
      "This is the only way to create a Pickle. Do not run `picky pickle-create` for your own Pickles.",
      "Call action create, without asking, when the user's own message explicitly asks for a Pickle or a separate session. It needs title and instructions (or empty for a blank Pickle that waits for the user), and optionally cwd (or worktree), group, and context none. Create a Pickle once per request; if the result says it is created, being created, or failed, do not call create again.",
      "Call action ask before production-level code work: product bug fixes, features, refactors of maintained code, or builds and integration checks of a product. One-off scripts and everyday work are not production code work.",
      "Do not ask again for a scope the user already placed in a Task or a Pickle.",
      "Users do not know the term Task. The form offers only Hand to Pickle or Don't hand off; Don't hand off means you continue the work here as a Task.",
      "For code changes in a git repository, pass worktree { repo, branch?, base? } instead of cwd so the Pickle works on its own branch. Do not run git worktree add yourself.",
      "Use context current when the Pickle continues what the user is looking at or just said. Use context none for self-contained work, putting everything it needs in instructions.",
    ],
    parameters: DelegationParams,
    execute: async (toolCallId, params, signal, _onUpdate, ctx) => {
      try {
        if (params.action === "list") return listDecisions(port);
        if (params.action === "create") return await createPickle(port, params, toolCallId, ctx);
        if (params.action === "resolve" || params.action === "cancel") return await answerDecision(port, params);
        return await askDecision(port, params, ctx, signal);
      } catch (error) {
        return failure(error);
      }
    },
  });
}

type DelegationInput = Static<typeof DelegationParams>;

function listDecisions(port: MainTaskToolPort): ToolText {
  const decisions = port.listDecisions().sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)).slice(0, 10);
  return result(decisions.map(describeDecision).join("\n") || "No delegation decisions.", { decisionIds: decisions.map((decision) => decision.id) });
}

/** The user asked for this Pickle in their own message; the service checks that the turn is theirs. */
async function createPickle(port: MainTaskToolPort, params: DelegationInput, toolCallId: string, ctx: ExtensionContext): Promise<ToolText> {
  const decision = await port.createDirectPickle({
    title: params.title,
    instructions: params.instructions,
    cwd: params.cwd,
    group: params.group,
    empty: params.empty,
    fromTaskId: params.fromTaskId,
    contextFree: params.context === "none",
    branch: branchOf(ctx),
    callId: toolCallId,
    ...(params.worktree ? { worktree: params.worktree } : {}),
  });
  return result(describeDecision(decision), { decisionId: decision.id, state: decision.state, ...(decision.pickle?.sessionId ? { sessionId: decision.pickle.sessionId } : {}) });
}

/** The model relays an answer the user gave in conversation; the service checks who started the turn. */
async function answerDecision(port: MainTaskToolPort, params: DelegationInput): Promise<ToolText> {
  if (!params.decisionId) throw new Error("decisionId is required");
  const choice = params.action === "cancel" ? "cancel" : params.choice;
  if (!choice) throw new Error("choice is required to resolve a decision");
  const decision = await port.resolveDecision(params.decisionId, choice, "model");
  return result(describeDecision(decision), { decisionId: decision.id, state: decision.state });
}

async function askDecision(port: MainTaskToolPort, params: DelegationInput, ctx: ExtensionContext, signal: AbortSignal | undefined): Promise<ToolText> {
  if (!params.title?.trim() || !params.instructions?.trim()) throw new Error("title and instructions are required to ask");
  const decision = port.createDecision({
    title: params.title, instructions: params.instructions, cwd: params.cwd, question: params.question, fromTaskId: params.fromTaskId,
    group: params.group, contextFree: params.context === "none", branch: branchOf(ctx),
    ...(params.worktree ? { worktree: params.worktree } : {}),
  });
  // A repeated ask about the same Task returns the decision it already holds.
  if (decision.state !== "pending") return result(describeDecision(decision), { decisionId: decision.id, state: decision.state });
  const askUserQuestion = resolveAskUserQuestion(ctx.ui);
  if (!ctx.hasUI || !askUserQuestion) {
    return result(`${describeDecision(decision)} Picky could not show the question; ask the user in your reply and resolve the decision from their answer.`, { decisionId: decision.id, state: decision.state });
  }
  // The same decision is also a block in Picky's conversation and on a paired phone. If the user
  // answers there, close this form and report that answer instead of waiting for one that never comes.
  const answeredElsewhere = new AbortController();
  const forwardAbort = () => answeredElsewhere.abort();
  signal?.addEventListener("abort", forwardAbort, { once: true });
  const stopWatching = port.onChange(() => {
    if (port.getDecision(decision.id).state !== "pending") answeredElsewhere.abort();
  });
  let answer: unknown;
  try {
    answer = await askUserQuestion(delegationQuestion(params), { signal: answeredElsewhere.signal });
  } finally {
    stopWatching();
    signal?.removeEventListener("abort", forwardAbort);
  }
  const latest = port.getDecision(decision.id);
  if (latest.state !== "pending") return result(describeDecision(latest), { decisionId: latest.id, state: latest.state });
  const choice = choiceFrom(answer);
  if (!choice) {
    return result(`The user closed the question without answering. Decision ${decision.id} stays pending and nothing was started. If the user's next message clearly answers it, call pickle_delegation with action resolve; otherwise leave it pending.`, { decisionId: decision.id, state: "pending" });
  }
  const resolved = await port.resolveDecision(decision.id, choice, "form");
  return result(describeDecision(resolved), { decisionId: resolved.id, state: resolved.state });
}

/**
 * The answer choices are fixed product copy, not model wording: "Task" is an internal term users do
 * not know, so the choices are handing the work to a Pickle or not. Picky's UI is Korean or English;
 * Hangul in the question or title selects Korean.
 */
export function delegationChoiceLabels(params: Pick<DelegationInput, "title" | "question">): { question: string; pickle: string; task: string } {
  const korean = /[\u3131-\u318e\uac00-\ud7a3]/.test(`${params.question ?? ""}${params.title ?? ""}`);
  return korean
    ? { question: "피클로 맡길까요?", pickle: "피클로 맡기기", task: "맡기지 않기" }
    : { question: "Hand this to a Pickle?", pickle: "Hand to Pickle", task: "Don't hand off" };
}

function delegationQuestion(params: DelegationInput): Record<string, unknown> {
  const labels = delegationChoiceLabels(params);
  return {
    title: params.title,
    ...(params.question ? {} : { description: params.instructions }),
    questions: [{
      id: "choice",
      type: "radio",
      prompt: params.question?.trim() || labels.question,
      options: [
        { value: "pickle", label: labels.pickle },
        { value: "task", label: labels.task },
      ],
      allowOther: false,
      required: true,
    }],
  };
}
