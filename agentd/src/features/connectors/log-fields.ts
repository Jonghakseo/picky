// Log projections for the connectors slice. Tokens and account names never reach the log.
import type { EventEnvelope } from "../../protocol.js";

export function connectorEventLogFields(
  event: Extract<EventEnvelope, { type: "connectorList" | "connectorAuthUrlRequested" | "connectorOperationCompleted" | "connectorsChanged" | "connectorAccess" }>,
): Record<string, string | number | undefined> {
  switch (event.type) {
    case "connectorList":
      return { eventId: event.id, type: event.type, commandId: event.commandId, ok: event.ok ? 1 : 0, connectors: event.connectors.length };
    case "connectorAuthUrlRequested":
      return { eventId: event.id, type: event.type, requestId: event.requestId, connectorId: event.connectorId, urlChars: event.url.length };
    case "connectorOperationCompleted":
      return { eventId: event.id, type: event.type, requestId: event.requestId, operation: event.operation, connectorId: event.connectorId, ok: event.ok ? 1 : 0, errorCode: event.errorCode };
    case "connectorsChanged":
      return { eventId: event.id, type: event.type, connectorId: event.connectorId };
    case "connectorAccess":
      return { eventId: event.id, type: event.type, commandId: event.commandId, ok: event.ok ? 1 : 0, state: event.state, services: event.grantedServices.length, confirmGmail: event.confirmGmail ? 1 : 0, hasToken: event.accessToken ? 1 : 0, errorCode: event.errorCode };
  }
}
