/**
 * The trace on its way to the daemon (`PickyDebugTraceRecorder`). It is always on, so it may cost nothing: a bounded queue, one message at a
 * time, and a pause after a failure. What is lost is counted and said in the trace itself, because the daemon numbers only what arrives.
 *
 * It also knows which command of `picky-debug` started an input, and through the input which context: by their ids, never by their times.
 */
import { DEBUG_TRACE_PUBLISH_MAX_RECORDS, type DebugTraceRecord } from "@src/features/debug/schema";
import { traceRecord, type TraceFacts } from "./trace-record";

const FAILURE_PAUSE_MS = 1_000;

/** Which command started what. The first one to claim an id keeps it; the oldest claims go. */
class Owners {
  private readonly commands = new Map<string, string>();

  constructor(private readonly capacity: number) {}

  get(id: string | undefined): string | undefined {
    return id === undefined ? undefined : this.commands.get(id);
  }

  claim(id: string | undefined, commandId: string): void {
    if (id === undefined || this.commands.has(id)) return;
    this.commands.set(id, commandId);
    if (this.commands.size > this.capacity) this.commands.delete(this.commands.keys().next().value!);
  }
}

export interface TraceRecorderOptions {
  /** False or a rejection: the records did not arrive. */
  publish(records: DebugTraceRecord[]): Promise<boolean>;
  pendingCapacity?: number;
  batchLimit?: number;
  correlationCapacity?: number;
  now?(): Date;
  monotonicMs?(): number;
}

export class TraceRecorder {
  readonly pendingCapacity: number;
  recordedCount = 0;
  /** Records that never reached the daemon: pushed out of the queue, or in a message that failed. */
  droppedCount = 0;
  transportFailureCount = 0;
  private pending: DebugTraceRecord[] = [];
  private draining?: Promise<void>;
  private pausedUntilMs = 0;
  private unreportedLoss = 0;
  private readonly inputs: Owners;
  private readonly contexts: Owners;
  private readonly now: () => Date;
  private readonly monotonicMs: () => number;
  private readonly batchLimit: number;

  constructor(private readonly options: TraceRecorderOptions) {
    this.pendingCapacity = options.pendingCapacity ?? 500;
    this.batchLimit = options.batchLimit ?? DEBUG_TRACE_PUBLISH_MAX_RECORDS;
    this.inputs = new Owners(options.correlationCapacity ?? 64);
    this.contexts = new Owners(options.correlationCapacity ?? 64);
    this.now = options.now ?? (() => new Date());
    this.monotonicMs = options.monotonicMs ?? (() => performance.now());
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  /** The command is about to start this input. Before the input starts, so that its first record says so. */
  bindInput(commandId: string, inputId: string): void {
    this.inputs.claim(inputId, commandId);
  }

  record(facts: TraceFacts): void {
    this.recordedCount += 1;
    const record = traceRecord(facts, this.now(), this.monotonicMs());
    const commandId = record.commandId ?? this.inputs.get(record.inputId) ?? this.contexts.get(record.contextId);
    if (commandId !== undefined) {
      record.commandId = commandId;
      this.inputs.claim(record.inputId, commandId);
      this.contexts.claim(record.contextId, commandId);
    }
    this.pending.push(record);
    const excess = this.pending.length - this.pendingCapacity;
    if (excess > 0) {
      this.pending.splice(0, excess);
      this.lose(excess);
    }
    if (this.monotonicMs() >= this.pausedUntilMs) this.drain();
  }

  /** Sends what waits, also during the pause. */
  async flush(): Promise<void> {
    this.drain();
    await this.draining;
  }

  private lose(count: number): void {
    this.droppedCount += count;
    this.unreportedLoss += count;
  }

  private drain(): void {
    // After the current turn: what one input causes travels together.
    this.draining ??= Promise.resolve().then(() => this.sendAll()).finally(() => { this.draining = undefined; });
  }

  private async sendAll(): Promise<void> {
    while (this.pending.length > 0 || this.unreportedLoss > 0) {
      const reported = this.unreportedLoss;
      this.unreportedLoss = 0;
      // Made when it is sent, so that no later loss can push it out of the queue.
      const notice = reported > 0 ? [traceRecord({ name: "debug.traceDropped", outcome: `dropped=${reported}` }, this.now(), this.monotonicMs())] : [];
      const records = this.pending.splice(0, this.batchLimit - notice.length);
      if (await this.options.publish([...notice, ...records]).catch(() => false)) {
        this.pausedUntilMs = 0;
        continue;
      }
      this.transportFailureCount += 1;
      this.lose(records.length);
      this.unreportedLoss += reported;
      this.pausedUntilMs = this.monotonicMs() + FAILURE_PAUSE_MS;
      return;
    }
  }
}
