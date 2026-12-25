/** One line of the trace that `picky-debug` reads (`PickyDebugTraceRecord`): labels, ids and sizes, never what somebody said or typed. */
import { DEBUG_TRACE_ID_MAX_LENGTH, DEBUG_TRACE_LABEL_MAX_LENGTH, type DebugTraceRecord } from "@src/features/debug/schema";

const graphemes = new Intl.Segmenter();

/**
 * Cut to the daemon's bound, which counts UTF-16 units, between two characters as people see them. The daemon refuses a whole batch for one
 * record that is too long or empty.
 */
function bounded(value: string | undefined, limit: number): string | undefined {
  const text = value?.trim() ?? "";
  if (text.length <= limit) return text === "" ? undefined : text;
  let kept = "";
  for (const { segment } of graphemes.segment(text)) {
    if (kept.length + segment.length > limit) break;
    kept += segment;
  }
  return kept === "" ? undefined : kept;
}

export type TraceFacts = Partial<Omit<DebugTraceRecord, "source" | "name" | "timestamp" | "monotonicMs" | "durationMs">> & { name: string };

export function traceRecord({ name, modality, textLength, ...facts }: TraceFacts, now: Date, monotonicMs: number): DebugTraceRecord {
  const label = (key: "state" | "previousState" | "outcome" | "event" | "target") => ({ [key]: bounded(facts[key], DEBUG_TRACE_LABEL_MAX_LENGTH) });
  const id = (key: "inputId" | "contextId" | "sessionId" | "commandId") => ({ [key]: bounded(facts[key], DEBUG_TRACE_ID_MAX_LENGTH) });
  const optional = {
    ...id("inputId"), ...id("contextId"), ...id("sessionId"), ...id("commandId"),
    ...label("state"), ...label("previousState"), ...label("outcome"), ...label("event"), ...label("target"),
    modality, textLength: textLength === undefined ? undefined : Math.max(0, textLength),
  };
  return {
    source: "app", name: bounded(name, DEBUG_TRACE_LABEL_MAX_LENGTH) ?? "unknown", timestamp: now.toISOString(), monotonicMs: Math.max(0, monotonicMs),
    ...Object.fromEntries(Object.entries(optional).filter(([, value]) => value !== undefined)),
  };
}
