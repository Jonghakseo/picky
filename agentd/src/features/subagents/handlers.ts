import type { WebSocket } from "ws";
import { SubagentRoleError, type SaveSubagentRoleInput, type SubagentsView } from "../../domain/subagent-roles.js";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";

export type SubagentsCommandType = "getSubagents" | "setSubagentsEnabled" | "saveSubagentRole" | "deleteSubagentRole" | "restoreSubagentRole";

/** Implemented by `SubagentRolesService`. Absent on child daemons. */
export interface SubagentsPort {
  view(): Promise<SubagentsView>;
  setEnabled(enabled: boolean): Promise<SubagentsView>;
  saveRole(input: SaveSubagentRoleInput): Promise<SubagentsView>;
  deleteRole(name: string): Promise<SubagentsView>;
  restoreRole(name: string): Promise<SubagentsView>;
}

export interface SubagentsFeatureContext {
  socket: WebSocket;
  subagents?: SubagentsPort;
  send: (socket: WebSocket, event: EventPayload) => void;
}

export const SUBAGENTS_UNAVAILABLE = "Subagent roles are not available on this daemon";

export function subagentsCommandHandlers(ctx: SubagentsFeatureContext): CommandHandlersFor<SubagentsCommandType> {
  const answer = async (commandId: string, work: (subagents: SubagentsPort) => Promise<SubagentsView>): Promise<void> => {
    if (!ctx.subagents) {
      ctx.send(ctx.socket, { type: "subagentsResult", commandId, ok: false, errorMessage: SUBAGENTS_UNAVAILABLE });
      return;
    }
    try {
      ctx.send(ctx.socket, { type: "subagentsResult", commandId, ok: true, state: await work(ctx.subagents) });
    } catch (error) {
      ctx.send(ctx.socket, {
        type: "subagentsResult", commandId, ok: false,
        ...(error instanceof SubagentRoleError ? { errorCode: error.code } : {}),
        errorMessage: error instanceof Error ? error.message : String(error),
      });
    }
  };
  return {
    getSubagents: (command) => answer(command.id, (subagents) => subagents.view()),
    setSubagentsEnabled: (command) => answer(command.id, (subagents) => subagents.setEnabled(command.enabled)),
    saveSubagentRole: (command) => answer(command.id, (subagents) => subagents.saveRole({
      name: command.name, tier: command.tier, prompt: command.prompt,
      ...(command.originalName ? { originalName: command.originalName } : {}),
      ...(command.description !== undefined ? { description: command.description } : {}),
    })),
    deleteSubagentRole: (command) => answer(command.id, (subagents) => subagents.deleteRole(command.name)),
    restoreSubagentRole: (command) => answer(command.id, (subagents) => subagents.restoreRole(command.name)),
  };
}
