import type { WebSocket } from "ws";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";
import type { MainTasksSnapshot } from "../main-tasks/schema.js";

export type MainStatusCommandType = "getMainAgentStatus";

/** What the slice reads: the main agent's name, activity, and pending question, and the Tasks service where there is one. */
export interface MainStatusFeatureContext {
  socket: WebSocket;
  mainAgent: {
    mainAgentDisplayName(): string;
    mainActiveActivity(): unknown;
    mainPendingExtensionUi(): { id: string; method: string; title?: string; prompt?: string; createdAt: string } | undefined;
  };
  /** Absent on a daemon that runs no Tasks (a child, or the mock runtime). */
  mainTasks?: { snapshot(): MainTasksSnapshot };
  /** Runs of the scheduled-job and meeting Task stores in flight. Absent on a daemon that runs no Tasks. */
  otherTaskRuns?: () => number;
  send: (socket: WebSocket, event: EventPayload) => void;
}

export function mainStatusCommandHandlers(ctx: MainStatusFeatureContext): CommandHandlersFor<MainStatusCommandType> {
  return {
    getMainAgentStatus: (command) => {
      const question = ctx.mainAgent.mainPendingExtensionUi();
      const { tasks, decisions } = ctx.mainTasks?.snapshot() ?? { tasks: [], decisions: [] };
      ctx.send(ctx.socket, {
        type: "mainAgentStatus",
        commandId: command.id,
        name: ctx.mainAgent.mainAgentDisplayName(),
        working: ctx.mainAgent.mainActiveActivity() !== undefined,
        ...(question ? {
          pendingQuestion: {
            requestId: question.id,
            method: question.method,
            ...(question.title !== undefined ? { title: question.title } : {}),
            ...(question.prompt !== undefined ? { prompt: question.prompt } : {}),
            askedAt: question.createdAt,
          },
        } : {}),
        tasks,
        decisions,
        ...(ctx.otherTaskRuns ? { otherTaskRuns: ctx.otherTaskRuns() } : {}),
      });
    },
  };
}
