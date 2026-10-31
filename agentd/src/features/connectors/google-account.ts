/**
 * The signed-in Google account: its tokens in the OS secret store, and the one place that refreshes them.
 *
 * The primary daemon owns this object. Pickle daemons and Task workers never read the secret store; their
 * Google tools ask the primary for a token per call (`getConnectorAccess`), so a refresh happens in one
 * process and concurrent callers share a single refresh request.
 */
import { logAgentd } from "../../local-log.js";
import type { SecretStore } from "../../platform/keychain.js";
import type { GoogleOAuthClient } from "./google-client-config.js";
import {
  GoogleInvalidGrantError,
  type GoogleOAuthBroker,
  type GoogleSignInResult,
} from "./google-oauth.js";
import { grantedServicesFromScope } from "./google-services.js";
import type { ConnectorStatus, GoogleService } from "./schema.js";

export const GOOGLE_REFRESH_MARGIN_MS = 60_000;

export interface GoogleAccountRecord {
  version: 1;
  /** The OAuth client the tokens belong to. Tokens do not work with another client. */
  clientId: string;
  email?: string;
  /** Removed when Google rejects it; the record then stays only to remember that the user must sign in again. */
  refreshToken?: string;
  accessToken?: string;
  /** Epoch milliseconds. */
  expiresAt?: number;
  scope: string;
  requestedServices: GoogleService[];
  grantedServices: GoogleService[];
  needsReauth?: boolean;
}

export type GoogleAccessErrorCode = "notConnected" | "needsReauth" | "clientNotConfigured" | "refreshFailed";

export class GoogleAccessError extends Error {
  constructor(readonly code: GoogleAccessErrorCode, message: string) {
    super(message);
    this.name = "GoogleAccessError";
  }
}

export interface GoogleAccountOptions {
  secrets: () => SecretStore;
  broker: Pick<GoogleOAuthBroker, "refresh" | "revoke">;
  client: () => GoogleOAuthClient | undefined;
  now?: () => number;
  /** Called after the record changes by itself (a refresh found the sign-in revoked). */
  onChange?: () => void;
}

export class GoogleAccount {
  private readonly now: () => number;
  private refreshing: Promise<GoogleAccountRecord> | undefined;

  constructor(private readonly options: GoogleAccountOptions) {
    this.now = options.now ?? Date.now;
  }

  async load(): Promise<GoogleAccountRecord | undefined> {
    const raw = await this.options.secrets().read();
    if (raw === undefined) return undefined;
    try {
      const parsed = JSON.parse(raw) as GoogleAccountRecord;
      return parsed.version === 1 ? parsed : undefined;
    } catch {
      return undefined;
    }
  }

  async saveSignIn(result: GoogleSignInResult, clientId: string, requestedServices: readonly GoogleService[]): Promise<GoogleAccountRecord> {
    const record: GoogleAccountRecord = {
      version: 1,
      clientId,
      ...(result.email ? { email: result.email } : {}),
      refreshToken: result.refreshToken,
      accessToken: result.accessToken,
      expiresAt: result.expiresAt,
      scope: result.scope,
      requestedServices: [...requestedServices],
      grantedServices: grantedServicesFromScope(result.scope),
    };
    await this.options.secrets().write(JSON.stringify(record));
    return record;
  }

  /** What a card shows. Never throws: an unreadable store is reported on the status. */
  async status(): Promise<ConnectorStatus> {
    if (!this.options.client()) return { id: "google", state: "unavailable", unavailableReason: "clientNotConfigured" };
    let record: GoogleAccountRecord | undefined;
    try {
      record = await this.load();
    } catch (error) {
      return { id: "google", state: "unavailable", unavailableReason: "secretStoreUnavailable", error: errorText(error) };
    }
    if (!record) return { id: "google", state: "disconnected" };
    const base = {
      id: "google" as const,
      ...(record.email ? { account: record.email } : {}),
      grantedServices: record.grantedServices,
      requestedServices: record.requestedServices,
    };
    if (record.needsReauth) return { ...base, state: "needsReauth" };
    const missing = record.requestedServices.some((service) => !record.grantedServices.includes(service));
    return { ...base, state: missing ? "partial" : "connected" };
  }

