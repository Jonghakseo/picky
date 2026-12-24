import type { WebSocket } from "ws";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";
import { APP_CONTROL_MESSENGER_UNAVAILABLE, APP_CONTROL_TIMEOUT, APP_CONTROL_UNAVAILABLE, AppControlError, type AppRequests } from "./app-requests.js";
import { MESSENGER_APP_CONTROL_ACTIONS, type AppControlAction, type MessengerAppControlAction, type MessengerControlRequest, type MessengerControlSnapshot } from "./schema.js";

/**
 * `messengerConnect` may wait for the user to confirm turning the channel on in the Hub (the app gives up after 5 minutes) and then
 * for the gateway to sign in; the other messenger actions only read or change the app's state and ask the gateway once.
 */
export const MESSENGER_CONNECT_TIMEOUT_MS = 6 * 60_000;
export const MESSENGER_ACTION_TIMEOUT_MS = 30_000;

export type AppControlCommandType =
  | "controlPushToTalkFromExternal"
  | "completePushToTalkControlRequest"
  | "runAppControl"
  | "completeAppControl";

/**
 * What the app-control slice needs from the server: the requesting socket, the two request lines to the desktop app, a way
 * to answer a socket, and the main agent's stop and reset for when no desktop app is connected. Nothing here reaches the
 * session supervisor directly.
 */
export interface AppControlFeatureContext {
  socket: WebSocket;
  pushToTalk: Pick<AppRequests, "request" | "complete">;
  appControl: Pick<AppRequests<MessengerControlSnapshot>, "hasApp" | "request" | "complete">;
  mainAgent: {
    stop(): Promise<unknown>;
    startNewConversation(): Promise<unknown>;
  };
  send: (socket: WebSocket, event: EventPayload) => void;
}

function isUnavailable(error: unknown): boolean {
  return error instanceof Error && !(error instanceof AppControlError) && error.message === APP_CONTROL_UNAVAILABLE;
}

/** The broker fails with plain messages; the CLI tells them apart by code. */
function coded(error: unknown): unknown {
  if (!(error instanceof Error) || error instanceof AppControlError) return error;
  if (error.message === APP_CONTROL_UNAVAILABLE) return new AppControlError("APP_CONTROL_UNAVAILABLE", error.message);
  if (error.message === APP_CONTROL_TIMEOUT) return new AppControlError("APP_CONTROL_TIMEOUT", error.message);
  return error;
}

export function isMessengerAction(action: AppControlAction): action is MessengerAppControlAction {
  return (MESSENGER_APP_CONTROL_ACTIONS as readonly string[]).includes(action);
}

/**
 * What a messenger action must carry: the channel always, a token source only to connect, never two token sources, and the
 * request to open the owner link on this Mac only where a link can be made.
 */
export function checkMessengerRequest(action: AppControlAction, messenger: MessengerControlRequest | undefined): void {
  if (!isMessengerAction(action)) {
    if (messenger !== undefined) throw new AppControlError("APP_CONTROL_MESSENGER_UNEXPECTED", `${action} takes no messenger`);
    return;
  }
  if (messenger === undefined) throw new AppControlError("APP_CONTROL_MESSENGER_REQUIRED", `${action} needs a messenger channel`);
  const sources = (messenger.token !== undefined ? 1 : 0) + (messenger.tokenFromClipboard ? 1 : 0);
  if (action !== "messengerConnect" && sources > 0) throw new AppControlError("APP_CONTROL_MESSENGER_TOKEN_UNEXPECTED", `${action} takes no token`);
  if (sources > 1) throw new AppControlError("APP_CONTROL_MESSENGER_TOKEN_CONFLICT", "Give the token or read it from the clipboard, not both");
  if (messenger.openLinkOnMac && action !== "messengerConnect" && action !== "messengerOwnerLink") {
    throw new AppControlError("APP_CONTROL_MESSENGER_OPEN_UNEXPECTED", `${action} makes no owner link to open`);
  }
}

export function appControlCommandHandlers(ctx: AppControlFeatureContext): CommandHandlersFor<AppControlCommandType> {
  return {
    controlPushToTalkFromExternal: async (command) => {
      await ctx.pushToTalk.request((app, requestId) => ctx.send(app, { type: "pushToTalkControlRequested", requestId, action: command.action }));
      ctx.send(ctx.socket, { type: "pushToTalkControlAck", commandId: command.id, action: command.action });
    },
    completePushToTalkControlRequest: (command) => {
      ctx.pushToTalk.complete(ctx.socket, command.requestId, command.errorMessage ? new Error(command.errorMessage) : undefined);
    },
    runAppControl: async (command) => {
      const { action, target, messenger } = command;
      if (action === "open" && target === undefined) throw new AppControlError("APP_CONTROL_TARGET_REQUIRED", "open needs a target link");
      if (action !== "open" && target !== undefined) throw new AppControlError("APP_CONTROL_TARGET_UNEXPECTED", `${action} takes no target`);
      checkMessengerRequest(action, messenger);
      if (isMessengerAction(action)) {
        // The token rides only on the request event to the app, which is never logged whole (`log-fields.ts`).
        let snapshot: MessengerControlSnapshot | undefined;
        try {
          snapshot = await ctx.appControl.request(
            (app, requestId) => ctx.send(app, { type: "appControlRequested", requestId, action, messenger }),
            { timeoutMs: action === "messengerConnect" ? MESSENGER_CONNECT_TIMEOUT_MS : MESSENGER_ACTION_TIMEOUT_MS },
          );
        } catch (error) {
          if (isUnavailable(error)) throw new AppControlError("APP_CONTROL_UNAVAILABLE", APP_CONTROL_MESSENGER_UNAVAILABLE);
          throw coded(error);
        }
        if (!snapshot) throw new AppControlError("APP_CONTROL_FAILED", "Picky did not say what state the messenger is in");
        ctx.send(ctx.socket, { type: "appControlResult", commandId: command.id, action, handledBy: "app", messenger: snapshot });
        return;
      }
      let handledBy: "app" | "daemon" = "app";
      try {
        await ctx.appControl.request((app, requestId) => ctx.send(app, { type: "appControlRequested", requestId, action, ...(target !== undefined ? { target } : {}) }));
      } catch (error) {
        // No desktop app (or it left before answering): there is no speech, cursor, or drawing to settle, so the daemon's
        // own stop or reset is the whole effect. A stop the app had already sent makes the repeated one do nothing more, but a
        // reset the app had already sent runs once more, on a conversation that is already new. A window needs the app.
        if (action === "open" || !isUnavailable(error)) throw coded(error);
        await (action === "stopMain" ? ctx.mainAgent.stop() : ctx.mainAgent.startNewConversation());
        handledBy = "daemon";
      }
      ctx.send(ctx.socket, { type: "appControlResult", commandId: command.id, action, handledBy });
    },
    completeAppControl: (command) => {
      const failed = command.errorCode !== undefined || command.errorMessage !== undefined;
      ctx.appControl.complete(ctx.socket, command.requestId, failed
        ? new AppControlError(command.errorCode ?? "APP_CONTROL_FAILED", command.errorMessage ?? "Picky could not do that")
        : undefined, command.messenger);
    },
  };
}
