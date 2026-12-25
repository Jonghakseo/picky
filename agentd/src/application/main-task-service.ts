import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { MainTasksSnapshot } from "../features/main-tasks/schema.js";
import type { PickyContextPacket } from "../protocol.js";
import {
  buildPickleHandoffInstructions,
  buildTaskCompletionPrompt,
  buildTaskInterruptionPrompt,
  delegationChoiceOutcome,
  deriveTaskTitle,
  isActiveTaskStatus,
  isOpenDecision,
  projectMainTasksSnapshot,
  type DelegationChoice,
  type DelegationDecisionRecord,
  type DelegationWorktree,
  SETTLED_TASK_RETENTION_DAYS,
  shouldPurgeSettledTask,
} from "../domain/main-task-policy.js";
import { createPickleWorktree, findPickleWorktree, removePickleWorktree, type PickleWorktree, type PickleWorktreeRequest } from "./pickle-worktree.js";
import { PickleNotCreatedError } from "../domain/pickle-creation-outcome.js";
import { buildContextSnapshot, type TaskRequestContext } from "../runtime/task/context.js";
import { PHONE_CHANNEL, remoteContextChannel } from "../domain/remote-context.js";
import { TaskManager } from "../runtime/task/manager.js";
import { TaskStore, writePrivateJson } from "../runtime/task/store.js";
import type { EvaluationResult, TaskContextSnapshot, TaskOrigin, TaskRecord, TaskTier, WorkerFactory } from "../runtime/task/types.js";

/** Who is answering a delegation decision. Only real user actions may execute one. */
export type DelegationActor = "form" | "app" | "model";
export type MainTurnOrigin = "user" | "internal";

/** Read-only view of the live main conversation, attached by MainAgentCoordinator. */
export interface MainAgentTaskHost {
  currentContext(): PickyContextPacket | undefined;
  /** Whether the running main turn was started by the user's own input. */
  turnOrigin(): MainTurnOrigin;
  /** Whether the running main turn began from text that came in from outside (`MainAgentCoordinator.isMainTurnExternal`). */
  turnExternal?(): boolean;
}

export interface MainTaskCompletion {
  taskId: string;
  revision: number;
  prompt: string;
  cwd: string;
  origin?: TaskOrigin;
  /** The notice about Tasks a quit stopped, rather than one Task's result. */
  interruption?: true;
}

export interface MainTaskServiceDependencies {
  /** Private folder under the app support directory. */
  directory: string;
  maxConcurrency: number;
  createWorker: WorkerFactory;
  evaluate(record: Readonly<TaskRecord>, snapshot: TaskContextSnapshot, signal: AbortSignal): Promise<EvaluationResult>;
  /** Creates a visible Pickle through the app-owned creation path. */
  createPickle(request: { title?: string; instructions?: string; empty?: true; group?: string; cwd?: string; context?: PickyContextPacket }): Promise<{ sessionId: string }>;
  defaultCwd(): string;
  /** Creates and removes Pickle worktrees. Defaults to plain git (`application/pickle-worktree.ts`). */
  worktrees?: PickleWorktreePort;
  log(message: string, fields?: Record<string, string | number | boolean | undefined>): void;
  /** Follows the "Delete archived Pickles automatically" setting. Defaults to keeping everything. */
  purgeSettledTasks?: boolean;
  /**
   * Awaited with the transcripts of the Tasks about to be purged, before their folders go, so their token usage
   * can be recorded elsewhere. A rejection keeps the Tasks until the next start.
   */
  preservePurgedUsage?(sessionFiles: readonly string[]): Promise<void>;
  now?: () => number;
}

export interface PickleWorktreePort {
  create(request: PickleWorktreeRequest): Promise<PickleWorktree>;
  /** A worktree an earlier attempt kept, if it is still there with its branch checked out. */
  find(args: { repoRoot: string; path: string; branch: string }): Promise<PickleWorktree | undefined>;
  remove(worktree: PickleWorktree): Promise<void>;
}

const gitWorktrees: PickleWorktreePort = {
  create: (request) => createPickleWorktree(request),
  find: (args) => findPickleWorktree(args),
  remove: (worktree) => removePickleWorktree(worktree),
};

export interface CreateMainTaskInput {
  title?: string;
  instruction: string;
  cwd?: string;
  readonly?: boolean;
  /** Parent branch entries the snapshot is built from (the main Pi session's active branch). */
  branch?: readonly unknown[];
  decisionId?: string;
  /** The main agent's choice; `balanced` when omitted. */
  tier?: TaskTier;
}

