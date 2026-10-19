// Log projections for the memory slice. Memory text is private, so only its shape is logged.
import type { EventEnvelope } from "../../protocol.js";

export function memoryEventLogFields(
  event: Extract<EventEnvelope, { type: "memoryList" | "memoryOperationCompleted" }>,
): Record<string, string | number | undefined> {
  if (event.type === "memoryOperationCompleted") {
    return { eventId: event.id, type: event.type, commandId: event.commandId, operation: event.operation, ok: event.ok ? 1 : 0, errorCode: event.errorCode ?? undefined };
  }
  return {
    eventId: event.id, type: event.type, commandId: event.commandId, ok: event.ok ? 1 : 0,
    entries: event.snapshot?.entries.length, projects: event.snapshot?.projects.length, readErrors: event.snapshot?.readErrors.length,
  };
}
