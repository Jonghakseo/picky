/**
 * Connector state and sign-in for the service cards on the Hub Integrations page (docs/connectors.md).
 *
 * Notion is Pi's own MCP sign-in against the official remote server; this service adds the server to
 * `mcp.json` once and runs the existing sign-in. Google is Picky's own OAuth broker, and its tokens live in
 * the OS secret store (`google-account.ts`).
 */
import { logAgentd } from "../../local-log.js";
import { SecretStoreUnavailableError } from "../../platform/keychain.js";
import type { ConnectorMemory } from "./connector-state-file.js";
import { GoogleAccessError, type GoogleAccessRequest, type GoogleAccount } from "./google-account.js";
import { resolveGoogleOAuthClient, type GoogleOAuthClient } from "./google-client-config.js";
import {
  GoogleOAuthCancelledError,
  GoogleOAuthDeniedError,
  GoogleOAuthTimeoutError,
  type GoogleOAuthBroker,
} from "./google-oauth.js";
import { isGoogleService } from "./google-services.js";
import type { ConnectorErrorCode, ConnectorId, ConnectorState, ConnectorStatus, GoogleService } from "./schema.js";

export const NOTION_MCP_URL = "https://mcp.notion.com/mcp";
export const NOTION_SERVER_NAME = "notion";
/** Used when the user already has a different server called `notion`. */
const NOTION_FALLBACK_SERVER_NAME = "picky-notion";
export const NOTION_PRESET_CONFIG = { url: NOTION_MCP_URL, oauth: { clientName: "Picky" } } as const;
/** Gmail is off unless the user picks it. */
export const DEFAULT_GOOGLE_SERVICES: readonly GoogleService[] = ["calendar", "docs", "drive"];
export const NOTION_SIGN_IN_TIMEOUT_MS = 5 * 60_000;

export class ConnectorError extends Error {
  constructor(readonly code: ConnectorErrorCode, message: string) {
    super(message);
    this.name = "ConnectorError";
  }
}

/** The part of `McpServerAdmin` the Notion connector uses. */
export interface NotionMcpAdminPort {
  list(): Promise<{ servers: readonly { name: string; enabled: boolean; transport: string; state: string; tools: string[]; error?: string }[] }>;
  add(name: string, configJson: string, pickyScope: "all" | "main"): Promise<void>;
  update(name: string, patch: { enabled?: boolean }): Promise<void>;
  signIn(name: string): Promise<void>;
  signOut(name: string): Promise<void>;
  operationErrorCode(error: unknown): "duplicate" | "invalid" | "notFound" | undefined;
}

export interface ConnectorsServiceOptions {
  notion: NotionMcpAdminPort;
  google: {
    account: GoogleAccount;
    broker: Pick<GoogleOAuthBroker, "signIn">;
    client?: () => GoogleOAuthClient | undefined;
  };
  memory: ConnectorMemory;
  notionSignInTimeoutMs?: number;
}

interface PendingSignIn {
  owner: object;
  controller: AbortController;
}

/** What the server gives the service once both exist. */
export interface ConnectorsHooks {
  /** Broadcasts `connectorsChanged`. */
  changed(connectorId?: ConnectorId): void;
  /** Announces a change to `mcp.json` right away instead of waiting for the file watcher. */
  mcpConfigWritten(): void;
}

export class ConnectorsService {
  private hooks: ConnectorsHooks | undefined;
  private readonly pending = new Map<ConnectorId, PendingSignIn>();
  private readonly googleClient: () => GoogleOAuthClient | undefined;

  constructor(private readonly options: ConnectorsServiceOptions) {
    this.googleClient = options.google.client ?? (() => resolveGoogleOAuthClient());
  }

  attach(hooks: ConnectorsHooks): void {
    this.hooks = hooks;
  }

  /** For state that changed outside a command, such as a refresh that found the Google sign-in revoked. */
  notifyChanged(connectorId?: ConnectorId): void {
    this.hooks?.changed(connectorId);
  }

  async list(): Promise<ConnectorStatus[]> {
    const [notion, google] = await Promise.all([this.notionStatus(), this.googleStatus()]);
    return [this.whileConnecting(notion), this.whileConnecting(google)];
  }

  async status(connectorId: ConnectorId): Promise<ConnectorStatus> {
    return connectorId === "notion" ? this.whileConnecting(await this.notionStatus()) : this.whileConnecting(await this.googleStatus());
  }

