import type { RuntimeEvent } from "../runtime/types.js";

/**
 * How often one running tool's progress reaches the session. Pi's bash tool reports its output every 100 ms, and each report
 * that reaches the session is a commit: the whole session file is written again and a projection frame goes to every client.
 */
export const TOOL_PROGRESS_INTERVAL_MS = 500;

export interface ToolProgressCoalescerOptions {
  intervalMs?: number;
  now?: () => number;
}

type ToolEvent = Extract<RuntimeEvent, { type: "tool" }>;

/**
 * Stands between one runtime's events and the session, and lets each running tool's progress through about once per interval.
 *
 * What the session receives is the runtime's events in their order, minus progress reports that a newer report of the same
 * tool, or that tool's end, replaced first:
 *  - A tool's first `running` event (its start) and its end always pass at once.
 *  - A later `running` event of the same tool is a progress report. The session overwrites the tool's preview with each one
 *    and never adds them up, so only the newest matters. One passes at once when the interval since that tool's last one is
 *    over; otherwise it is held, one per tool.
 *  - Held reports are delivered together, oldest first, when the earliest interval ends, and before any event that passes,
 *    so nothing overtakes them. A tool's end replaces that tool's held report instead: the end writes the same fields.
 *
 * A report also makes the session flush the reply text and thinking that came before it. Pi sends neither while a tool
 * runs, so a report that its tool's end replaced had nothing left to flush.
 */
export class ToolProgressCoalescer {
  private readonly intervalMs: number;
  private readonly now: () => number;
  /** Tools whose start was seen and whose end was not. */
  private readonly running = new Set<string>();
  private readonly lastProgressAt = new Map<string, number>();
  /** The newest held report of each tool, in the order the reports arrived. */
  private readonly held = new Map<string, ToolEvent>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private timerDueAt = 0;
  private disposed = false;

  constructor(private readonly deliver: (event: RuntimeEvent) => void, options: ToolProgressCoalescerOptions = {}) {
    this.intervalMs = options.intervalMs ?? TOOL_PROGRESS_INTERVAL_MS;
    this.now = options.now ?? Date.now;
  }

  accept(event: RuntimeEvent): void {
    if (this.disposed) return;
    if (event.type === "tool" && event.status === "running" && this.running.has(event.toolCallId)) {
      this.acceptProgress(event);
      return;
    }
    if (event.type === "tool" && event.status !== "running") {
      this.held.delete(event.toolCallId);
      this.running.delete(event.toolCallId);
      this.lastProgressAt.delete(event.toolCallId);
    }
    this.flushHeld();
    if (event.type === "tool" && event.status === "running") this.running.add(event.toolCallId);
    this.deliver(event);
  }

  /** The runtime is gone: nothing more is delivered, held reports included. */
  dispose(): void {
    this.disposed = true;
    this.held.clear();
    this.clearTimer();
    this.running.clear();
    this.lastProgressAt.clear();
  }

  private acceptProgress(event: ToolEvent): void {
    const last = this.lastProgressAt.get(event.toolCallId);
    const now = this.now();
    // Whatever is held of this tool is older than this report.
    this.held.delete(event.toolCallId);
    if (last === undefined || now - last >= this.intervalMs) {
      this.flushHeld();
      this.lastProgressAt.set(event.toolCallId, now);
      this.deliver(event);
      return;
    }
    this.held.set(event.toolCallId, event);
    this.armTimer(last + this.intervalMs, now);
  }

  private armTimer(dueAt: number, now: number): void {
    if (this.timer && this.timerDueAt <= dueAt) return;
    this.clearTimer();
    this.timerDueAt = dueAt;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.flushHeld();
    }, Math.max(0, dueAt - now));
    this.timer.unref?.();
  }

  private flushHeld(): void {
    this.clearTimer();
    if (this.held.size === 0) return;
    const reports = [...this.held.values()];
    this.held.clear();
    const now = this.now();
    for (const report of reports) {
      this.lastProgressAt.set(report.toolCallId, now);
      this.deliver(report);
    }
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
}

/**
 * Subscribes to one runtime: `onEvent` sees every event as the runtime sent it, and `deliver` gets them with a running
 * tool's progress thinned. The returned function ends both.
 */
export function subscribeThinningToolProgress(
  handle: { subscribe(listener: (event: RuntimeEvent) => void): () => void },
  onEvent: (event: RuntimeEvent) => void,
  deliver: (event: RuntimeEvent) => void,
): () => void {
  const toolProgress = new ToolProgressCoalescer(deliver);
  const unsubscribe = handle.subscribe((event) => {
    onEvent(event);
    toolProgress.accept(event);
  });
  return () => {
    toolProgress.dispose();
    unsubscribe();
  };
}
