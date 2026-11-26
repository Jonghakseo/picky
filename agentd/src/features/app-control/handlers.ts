import type { WebSocket } from "ws";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";
import { APP_CONTROL_TIMEOUT, APP_CONTROL_UNAVAILABLE, AppControlError, type AppRequests } from "./app-requests.js";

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
  appControl: Pick<AppRequests, "hasApp" | "request" | "complete">;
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
      const { action, target } = command;
      if (action === "open" && target === undefined) throw new AppControlError("APP_CONTROL_TARGET_REQUIRED", "open needs a target link");
      if (action !== "open" && target !== undefined) throw new AppControlError("APP_CONTROL_TARGET_UNEXPECTED", `${action} takes no target`);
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
        : undefined);
    },
  };
}
