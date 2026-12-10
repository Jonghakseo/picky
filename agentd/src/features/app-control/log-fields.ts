// Log projections for the app-control slice. A target link names a meeting, an inbox item, or a Pickle, so only its length is logged.
// A messenger bot token is a credential: only where it came from is logged, never the value or its length.
import type { EventEnvelope, parseCommand } from "../../protocol.js";
import type { AppControlCommandType } from "./handlers.js";
import type { MessengerControlRequest } from "./schema.js";

type LogFields = Record<string, string | number | undefined>;

function messengerRequestFields(messenger: MessengerControlRequest | undefined): LogFields {
  if (!messenger) return {};
  const tokenSource = messenger.token !== undefined ? "given" : messenger.tokenFromClipboard ? "clipboard" : undefined;
  return { messenger: messenger.channel, tokenSource };
}

export function appControlCommandLogFields(command: Extract<ReturnType<typeof parseCommand>, { type: AppControlCommandType }>): LogFields {
  switch (command.type) {
    case "controlPushToTalkFromExternal": return { commandId: command.id, type: command.type, action: command.action };
    case "completePushToTalkControlRequest": return { commandId: command.id, type: command.type, requestId: command.requestId, errorChars: command.errorMessage?.length };
    case "runAppControl": return { commandId: command.id, type: command.type, action: command.action, targetChars: command.target?.length, caller: command.caller, ...messengerRequestFields(command.messenger) };
    case "completeAppControl": return { commandId: command.id, type: command.type, requestId: command.requestId, errorCode: command.errorCode, errorChars: command.errorMessage?.length, messengerState: command.messenger?.state };
  }
}

export function appControlEventLogFields(
  event: Extract<EventEnvelope, { type: "pushToTalkControlRequested" | "pushToTalkControlAck" | "appControlRequested" | "appControlResult" }>,
): LogFields {
  switch (event.type) {
    case "pushToTalkControlRequested": return { eventId: event.id, type: event.type, requestId: event.requestId, action: event.action };
    case "pushToTalkControlAck": return { eventId: event.id, type: event.type, commandId: event.commandId, action: event.action };
    case "appControlRequested": return { eventId: event.id, type: event.type, requestId: event.requestId, action: event.action, targetChars: event.target?.length, ...messengerRequestFields(event.messenger) };
    case "appControlResult": return { eventId: event.id, type: event.type, commandId: event.commandId, action: event.action, handledBy: event.handledBy, messengerState: event.messenger?.state };
  }
}
