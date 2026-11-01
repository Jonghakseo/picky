import type { WebSocket } from "ws";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";
import type { FeedbackBroker } from "./feedback-broker.js";

export type FeedbackCommandType = "submitFeedback" | "completeFeedbackSubmission";

export interface FeedbackFeatureContext {
  socket: WebSocket;
  feedback: Pick<FeedbackBroker, "request" | "complete">;
  send: (socket: WebSocket, event: EventPayload) => void;
}

export function feedbackCommandHandlers(ctx: FeedbackFeatureContext): CommandHandlersFor<FeedbackCommandType> {
  return {
    submitFeedback: async (command) => {
      const feedbackId = await ctx.feedback.request({
        category: command.category,
        message: command.message,
        diagnostics: command.diagnostics,
        attachmentPaths: command.attachmentPaths ?? [],
        ...(command.caller ? { caller: command.caller } : {}),
      });
      ctx.send(ctx.socket, { type: "feedbackSubmissionAck", commandId: command.id, feedbackId });
    },
    completeFeedbackSubmission: (command) => ctx.feedback.complete(ctx.socket, command),
  };
}
