import type { WebSocket } from "ws";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";
import type { MemoryDreamingState } from "./schema.js";

export type MemoryDreamingCommandType =
  | "getMemoryDreaming"
  | "setMemoryDreamingEnabled"
  | "runMemoryDreaming"
  | "cancelMemoryDreaming"
  | "applyMemoryDreamingProposal"
  | "discardMemoryDreamingProposal"
  | "undoMemoryDreaming"
  | "addMemoryDreamingRule"
  | "updateMemoryDreamingRule"
  | "removeMemoryDreamingRule";

/** Implemented by `MemoryDreamingService`. */
export interface MemoryDreamingPort {
  snapshot(): Promise<MemoryDreamingState>;
  setEnabled(enabled: boolean): Promise<void>;
  runNow(): Promise<void>;
  cancel(): Promise<void>;
  applyProposal(proposalId: string, changeIds: readonly string[]): Promise<{ applied: number; skipped: number; failed: number }>;
  discardProposal(proposalId: string): Promise<void>;
  undo(backupId: string): Promise<{ restored: number; skipped: number }>;
  addRule(text: string, origin?: string): Promise<void>;
  updateRule(ruleId: string, text: string): Promise<void>;
  removeRule(ruleId: string): Promise<void>;
}

export interface MemoryDreamingFeatureContext {
  socket: WebSocket;
  dreaming?: MemoryDreamingPort;
  send: (socket: WebSocket, event: EventPayload) => void;
}

const UNAVAILABLE = "Memory cleanup is not available in this daemon";

/**
 * Every command answers with the whole state. A failed command answers `ok: false` with its message and the state
 * as it is. Only the primary daemon runs cleanup; commands without a session id reach it through the Host.
 */
export function memoryDreamingCommandHandlers(ctx: MemoryDreamingFeatureContext): CommandHandlersFor<MemoryDreamingCommandType> {
  const respond = async (commandId: string, work: (port: MemoryDreamingPort) => Promise<void>) => {
    const port = ctx.dreaming;
    if (!port) throw new Error(UNAVAILABLE);
    try {
      await work(port);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      ctx.send(ctx.socket, { type: "memoryDreamingState", commandId, ok: false, errorMessage, state: await port.snapshot() });
      return;
    }
    ctx.send(ctx.socket, { type: "memoryDreamingState", commandId, ok: true, errorMessage: null, state: await port.snapshot() });
  };
  return {
    getMemoryDreaming: (command) => respond(command.id, async () => {}),
    setMemoryDreamingEnabled: (command) => respond(command.id, (port) => port.setEnabled(command.enabled)),
    runMemoryDreaming: (command) => respond(command.id, (port) => port.runNow()),
    cancelMemoryDreaming: (command) => respond(command.id, (port) => port.cancel()),
    // The app compares what it selected with `undo.changeCount` to tell the user about changes that were skipped.
    applyMemoryDreamingProposal: (command) => respond(command.id, async (port) => { await port.applyProposal(command.proposalId, command.changeIds); }),
    discardMemoryDreamingProposal: (command) => respond(command.id, (port) => port.discardProposal(command.proposalId)),
    undoMemoryDreaming: (command) => respond(command.id, async (port) => { await port.undo(command.backupId); }),
    addMemoryDreamingRule: (command) => respond(command.id, (port) => port.addRule(command.text, command.title)),
    updateMemoryDreamingRule: (command) => respond(command.id, (port) => port.updateRule(command.ruleId, command.text)),
    removeMemoryDreamingRule: (command) => respond(command.id, (port) => port.removeRule(command.ruleId)),
  };
}
