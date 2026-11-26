import type { WebSocket } from "ws";
import { logAgentd } from "../../local-log.js";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";
import type { HubStatisticsBroker } from "./hub-statistics-broker.js";
import type { McpServerProposal, McpProposalApplyResult } from "../../application/mcp-server-proposals.js";
import type { PickyMcpScope } from "./schema.js";

/** Primary daemon only: proposals the main agent made. See `application/mcp-server-proposals.ts`. */
export interface McpServerProposalsPort {
  list(): McpServerProposal[];
  apply(id: string, secrets: Readonly<Record<string, string>>, scope: PickyMcpScope): Promise<McpProposalApplyResult>;
  dismiss(id: string): boolean;
}

export type HubCommandType =
  | "listMcpServers"
  | "addMcpServer"
  | "updateMcpServer"
  | "removeMcpServer"
  | "signInMcpServer"
  | "cancelMcpServerSignIn"
  | "signOutMcpServer"
  | "applyMcpServerProposal"
  | "dismissMcpServerProposal"
  | "getHubStatistics"
  | "resetHubStatistics"
  | "configureHubStatistics";

export type McpServerOperation = "add" | "update" | "remove" | "signIn" | "cancelSignIn" | "signOut" | "applyProposal" | "dismissProposal";
export type McpServerOperationErrorCode = "duplicate" | "invalid" | "notFound" | "cancelled";

export interface McpServerListing {
  configPath: string;
  servers: readonly {
    name: string;
    pickyScope: PickyMcpScope;
    enabled: boolean;
    exposure: string;
    transport: string;
    state: "disabled" | "connecting" | "connected" | "disconnected" | "needs-auth" | "failed" | "closed";
    tools: string[];
    error?: string;
    usesOAuth: boolean;
    configJson?: string;
  }[];
  configErrors: string[];
}

/**
 * Pi's global `mcp.json` administration. Implemented by
 * `runtime/mcp-server-admin.ts`, which owns the Pi SDK MCP internals.
 */
export interface McpServerAdminPort {
  list(): Promise<McpServerListing>;
  add(name: string, configJson: string, pickyScope: PickyMcpScope): Promise<void>;
  update(name: string, patch: { enabled?: boolean; pickyScope?: PickyMcpScope }): Promise<void>;
  replace(name: string, configJson: string, pickyScope?: PickyMcpScope): Promise<void>;
  remove(name: string): Promise<void>;
  signIn(name: string): Promise<void>;
  /** Stops a running `signIn`, which then fails with the `cancelled` code; `notFound` when none runs. */
  cancelSignIn(name: string): void;
  signOut(name: string): Promise<void>;
  /** The wire error code for a failure this adapter raised, when it has one. */
  operationErrorCode(error: unknown): McpServerOperationErrorCode | undefined;
}

export interface HubFeatureContext {
  socket: WebSocket;
  mcpServers: McpServerAdminPort;
  proposals?: McpServerProposalsPort;
  statistics: Pick<HubStatisticsBroker, "sendSnapshot" | "configure">;
  send: (socket: WebSocket, event: EventPayload) => void;
  /**
   * Called after a successful change to `mcp.json` and before the reply, so the change is
   * announced (`mcpServersChanged`) without waiting for the file system watcher.
   */
  mcpConfigWritten?: () => void;
}

