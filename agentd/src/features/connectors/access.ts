/**
 * How Google tools get a token. The primary daemon owns the tokens (`google-account.ts`); a tool running in
 * the primary asks the service directly, and a tool running in a Pickle's own daemon asks the primary over the
 * Host's session endpoint. Tools keep no token and no log line carries one; `RemoteConnectorsAccess` holds the last token in
 * memory until shortly before it expires.
 */
import { loadCliConnection, type PickyCliConnection } from "../../cli/connection-loader.js";
import { sendCommand } from "../../cli/ws-client.js";
import type { EventEnvelope } from "../../protocol.js";
import { GOOGLE_REFRESH_MARGIN_MS, GoogleAccessError, type GoogleAccessErrorCode, type GoogleAccessRequest } from "./google-account.js";
import type { ConnectorsService } from "./connectors-service.js";
import { isGoogleService } from "./google-services.js";
import type { GoogleConnectorId, GoogleService } from "./schema.js";

/** A token request. `connector` picks whose token: Workspace's (default) or Gmail's, which comes from the user's own client. */
export type GoogleTokenRequest = GoogleAccessRequest & { connector?: GoogleConnectorId };

export interface ConnectorsAccess {
  /** The Google services the user has allowed right now. Empty when not connected. */
  grantedGoogleServices(): Promise<GoogleService[]>;
  /**
   * What a Google tool needs to decide whether it may run: the allowed services, and whether the user wants to be
   * asked before each Gmail action. Throws when the primary cannot say; callers then ask the user rather than assume.
   */
  googleAccess(): Promise<{ grantedServices: GoogleService[]; confirmGmail: boolean }>;
  /**
   * An access token. Pass `forceRefresh` and the token that was rejected after an HTTP 401 to get a new one.
   * Throws `GoogleAccessError`.
   */
  googleAccessToken(request?: GoogleTokenRequest): Promise<string>;
}

export class InProcessConnectorsAccess implements ConnectorsAccess {
  constructor(private readonly service: Pick<ConnectorsService, "googleAccessState" | "getGoogleAccess">) {}

  async grantedGoogleServices(): Promise<GoogleService[]> {
    return (await this.service.googleAccessState()).grantedServices;
  }

  async googleAccess(): Promise<{ grantedServices: GoogleService[]; confirmGmail: boolean }> {
    const { grantedServices, confirmGmail } = await this.service.googleAccessState();
    return { grantedServices, confirmGmail };
  }

  async googleAccessToken(request: GoogleTokenRequest = {}): Promise<string> {
    const { connector, ...access } = request;
    return (await this.service.getGoogleAccess(access, connector ?? "google")).accessToken;
  }
}

export interface RemoteConnectorsAccessOptions {
  appSupportDir?: string;
  now?: () => number;
  loadConnection?: (appSupportDir?: string) => Promise<PickyCliConnection>;
  send?: typeof sendCommand;
}

interface ConnectorAccessReply {
  ok: boolean;
  grantedServices: string[];
  confirmGmail: boolean;
  accessToken?: string;
  expiresAt?: number;
  errorCode?: GoogleAccessErrorCode;
  errorMessage?: string;
}

export class RemoteConnectorsAccess implements ConnectorsAccess {
  private readonly loadConnection: (appSupportDir?: string) => Promise<PickyCliConnection>;
  private readonly send: typeof sendCommand;
  private readonly now: () => number;
  /**
   * The last token the primary handed out, kept until the refresh margin before it expires. A tool call would otherwise
   * cost a WebSocket round trip and a Keychain read in the primary. Process memory only; never logged.
   */
  private readonly cached = new Map<GoogleConnectorId, { token: string; expiresAt: number }>();

  constructor(private readonly options: RemoteConnectorsAccessOptions = {}) {
    this.loadConnection = options.loadConnection ?? loadCliConnection;
    this.send = options.send ?? sendCommand;
    this.now = options.now ?? Date.now;
  }

  async grantedGoogleServices(): Promise<GoogleService[]> {
    return (await this.googleAccess()).grantedServices;
  }

  async googleAccess(): Promise<{ grantedServices: GoogleService[]; confirmGmail: boolean }> {
    const reply = await this.ask(false);
    // The primary answered that it cannot say (no connectors there). That is a failed lookup, not "nothing is granted".
    if (!reply.ok) throw new GoogleAccessError(reply.errorCode ?? "refreshFailed", reply.errorMessage ?? "Google access could not be checked.");
    return { grantedServices: reply.grantedServices.filter(isGoogleService), confirmGmail: reply.confirmGmail };
  }

  async googleAccessToken(request: GoogleTokenRequest = {}): Promise<string> {
    const connector = request.connector ?? "google";
    const cached = this.cached.get(connector);
    if (request.forceRefresh) {
      // Another call may already have replaced the rejected token. Without a named token there is nothing to compare: ask.
      if (request.rejectedToken !== undefined && cached && cached.token !== request.rejectedToken) return cached.token;
      this.cached.delete(connector);
    } else if (cached && cached.expiresAt - this.now() > GOOGLE_REFRESH_MARGIN_MS) {
      return cached.token;
    }
    const reply = await this.ask(true, request, connector);
    if (!reply.ok || !reply.accessToken) {
      this.cached.delete(connector);
      throw new GoogleAccessError(reply.errorCode ?? "refreshFailed", reply.errorMessage ?? "Google access is not available.");
    }
    if (reply.expiresAt !== undefined) this.cached.set(connector, { token: reply.accessToken, expiresAt: reply.expiresAt });
    return reply.accessToken;
  }

  private async ask(withToken: boolean, request: GoogleAccessRequest = {}, connector: GoogleConnectorId = "google"): Promise<ConnectorAccessReply> {
    const connection = await this.loadConnection(this.options.appSupportDir);
    const event = await this.send(connection, {
      type: "getConnectorAccess", connectorId: connector, withToken,
      ...(request.forceRefresh ? { forceRefresh: true } : {}),
      ...(request.rejectedToken ? { rejectedToken: request.rejectedToken } : {}),
    }, {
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
    confirmGmail: event.confirmGmail,
    ...(event.accessToken ? { accessToken: event.accessToken } : {}),
    ...(event.expiresAt === undefined ? {} : { expiresAt: event.expiresAt }),
    ...(event.errorCode ? { errorCode: event.errorCode } : {}),
    ...(event.errorMessage ? { errorMessage: event.errorMessage } : {}),
  };
}
