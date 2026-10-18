// Log projections for the package slice's plugin-resource events, used by the server's event log.
import type { EventEnvelope } from "../../protocol.js";

export function pluginResourceEventLogFields(
  event: Extract<EventEnvelope, { type: "pluginResourceList" | "pluginResourceOperationCompleted" }>,
): Record<string, string | number | undefined> {
  if (event.type === "pluginResourceOperationCompleted") {
    return { eventId: event.id, type: event.type, requestId: event.requestId, ok: event.ok ? 1 : 0, errorCode: event.errorCode };
  }
  return {
    eventId: event.id, type: event.type, commandId: event.commandId, ok: event.ok ? 1 : 0, live: event.live ? 1 : 0,
    resources: event.resources.length, folderResources: event.folder?.resources.length,
  };
}