export function hubCommandHandlers(ctx: HubFeatureContext): CommandHandlersFor<HubCommandType> {
  const runMcpOperation = async (requestId: string, operation: McpServerOperation, name: string, run: () => Promise<void>) => {
    try {
      await run();
      if (operation === "add" || operation === "update" || operation === "remove") ctx.mcpConfigWritten?.();
      ctx.send(ctx.socket, { type: "mcpServerOperationCompleted", requestId, operation, name, ok: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logAgentd("mcp server operation failed", { operation, name, error: message });
      const errorCode = ctx.mcpServers.operationErrorCode(error);
      ctx.send(ctx.socket, {
        type: "mcpServerOperationCompleted", requestId, operation, name, ok: false, errorMessage: message,
        ...(errorCode ? { errorCode } : {}),
      });
    }
  };

  return {
    listMcpServers: async (command) => {
      try {
        const listing = await ctx.mcpServers.list();
        ctx.send(ctx.socket, {
          type: "mcpServerList", commandId: command.id, ok: true, ...listing, servers: [...listing.servers],
          ...(ctx.proposals ? { proposals: ctx.proposals.list() } : {}),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logAgentd("mcp server list failed", { error: message });
        ctx.send(ctx.socket, { type: "mcpServerList", commandId: command.id, ok: false, servers: [], configErrors: [], errorMessage: message });
      }
    },
    addMcpServer: (command) => runMcpOperation(command.id, "add", command.name, () => ctx.mcpServers.add(command.name, command.configJson, command.pickyScope)),
    updateMcpServer: (command) => runMcpOperation(command.id, "update", command.name, async () => {
      if (command.configJson !== undefined) await ctx.mcpServers.replace(command.name, command.configJson, command.pickyScope);
      await ctx.mcpServers.update(command.name, {
        ...(command.enabled === undefined ? {} : { enabled: command.enabled }),
        ...(command.pickyScope === undefined || command.configJson !== undefined ? {} : { pickyScope: command.pickyScope }),
      });
    }),
    applyMcpServerProposal: async (command) => {
      if (!ctx.proposals) {
        ctx.send(ctx.socket, { type: "mcpServerOperationCompleted", requestId: command.id, operation: "applyProposal", name: "", ok: false, errorCode: "notFound", errorMessage: "MCP proposals are kept by the primary daemon" });
        return;
      }
      try {
        const result = await ctx.proposals.apply(command.proposalId, command.secrets, command.pickyScope);
        // A failed apply may have written and then restored the entry; either way the file changed.
        ctx.mcpConfigWritten?.();
        ctx.send(ctx.socket, result.ok
          ? { type: "mcpServerOperationCompleted", requestId: command.id, operation: "applyProposal", name: result.name, ok: true, state: result.state, toolCount: result.toolCount }
          : { type: "mcpServerOperationCompleted", requestId: command.id, operation: "applyProposal", name: result.name, ok: false, errorMessage: result.errorMessage, ...(result.errorCode ? { errorCode: result.errorCode } : {}) });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logAgentd("mcp proposal apply failed", { error: message });
        ctx.send(ctx.socket, { type: "mcpServerOperationCompleted", requestId: command.id, operation: "applyProposal", name: "", ok: false, errorMessage: message });
      }
    },
    dismissMcpServerProposal: async (command) => {
      const dismissed = ctx.proposals?.dismiss(command.proposalId) ?? false;
      ctx.send(ctx.socket, dismissed
        ? { type: "mcpServerOperationCompleted", requestId: command.id, operation: "dismissProposal", name: "", ok: true }
        : { type: "mcpServerOperationCompleted", requestId: command.id, operation: "dismissProposal", name: "", ok: false, errorCode: "notFound", errorMessage: "This proposal is no longer available" });
    },
    removeMcpServer: (command) => runMcpOperation(command.id, "remove", command.name, () => ctx.mcpServers.remove(command.name)),
    signInMcpServer: (command) => runMcpOperation(command.id, "signIn", command.name, () => ctx.mcpServers.signIn(command.name)),
    cancelMcpServerSignIn: (command) => runMcpOperation(command.id, "cancelSignIn", command.name, async () => { ctx.mcpServers.cancelSignIn(command.name); }),
    signOutMcpServer: (command) => runMcpOperation(command.id, "signOut", command.name, () => ctx.mcpServers.signOut(command.name)),
    getHubStatistics: (command) => ctx.statistics.sendSnapshot(ctx.socket, command.id, false),
    resetHubStatistics: (command) => ctx.statistics.sendSnapshot(ctx.socket, command.id, true),
    configureHubStatistics: (command) => ctx.statistics.configure(ctx.socket, command.id, command.classificationEnabled),
  };
}
