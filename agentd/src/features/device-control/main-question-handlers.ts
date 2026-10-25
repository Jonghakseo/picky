import type { WebSocket } from "ws";
import type { PickyExtensionUiRequest } from "../../protocol.js";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";

export type MainQuestionCommandType = "askMainQuestion" | "withdrawMainQuestion";

/** What these two commands need from the daemon that owns the main agent. */
export interface MainQuestionFeatureContext {
  socket: WebSocket;
  /** Posts the request as the main pending question; resolves with the answer value, or `{ cancelled: true }` when it is refused, withdrawn, or cancelled. */
  askMainQuestion: (request: PickyExtensionUiRequest) => Promise<unknown>;
  /** Cancels the main pending question when it is this one. A no-op for any other id. */
  withdrawMainQuestion: (requestId: string) => void;
  send: (socket: WebSocket, event: EventPayload) => void;
}

/**
 * The app asks the user through the main agent's pending question, so a phone that shows the main
 * conversation shows the question too. The asking socket's `commandId` is answered with
 * `mainQuestionAnswered`; the question is withdrawn if that socket goes away first.
 */
export function mainQuestionCommandHandlers(ctx: MainQuestionFeatureContext): CommandHandlersFor<MainQuestionCommandType> {
  return {
    askMainQuestion: async (command) => {
      const onClose = () => ctx.withdrawMainQuestion(command.request.id);
      ctx.socket.once("close", onClose);
      let value: unknown;
      try {
        value = await ctx.askMainQuestion(command.request);
      } finally {
        ctx.socket.off("close", onClose);
      }
      ctx.send(ctx.socket, { type: "mainQuestionAnswered", commandId: command.id, requestId: command.request.id, value });
    },
    withdrawMainQuestion: (command) => ctx.withdrawMainQuestion(command.requestId),
  };
}