  /**
   * A token valid for at least the refresh margin. Concurrent callers share one refresh.
   * Throws `GoogleAccessError`.
   */
  async getAccess(): Promise<{ accessToken: string; expiresAt: number; grantedServices: GoogleService[] }> {
    const client = this.options.client();
    if (!client) throw new GoogleAccessError("clientNotConfigured", "Google sign-in is not configured in this build.");
    let record = await this.load();
    if (!record) throw new GoogleAccessError("notConnected", "Google is not connected.");
    if (record.needsReauth || !record.refreshToken) throw new GoogleAccessError("needsReauth", "Google needs to be connected again.");
    if (record.clientId !== client.clientId) {
      await this.markNeedsReauth(record);
      throw new GoogleAccessError("needsReauth", "Google needs to be connected again.");
    }
    if (!record.accessToken || record.expiresAt === undefined || record.expiresAt - this.now() < GOOGLE_REFRESH_MARGIN_MS) {
      record = await this.refresh(client, record);
    }
    return { accessToken: record.accessToken as string, expiresAt: record.expiresAt as number, grantedServices: record.grantedServices };
  }

  /** The services granted right now, without touching tokens. Empty when not connected or the sign-in expired. */
  async grantedServices(): Promise<GoogleService[]> {
    const record = await this.load().catch(() => undefined);
    return record && !record.needsReauth ? record.grantedServices : [];
  }

  /** Revokes at Google (best effort) and removes the local record. */
  async disconnect(): Promise<void> {
    const record = await this.load().catch(() => undefined);
    const token = record?.refreshToken ?? record?.accessToken;
    if (token) {
      try {
        await this.options.broker.revoke(token);
      } catch (error) {
        // The user asked to disconnect: the local copy goes either way. Google keeps the grant until the user removes it in their account.
        logAgentd("google revoke failed", { errorName: error instanceof Error ? error.name : "unknown" });
      }
    }
    await this.options.secrets().delete();
  }

  private refresh(client: GoogleOAuthClient, record: GoogleAccountRecord): Promise<GoogleAccountRecord> {
    this.refreshing ??= this.refreshOnce(client, record).finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }

  private async refreshOnce(client: GoogleOAuthClient, record: GoogleAccountRecord): Promise<GoogleAccountRecord> {
    let refreshed;
    try {
      refreshed = await this.options.broker.refresh(client, record.refreshToken as string);
    } catch (error) {
      if (error instanceof GoogleInvalidGrantError) {
        await this.markNeedsReauth(record);
        throw new GoogleAccessError("needsReauth", "Google needs to be connected again.");
      }
      throw new GoogleAccessError("refreshFailed", errorText(error));
    }
    const next: GoogleAccountRecord = {
      ...record,
      accessToken: refreshed.accessToken,
      expiresAt: refreshed.expiresAt,
      ...(refreshed.refreshToken ? { refreshToken: refreshed.refreshToken } : {}),
      ...(refreshed.scope ? { scope: refreshed.scope, grantedServices: grantedServicesFromScope(refreshed.scope) } : {}),
    };
    await this.options.secrets().write(JSON.stringify(next));
    return next;
  }

  /** Drops the tokens and keeps the account's name and choices, so the card can offer "connect again". */
  private async markNeedsReauth(record: GoogleAccountRecord): Promise<void> {
    const { refreshToken: _refresh, accessToken: _access, expiresAt: _expires, ...rest } = record;
    await this.options.secrets().write(JSON.stringify({ ...rest, needsReauth: true } satisfies GoogleAccountRecord));
    this.options.onChange?.();
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
