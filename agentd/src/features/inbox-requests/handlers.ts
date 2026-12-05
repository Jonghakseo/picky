import type { WebSocket } from "ws";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";

export type TaskInboxCommandType = "runTaskInboxTool";

/** What this slice needs of the primary's `TaskInboxCalls`. */
export interface TaskInboxPort {
  call(input: { taskId: string; key: string; callId: string; tool: string; params: unknown }): Promise<string>;
}

export interface TaskInboxFeatureContext {
  socket: WebSocket;
  /** Absent on a Pickle's own daemon and on a primary that runs no scheduled jobs. */
  taskInbox: TaskInboxPort | undefined;
  send: (socket: WebSocket, event: EventPayload) => void;
}

const UNAVAILABLE = "The Picky inbox is not available to scheduled jobs here.";

/** Runs a scheduled job's inbox tool call and answers the connection that asked. */
export function taskInboxCommandHandlers(ctx: TaskInboxFeatureContext): CommandHandlersFor<TaskInboxCommandType> {
  return {
    runTaskInboxTool: async (command) => {
      const reply = { type: "taskInboxToolResult" as const, commandId: command.id };
      if (!ctx.taskInbox) {
        ctx.send(ctx.socket, { ...reply, ok: false, errorMessage: UNAVAILABLE });
        return;
      }
      try {
        const text = await ctx.taskInbox.call({ taskId: command.taskId, key: command.key, callId: command.callId, tool: command.tool, params: command.params ?? {} });
        ctx.send(ctx.socket, { ...reply, ok: true, text });
      } catch (error) {
        ctx.send(ctx.socket, { ...reply, ok: false, errorMessage: error instanceof Error ? error.message : String(error) });
      }
    },
  };
}
