import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RuntimeEvent } from "../runtime/types.js";
import { TOOL_PROGRESS_INTERVAL_MS, ToolProgressCoalescer } from "./tool-progress-coalescer.js";

type ToolEvent = Extract<RuntimeEvent, { type: "tool" }>;

function running(toolCallId: string, preview: string): ToolEvent {
  return { type: "tool", toolCallId, name: "bash", status: "running", preview };
}

function ended(toolCallId: string, preview: string): ToolEvent {
  return { type: "tool", toolCallId, name: "bash", status: "succeeded", preview };
}

/** What reached the session, as `tool:status:preview` or the event type. */
function harness(): { coalescer: ToolProgressCoalescer; seen: string[] } {
  const seen: string[] = [];
  const coalescer = new ToolProgressCoalescer((event) => {
    seen.push(event.type === "tool" ? `${event.toolCallId}:${event.status}:${event.preview}` : event.type);
  });
  return { coalescer, seen };
}

describe("ToolProgressCoalescer", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("passes a tool's start, its first progress report, and its end at once", () => {
    const { coalescer, seen } = harness();

    coalescer.accept(running("a", "npm test"));
    coalescer.accept(running("a", "line 1"));
    coalescer.accept(ended("a", "done"));

    expect(seen).toEqual(["a:running:npm test", "a:running:line 1", "a:succeeded:done"]);
  });

  it("delivers only the newest report of a burst, once the interval is over", () => {
    const { coalescer, seen } = harness();
    coalescer.accept(running("a", "npm test"));
    coalescer.accept(running("a", "line 1"));

    vi.advanceTimersByTime(100);
    coalescer.accept(running("a", "line 2"));
    vi.advanceTimersByTime(100);
    coalescer.accept(running("a", "line 3"));
    expect(seen).toEqual(["a:running:npm test", "a:running:line 1"]);

    vi.advanceTimersByTime(TOOL_PROGRESS_INTERVAL_MS - 200);
    expect(seen).toEqual(["a:running:npm test", "a:running:line 1", "a:running:line 3"]);
  });

  it("keeps reporting at the interval while output keeps coming", () => {
    const { coalescer, seen } = harness();
    coalescer.accept(running("a", "start"));

    for (let tick = 1; tick <= 20; tick += 1) {
      coalescer.accept(running("a", `line ${tick}`));
      vi.advanceTimersByTime(100);
    }

    // 2 s of reports every 100 ms: the first at once, then one per interval.
    expect(seen).toEqual(["a:running:start", "a:running:line 1", "a:running:line 5", "a:running:line 10", "a:running:line 15", "a:running:line 20"]);
  });

  it("drops a held report when its tool ends, because the end replaces it", () => {
    const { coalescer, seen } = harness();
    coalescer.accept(running("a", "start"));
    coalescer.accept(running("a", "line 1"));
    coalescer.accept(running("a", "line 2"));

    coalescer.accept(ended("a", "done"));
    vi.advanceTimersByTime(TOOL_PROGRESS_INTERVAL_MS * 2);

    expect(seen).toEqual(["a:running:start", "a:running:line 1", "a:succeeded:done"]);
  });

  it("delivers a held report before any other event, so nothing overtakes it", () => {
    const { coalescer, seen } = harness();
    coalescer.accept(running("a", "start"));
    coalescer.accept(running("a", "line 1"));
    coalescer.accept(running("a", "line 2"));

    coalescer.accept({ type: "status", status: "cancelled" });
    vi.advanceTimersByTime(TOOL_PROGRESS_INTERVAL_MS * 2);

    expect(seen).toEqual(["a:running:start", "a:running:line 1", "a:running:line 2", "status"]);
  });

  it("drops only the ended tool's held report and delivers the other tool's first", () => {
    const { coalescer, seen } = harness();
    coalescer.accept(running("a", "start a"));
    coalescer.accept(running("b", "start b"));
    coalescer.accept(running("a", "a1"));
    coalescer.accept(running("b", "b1"));

    coalescer.accept(running("a", "a2"));
    coalescer.accept(running("b", "b2"));
    coalescer.accept(ended("b", "b done"));
    coalescer.accept(ended("a", "a done"));

    expect(seen).toEqual(["a:running:start a", "b:running:start b", "a:running:a1", "b:running:b1", "a:running:a2", "b:succeeded:b done", "a:succeeded:a done"]);
  });

  it("thins two tools that report at the same time as much as one", () => {
    const { coalescer, seen } = harness();
    coalescer.accept(running("a", "start a"));
    coalescer.accept(running("b", "start b"));

    for (let tick = 1; tick <= 20; tick += 1) {
      coalescer.accept(running("a", `a${tick}`));
      coalescer.accept(running("b", `b${tick}`));
      vi.advanceTimersByTime(100);
    }

    expect(seen).toEqual(["a:running:start a", "b:running:start b", "a:running:a1", "b:running:b1", "a:running:a5", "b:running:b5", "a:running:a10", "b:running:b10", "a:running:a15", "b:running:b15", "a:running:a20", "b:running:b20"]);
  });

  it("delivers held reports before a report that passes at once", () => {
    const { coalescer, seen } = harness();
    coalescer.accept(running("a", "start a"));
    coalescer.accept(running("b", "start b"));
    coalescer.accept(running("a", "a1"));
    coalescer.accept(running("a", "a2"));

    coalescer.accept(running("b", "b1"));

    expect(seen).toEqual(["a:running:start a", "b:running:start b", "a:running:a1", "a:running:a2", "b:running:b1"]);
  });

  it("delivers nothing after the runtime is gone", () => {
    const { coalescer, seen } = harness();
    coalescer.accept(running("a", "start"));
    coalescer.accept(running("a", "line 1"));
    coalescer.accept(running("a", "line 2"));

    coalescer.dispose();
    vi.advanceTimersByTime(TOOL_PROGRESS_INTERVAL_MS * 2);
    coalescer.accept(ended("a", "done"));

    expect(seen).toEqual(["a:running:start", "a:running:line 1"]);
  });
});
