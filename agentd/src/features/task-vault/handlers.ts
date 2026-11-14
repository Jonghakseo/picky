import type { WebSocket } from "ws";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";

export type TaskVaultCommandType = "runTaskVaultTool";

/** What this slice needs of the primary's `TaskVaultCalls`. */
export interface TaskVaultPort {
  call(input: { taskId: string; key: string; callId: string; tool: string; params: unknown }, signal?: AbortSignal): Promise<string>;
}

export interface TaskVaultFeatureContext {
  socket: WebSocket;
  /** Absent on a Pickle's own daemon and on a primary without the real main runtime: neither runs Tasks. */
  taskVault: TaskVaultPort | undefined;
  send: (socket: WebSocket, event: EventPayload) => void;
}

const UNAVAILABLE = "The Vault is not available to Tasks here.";

/**
 * Runs a Task worker's Vault tool call and answers the connection that asked. The call can wait for the user, so it lasts as long as
 * that connection: when the worker closes it (its turn was stopped, the process ended), the call is stopped too.
 */
export function taskVaultCommandHandlers(ctx: TaskVaultFeatureContext): CommandHandlersFor<TaskVaultCommandType> {
  return {
    runTaskVaultTool: async (command) => {
      const reply = { type: "taskVaultToolResult" as const, commandId: command.id };
      if (!ctx.taskVault) {
        ctx.send(ctx.socket, { ...reply, ok: false, errorMessage: UNAVAILABLE });
        return;
      }
      const controller = new AbortController();
      const onClose = (): void => controller.abort();
      ctx.socket.once("close", onClose);
      try {
        const text = await ctx.taskVault.call({ taskId: command.taskId, key: command.key, callId: command.callId, tool: command.tool, params: command.params ?? {} }, controller.signal);
        ctx.send(ctx.socket, { ...reply, ok: true, text });
      } catch (error) {
        ctx.send(ctx.socket, { ...reply, ok: false, errorMessage: error instanceof Error ? error.message : String(error) });
      } finally {
        ctx.socket.off("close", onClose);
      }
    },
  };
}
