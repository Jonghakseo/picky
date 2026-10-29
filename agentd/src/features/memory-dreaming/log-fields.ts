// Log projection for the memory cleanup slice. Memory text is private, so only the state's shape is logged.
import type { EventEnvelope } from "../../protocol.js";

export function memoryDreamingEventLogFields(
  event: Extract<EventEnvelope, { type: "memoryDreamingState" }>,
): Record<string, string | number | undefined> {
  return {
    eventId: event.id, type: event.type, commandId: event.commandId ?? undefined, ok: event.ok ? 1 : 0,
    enabled: event.state.enabled ? 1 : 0, running: event.state.running ? 1 : 0, proposed: event.state.proposal?.changes.length,
  };
}
