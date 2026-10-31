import type { WebSocket } from "ws";
import { logAgentd } from "../../local-log.js";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";
import { GoogleAccessError } from "./google-account.js";
import { ConnectorError } from "./connectors-service.js";
import type { ConnectorErrorCode, ConnectorId, ConnectorState, ConnectorStatus, GoogleService } from "./schema.js";

export type ConnectorsCommandType =
  | "listConnectors"
  | "connectConnector"
  | "cancelConnectorSignIn"
  | "disconnectConnector"
  | "getConnectorAccess";

/** What this slice needs from `ConnectorsService`. */
export interface ConnectorsPort {
  list(): Promise<ConnectorStatus[]>;
  connect(request: { connectorId: ConnectorId; owner: object; googleServices?: readonly string[]; onAuthUrl(url: string): void }): Promise<ConnectorStatus>;
  cancel(connectorId: ConnectorId): boolean;
  disconnect(connectorId: ConnectorId): Promise<ConnectorStatus>;
  googleAccessState(): Promise<{ state: ConnectorState; grantedServices: GoogleService[] }>;
  getGoogleAccess(): Promise<{ accessToken: string; expiresAt: number; grantedServices: GoogleService[] }>;
}

export interface ConnectorsFeatureContext {
  socket: WebSocket;
  /** Absent on a child daemon, which has no connectors. */
  connectors: ConnectorsPort | undefined;
  send: (socket: WebSocket, event: EventPayload) => void;
}

export function connectorsCommandHandlers(ctx: ConnectorsFeatureContext): CommandHandlersFor<ConnectorsCommandType> {
  const requireConnectors = (): ConnectorsPort => {
    if (!ctx.connectors) throw new Error("Connectors are available only on the primary daemon");
    return ctx.connectors;
  };

  const complete = (requestId: string, operation: "connect" | "disconnect", connectorId: ConnectorId, outcome: { connector: ConnectorStatus } | { error: unknown }) => {
    if ("connector" in outcome) {
      ctx.send(ctx.socket, { type: "connectorOperationCompleted", requestId, operation, connectorId, ok: true, connector: outcome.connector });
      return;
    }
    const code: ConnectorErrorCode = outcome.error instanceof ConnectorError ? outcome.error.code : "failed";
    const message = outcome.error instanceof Error ? outcome.error.message : String(outcome.error);
    logAgentd("connector operation failed", { operation, connectorId, errorCode: code });
    ctx.send(ctx.socket, { type: "connectorOperationCompleted", requestId, operation, connectorId, ok: false, errorCode: code, errorMessage: message });
  };

  return {
    listConnectors: async (command) => {
      try {
        ctx.send(ctx.socket, { type: "connectorList", commandId: command.id, ok: true, connectors: await requireConnectors().list() });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logAgentd("connector list failed", { errorName: error instanceof Error ? error.name : "unknown" });
        ctx.send(ctx.socket, { type: "connectorList", commandId: command.id, ok: false, connectors: [], errorMessage: message });
      }
    },
    connectConnector: async (command) => {
      const connectors = requireConnectors();
      try {
        const connector = await connectors.connect({
          connectorId: command.connectorId,
          owner: ctx.socket,
          ...(command.googleServices ? { googleServices: command.googleServices } : {}),
          onAuthUrl: (url) => ctx.send(ctx.socket, { type: "connectorAuthUrlRequested", requestId: command.id, connectorId: command.connectorId, url }),
        });
        complete(command.id, "connect", command.connectorId, { connector });
      } catch (error) {
        complete(command.id, "connect", command.connectorId, { error });
      }
    },
    cancelConnectorSignIn: (command) => { requireConnectors().cancel(command.connectorId); },
    disconnectConnector: async (command) => {
      try {
        complete(command.id, "disconnect", command.connectorId, { connector: await requireConnectors().disconnect(command.connectorId) });
      } catch (error) {
        complete(command.id, "disconnect", command.connectorId, { error });
      }
    },
    getConnectorAccess: async (command) => {
      const connectors = requireConnectors();
      const access = await connectors.googleAccessState();
      if (!command.withToken) {
        ctx.send(ctx.socket, { type: "connectorAccess", commandId: command.id, connectorId: "google", ok: true, state: access.state, grantedServices: access.grantedServices });
        return;
      }
      try {
        const token = await connectors.getGoogleAccess();
        ctx.send(ctx.socket, {
          type: "connectorAccess", commandId: command.id, connectorId: "google", ok: true, state: access.state,
          grantedServices: token.grantedServices, accessToken: token.accessToken, expiresAt: token.expiresAt,
        });
      } catch (error) {
        const accessError = error instanceof GoogleAccessError ? error : undefined;
        ctx.send(ctx.socket, {
          type: "connectorAccess", commandId: command.id, connectorId: "google", ok: false, state: access.state,
          grantedServices: access.grantedServices,
          errorCode: accessError?.code ?? "refreshFailed",
          errorMessage: error instanceof Error ? error.message : String(error),
        });
      }
    },
  };
}
