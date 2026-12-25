import type { AgentCycle, AsyncCompletionDelivery, AsyncControlState, AsyncTaskDetail, AsyncTaskHostMessage, AsyncTaskOwner } from "../domain/async-task-contract.js";

/** Durable state owned by SessionSupervisor, never by an extension event listener. */
export interface RuntimeAsyncTaskState extends AsyncTaskDetail {
  control?: AsyncControlState;
  cycle?: AgentCycle;
}
export interface RuntimeAsyncTaskOwner {
  /** The callback is synchronous and runs inside the existing session write serializer. */
  transact(build: (current: RuntimeAsyncTaskState) => RuntimeAsyncTaskState): Promise<RuntimeAsyncTaskState>;
  read(): RuntimeAsyncTaskState;
  /** Wait for the host event writer and reject an unresolved response-save failure. */
  beforeModelRequest?(): Promise<void>;
  /**
   * Resolves once the daemon has decided whether to reopen the admission it closed on restart. A prompt a Pi extension sends
   * while admission is closed waits for it: sent at once, it would make the runtime busy, which the reopen refuses, and then
   * meet the closed fence.
   */
  admissionDecision?(): Promise<void>;
  /**
   * Takes over a prompt a Pi extension sends, to deliver it as the user's own input: a scheduled message firing on a Pickle that
   * settled as cancelled or failed. Decided synchronously when the extension sends it. Undefined leaves the prompt on Pi's path;
   * a rejected delivery puts it back on that path, which is where it would have gone.
   */
  claimExtensionUserMessage?(text: string, deliverAs: "steer" | "followUp" | undefined): Promise<void> | undefined;
}
export interface RuntimeAsyncTaskCoverage {
  runtimeInstanceId: string;
  tracking: "ready" | "reconciling" | "unsupported";
  expectedProviders: string[];
  readyProviders: string[];
}
export type RuntimeAsyncTaskEvent =
  | { type: "async_task_idle" }
  | { type: "async_task_state"; state: RuntimeAsyncTaskState }
  | { type: "async_task_coverage"; coverage: RuntimeAsyncTaskCoverage }
  | { type: "async_task_cycle"; cycle: AgentCycle; deliveries: AsyncCompletionDelivery[] };
export interface RuntimeAsyncTaskControl {
  /** Retry retained model bookkeeping once, without dispatching a model or reopening admission. Rejects if storage still fails. */
  retryPersistence(): Promise<void>;
  coverage(): RuntimeAsyncTaskCoverage;
  snapshot(): RuntimeAsyncTaskState;
  /** Wait for persisted provider evidence, without treating an ACK as physical exit. */
  waitForChange?(previous: RuntimeAsyncTaskState, timeoutMs: number): Promise<void>;
  /** Discovered authoritative owners, including providers with zero observed tasks. */
  owners?(): AsyncTaskOwner[];
  control(owner: AsyncTaskOwner, action: Extract<AsyncTaskHostMessage, { type: "control-request" }>["action"], options?: { taskId?: string; deliveryIds?: string[] }): Promise<Extract<AsyncTaskHostMessage, { type: "control-result" }>>;
  /**
   * Closes the local model fence synchronously, then persists the new generation. `userStop` says the user asked for it, so a turn
   * that meets the closed fence before the model abort reaches it ends as cancelled, not as failed.
   */
  closeAdmission(options?: { userStop?: boolean }): Promise<RuntimeAsyncTaskState>;
  /** New user input must be explicitly authorized after a stop; old tickets stay fenced. */
  reopenAdmission(): Promise<RuntimeAsyncTaskState>;
  /** Records work a previous runtime left unsettled as interrupted history once the user continues past it. */
  acknowledgeLostWork?(): Promise<RuntimeAsyncTaskState>;
}
