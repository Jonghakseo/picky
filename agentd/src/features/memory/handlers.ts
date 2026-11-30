import type { WebSocket } from "ws";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";
import { MemoryStoreError, type MemoryDraft, type MemoryEntry, type MemorySnapshot } from "./memory-store.js";
import type { MemoryLocks } from "./types.js";

export type MemoryCommandType = "listMemories" | "saveMemory" | "deleteMemory" | "setMemoryLocks";

/** Implemented by `MemoryFileStore`. */
export interface MemoryPort {
  list(): Promise<MemorySnapshot>;
  save(draft: MemoryDraft, replacingMemoryId?: string): Promise<MemoryEntry>;
  delete(memoryId: string): Promise<void>;
  setLocks(memoryId: string, locks: MemoryLocks): Promise<MemoryEntry>;
}

export interface MemoryFeatureContext {
  socket: WebSocket;
  memory: MemoryPort;
  send: (socket: WebSocket, event: EventPayload) => void;
}

function failure(error: unknown): { errorCode: string | null; errorMessage: string } {
  return {
    errorCode: error instanceof MemoryStoreError ? error.code : null,
    errorMessage: error instanceof Error ? error.message : String(error),
  };
}

export function memoryCommandHandlers(ctx: MemoryFeatureContext): CommandHandlersFor<MemoryCommandType> {
  return {
    listMemories: async (command) => {
      try {
        const snapshot = await ctx.memory.list();
        ctx.send(ctx.socket, { type: "memoryList", commandId: command.id, ok: true, errorMessage: null, snapshot });
      } catch (error) {
        ctx.send(ctx.socket, { type: "memoryList", commandId: command.id, ok: false, errorMessage: failure(error).errorMessage });
      }
    },
    saveMemory: async (command) => {
      try {
        const memory = await ctx.memory.save(command.memoryDraft, command.memoryId);
        ctx.send(ctx.socket, { type: "memoryOperationCompleted", commandId: command.id, operation: "save", ok: true, errorCode: null, errorMessage: null, memory });
      } catch (error) {
        ctx.send(ctx.socket, { type: "memoryOperationCompleted", commandId: command.id, operation: "save", ok: false, ...failure(error) });
      }
    },
    setMemoryLocks: async (command) => {
      try {
        const memory = await ctx.memory.setLocks(command.memoryId, command.locks);
        ctx.send(ctx.socket, { type: "memoryOperationCompleted", commandId: command.id, operation: "lock", ok: true, errorCode: null, errorMessage: null, memory });
      } catch (error) {
        ctx.send(ctx.socket, { type: "memoryOperationCompleted", commandId: command.id, operation: "lock", ok: false, ...failure(error) });
      }
    },
    deleteMemory: async (command) => {
      try {
        await ctx.memory.delete(command.memoryId);
        ctx.send(ctx.socket, { type: "memoryOperationCompleted", commandId: command.id, operation: "delete", ok: true, errorCode: null, errorMessage: null });
      } catch (error) {
        ctx.send(ctx.socket, { type: "memoryOperationCompleted", commandId: command.id, operation: "delete", ok: false, ...failure(error) });
      }
    },
  };
}
