import { recordDaemonTrace } from "../domain/debug-trace-ring.js";
import { logAgentd, type LogField } from "../local-log.js";
import type { RuntimeEvent } from "../runtime/types.js";

type ModelRequestEvent = Extract<RuntimeEvent, { type: "model_request" }>;
type ToolEvent = Extract<RuntimeEvent, { type: "tool" }>;

interface TurnLatency {
  contextId: string;
  inputId: string;
  turnId: number;
  startedAt: number;
  promptAt?: number;
  firstDeltaAt?: number;
  modelCalls: number;
  modelMs: number;
  firstModelEventMs?: number;
  toolCalls: number;
  toolMs: number;
  settled: boolean;
}

interface TurnLatencyOptions {
  now?: () => number;
  log?: (event: string, fields: Record<string, LogField>) => void;
}

/**
 * Where a main-agent turn spends its time, on the daemon's own monotonic clock.
 *
 * Each model request and tool run becomes a trace record linked to the turn's context id, so
 * `picky-debug latency` can lay them out next to the app's stages. When the turn ends, one
 * `main turn latency` log line sums them up. Tool time is the plain sum of every run, so tools
 * that ran in parallel count more than their wall time.
 *
 * Requests and tools are attributed to the turn that was live when they started; one still
 * running when a new turn begins keeps its original turn. Only labels, ids, and durations are
 * recorded (tool names, never arguments).
 */
export class MainTurnLatency {
  private turn?: TurnLatency;
  private readonly models = new Map<string, TurnLatency>();
  private readonly tools = new Map<string, { turn: TurnLatency; name: string; startedAt: number }>();
  private readonly now: () => number;
  private readonly log: (event: string, fields: Record<string, LogField>) => void;

  constructor(options: TurnLatencyOptions = {}) {
    this.now = options.now ?? (() => performance.now());
    this.log = options.log ?? logAgentd;
  }

  begin(contextId: string, inputId: string, turnId: number): void {
    if (this.turn && !this.turn.settled) this.summarize(this.turn, "superseded");
    this.turn = { contextId, inputId, turnId, startedAt: this.now(), modelCalls: 0, modelMs: 0, toolCalls: 0, toolMs: 0, settled: false };
  }

  promptDelivered(): void {
    if (this.turn && this.turn.promptAt === undefined) this.turn.promptAt = this.now();
  }

  firstDelta(): void {
    if (this.turn && this.turn.firstDeltaAt === undefined) this.turn.firstDeltaAt = this.now();
  }

  modelRequest(event: ModelRequestEvent): void {
    const turn = event.phase === "started" ? this.liveTurn() : this.models.get(event.requestId);
    if (!turn) return;
    if (event.phase === "started") this.models.set(event.requestId, turn);
    if (event.phase === "settled") {
      this.models.delete(event.requestId);
      turn.modelCalls += 1;
      turn.modelMs += event.elapsedMs ?? 0;
    }
    if (event.phase === "firstEvent" && turn.firstModelEventMs === undefined) turn.firstModelEventMs = event.elapsedMs;
    recordDaemonTrace(`main.model.${event.phase}`, {
      ...turnIds(turn),
      target: event.requestId,
      ...(event.elapsedMs === undefined ? {} : { durationMs: event.elapsedMs }),
      ...(event.stopReason ? { outcome: event.stopReason } : {}),
    });
  }

  tool(event: ToolEvent): void {
    if (event.status === "running") {
      // Pi repeats `running` for streamed output; the first one starts the run.
      if (this.tools.has(event.toolCallId)) return;
      const turn = this.liveTurn();
      if (!turn) return;
      this.tools.set(event.toolCallId, { turn, name: event.name, startedAt: this.now() });
      recordDaemonTrace("main.tool.started", { ...turnIds(turn), target: event.name });
      return;
    }
    const run = this.tools.get(event.toolCallId);
    if (!run) return;
    this.tools.delete(event.toolCallId);
    const durationMs = this.now() - run.startedAt;
    run.turn.toolCalls += 1;
    run.turn.toolMs += durationMs;
    recordDaemonTrace("main.tool.finished", { ...turnIds(run.turn), target: run.name, outcome: event.status, durationMs });
  }

  settle(outcome: string): void {
    if (outcome === "reset") {
      // A reset drops the handle's pending events, so in-flight runs never report back.
      this.models.clear();
      this.tools.clear();
    }
    if (!this.turn || this.turn.settled) return;
    this.summarize(this.turn, outcome);
  }

  private liveTurn(): TurnLatency | undefined {
    return this.turn && !this.turn.settled ? this.turn : undefined;
  }

  private summarize(turn: TurnLatency, outcome: string): void {
    turn.settled = true;
    const at = this.now();
    const since = (start: number | undefined, end: number | undefined) => start === undefined || end === undefined ? undefined : Math.round(end - start);
    this.log("main turn latency", {
      contextId: turn.contextId,
      turnId: turn.turnId,
      outcome,
      firstDeltaMs: since(turn.promptAt, turn.firstDeltaAt),
      turnMs: since(turn.startedAt, at),
      modelCalls: turn.modelCalls,
      modelMs: Math.round(turn.modelMs),
      firstModelEventMs: turn.firstModelEventMs === undefined ? undefined : Math.round(turn.firstModelEventMs),
      toolCalls: turn.toolCalls,
      toolMs: Math.round(turn.toolMs),
    });
  }
}

function turnIds(turn: TurnLatency): { contextId: string; inputId: string } {
  return { contextId: turn.contextId, inputId: turn.inputId };
}
