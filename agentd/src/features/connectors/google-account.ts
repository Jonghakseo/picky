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
  GoogleInvalidClientError,
  GoogleInvalidGrantError,
  type GoogleOAuthBroker,
  type GoogleSignInResult,
} from "./google-oauth.js";
import { grantedServicesFromScope, scopesBeyondServices } from "./google-services.js";
import type { ConnectorStatus, GoogleConnectorId, GoogleService } from "./schema.js";

export const GOOGLE_REFRESH_MARGIN_MS = 60_000;

export interface GoogleAccountRecord {
  version: 1;
  /** The OAuth client the tokens belong to. Tokens do not work with another client. */
  clientId: string;
  email?: string;
  /** Removed when Google rejects it; the record then stays only to remember that the user must sign in again. */
  refreshToken?: string;
  /**
   * Older builds stored the access token here. It is ignored when read and never written: the record has to stay small
   * enough for the Keychain, and a restart only costs one refresh.
   */
  accessToken?: string;
  expiresAt?: number;
  scope: string;
  requestedServices: GoogleService[];
  grantedServices: GoogleService[];
  needsReauth?: boolean;
  /** Why the sign-in has to be redone, when it was not Google's doing. */
  needsReauthReason?: NeedsReauthReason;
}

export type NeedsReauthReason = "servicesChanged" | "clientRejected";

/** The access token and its expiry, kept in this process only. */
interface CachedAccess {
  accessToken: string;
  /** Epoch milliseconds. */
  expiresAt: number;
  /** The refresh token the access token came from. */
  refreshToken: string;
  grantedServices: GoogleService[];
}

/** What a caller may ask of `getAccess`. */
export interface GoogleAccessRequest {
  /** The token it was given was rejected (HTTP 401): get a new one now instead of the stored one. */
  forceRefresh?: boolean;
  /**
   * The rejected token. A caller that lost a race gets the newer token already stored; a token that came out of an earlier
   * forced refresh and was rejected too means Google no longer accepts this sign-in.
   */
  rejectedToken?: string;
}

export type GoogleAccessErrorCode = "notConnected" | "needsReauth" | "clientNotConfigured" | "refreshFailed";

export class GoogleAccessError extends Error {
  constructor(readonly code: GoogleAccessErrorCode, message: string) {
    super(message);
    this.name = "GoogleAccessError";
  }
}

export interface GoogleAccountOptions {
  /** The connector this account backs: Workspace through Picky's client, or Gmail through the user's own. Default `google`. */
  id?: GoogleConnectorId;
  /**
   * The services this account may grant. A stored record is read through this list, so services an older build asked for
   * through this client (Gmail, before it got its own connection) are neither offered nor counted as missing.
   * Default: every service.
   */
  services?: readonly GoogleService[];
  secrets: () => SecretStore;
  broker: Pick<GoogleOAuthBroker, "refresh" | "revoke">;
  /** May read a secret store, so it may be async. */
  client: () => GoogleOAuthClient | undefined | Promise<GoogleOAuthClient | undefined>;
  now?: () => number;
  /** Called after the record changes by itself (a refresh found the sign-in revoked). */
  onChange?: () => void;
}

export class GoogleAccount {
  private readonly now: () => number;
  private refreshing: Promise<CachedAccess> | undefined;
  private cached: CachedAccess | undefined;

  private readonly id: GoogleConnectorId;
  private readonly services: readonly GoogleService[] | undefined;

  constructor(private readonly options: GoogleAccountOptions) {
    this.now = options.now ?? Date.now;
    this.id = options.id ?? "google";
    this.services = options.services;
  }

  /** The stored record, read through this account's services. */
  async load(): Promise<GoogleAccountRecord | undefined> {
    const record = await this.loadRaw();
    if (!record || !this.services) return record;
    const allowed = this.services;
    return {
      ...record,
      requestedServices: record.requestedServices.filter((service) => allowed.includes(service)),
      grantedServices: record.grantedServices.filter((service) => allowed.includes(service)),
    };
  }

  /** Services a live sign-in of this account allowed that this account no longer offers. */
  async grantedElsewhere(): Promise<GoogleService[]> {
    const record = await this.loadRaw().catch(() => undefined);
    if (!record || record.needsReauth || !this.services) return [];
    const allowed = this.services;
    // The scope keeps what Google allowed even after a refresh rewrote `grantedServices` through this account's services.
    return grantedServicesFromScope(record.scope).filter((service) => !allowed.includes(service));
  }