export interface AskDelegationInput {
  title: string;
  instructions: string;
  cwd?: string;
  question?: string;
  fromTaskId?: string;
  branch?: readonly unknown[];
  group?: string;
  /** The Pickle gets no desktop context from this request. */
  contextFree?: boolean;
  /** Start a chosen Pickle in a new worktree of this repository. Nothing is created while the question is pending. */
  worktree?: DelegationWorktree;
}

/** A Pickle the user's own request authorized: created at once, with no question in between. */
export interface CreateDirectPickleInput {
  title?: string;
  /** Required unless `empty`. */
  instructions?: string;
  cwd?: string;
  group?: string;
  /** A blank Pickle that waits for the user's first message. Takes no instructions. */
  empty?: boolean;
  contextFree?: boolean;
  branch?: readonly unknown[];
  /** Stop this Task before the Pickle takes over its work. */
  fromTaskId?: string;
  /** The tool call, used as the request identity only when the turn has no context to anchor to. */
  callId?: string;
  /** Start the Pickle in a new worktree of this repository instead of `cwd`. */
  worktree?: DelegationWorktree;
}

const RESUME_INSTRUCTION = "Resume the task from the preserved context and report the final outcome.";
const SCOPE_APPROVED_INSTRUCTION = "The user chose to continue this work as a Task instead of handing it to a Pickle. Production-level code work within this scope is approved; continue and report the outcome.";
const DECISION_ID = /^delegation-[a-f0-9-]+$/;

/**
 * Owner of the main Picky agent's Tasks and Pickle delegation decisions. It is the single durable
 * source for both (the Task engine's store and `decisions.json` in the same private folder), the
 * only place a delegation choice executes, and the queue of results waiting for the main agent.
 */
export class MainTaskService {
  private readonly manager: TaskManager;
  private readonly decisions = new Map<string, DelegationDecisionRecord>();
  private readonly decisionChains = new Map<string, Promise<unknown>>();
  private readonly changeListeners = new Set<(snapshot: MainTasksSnapshot) => void>();
  private readonly completionListeners = new Set<() => void>();
  private host?: MainAgentTaskHost;
  private changeTimer?: ReturnType<typeof setTimeout>;
  private closed = false;

  constructor(private readonly deps: MainTaskServiceDependencies) {
    this.loadDecisions();
    this.manager = new TaskManager({
      store: new TaskStore(deps.directory),
      maxConcurrency: deps.maxConcurrency,
      now: deps.now,
      evaluate: (record, snapshot, signal) => deps.evaluate(record, snapshot, signal),
      createWorker: deps.createWorker,
      onTerminal: (record) => {
        deps.log("main task reported", { taskId: record.id, revision: record.revision, status: record.status });
        this.notifyCompletionAvailable();
      },
      onChange: () => this.scheduleChange(),
    });
    if (deps.purgeSettledTasks) this.purgeSettledTasks();
  }

  private purgeSettledTasks(): void {
    const now = (this.deps.now ?? Date.now)();
    // A decision still waiting for the user's answer must be able to read its Task.
    const referenced = new Set<string>();
    for (const decision of this.decisions.values()) {
      if (!isOpenDecision(decision)) continue;
      if (decision.fromTaskId) referenced.add(decision.fromTaskId);
      if (decision.taskId) referenced.add(decision.taskId);
    }
    const shouldPurge = (record: Readonly<TaskRecord>) => !referenced.has(record.id) && shouldPurgeSettledTask(record, now);
    const preserve = this.deps.preservePurgedUsage;
    if (!preserve) {
      this.purgeWhere(shouldPurge);
      return;
    }
    const doomed = this.manager.list().filter(shouldPurge).map((record) => record.sessionFile);
    if (doomed.length === 0) return;
    void preserve(doomed).then(
      () => { if (!this.closed) this.purgeWhere(shouldPurge); },
      (error: unknown) => this.deps.log("settled main tasks kept, usage not recorded", { error: error instanceof Error ? error.message : String(error) }),
    );
  }

  private purgeWhere(shouldPurge: (record: Readonly<TaskRecord>) => boolean): void {
    const removed = this.manager.purge(shouldPurge);
    if (removed.length > 0) {
      this.deps.log("settled main tasks purged", { count: removed.length, retentionDays: SETTLED_TASK_RETENTION_DAYS });
    }
  }

  attachMainAgent(host: MainAgentTaskHost): void {
    this.host = host;
  }

