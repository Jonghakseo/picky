/**
 * How Google tools get a token. The primary daemon owns the tokens (`google-account.ts`); a tool running in
 * the primary asks the service directly, and a tool running in a Pickle's own daemon asks the primary over the
 * Host's session endpoint, per call. Tokens are never cached in the tool and never logged.
 */
import { loadCliConnection, type PickyCliConnection } from "../../cli/connection-loader.js";
import { sendCommand } from "../../cli/ws-client.js";
import type { EventEnvelope } from "../../protocol.js";
import { GoogleAccessError, type GoogleAccessErrorCode } from "./google-account.js";
import type { ConnectorsService } from "./connectors-service.js";
import { isGoogleService } from "./google-services.js";
import type { GoogleService } from "./schema.js";

export interface ConnectorsAccess {
  /** The Google services the user has allowed right now. Empty when not connected. */
  grantedGoogleServices(): Promise<GoogleService[]>;
  /** A fresh access token. Throws `GoogleAccessError`. */
  googleAccessToken(): Promise<string>;
}

export class InProcessConnectorsAccess implements ConnectorsAccess {
  constructor(private readonly service: Pick<ConnectorsService, "googleAccessState" | "getGoogleAccess">) {}

  async grantedGoogleServices(): Promise<GoogleService[]> {
    return (await this.service.googleAccessState()).grantedServices;
  }

  async googleAccessToken(): Promise<string> {
    return (await this.service.getGoogleAccess()).accessToken;
  }
}

export interface RemoteConnectorsAccessOptions {
  appSupportDir?: string;
  loadConnection?: (appSupportDir?: string) => Promise<PickyCliConnection>;
  send?: typeof sendCommand;
}

interface ConnectorAccessReply {
  ok: boolean;
  grantedServices: string[];
  accessToken?: string;
  errorCode?: GoogleAccessErrorCode;
  errorMessage?: string;
}

export class RemoteConnectorsAccess implements ConnectorsAccess {
  private readonly loadConnection: (appSupportDir?: string) => Promise<PickyCliConnection>;
  private readonly send: typeof sendCommand;

  constructor(private readonly options: RemoteConnectorsAccessOptions = {}) {
    this.loadConnection = options.loadConnection ?? loadCliConnection;
    this.send = options.send ?? sendCommand;
  }

  async grantedGoogleServices(): Promise<GoogleService[]> {
    const reply = await this.ask(false);
    return reply.grantedServices.filter(isGoogleService);
  }

  async googleAccessToken(): Promise<string> {
    const reply = await this.ask(true);
    if (!reply.ok || !reply.accessToken) throw new GoogleAccessError(reply.errorCode ?? "refreshFailed", reply.errorMessage ?? "Google access is not available.");
    return reply.accessToken;
  }

  private async ask(withToken: boolean): Promise<ConnectorAccessReply> {
    const connection = await this.loadConnection(this.options.appSupportDir);
    const event = await this.send(connection, { type: "getConnectorAccess", connectorId: "google", withToken }, {
      matchEvent: (candidate, commandId) => (candidate.type === "connectorAccess" && candidate.commandId === commandId ? candidate : null),
      timeoutMs: 30_000,
    });
    return toReply(event);
  }
}

function toReply(event: EventEnvelope): ConnectorAccessReply {
  if (event.type !== "connectorAccess") throw new Error("Unexpected reply to getConnectorAccess");
  return {
    ok: event.ok,
    grantedServices: event.grantedServices,
    ...(event.accessToken ? { accessToken: event.accessToken } : {}),
    ...(event.errorCode ? { errorCode: event.errorCode } : {}),
    ...(event.errorMessage ? { errorMessage: event.errorMessage } : {}),
  };
}