  private async loadRaw(): Promise<GoogleAccountRecord | undefined> {
    const raw = await this.options.secrets().read();
    if (raw === undefined) return undefined;
    try {
      const parsed = JSON.parse(raw) as GoogleAccountRecord;
      return parsed.version === 1 ? parsed : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Stores the sign-in. When the store refuses, the refresh token that was just issued is revoked (best effort) so no grant
   * is left behind that Picky cannot use or remove, and the failure is rethrown.
   */
  async saveSignIn(result: GoogleSignInResult, clientId: string, requestedServices: readonly GoogleService[]): Promise<GoogleAccountRecord> {
    const record: GoogleAccountRecord = {
      version: 1,
      clientId,
      ...(result.email ? { email: result.email } : {}),
      refreshToken: result.refreshToken,
      scope: result.scope,
      requestedServices: [...requestedServices],
      grantedServices: this.grantedFor(result.scope, requestedServices),
    };
    try {
      await this.options.secrets().write(JSON.stringify(record));
    } catch (error) {
      await this.options.broker.revoke(result.refreshToken).catch((revokeError: unknown) => {
        logAgentd("google revoke after failed save failed", { errorName: revokeError instanceof Error ? revokeError.name : "unknown" });
      });
      throw error;
    }
    this.cached = { accessToken: result.accessToken, expiresAt: result.expiresAt, refreshToken: result.refreshToken, grantedServices: record.grantedServices };
    return record;
  }

  /** What a card shows. Never throws: an unreadable store is reported on the status. */
  async status(): Promise<ConnectorStatus> {
    const client = await this.options.client();
    if (!client) return { id: this.id, state: "unavailable", unavailableReason: "clientNotConfigured" };
    let record: GoogleAccountRecord | undefined;
    try {
      record = await this.load();
    } catch (error) {
      return { id: this.id, state: "unavailable", unavailableReason: "secretStoreUnavailable", error: errorText(error) };
    }
    if (!record) return { id: this.id, state: "disconnected" };
    // A sign-in that only allowed services this account no longer offers (an older Workspace sign-in that asked for Gmail alone) has nothing left to show.
    if (this.services && record.requestedServices.length === 0) return { id: this.id, state: "disconnected" };
    const base = {
      id: this.id,
      ...(record.email ? { account: record.email } : {}),
      grantedServices: record.grantedServices,
      requestedServices: record.requestedServices,
    };
    if (record.needsReauth) return { ...base, state: "needsReauth", ...(record.needsReauthReason ? { needsReauthReason: record.needsReauthReason } : {}) };
    // Tokens only work with the client that issued them.
    if (record.clientId !== client.clientId) return { ...base, state: "needsReauth" };
    const missing = record.requestedServices.some((service) => !record.grantedServices.includes(service));
    return { ...base, state: missing ? "partial" : "connected" };
  }

  /**
   * A token valid for at least the refresh margin. Concurrent callers share one refresh.
   * Throws `GoogleAccessError`.
   */
  async getAccess(request: GoogleAccessRequest = {}): Promise<{ accessToken: string; expiresAt: number; grantedServices: GoogleService[] }> {
    const client = await this.options.client();
    if (!client) throw new GoogleAccessError("clientNotConfigured", `${this.label} sign-in is not configured.`);
    const record = await this.load();
    if (!record) throw new GoogleAccessError("notConnected", `${this.label} is not connected.`);
    if (record.needsReauth || !record.refreshToken) throw new GoogleAccessError("needsReauth", `${this.label} needs to be connected again.`);
    if (record.clientId !== client.clientId) {
      await this.markNeedsReauth(record);
      throw new GoogleAccessError("needsReauth", `${this.label} needs to be connected again.`);
    }
    const access = request.forceRefresh
      ? await this.forceRefresh(client, record, request.rejectedToken)
      : this.usable(record) ?? await this.refresh(client, record);
    return { accessToken: access.accessToken, expiresAt: access.expiresAt, grantedServices: access.grantedServices };
  }

  /** The cached access token, when it came from this record's refresh token and is not about to expire. */
  private usable(record: GoogleAccountRecord): CachedAccess | undefined {
    const cached = this.cached;
    if (!cached || cached.refreshToken !== record.refreshToken) return undefined;
    return cached.expiresAt - this.now() < GOOGLE_REFRESH_MARGIN_MS ? undefined : cached;
  }

  private async forceRefresh(client: GoogleOAuthClient, record: GoogleAccountRecord, rejectedToken: string | undefined): Promise<CachedAccess> {
    // Someone else already replaced the rejected token.
    const cached = this.cached;
    if (rejectedToken !== undefined && cached && cached.refreshToken === record.refreshToken && cached.accessToken !== rejectedToken) return cached;
    // Even a fresh token Google rejected gets one real refresh: only `invalid_grant` proves the sign-in is gone. The caller
    // retries a bounded number of times, so this cannot loop.
    return await this.refresh(client, record);
  }

  /**
   * Called before the user consents to `services` again. Google keeps what an earlier grant allowed, so when the new choice
   * is narrower the old grant is revoked first (best effort). The record then asks for a new sign-in, which is what a
   * cancelled consent leaves behind.
   */
  async releaseNarrowedGrant(services: readonly GoogleService[]): Promise<void> {
    const record = await this.load().catch(() => undefined);
    if (!record?.refreshToken || scopesBeyondServices(record.scope, services).length === 0) return;
    try {
      await this.options.broker.revoke(record.refreshToken);
    } catch (error) {
      logAgentd("google revoke before narrowing failed", { errorName: error instanceof Error ? error.name : "unknown" });
    }
    // The card then offers "connect again" with the new choice, and says why the sign-in has to be redone.
    await this.markNeedsReauth({ ...record, requestedServices: [...services] }, "servicesChanged");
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
    this.cached = undefined;
  }

  private get label(): string {
    return this.id === "gmail" ? "Gmail" : "Google";
  }

  private refresh(client: GoogleOAuthClient, record: GoogleAccountRecord): Promise<CachedAccess> {
    this.refreshing ??= this.refreshOnce(client, record).finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }

  private async refreshOnce(client: GoogleOAuthClient, record: GoogleAccountRecord): Promise<CachedAccess> {
    let refreshed;
    try {
      refreshed = await this.options.broker.refresh(client, record.refreshToken as string);
    } catch (error) {
      if (error instanceof GoogleInvalidGrantError) {
        await this.markNeedsReauth(record);
        throw new GoogleAccessError("needsReauth", `${this.label} needs to be connected again.`);
      }
      if (error instanceof GoogleInvalidClientError) {
        await this.markNeedsReauth(record, "clientRejected");
        throw new GoogleAccessError("needsReauth", `Google no longer accepts the OAuth client ${this.label} was connected with.`);
      }
      throw new GoogleAccessError("refreshFailed", errorText(error));
    }
    const refreshToken = refreshed.refreshToken ?? (record.refreshToken as string);
    const next: GoogleAccountRecord = {
      ...record,
      refreshToken,
      ...(refreshed.scope ? { scope: refreshed.scope, grantedServices: this.grantedFor(refreshed.scope, record.requestedServices) } : {}),
    };
    // Google usually answers a refresh with a new access token only; the record changes when the refresh token rotated
    // or the scope did. An old record that still carries an access token is rewritten without it.
    if (refreshToken !== record.refreshToken || next.scope !== record.scope || record.accessToken !== undefined || record.expiresAt !== undefined) {
      const { accessToken: _access, expiresAt: _expires, ...stored } = next;
      try {
        await this.options.secrets().write(JSON.stringify(stored));
      } catch (error) {
        throw new GoogleAccessError("refreshFailed", `Could not save the refreshed Google sign-in: ${errorText(error)}`);
      }
    }
    const access: CachedAccess = { accessToken: refreshed.accessToken, expiresAt: refreshed.expiresAt, refreshToken, grantedServices: next.grantedServices };
    this.cached = access;
    return access;
  }

  /** What the response's scope grants among the services asked for in this sign-in, within this account's services. */
  private grantedFor(scope: string, requested: readonly GoogleService[]): GoogleService[] {
    const allowed = this.services;
    return grantedServicesFromScope(scope).filter((service) => requested.includes(service) && (!allowed || allowed.includes(service)));
  }

  /** Drops the tokens and keeps the account's name and choices, so the card can offer "connect again". */
  private async markNeedsReauth(record: GoogleAccountRecord, reason?: NeedsReauthReason): Promise<void> {
    const { refreshToken: _refresh, accessToken: _access, expiresAt: _expires, ...rest } = record;
    this.cached = undefined;
    await this.options.secrets().write(JSON.stringify({ ...rest, needsReauth: true, ...(reason ? { needsReauthReason: reason } : {}) } satisfies GoogleAccountRecord));
    this.options.onChange?.();
  }
}


function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