  /**
   * Runs the browser sign-in and resolves with the connector's new status. Throws `ConnectorError`.
   * `owner` is the socket that asked; `cancelOwnedBy` ends the sign-in if it goes away.
   */
  async connect(request: {
    connectorId: ConnectorId;
    owner: object;
    googleServices?: readonly string[];
    onAuthUrl(url: string): void;
  }): Promise<ConnectorStatus> {
    const { connectorId } = request;
    if (this.pending.has(connectorId)) throw new ConnectorError("alreadyConnecting", "A sign-in is already in progress.");
    const controller = new AbortController();
    this.pending.set(connectorId, { owner: request.owner, controller });
    this.hooks?.changed(connectorId);
    try {
      if (connectorId === "notion") await this.connectNotion(controller.signal);
      else await this.connectGoogle(request.googleServices, controller.signal, request.onAuthUrl);
    } finally {
      this.pending.delete(connectorId);
      this.hooks?.changed(connectorId);
    }
    return await this.status(connectorId);
  }

  cancel(connectorId: ConnectorId): boolean {
    const pending = this.pending.get(connectorId);
    if (!pending) return false;
    pending.controller.abort();
    return true;
  }

  cancelOwnedBy(owner: object): number {
    let count = 0;
    for (const pending of this.pending.values()) {
      if (pending.owner !== owner) continue;
      pending.controller.abort();
      count += 1;
    }
    return count;
  }

  async disconnect(connectorId: ConnectorId): Promise<ConnectorStatus> {
    this.cancel(connectorId);
    if (connectorId === "notion") {
      const server = await this.findNotionServer().catch(() => undefined);
      if (server) await this.options.notion.signOut(server.name);
      this.options.memory.setNotionEverConnected(false);
    } else {
      await this.options.google.account.disconnect();
    }
    this.hooks?.changed(connectorId);
    return await this.status(connectorId);
  }

  /** For Google tools in another process. Throws `GoogleAccessError`. */
  getGoogleAccess(request?: GoogleAccessRequest) {
    return this.options.google.account.getAccess(request);
  }

  async googleAccessState(): Promise<{ state: ConnectorState; grantedServices: GoogleService[]; confirmGmail: boolean }> {
    const status = await this.options.google.account.status();
    const usable = status.state === "connected" || status.state === "partial";
    return {
      state: status.state,
      grantedServices: usable ? (status.grantedServices ?? []).filter(isGoogleService) : [],
      confirmGmail: this.options.memory.googleConfirmGmail(),
    };
  }

  /** The user's choice to be asked before each Gmail action. Kept across disconnects. */
  setGoogleConfirmGmail(value: boolean): void {
    this.options.memory.setGoogleConfirmGmail(value);
    this.hooks?.changed("google");
  }

  private async googleStatus(): Promise<ConnectorStatus> {
    return { ...(await this.options.google.account.status()), confirmGmail: this.options.memory.googleConfirmGmail() };
  }

  // Notion -------------------------------------------------------------------------------------------------------

  private async findNotionServer() {
    const { servers } = await this.options.notion.list();
    const matches = servers.filter((server) => sameMcpUrl(server.transport, NOTION_MCP_URL));
    // A server the user named `notion` wins; otherwise the first with the URL.
    return matches.find((server) => server.name === NOTION_SERVER_NAME) ?? matches[0];
  }

  private async notionStatus(): Promise<ConnectorStatus> {
    let server;
    try {
      server = await this.findNotionServer();
    } catch (error) {
      return { id: "notion", state: "disconnected", error: errorText(error) };
    }
    if (!server) return { id: "notion", state: "disconnected" };
    switch (server.state) {
      case "connected":
        return { id: "notion", state: "connected", toolCount: server.tools.length };
      case "needs-auth":
        return { id: "notion", state: this.options.memory.notionEverConnected() ? "needsReauth" : "disconnected" };
      case "connecting":
        return { id: "notion", state: "connecting" };
      default:
        return { id: "notion", state: "disconnected", ...(server.error ? { error: server.error } : {}) };
    }
  }