  onChange(listener: (snapshot: MainTasksSnapshot) => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  onCompletionAvailable(listener: () => void): () => void {
    this.completionListeners.add(listener);
    return () => this.completionListeners.delete(listener);
  }

  snapshot(): MainTasksSnapshot {
    return projectMainTasksSnapshot(this.manager.list(), [...this.decisions.values()]);
  }

  listTasks(): TaskRecord[] {
    return this.manager.list();
  }

  hasTask(taskId: string): boolean {
    return this.manager.has(taskId);
  }

  getTask(taskId: string): TaskRecord {
    return this.manager.get(taskId);
  }

  listDecisions(): DelegationDecisionRecord[] {
    return [...this.decisions.values()].map((decision) => structuredClone(decision));
  }

  getDecision(decisionId: string): DelegationDecisionRecord {
    const decision = this.decisions.get(decisionId);
    if (!decision) throw new Error(`Unknown delegation decision: ${decisionId}`);
    return structuredClone(decision);
  }

  createTask(input: CreateMainTaskInput): TaskRecord {
    const context = this.host?.currentContext();
    const origin = originFromContext(context);
    const record = this.manager.create(
      {
        title: deriveTaskTitle(input.title, input.instruction),
        instruction: input.instruction,
        cwd: requireWorkingFolder(input.cwd?.trim() || this.deps.defaultCwd()),
        readonly: input.readonly,
        ...(origin ? { origin } : {}),
        ...(input.decisionId ? { decisionId: input.decisionId } : {}),
        ...(input.tier ? { tier: input.tier } : {}),
        ...(this.turnIsExternal() ? { external: true } : {}),
      },
      buildContextSnapshot(input.branch ?? [], requestContextFromPacket(context)),
    );
    this.deps.log("main task created", { taskId: record.id, readonly: record.readonly, approvedScope: record.decisionId !== undefined });
    return record;
  }

  /**
   * Adds an instruction as a new revision of the same worker. The original request snapshot stays
   * fixed; later conversation reaches the worker only through instructions like this one.
   */
  reviseTask(taskId: string, instruction: string, tier?: TaskTier): Promise<TaskRecord> {
    return this.manager.edit(taskId, instruction, { tier, external: this.turnIsExternal() });
  }

  /** The main agent is acting in a turn that began from outside text. False when no main agent is attached (a test, a user's own action). */
  private turnIsExternal(): boolean {
    return this.host?.turnExternal?.() === true;
  }

  async resumeTask(taskId: string, instruction?: string, tier?: TaskTier): Promise<TaskRecord> {
    const record = this.manager.get(taskId);
    if (isActiveTaskStatus(record.status) || record.status === "stopping") throw new Error(`Task ${taskId} is still running`);
    if (record.handoff?.pickleSessionId) throw new Error(`Task ${taskId} was handed to Pickle ${record.handoff.pickleSessionId}; continue it there`);
    // The app resumes without an instruction; only the main agent's own words can carry outside text into the Task.
    return this.manager.edit(taskId, instruction?.trim() || RESUME_INSTRUCTION, { tier, external: instruction?.trim() ? this.turnIsExternal() : false });
  }

  stopTask(taskId: string): Promise<TaskRecord> {
    return this.manager.stop(taskId);
  }

  /** Records a pending decision. Nothing runs until a user choice resolves it. */
  createDecision(input: AskDelegationInput): DelegationDecisionRecord {
    if (!input.title.trim() || !input.instructions.trim()) throw new Error("A delegation decision needs a title and instructions");
    if (input.fromTaskId) {
      const task = this.manager.get(input.fromTaskId);
      if (task.handoff?.pickleSessionId) throw new Error(`Task ${task.id} was already handed to Pickle ${task.handoff.pickleSessionId}`);
      // One open question per Task: asking again returns it instead of risking a second Pickle.
      const open = [...this.decisions.values()].find((decision) => decision.fromTaskId === task.id && isOpenDecision(decision));
      if (open) return structuredClone(open);
    }
    const now = new Date().toISOString();
    const context = this.host?.currentContext();
    const origin = originFromContext(context);
    const group = optionalGroup(input.group);
    const worktree = normalizeWorktree(input.worktree, input.cwd);
    const decision: DelegationDecisionRecord = {
      id: `delegation-${randomUUID()}`,
      state: "pending",
      title: deriveTaskTitle(input.title, input.instructions),
      instructions: input.instructions.trim(),
      ...(input.cwd?.trim() ? { cwd: input.cwd.trim() } : {}),
      ...(input.question?.trim() ? { question: input.question.trim() } : {}),
      ...(origin ? { origin } : {}),
      createdAt: now,
      updatedAt: now,
      ...(input.fromTaskId ? { fromTaskId: input.fromTaskId } : {}),
      ...(group ? { group } : {}),
      ...(input.contextFree ? { contextFree: true as const } : {}),
      ...(worktree ? { worktree } : {}),
    };
    this.writeDecisionContext(decision, input.branch, context);
    this.decisions.set(decision.id, decision);
    this.persistDecisions();
    // The tool opens its form right after this returns. Sending the decision now, not after the
    // coalescing delay, lets a client that draws the decision's card see it before that form.
    this.flushChange();
    this.deps.log("delegation decision pending", { decisionId: decision.id, fromTask: input.fromTaskId !== undefined });
    return structuredClone(decision);
  }

  /**
   * Creates a Pickle the user asked for in their own message, with no question in between. It uses
   * the same creation and record as an approved decision, so the conversation shows the Pickle's card
   * and the request stays linked to the session after a restart. Only a turn the user started may
   * call this: an internal turn (a Task result) cannot authorize a Pickle. A repeat of the same
   * request in the same turn returns the existing record, whatever state it reached, instead of a
   * second Pickle; after a failure only the user's retry on the record creates one.
   */
  async createDirectPickle(input: CreateDirectPickleInput): Promise<DelegationDecisionRecord> {
    if (this.host?.turnOrigin() !== "user") {
      throw new Error("A Pickle can be created directly only while answering the user's own request. Ask with action ask instead.");
    }
    const request = normalizeDirectPickleInput(input);
    if (request.fromTaskId) {
      const task = this.manager.get(request.fromTaskId);
      if (task.handoff?.pickleSessionId) return this.getDecision(task.handoff.decisionId);
      // An already-open handoff owns this Task; the user's direct request answers it, not a new one.
      const linked = [...this.decisions.values()].find((decision) => decision.fromTaskId === task.id && (decision.state === "pending" || decision.state === "pickle"));
      if (linked) return linked.state === "pending" ? this.resolveDecision(linked.id, "pickle", "model") : structuredClone(linked);
    }
    const context = this.host?.currentContext();
    const requestKey = directPickleRequestKey(request, context);
    const existing = [...this.decisions.values()].find((decision) => decision.requestKey === requestKey);
    if (existing) return structuredClone(existing);

    const decision = newDirectPickleDecision(request, originFromContext(context), requestKey);
    this.writeDecisionContext(decision, input.branch, context);
    this.decisions.set(decision.id, decision);
    this.persistDecisions();
    this.deps.log("direct pickle requested", { decisionId: decision.id, empty: request.empty, contextFree: request.contextFree, grouped: request.group !== undefined });
    return this.serialize(decision.id, () => this.handDecisionToPickle(decision));
  }

  /**
   * Applies a user's choice exactly once. A repeated or stale answer returns the existing outcome;
   * a model may only answer during a turn the user's own input started.
   */
  resolveDecision(decisionId: string, choice: DelegationChoice, actor: DelegationActor): Promise<DelegationDecisionRecord> {
    return this.serialize(decisionId, () => this.applyChoice(decisionId, choice, actor));
  }

  /** One decision's work runs one step at a time, so a retry never overlaps the creation it follows. */
  private serialize<T>(decisionId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.decisionChains.get(decisionId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(work);
    this.decisionChains.set(decisionId, next);
    void next.finally(() => {
      if (this.decisionChains.get(decisionId) === next) this.decisionChains.delete(decisionId);
    }).catch(() => undefined);
    return next;
  }

  /**
   * The oldest finished Task revision whose result the main agent has not received yet, then one
   * notice covering every Task a quit stopped that the main agent has not heard about.
   */
  nextCompletion(): MainTaskCompletion | undefined {
    const records = this.manager.list();
    const pending = records
      .filter((record) => record.report && !record.completionDelivered && !record.handoff?.pickleSessionId)
      .sort((left, right) => left.updatedAt.localeCompare(right.updatedAt))[0];
    if (pending) {
      return {
        taskId: pending.id,
        revision: pending.revision,
        prompt: buildTaskCompletionPrompt(pending),
        cwd: pending.cwd,
        ...(pending.origin ? { origin: pending.origin } : {}),
      };
    }
    // During shutdown the notice would reach a main agent that is going away; the next start sends it.
    if (this.closed) return undefined;
    const interrupted = records
      .filter((record) => record.status === "interrupted" && !record.interruptionNotified)
      .sort((left, right) => left.updatedAt.localeCompare(right.updatedAt));
    const latest = interrupted.at(-1);
    if (!latest) return undefined;
    return {
      taskId: latest.id,
      revision: latest.revision,
      prompt: buildTaskInterruptionPrompt(interrupted),
      cwd: latest.cwd,
      ...(latest.origin ? { origin: latest.origin } : {}),
      interruption: true,
    };
  }

  /** Records that the main agent received a result or notice, so it is never delivered again. */
  markCompletionDelivered(completion: Pick<MainTaskCompletion, "taskId" | "revision" | "interruption">): void {
    // Tasks become interrupted only when a process starts or ends, so the set this acknowledges is
    // the one the notice listed (minus any the user resumed meanwhile, which are no longer pending).
    if (completion.interruption) {
      this.manager.takeInterruptions();
      return;
    }
    if (this.manager.has(completion.taskId)) this.manager.markDelivered(completion.taskId, completion.revision);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.changeTimer) clearTimeout(this.changeTimer);
    await this.manager.close();
    this.emitChange();
  }

  private async applyChoice(decisionId: string, choice: DelegationChoice, actor: DelegationActor): Promise<DelegationDecisionRecord> {
    const decision = this.decisions.get(decisionId);
    if (!decision) throw new Error(`Unknown delegation decision: ${decisionId}`);
    if (actor === "model" && this.host?.turnOrigin() !== "user") {
      throw new Error("Only the user can answer a delegation decision. Ask the user, or wait for their reply.");
    }
    if (decision.direct && choice === "task") throw new Error("This Pickle was requested directly; retry creating it or cancel the request.");
    const outcome = delegationChoiceOutcome(decision, choice);
    if (outcome === "already") return structuredClone(decision);
    if (outcome === "rejected") throw new Error(`Delegation ${decisionId} is already ${decision.state === "task" ? "running as a Task" : decision.state === "cancelled" ? "cancelled" : "handed to a Pickle"}`);
    this.deps.log("delegation decision answered", { decisionId, choice, actor });
    if (choice === "cancel") return this.updateDecision(decision, { state: "cancelled", pickle: undefined });
    if (choice === "task") return this.runDecisionAsTask(decision);
    return this.handDecisionToPickle(decision);
  }

  private async runDecisionAsTask(decision: DelegationDecisionRecord): Promise<DelegationDecisionRecord> {
    if (decision.fromTaskId) {
      const task = this.manager.get(decision.fromTaskId);
      this.manager.approveScope(task.id, decision.id);
      await this.manager.edit(task.id, SCOPE_APPROVED_INSTRUCTION);
      return this.updateDecision(decision, { state: "task", taskId: task.id, pickle: undefined });
    }
    const stored = this.readDecisionContext(decision.id);
    const record = this.manager.create(
      {
        title: decision.title,
        instruction: decision.instructions,
        // A Task works in the repository itself; worktrees are only made for Pickles.
        cwd: requireWorkingFolder(decision.cwd ?? decision.worktree?.repo ?? this.deps.defaultCwd()),
        ...(decision.origin ? { origin: decision.origin } : {}),
        decisionId: decision.id,
      },
      stored.snapshot,
    );
    return this.updateDecision(decision, { state: "task", taskId: record.id, pickle: undefined });
  }

  private async handDecisionToPickle(decision: DelegationDecisionRecord): Promise<DelegationDecisionRecord> {
    let task: TaskRecord | undefined;
    if (decision.fromTaskId) {
      task = this.manager.get(decision.fromTaskId);
      // The Task must be confirmed stopped first, so a worker and the Pickle never write together.
      if (task.status === "stopping") {
        return this.updateDecision(decision, { state: "pickle", pickle: { state: "failed", error: `Task ${task.id} is still stopping; try again in a moment` } });
      }
      if (isActiveTaskStatus(task.status)) task = await this.manager.stop(task.id);
      if (task.status === "cancelled" && task.cleanup === "uncertain") {
        return this.updateDecision(decision, { state: "pickle", pickle: { state: "failed", error: "The Task could not be confirmed stopped, so no Pickle was created. Check the working folder before retrying." } });
      }
    }
    return this.createPickleForDecision(decision, task);
  }

  /** The one place a main-agent Pickle is created and linked back to its decision, asked or direct. */
  private async createPickleForDecision(decision: DelegationDecisionRecord, task?: TaskRecord): Promise<DelegationDecisionRecord> {
    await this.updateDecision(decision, { state: "pickle", pickle: { state: "creating" } });
    const stored = this.readDecisionContext(decision.id);
    let worktree: PickleWorktree | undefined;
    let madeHere = false;
    const requested = decision.worktree ? structuredClone(decision.worktree) : undefined;
    try {
      if (decision.worktree) {
        ({ worktree, madeHere } = await this.worktreeForDecision(decision.worktree, decision.title));
        // Recorded before the Pickle is asked for, so a failure or restart still knows where it is and a retry reuses it.
        await this.updateDecision(decision, { worktree: recordedWorktree(decision.worktree, worktree) });
      }
      const cwd = worktree?.path ?? decision.cwd ?? task?.cwd;
      const created = await this.deps.createPickle({
        ...(decision.empty ? { empty: true as const } : { title: decision.title, instructions: buildPickleHandoffInstructions(decision, task) }),
        ...(cwd ? { cwd } : {}),
        ...(decision.group ? { group: decision.group } : {}),
        ...(stored.context && !decision.contextFree ? { context: stored.context } : {}),
      });
      if (task) this.manager.recordHandoff(task.id, { decisionId: decision.id, pickleSessionId: created.sessionId });
      return this.updateDecision(decision, {
        state: "pickle",
        pickle: { state: "created", sessionId: created.sessionId },
        ...(worktree ? { cwd: worktree.path } : {}),
      });
    } catch (error) {
      const settled = await this.settleUnusedWorktree(worktree, error instanceof PickleNotCreatedError, madeHere);
      const message = `${error instanceof Error ? error.message : String(error)}${settled.note}`;
      this.deps.log("delegation pickle creation failed", { decisionId: decision.id, error: message });
      // A removed worktree is forgotten, so a retry starts from what was asked for.
      return this.updateDecision(decision, { state: "pickle", pickle: { state: "failed", error: message }, ...(settled.removed && requested ? { worktree: requested } : {}) });
    }
  }

  /** The worktree an earlier attempt kept when it is still there, else a new one. Only a new one may be removed again. */
  private async worktreeForDecision(requested: DelegationWorktree, title: string | undefined): Promise<{ worktree: PickleWorktree; madeHere: boolean }> {
    const { path: keptPath, baseRef, warnings, ...request } = requested;
    if (keptPath && request.branch) {
      const kept = await this.worktrees.find({ repoRoot: request.repo, path: keptPath, branch: request.branch });
      if (kept) return { worktree: { ...kept, baseRef: baseRef ?? kept.baseRef, warnings: warnings ?? [] }, madeHere: false };
    }
    return { worktree: await this.worktrees.create({ ...request, title }), madeHere: true };
  }

  private get worktrees(): PickleWorktreePort {
    return this.deps.worktrees ?? gitWorktrees;
  }

  /**
   * The worktree made for a Pickle goes only when this attempt made it and the Pickle certainly does not exist (the Host
   * refused it, or nothing was sent). After a timeout, a lost Host connection, or a later failure the Pickle may be using it,
   * and a reused one was not made by this attempt, so it stays and the note says where. Returns the note for the error.
   */
  private async settleUnusedWorktree(worktree: PickleWorktree | undefined, pickleNotCreated: boolean, madeHere: boolean): Promise<{ note: string; removed: boolean }> {
    if (!worktree) return { note: "", removed: false };
    if (pickleNotCreated && !madeHere) {
      return { note: ` The worktree ${worktree.path} (branch ${worktree.branch}) was kept for a retry.`, removed: false };
    }
    if (!pickleNotCreated) {
      return { note: ` The worktree ${worktree.path} (branch ${worktree.branch}) was kept because the Pickle may exist; check the Pickle list before removing it. Retrying reuses it.`, removed: false };
    }
    try {
      await this.worktrees.remove(worktree);
      return { note: ` The new worktree ${worktree.path} and branch ${worktree.branch} were removed.`, removed: true };
    } catch (cleanupError) {
      return { note: ` ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`, removed: false };
    }
  }

  private async updateDecision(decision: DelegationDecisionRecord, patch: Partial<DelegationDecisionRecord>): Promise<DelegationDecisionRecord> {
    Object.assign(decision, patch, { updatedAt: new Date().toISOString() });
    for (const key of Object.keys(patch) as (keyof DelegationDecisionRecord)[]) {
      if (patch[key] === undefined) delete decision[key];
    }
    this.persistDecisions();
    return structuredClone(decision);
  }

  /** The request snapshot is fixed now, so a later unrelated turn cannot become this scope's context. */
  private writeDecisionContext(decision: DelegationDecisionRecord, branch: readonly unknown[] | undefined, context: PickyContextPacket | undefined): void {
    writePrivateJson(this.decisionContextFile(decision.id), {
      // Direct Pickles never become Tasks; do not retain the main transcript as unused context.
      snapshot: decision.direct ? { brief: "", entries: [] } : buildContextSnapshot(branch ?? [], requestContextFromPacket(context)),
      ...(context && !decision.contextFree ? { context } : {}),
    });
  }

  private decisionContextFile(decisionId: string): string {
    if (!DECISION_ID.test(decisionId)) throw new Error("Invalid delegation decision ID");
    return path.join(this.deps.directory, "decisions", `${decisionId}.json`);
  }

  private readDecisionContext(decisionId: string): { snapshot: TaskContextSnapshot; context?: PickyContextPacket } {
    try {
      const value = JSON.parse(readFileSync(this.decisionContextFile(decisionId), "utf8")) as { snapshot?: TaskContextSnapshot; context?: PickyContextPacket };
      if (value.snapshot && typeof value.snapshot.brief === "string" && Array.isArray(value.snapshot.entries)) return { snapshot: value.snapshot, ...(value.context ? { context: value.context } : {}) };
    } catch {
      // Fall through to an empty snapshot; the decision's own instructions still carry the scope.
    }
    return { snapshot: { brief: "", entries: [] } };
  }

  private get decisionsFile(): string {
    return path.join(this.deps.directory, "decisions.json");
  }

  private loadDecisions(): void {
    if (!existsSync(this.decisionsFile)) return;
    let value: unknown;
    try {
      value = JSON.parse(readFileSync(this.decisionsFile, "utf8"));
    } catch (error) {
      this.deps.log("delegation decisions unreadable", { error: error instanceof Error ? error.message : String(error) });
      return;
    }
    if (!Array.isArray(value)) return;
    let repaired = false;
    for (const item of value as DelegationDecisionRecord[]) {
      if (!item || typeof item !== "object" || typeof item.id !== "string" || !DECISION_ID.test(item.id)) continue;
      if (!["pending", "pickle", "task", "cancelled"].includes(item.state)) continue;
      if (item.pickle?.state === "creating") {
        // The previous process ended before the app confirmed the Pickle. Never retry silently.
        const worktreeNote = item.worktree?.path
          ? ` The worktree ${item.worktree.path} (branch ${item.worktree.branch}) was kept because the Pickle may exist; retrying reuses it.`
          : item.worktree ? ` A worktree of ${item.worktree.repo} may have been created before the restart; check it before retrying.` : "";
        item.pickle = { state: "failed", error: `Picky stopped before the Pickle was confirmed. Check the Pickle list before trying again.${worktreeNote}` };
        repaired = true;
      }
      this.decisions.set(item.id, item);
    }
    if (repaired) this.persistDecisions();
  }

  private persistDecisions(): void {
    writePrivateJson(this.decisionsFile, [...this.decisions.values()]);
    this.scheduleChange();
  }

  private notifyCompletionAvailable(): void {
    for (const listener of this.completionListeners) {
      try { listener(); } catch (error) {
        this.deps.log("main task completion listener failed", { error: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  /** Coalesces bursts (a worker flipping running/waiting) into one app update. */
  private scheduleChange(): void {
    if (this.changeTimer || this.changeListeners.size === 0) return;
    this.changeTimer = setTimeout(() => {
      this.changeTimer = undefined;
      this.emitChange();
    }, 100);
    this.changeTimer.unref?.();
  }

  /** Sends a scheduled change now. */
  private flushChange(): void {
    if (!this.changeTimer) return;
    clearTimeout(this.changeTimer);
    this.changeTimer = undefined;
    this.emitChange();
  }

  private emitChange(): void {
    if (this.changeListeners.size === 0) return;
    const snapshot = this.snapshot();
    for (const listener of this.changeListeners) listener(snapshot);
  }
}

type NormalizedDirectPickleInput = CreateDirectPickleInput & { instructions: string; empty: boolean; contextFree: boolean };

/** Reject invalid creation options before writing a record or stopping a worker. */
function normalizeDirectPickleInput(input: CreateDirectPickleInput): NormalizedDirectPickleInput {
  const empty = input.empty === true;
  const instructions = input.instructions?.trim() ?? "";
  if (empty && instructions) throw new Error("An empty Pickle takes no instructions: leave empty off to give it work");
  if (!empty && !instructions) throw new Error("instructions are required unless the Pickle is empty");
  const cwd = input.cwd?.trim();
  if (cwd) requireWorkingFolder(cwd);
  const group = optionalGroup(input.group);
  if (empty && input.fromTaskId) throw new Error("An empty Pickle cannot take over a Task");
  if (empty && input.worktree) throw new Error("An empty Pickle cannot start in a new worktree");
  const worktree = normalizeWorktree(input.worktree, cwd);
  return { ...input, instructions, cwd, group, empty, worktree, contextFree: empty || input.contextFree === true };
}

/** A repeated request in one user turn keeps its identity even if the model retries with a new call ID. */
function directPickleRequestKey(input: NormalizedDirectPickleInput, context: PickyContextPacket | undefined): string {
  return createHash("sha256")
    .update(JSON.stringify([context?.id ?? input.callId ?? "", input.title?.trim() ?? "", input.instructions, input.cwd ?? "", input.group ?? "", input.empty, input.contextFree, input.fromTaskId ?? "", ...(input.worktree ? [input.worktree] : [])]))
    .digest("hex")
    .slice(0, 32);
}

/** Direct authorization starts at creating, never at an unanswered question. */
function newDirectPickleDecision(input: NormalizedDirectPickleInput, origin: TaskOrigin | undefined, requestKey: string): DelegationDecisionRecord {
  const now = new Date().toISOString();
  return {
    id: `delegation-${randomUUID()}`,
    state: "pickle",
    title: deriveTaskTitle(input.title, input.instructions || "Pickle"),
    instructions: input.instructions,
    ...(input.cwd ? { cwd: input.cwd } : {}),
    ...(origin ? { origin } : {}),
    createdAt: now,
    updatedAt: now,
    pickle: { state: "creating" },
    direct: true,
    requestKey,
    ...(input.fromTaskId ? { fromTaskId: input.fromTaskId } : {}),
    ...(input.group ? { group: input.group } : {}),
    ...(input.contextFree ? { contextFree: true as const } : {}),
    ...(input.empty ? { empty: true as const } : {}),
    ...(input.worktree ? { worktree: input.worktree } : {}),
  };
}

/** The worktree as the decision keeps it: what was asked for, plus where it is and what it started from. */
function recordedWorktree(requested: DelegationWorktree, worktree: PickleWorktree): DelegationWorktree {
  return { ...requested, repo: worktree.repoRoot, branch: worktree.branch, path: worktree.path, baseRef: worktree.baseRef, ...(worktree.warnings.length > 0 ? { warnings: worktree.warnings } : {}) };
}

/** The repository must exist now; whether it is a git repository is checked when the worktree is made. */
function normalizeWorktree(worktree: DelegationWorktree | undefined, cwd: string | undefined): DelegationWorktree | undefined {
  if (!worktree) return undefined;
  if (cwd?.trim()) throw new Error("Pass either cwd or worktree: the Pickle starts in the new worktree");
  const repo = requireWorktreeRepository(worktree.repo.trim());
  const branch = worktree.branch?.trim();
  const base = worktree.base?.trim();
  return { repo, ...(branch ? { branch } : {}), ...(base ? { base } : {}) };
}

function optionalGroup(group: string | undefined): string | undefined {
  if (group === undefined) return undefined;
  const name = group.trim();
  if (!name) throw new Error("group cannot be empty");
  return name;
}

function requireWorktreeRepository(repo: string): string {
  if (!path.isAbsolute(repo)) throw new Error(`The worktree repository must be an absolute path: ${repo}`);
  let isDirectory = false;
  try {
    isDirectory = statSync(repo).isDirectory();
  } catch {
    isDirectory = false;
  }
  if (!isDirectory) throw new Error(`The worktree repository does not exist: ${repo}`);
  return repo;
}

/** A worker spawned in a missing folder would fail opaquely; reject the request with the reason instead. */
function requireWorkingFolder(cwd: string): string {
  if (!path.isAbsolute(cwd)) throw new Error(`The Task working folder must be an absolute path: ${cwd}`);
  let isDirectory = false;
  try {
    isDirectory = statSync(cwd).isDirectory();
  } catch {
    isDirectory = false;
  }
  if (!isDirectory) throw new Error(`The Task working folder does not exist: ${cwd}`);
  return cwd;
}


function originFromContext(context: PickyContextPacket | undefined): TaskOrigin | undefined {
  if (!context) return undefined;
  const text = context.transcript?.trim();
  const channel = remoteContextChannel(context);
  return {
    contextId: context.id,
    ...(context.source ? { source: context.source } : {}),
    ...(text ? { text } : {}),
    ...(channel === undefined ? {} : { remote: true as const, ...(channel === PHONE_CHANNEL ? {} : { remoteChannel: channel }) }),
  };
}

/** Neutral desktop context only; the worker reads screenshots as files if it needs them. */
export function requestContextFromPacket(context: PickyContextPacket | undefined): TaskRequestContext | undefined {
  if (!context) return undefined;
  const request = context.transcript?.trim();
  return {
    ...(request ? { request } : {}),
    desktop: desktopLines(context),
    attachments: (context.screenshots ?? []).map((shot) => `${shot.path} (${shot.label})`),
  };
}

function desktopLines(context: PickyContextPacket): string[] {
  const selected = context.selectedText?.trim() || context.browser?.selectedText?.trim();
  const lines: Array<[string, string | undefined]> = [
    ["App", context.activeApp?.name],
    ["Window", context.activeWindow?.title],
    ["URL", context.browser?.url],
    ["Page title", context.browser?.title],
    ["Selected text", selected],
    ["Working folder at request time", context.cwd],
  ];
  return lines.filter((entry): entry is [string, string] => Boolean(entry[1])).map(([label, value]) => `${label}: ${value}`);
}
