import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { AgentSession, InlineExtension } from "@earendil-works/pi-coding-agent";
import { ASYNC_TASK_CONTRACT, AsyncCompletionDeliverySchema, type AgentCycle, type AsyncCompletionDelivery } from "../domain/async-task-contract.js";
import { asyncIdentity, sameAsyncOwner } from "./async-task-state.js";
import { closedByUserStop, type AsyncTaskHostBridge } from "./async-task-host-bridge.js";
import type { RuntimeAsyncTaskEvent } from "./async-task-types.js";

type RequestObservation = { generation: number; deliveries: AsyncCompletionDelivery[]; invalid: boolean };
/** A Picky-authorized prompt, valid only until that prompt's run ends. */
type PromptGrant = { generation: number; active: boolean };
/** Uses only public context hooks and agent.streamFunction, before the provider is called. */
export class AsyncTaskModelFence {
  private authorization = new AsyncLocalStorage<PromptGrant>();
  private observation?: RequestObservation;
  private session?: AgentSession;
  private originalStream?: AgentSession["agent"]["streamFunction"];
  private wrappedStream?: AgentSession["agent"]["streamFunction"];
  private wrappedSendUserMessage?: AgentSession["sendUserMessage"];
  private wrappedSendCustomMessage?: AgentSession["sendCustomMessage"];
  /**
   * Completions that were already owed to the model when the user stopped the response. Until the
   * user's next prompt they join the conversation without starting a turn: delivering them at once
   * would resume the work the user just stopped. Completions of jobs that end after the stop are
   * not in here and still wake the agent.
   */
  private heldAfterStop = new Set<string>();
  private cycle?: AgentCycle;
  private settlingCycleId?: string;
  /** Messages of an `agent_end` that Pi will auto-retry; the cycle settles on the final one. */
  private retryingRunMessages?: unknown[];
  private deliveries: AsyncCompletionDelivery[] = [];
  private requestDeliveries: AsyncCompletionDelivery[] = [];
  private consumedDeliveries = new Set<string>();
  private settled: Promise<void> = Promise.resolve();
  private pendingPersistence: Array<() => Promise<void>> = [];
  private recovery?: Promise<void>;
  readonly inlineExtension: InlineExtension;
  constructor(private readonly bridge: AsyncTaskHostBridge, private readonly emit: (event: RuntimeAsyncTaskEvent | { type: "log"; line: string }) => void, private readonly send: (data: unknown) => void) {
    bridge.retryPersistence = () => this.retryPersistence();
    this.inlineExtension = { name: "picky-async-task-admission", hidden: true, factory: (api) => {
      api.on("context_with_system", async (event) => {
        // Providers publish ticket identity immediately before sendMessage. Its durable
        // transaction must finish before this hook validates the delivered identity.
        await bridge.drain();
        const generation = bridge.generation;
        // Async context outlives the prompt: a timer an extension armed during an authorized run
        // (e.g. delayed prompts re-armed by a reload) still carries its grant. Once that run has
        // ended, the grant must not mark the extension's later prompt stale.
        const grant = this.authorization.getStore();
        const liveGrant = grant?.active ? grant : undefined;
        const authorized = liveGrant?.generation === generation;
        const deliveries: AsyncCompletionDelivery[] = [];
        let invalid = liveGrant !== undefined && !authorized;
        const messages = event.messages.filter((message) => {
          if (message.role !== "custom") return true;
          const details = (message.details as Record<string, unknown> | undefined)?.asyncTasks;
          const parsed = AsyncCompletionDeliverySchema.safeParse(details);
          if (!parsed.success) { if (details !== undefined) invalid = true; return true; }
          const delivery = parsed.data;
          const current = delivery.sessionId === bridge.sessionId && delivery.runtimeInstanceId === bridge.runtimeInstanceId && delivery.controlGeneration === generation;
          const tickets = bridge.snapshot().tickets.filter((ticket) => sameAsyncOwner(ticket, delivery) && delivery.completionIds.includes(ticket.completionId));
          // A completion the model already answered is history, and history is the same in every request. This
          // check comes before the stale one: a handled completion of an earlier runtime (the child slept and woke,
          // the daemon restarted) used to be dropped from the user's own turns and kept in the turns a completion
          // started, so the conversation changed at that message each time the two alternated, and the provider
          // read none of its prompt cache past it.
          if (tickets.length > 0 && tickets.every((ticket) => ticket.state === "handled")) return true;
          if (!current && authorized) return false;
          if (!current || tickets.length !== new Set(delivery.completionIds).size || tickets.some((ticket) => ticket.state === "suppressed" || ticket.target !== "model" || ticket.deliveryId !== delivery.deliveryId || ticket.controlGeneration !== delivery.controlGeneration) || !delivery.taskIds.every((id) => bridge.snapshot().tasks.some((task) => sameAsyncOwner(task, delivery) && task.taskId === id))) invalid = true;
          deliveries.push(delivery);
          return true;
        });
        // A passive append never enters this hook. This still is only observation, not processing.
        this.observation = { generation, deliveries, invalid };
        return { messages };
      });
    } };
  }
  get currentCycleId(): string | undefined { return this.cycle?.cycleId; }
  runAuthorized<T>(work: () => T): T {
    const grant: PromptGrant = { generation: this.bridge.generation, active: true };
    // The user's own prompt carries every held completion with it.
    this.heldAfterStop.clear();
    const end = () => { grant.active = false; };
    let result: T;
    try { result = this.authorization.run(grant, work); } catch (error) { end(); throw error; }
    if (result instanceof Promise) void result.then(end, end); else end();
    return result;
  }
  /** The user stopped the response: hold every completion still owed to the model until the next prompt. */
  holdOwedCompletionsAfterUserStop(): void {
    for (const ticket of this.bridge.snapshot().tickets) {
      if (!["handled", "suppressed"].includes(ticket.state)) this.heldAfterStop.add(asyncIdentity(ticket, ticket.completionId));
    }
  }
  private isHeldAfterStop(message: unknown): boolean {
    if (this.heldAfterStop.size === 0) return false;
    const parsed = AsyncCompletionDeliverySchema.safeParse((message as { details?: Record<string, unknown> } | undefined)?.details?.asyncTasks);
    return parsed.success && parsed.data.completionIds.every((id) => this.heldAfterStop.has(asyncIdentity(parsed.data, id)));
  }
  bind(session: AgentSession): void {
    if (this.session === session && session.agent.streamFunction === this.wrappedStream) return;
    if (this.session && this.originalStream && this.session.agent.streamFunction === this.wrappedStream) this.session.agent.streamFunction = this.originalStream;
    if (this.session && this.session.sendUserMessage === this.wrappedSendUserMessage) delete (this.session as { sendUserMessage?: unknown }).sendUserMessage;
    if (this.session && this.session.sendCustomMessage === this.wrappedSendCustomMessage) delete (this.session as { sendCustomMessage?: unknown }).sendCustomMessage;
    this.session = session;
    // Pi routes an extension's `pi.sendUserMessage` through this method (Picky's own input calls `prompt`). Before the daemon
    // has decided its startup reopen, hold the prompt outside the agent loop: there it keeps the runtime idle, so the reopen
    // can pass its quiescence check, and it reaches the fence only once admission is open or is known to stay closed.
    const sendUserMessage = session.sendUserMessage;
    this.wrappedSendUserMessage = async (content, options) => {
      // Asked before any await: the delayed-action extension rewrites its store, which Picky projects, right after this call.
      const claimed = typeof content === "string" ? this.bridge.owner.claimExtensionUserMessage?.(content, options?.deliverAs) : undefined;
      if (claimed) {
        try { return await claimed; } catch { /* Delivered on Pi's path below, as it was before the claim. */ }
      }
      if (!this.bridge.admissionOpen) await this.bridge.owner.admissionDecision?.();
      return sendUserMessage.call(session, content, options);
    };
    session.sendUserMessage = this.wrappedSendUserMessage;
    // Extension `pi.sendMessage` and Pi's own deferred re-send after agent_settled both come through here.
    const sendCustomMessage = session.sendCustomMessage;
    this.wrappedSendCustomMessage = async (message, options) => {
      const held = options?.triggerTurn === true && this.isHeldAfterStop(message);
      return sendCustomMessage.call(session, message, held ? { ...options, triggerTurn: false } : options);
    };
    session.sendCustomMessage = this.wrappedSendCustomMessage;
    const original = session.agent.streamFunction;
    this.originalStream = original;
    const requestWhileAdmitted = async (admissionSignal: AbortSignal, ...[model, context, options]: Parameters<typeof original>) => {
      await this.waitWhileAdmitted(this.settled, admissionSignal, options?.signal);
      await this.waitWhileAdmitted(this.bridge.owner.beforeModelRequest?.() ?? Promise.resolve(), admissionSignal, options?.signal);
      const observed = this.requireCurrentObservation(admissionSignal);
      // This request has not reached the provider. Manual compaction can overlap
      // an extension-triggered prompt; wait for its public end event, not agent idle
      // (the waiting request itself keeps the agent active).
      await this.waitForCompaction(session, admissionSignal, options?.signal);
      await this.waitWhileAdmitted(this.settled, admissionSignal, options?.signal);
      if (options?.signal?.aborted) throw new Error("Async model admission aborted");
      this.requireCurrentObservation(admissionSignal, observed, session.isCompacting);
      const cycle: AgentCycle = this.cycle ?? { cycleId: randomUUID(), runtimeInstanceId: this.bridge.runtimeInstanceId, phase: "responding", controlGeneration: observed.generation };
      const keys = new Set(observed.deliveries.flatMap((delivery) => delivery.completionIds.map((id) => asyncIdentity(delivery, id))));
      const state = await this.bridge.owner.transact((current) => {
        if (!this.bridge.admissionOpen || current.control?.controlGeneration !== observed.generation) throw new Error("Async model admission changed during persistence");
        return { ...current, cycle, tickets: current.tickets.map((ticket) => keys.has(asyncIdentity(ticket, ticket.completionId)) && !["handled", "suppressed"].includes(ticket.state) ? { ...ticket, state: "processing", cycleId: cycle.cycleId } : ticket) };
      });
      this.observation = undefined;
      this.cycle = cycle;
      this.deliveries = [...new Map([...this.deliveries, ...observed.deliveries].map((delivery) => [asyncIdentity(delivery, delivery.deliveryId), delivery])).values()];
      this.requestDeliveries = observed.deliveries;
      this.bridge.publish(state);
      this.emit({ type: "async_task_cycle", cycle, deliveries: observed.deliveries });
      // The durable processing intent is recoverable even if stop wins during save.
      // SDK agent_end leaves tickets pending unless a completed model response
      // later proves that this request already consumed the delivery.
      if (options?.signal?.aborted || admissionSignal.aborted || !this.bridge.admissionOpen || observed.generation !== this.bridge.generation || session.isCompacting) throw new Error("Async model admission invalidated before dispatch");
      return original(model, context, options);
    };
    session.agent.streamFunction = async (...request) => {
      const admissionSignal = this.bridge.admissionSignal;
      try { return await requestWhileAdmitted(admissionSignal, ...request); } catch (error) {
        // A stop closes admission first and aborts the model only after the providers answered. A request that starts in between
        // (a tool just ended) is refused here while Pi's run is not aborted yet, and Pi would report the user's stop as a failure.
        if (closedByUserStop(admissionSignal)) session.agent.abort();
        throw error;
      }
    };
    this.wrappedStream = session.agent.streamFunction;
  }
  private requireCurrentObservation(signal: AbortSignal, observed = this.observation, compacting = false): RequestObservation {
    if (!observed || observed.invalid || observed.generation !== this.bridge.generation || !this.bridge.admissionOpen || signal.aborted || compacting) throw new Error("Async model admission closed or stale");
    return observed;
  }
  private async waitWhileAdmitted(work: Promise<void>, admissionSignal: AbortSignal, signal?: AbortSignal): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: unknown) => {
        admissionSignal.removeEventListener("abort", abort);
        signal?.removeEventListener("abort", abort);
        if (error) reject(error); else resolve();
      };
      const abort = () => finish(new Error("Async model admission aborted"));
      admissionSignal.addEventListener("abort", abort, { once: true });
      signal?.addEventListener("abort", abort, { once: true });
      void work.then(() => finish(), error => finish(error));
      if (admissionSignal.aborted || signal?.aborted) abort();
    });
  }
  private async waitForCompaction(session: AgentSession, admissionSignal: AbortSignal, signal?: AbortSignal): Promise<void> {
    if (admissionSignal.aborted || signal?.aborted) throw new Error("Async model admission aborted during compaction");
    if (!session.isCompacting) return;
    await new Promise<void>((resolve, reject) => {
      let finished = false;
      const finish = (error?: Error) => {
        if (finished) return;
        finished = true;
        unsubscribe();
        signal?.removeEventListener("abort", abort);
        admissionSignal.removeEventListener("abort", abort);
        if (error) reject(error); else resolve();
      };
      const abort = () => finish(new Error("Async model admission aborted during compaction"));
      const unsubscribe = session.subscribe(event => {
        if (event.type === "compaction_end") finish();
      });
      signal?.addEventListener("abort", abort, { once: true });
      admissionSignal.addEventListener("abort", abort, { once: true });
      if (signal?.aborted || admissionSignal.aborted) abort();
      else if (!session.isCompacting) finish();
    });
  }
  onEvent(event: { type: string; message?: unknown; messages?: unknown[]; willRetry?: boolean }): void {
    if (event.type === "compaction_start" || event.type === "compaction_end") { this.recordCompaction(event.type === "compaction_start"); return; }
    if (event.type === "message_end") { this.recordAssistantMessageEnd(event.message); return; }
    if (event.type === "agent_settled") {
      // A cancelled retry backoff ends the run without another agent_end.
      const retried = this.retryingRunMessages;
      this.retryingRunMessages = undefined;
      if (retried) this.settleCycle(retried);
      return;
    }
    if (event.type !== "agent_end") return;
    if (event.willRetry === true && this.cycle) {
      // Pi re-requests the same response after a backoff (e.g. 429). The agent is still
      // responding, so keep the cycle open instead of reporting a failed settle per attempt.
      this.retryingRunMessages = event.messages ?? [];
      return;
    }
    this.retryingRunMessages = undefined;
    this.settleCycle(event.messages);
  }
  private settleCycle(messages: unknown[] | undefined): void {
    if (!this.cycle || this.settlingCycleId === this.cycle.cycleId) return;
    const cycle = this.cycle;
    this.settlingCycleId = cycle.cycleId;
    const deliveries = this.deliveries;
    const consumed = this.consumedDeliveries;
    const last = messages?.slice().reverse().find((message) => typeof message === "object" && message !== null && "role" in message && message.role === "assistant") as { stopReason?: string } | undefined;
    const outcome = last?.stopReason === "aborted" ? "cancelled" : last?.stopReason === "error" ? "failed" : "completed";
    const settledCycle: AgentCycle = { ...cycle, phase: "settled", outcome };
    this.enqueuePersistence(() => this.bridge.owner.transact((current) => ({ ...current, cycle: settledCycle, tickets: current.tickets.map((ticket) => ticket.cycleId === cycle.cycleId && ticket.state === "processing" ? { ...ticket, state: (outcome === "completed" || (ticket.deliveryId !== undefined && consumed.has(asyncIdentity(ticket, ticket.deliveryId)))) ? "handled" : "pending" } : ticket) })).then((state) => {
      if (this.cycle === cycle) { this.cycle = undefined; this.deliveries = []; this.requestDeliveries = []; this.consumedDeliveries = new Set(); this.settlingCycleId = undefined; }
      this.bridge.publish(state);
      this.emit({ type: "async_task_cycle", cycle: settledCycle, deliveries });
      for (const delivery of deliveries.filter((item) => outcome === "completed" || consumed.has(asyncIdentity(item, item.deliveryId)))) {
        const { taskIds: _taskIds, ...observed } = delivery;
        this.send({ ...observed, contract: ASYNC_TASK_CONTRACT, type: "completion-observed", requestId: randomUUID(), providerRevision: 0 });
      }
    }));
  }
  private recordAssistantMessageEnd(value: unknown): void {
    if (!this.cycle) return;
    const message = value as { role?: string; stopReason?: string } | undefined;
    if (message?.role !== "assistant") return;
    if (message.stopReason === "stop" || message.stopReason === "toolUse") {
      for (const delivery of this.requestDeliveries) this.consumedDeliveries.add(asyncIdentity(delivery, delivery.deliveryId));
    }
    this.requestDeliveries = [];
  }

  private recordCompaction(started: boolean): void {
    this.enqueuePersistence(() => this.bridge.owner.transact((current) => {
      if (!current.cycle) return current;
      const cycle: AgentCycle = {
        cycleId: current.cycle.cycleId, runtimeInstanceId: this.bridge.runtimeInstanceId,
        controlGeneration: this.bridge.generation, phase: started ? "compacting" : this.cycle ? "responding" : "idle",
      };
      return { ...current, cycle };
    }).then((state) => {
      this.bridge.publish(state);
      if (state.cycle) this.emit({ type: "async_task_cycle", cycle: state.cycle, deliveries: [] });
    }));
  }
  private enqueuePersistence(work: () => Promise<void>): void {
    this.pendingPersistence.push(work);
    this.settled = this.settled.then(() => this.flushPersistence());
    // Keep rejected admission until an explicit persistence-only retry succeeds.
    void this.settled.catch(() => undefined);
  }
  private async flushPersistence(): Promise<void> {
    while (this.pendingPersistence.length) {
      try { await this.pendingPersistence[0]!(); }
      catch (error) {
        this.emit({ type: "log", line: `Async task persistence blocked; retryPersistence required: ${error instanceof Error ? error.message : String(error)}` });
        throw error;
      }
      this.pendingPersistence.shift();
    }
  }
  private retryPersistence(): Promise<void> {
    if (this.recovery) return this.recovery;
    this.settled = this.settled.catch(() => undefined).then(() => this.flushPersistence());
    this.recovery = this.settled.finally(() => { this.recovery = undefined; });
    return this.recovery;
  }
  async drain(): Promise<void> { await this.settled; }
}