  private async connectNotion(signal: AbortSignal): Promise<void> {
    const admin = this.options.notion;
    let server = await this.findNotionServer();
    if (!server) {
      const configJson = JSON.stringify(NOTION_PRESET_CONFIG);
      try {
        await admin.add(NOTION_SERVER_NAME, configJson, "all");
      } catch (error) {
        if (admin.operationErrorCode(error) !== "duplicate") throw new ConnectorError("failed", errorText(error));
        // Another server already uses the name `notion`, so the preset goes under its own name.
        await admin.add(NOTION_FALLBACK_SERVER_NAME, configJson, "all").catch((retry: unknown) => {
          if (admin.operationErrorCode(retry) !== "duplicate") throw new ConnectorError("failed", errorText(retry));
        });
      }
      this.hooks?.mcpConfigWritten();
      server = await this.findNotionServer();
      if (!server) throw new ConnectorError("failed", "Notion was added but its server did not appear.");
    } else if (!server.enabled) {
      await admin.update(server.name, { enabled: true });
      this.hooks?.mcpConfigWritten();
    }
    const name = server.name;
    // `pi mcp login` has its own 5 minute limit and cannot be aborted, so a cancel only stops waiting for it.
    await raceWithAbort(admin.signIn(name), signal, this.options.notionSignInTimeoutMs ?? NOTION_SIGN_IN_TIMEOUT_MS + 5_000, "Notion")
      .catch((error: unknown) => { throw toConnectorError(error); });
    this.options.memory.setNotionEverConnected(true);
  }

  // Google -------------------------------------------------------------------------------------------------------

  private async connectGoogle(requested: readonly string[] | undefined, signal: AbortSignal, onAuthUrl: (url: string) => void): Promise<void> {
    const client = this.googleClient();
    if (!client) throw new ConnectorError("clientNotConfigured", "Google sign-in is not configured in this build.");
    const services = requested === undefined ? [...DEFAULT_GOOGLE_SERVICES] : [...new Set(requested.filter(isGoogleService))];
    if (services.length === 0) throw new ConnectorError("failed", "Pick at least one Google service.");
    try {
      // Google keeps the scopes of an earlier grant, so a narrower choice starts by revoking it.
      await this.options.google.account.releaseNarrowedGrant(services);
      if (signal.aborted) throw new GoogleOAuthCancelledError();
      const result = await this.options.google.broker.signIn({ client, services, signal, onAuthUrl });
      await this.options.google.account.saveSignIn(result, client.clientId, services);
    } catch (error) {
      throw toConnectorError(error);
    }
  }

  private whileConnecting(status: ConnectorStatus): ConnectorStatus {
    return this.pending.has(status.id) ? { ...status, state: "connecting" } : status;
  }
}

function toConnectorError(error: unknown): ConnectorError {
  if (error instanceof ConnectorError) return error;
  if (error instanceof GoogleOAuthCancelledError) return new ConnectorError("cancelled", error.message);
  if (error instanceof GoogleOAuthTimeoutError) return new ConnectorError("timeout", error.message);
  if (error instanceof GoogleOAuthDeniedError) return new ConnectorError("denied", error.message);
  if (error instanceof SecretStoreUnavailableError) return new ConnectorError("secretStoreUnavailable", error.message);
  if (error instanceof GoogleAccessError && error.code === "clientNotConfigured") return new ConnectorError("clientNotConfigured", error.message);
  logAgentd("connector sign-in failed", { errorName: error instanceof Error ? error.name : "unknown" });
  return new ConnectorError("failed", errorText(error));
}

/** Resolves with `work`, or rejects when `signal` aborts or `timeoutMs` passes first. `work` keeps running either way. */
function raceWithAbort<T>(work: Promise<T>, signal: AbortSignal, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => finish(() => reject(new ConnectorError("timeout", `${label} sign-in was not completed in time.`))), timeoutMs);
    const onAbort = () => finish(() => reject(new ConnectorError("cancelled", `${label} sign-in was cancelled.`)));
    const finish = (action: () => void) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      action();
    };
    if (signal.aborted) { onAbort(); return; }
    signal.addEventListener("abort", onAbort, { once: true });
    work.then((value) => finish(() => resolve(value)), (error: unknown) => finish(() => reject(error)));
  });
}

function sameMcpUrl(left: string, right: string): boolean {
  try {
    const a = new URL(left);
    const b = new URL(right);
    return a.origin === b.origin && a.pathname.replace(/\/+$/, "") === b.pathname.replace(/\/+$/, "");
  } catch {
    return false;
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
