import type { WebSocket } from "ws";
import { logAgentd } from "../../local-log.js";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";
import { GoogleAccessError, type GoogleAccessRequest } from "./google-account.js";
import { ConnectorError } from "./connectors-service.js";
import type { ConnectorErrorCode, ConnectorId, ConnectorOperation, ConnectorState, ConnectorStatus, GoogleConnectorId, GoogleService } from "./schema.js";

export type ConnectorsCommandType =
  | "listConnectors"
  | "connectConnector"
  | "setGmailClient"
  | "cancelConnectorSignIn"
  | "disconnectConnector"
  | "updateConnectorSettings"
  | "getConnectorAccess";

/** What this slice needs from `ConnectorsService`. */
export interface ConnectorsPort {
  list(): Promise<ConnectorStatus[]>;
  connect(request: { connectorId: ConnectorId; owner: object; googleServices?: readonly string[]; onAuthUrl(url: string): void }): Promise<ConnectorStatus>;
  cancel(connectorId: ConnectorId): boolean;
  disconnect(connectorId: ConnectorId): Promise<ConnectorStatus>;
  setGmailClient(clientJson: string): Promise<ConnectorStatus>;
  googleAccessState(): Promise<{ state: ConnectorState; grantedServices: GoogleService[]; confirmGmail: boolean }>;
  setGoogleConfirmGmail(value: boolean): void;
  getGoogleAccess(request?: GoogleAccessRequest, connectorId?: GoogleConnectorId): Promise<{ accessToken: string; expiresAt: number; grantedServices: GoogleService[] }>;
}

export interface ConnectorsFeatureContext {
  socket: WebSocket;
  /** Absent on a child daemon, which has no connectors. */
  connectors: ConnectorsPort | undefined;
  send: (socket: WebSocket, event: EventPayload) => void;
}

export function connectorsCommandHandlers(ctx: ConnectorsFeatureContext): CommandHandlersFor<ConnectorsCommandType> {
  const requireConnectors = (): ConnectorsPort => {
    // Absent on a Pickle's own daemon, and on a primary running the mock runtime.
    if (!ctx.connectors) throw new Error("Connectors are not available here: only the primary daemon with the real runtime has them.");
    return ctx.connectors;
  };

  const complete = (requestId: string, operation: ConnectorOperation, connectorId: ConnectorId, outcome: { connector: ConnectorStatus } | { error: unknown }) => {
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
      try {
        const connector = await requireConnectors().connect({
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
    setGmailClient: async (command) => {
      try {
        complete(command.id, "setClient", "gmail", { connector: await requireConnectors().setGmailClient(command.clientJson) });
      } catch (error) {
        complete(command.id, "setClient", "gmail", { error });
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
    updateConnectorSettings: async (command) => {
      try {
        const connectors = requireConnectors();
        connectors.setGoogleConfirmGmail(command.confirmGmail);
        ctx.send(ctx.socket, { type: "connectorList", commandId: command.id, ok: true, connectors: await connectors.list() });
      } catch (error) {
        logAgentd("connector settings update failed", { errorName: error instanceof Error ? error.name : "unknown" });
        ctx.send(ctx.socket, { type: "connectorList", commandId: command.id, ok: false, connectors: [], errorMessage: error instanceof Error ? error.message : String(error) });
      }
    },
    getConnectorAccess: async (command) => {
      const reply = { type: "connectorAccess" as const, commandId: command.id, connectorId: command.connectorId };
      let connectors: ConnectorsPort;
      try {
        connectors = requireConnectors();
      } catch (error) {
        ctx.send(ctx.socket, { ...reply, ok: false, state: "unavailable", grantedServices: [], confirmGmail: true, errorCode: "notConnected", errorMessage: error instanceof Error ? error.message : String(error) });
        return;
      }
      const access = await connectors.googleAccessState();
      if (!command.withToken) {
        ctx.send(ctx.socket, { ...reply, ok: true, state: access.state, grantedServices: access.grantedServices, confirmGmail: access.confirmGmail });
        return;
      }
      try {
        const token = await connectors.getGoogleAccess({
          ...(command.forceRefresh ? { forceRefresh: true } : {}),
          ...(command.rejectedToken ? { rejectedToken: command.rejectedToken } : {}),
        }, command.connectorId);
        ctx.send(ctx.socket, { ...reply, ok: true, state: access.state, grantedServices: access.grantedServices, confirmGmail: access.confirmGmail, accessToken: token.accessToken, expiresAt: token.expiresAt });
      } catch (error) {
        const accessError = error instanceof GoogleAccessError ? error : undefined;
        // A forced refresh can end the sign-in; report the state it left behind, not the one read before it.
        const state = accessError?.code === "needsReauth" ? "needsReauth" : access.state;
        ctx.send(ctx.socket, {
          ...reply, ok: false, state, grantedServices: state === "needsReauth" ? [] : access.grantedServices, confirmGmail: access.confirmGmail,
          errorCode: accessError?.code ?? "refreshFailed",
          errorMessage: error instanceof Error ? error.message : String(error),
        });
      }
    },
  };
}
