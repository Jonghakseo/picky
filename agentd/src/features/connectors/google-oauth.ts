/**
 * Google's OAuth for an installed app: a loopback redirect on 127.0.0.1, PKCE (S256), and a `state` check.
 *
 * The broker never opens a browser. It hands the authorization URL to `onAuthUrl`; the daemon forwards it to
 * the app, which opens it. It never touches storage either: `signIn` and `refresh` return token material and
 * the caller (`google-account.ts`) decides where it lives.
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { GoogleOAuthClient } from "./google-client-config.js";
import { scopesForServices } from "./google-services.js";
import type { GoogleService } from "./schema.js";

export const GOOGLE_SIGN_IN_TIMEOUT_MS = 5 * 60_000;

export interface GoogleOAuthEndpoints {
  authorize: string;
  token: string;
  revoke: string;
  userInfo: string;
}

export const GOOGLE_OAUTH_ENDPOINTS: GoogleOAuthEndpoints = {
  authorize: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  revoke: "https://oauth2.googleapis.com/revoke",
  userInfo: "https://openidconnect.googleapis.com/v1/userinfo",
};

export interface GoogleTokens {
  accessToken: string;
  /** Epoch milliseconds. */
  expiresAt: number;
  /** Space-separated scopes Google actually granted. */
  scope: string;
}

export interface GoogleSignInResult extends GoogleTokens {
  refreshToken: string;
  email?: string;
}

export class GoogleOAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GoogleOAuthError";
  }
}
export class GoogleOAuthCancelledError extends GoogleOAuthError {
  constructor() { super("Google sign-in was cancelled."); this.name = "GoogleOAuthCancelledError"; }
}
export class GoogleOAuthTimeoutError extends GoogleOAuthError {
  constructor() { super("Google sign-in was not completed in time."); this.name = "GoogleOAuthTimeoutError"; }
}
export class GoogleOAuthDeniedError extends GoogleOAuthError {
  constructor() { super("Access was declined on the Google consent page."); this.name = "GoogleOAuthDeniedError"; }
}
/** The refresh token is no longer valid (revoked, expired, or the user changed the password). The user must sign in again. */
export class GoogleInvalidGrantError extends GoogleOAuthError {
  constructor() { super("Google no longer accepts this sign-in."); this.name = "GoogleInvalidGrantError"; }
}

export interface GoogleOAuthBrokerOptions {
  endpoints?: GoogleOAuthEndpoints;
  fetch?: typeof fetch;
  now?: () => number;
  signInTimeoutMs?: number;
}

export interface GoogleSignInRequest {
  client: GoogleOAuthClient;
  services: readonly GoogleService[];
  /** Aborting ends the sign-in with `GoogleOAuthCancelledError`. */
  signal?: AbortSignal;
  /** Called once the loopback server listens. The URL is what the user opens in a browser. */
  onAuthUrl(url: string): void;
}

export class GoogleOAuthBroker {
  private readonly endpoints: GoogleOAuthEndpoints;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly signInTimeoutMs: number;

  constructor(options: GoogleOAuthBrokerOptions = {}) {
    this.endpoints = options.endpoints ?? GOOGLE_OAUTH_ENDPOINTS;
    this.fetchImpl = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.signInTimeoutMs = options.signInTimeoutMs ?? GOOGLE_SIGN_IN_TIMEOUT_MS;
  }

  async signIn(request: GoogleSignInRequest): Promise<GoogleSignInResult> {
    if (request.signal?.aborted) throw new GoogleOAuthCancelledError();
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const state = randomBytes(24).toString("base64url");

    const loopback = await listenOnLoopback();
    const redirectUri = `http://127.0.0.1:${loopback.port}/callback`;
    try {
      const url = new URL(this.endpoints.authorize);
      url.search = new URLSearchParams({
        client_id: request.client.clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: scopesForServices(request.services).join(" "),
        code_challenge: challenge,
        code_challenge_method: "S256",
        state,
        access_type: "offline",
        // No `include_granted_scopes`: Google would fold earlier grants into the answer, and "Change items" could never narrow a connection.
        prompt: "consent",
      }).toString();
      const code = await loopback.waitForCode({
        state,
        timeoutMs: this.signInTimeoutMs,
        signal: request.signal,
        start: () => request.onAuthUrl(url.toString()),
        // A sign-in that timed out or was cancelled while its code was being exchanged must not leave a live grant behind.
        discard: (result) => { void this.revoke(result.refreshToken).catch(() => undefined); },
        // The consent page's browser tab waits on this answer, so the token exchange happens before it.
        complete: async (authorizationCode) => {
          try {
            return { ok: true, value: await this.exchangeCode(request.client, authorizationCode, redirectUri, verifier) };
          } catch (error) {
            return { ok: false, error };
          }
        },
      });
      return code;
    } finally {
      loopback.close();
    }
  }

  /** Throws `GoogleInvalidGrantError` when Google rejects the refresh token; any other failure is transient. */
  async refresh(client: GoogleOAuthClient, refreshToken: string): Promise<GoogleTokens & { refreshToken?: string }> {
    const body = new URLSearchParams({ client_id: client.clientId, grant_type: "refresh_token", refresh_token: refreshToken });
    if (client.clientSecret) body.set("client_secret", client.clientSecret);
    const json = await this.postToken(body);
    return {
      accessToken: requireString(json.access_token, "access_token"),
      expiresAt: this.now() + expiresInMs(json.expires_in),
      scope: typeof json.scope === "string" ? json.scope : "",
      ...(typeof json.refresh_token === "string" ? { refreshToken: json.refresh_token } : {}),
    };
  }

  /** Best effort: a token Google already forgot counts as revoked. */
  async revoke(token: string): Promise<void> {
    const response = await this.fetchImpl(this.endpoints.revoke, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }),
    });
    if (response.ok) return;
    const json = await response.json().catch(() => ({})) as { error?: unknown };
    if (json.error === "invalid_token") return;
    throw new GoogleOAuthError(`Google could not revoke the token (HTTP ${response.status}).`);
  }

  private async exchangeCode(client: GoogleOAuthClient, code: string, redirectUri: string, verifier: string): Promise<GoogleSignInResult> {
    const body = new URLSearchParams({
      client_id: client.clientId,
      code,
      code_verifier: verifier,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
    });
    if (client.clientSecret) body.set("client_secret", client.clientSecret);
    const json = await this.postToken(body);
    const accessToken = requireString(json.access_token, "access_token");
    const refreshToken = typeof json.refresh_token === "string" ? json.refresh_token : undefined;
    if (!refreshToken) throw new GoogleOAuthError("Google did not return a refresh token.");
    const email = emailFromIdToken(json.id_token) ?? await this.fetchEmail(accessToken);
    return {
      accessToken,
      refreshToken,
      expiresAt: this.now() + expiresInMs(json.expires_in),
      scope: typeof json.scope === "string" ? json.scope : "",
      ...(email ? { email } : {}),
    };
  }

  private async postToken(body: URLSearchParams): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await this.fetchImpl(this.endpoints.token, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
      });
    } catch (error) {
      throw new GoogleOAuthError(`Could not reach Google: ${error instanceof Error ? error.message : String(error)}`);
    }
    const json = await response.json().catch(() => ({})) as Record<string, unknown>;
    if (response.ok) return json;
    if (json.error === "invalid_grant") throw new GoogleInvalidGrantError();
    // `error` is a short code ("invalid_client"); the description can name the request, so only the code is surfaced.
    throw new GoogleOAuthError(`Google rejected the request (${typeof json.error === "string" ? json.error : `HTTP ${response.status}`}).`);
  }

  private async fetchEmail(accessToken: string): Promise<string | undefined> {
    try {
      const response = await this.fetchImpl(this.endpoints.userInfo, { headers: { authorization: `Bearer ${accessToken}` } });
      if (!response.ok) return undefined;
      const json = await response.json() as { email?: unknown };
      return typeof json.email === "string" ? json.email : undefined;
    } catch {
      return undefined;
    }
  }
}

type CompleteResult = { ok: true; value: GoogleSignInResult } | { ok: false; error: unknown };

interface Loopback {
  port: number;
  waitForCode(options: {
    state: string;
    timeoutMs: number;
    signal?: AbortSignal;
    start(): void;
    complete(code: string): Promise<CompleteResult>;
    /** Receives the result of an exchange that finished after the wait had already ended. */
    discard(result: GoogleSignInResult): void;
  }): Promise<GoogleSignInResult>;
  close(): void;
}

async function listenOnLoopback(): Promise<Loopback> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
  });
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    waitForCode: (options) => new Promise<GoogleSignInResult>((resolve, reject) => {
      let settled = false;
      let handling = false;
      const finish = (action: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
        action();
      };
      const timer = setTimeout(() => finish(() => reject(new GoogleOAuthTimeoutError())), options.timeoutMs);
      const onAbort = () => finish(() => reject(new GoogleOAuthCancelledError()));
      options.signal?.addEventListener("abort", onAbort, { once: true });

      server.on("request", (req: IncomingMessage, res: ServerResponse) => {
        const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
        if (req.method !== "GET" || url.pathname !== "/callback") {
          res.writeHead(404).end();
          return;
        }
        // A request with the wrong state is someone else's (a stale tab, another local program). Refuse it and keep waiting.
        if (url.searchParams.get("state") !== options.state) {
          sendPage(res, 400, "invalid");
          return;
        }
        if (settled || handling) {
          sendPage(res, 410, "invalid");
          return;
        }
        const error = url.searchParams.get("error");
        const code = url.searchParams.get("code");
        if (error !== null || code === null) {
          sendPage(res, 200, "declined");
          finish(() => reject(error === "access_denied" ? new GoogleOAuthDeniedError() : new GoogleOAuthError(`Google sign-in failed (${error ?? "no code"}).`)));
          return;
        }
        handling = true;
        void options.complete(code).then((result) => {
          if (result.ok && settled) {
            options.discard(result.value);
            sendPage(res, 200, "failed");
          } else if (result.ok) {
            sendPage(res, 200, "done");
            finish(() => resolve(result.value));
          } else {
            sendPage(res, 200, "failed");
            finish(() => reject(result.error));
          }
        });
      });
      options.start();
    }),
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}

const PAGE_TEXT = {
  done: ["Picky is connected.", "Picky에 연결됐어요.", "You can close this tab.", "이 탭은 닫아도 돼요."],
  declined: ["Nothing was connected.", "연결하지 않았어요.", "You can close this tab.", "이 탭은 닫아도 돼요."],
  failed: ["Picky could not finish connecting.", "Picky에서 연결을 끝내지 못했어요.", "Go back to Picky and try again.", "Picky로 돌아가 다시 시도해 주세요."],
  invalid: ["This link is not valid.", "유효하지 않은 링크예요.", "", ""],
} as const;

function sendPage(res: ServerResponse, status: number, kind: keyof typeof PAGE_TEXT): void {
  const [en, ko, enHint, koHint] = PAGE_TEXT[kind];
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Picky</title>`
    + `<style>body{font:16px -apple-system,system-ui,sans-serif;margin:20vh auto;max-width:28em;padding:0 1em;text-align:center}p{color:#666}</style></head>`
    + `<body><h1>${en}</h1><p>${enHint}</p><h1>${ko}</h1><p>${koHint}</p></body></html>`;
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(html);
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== "string" || value === "") throw new GoogleOAuthError(`Google's response had no ${name}.`);
  return value;
}

function expiresInMs(value: unknown): number {
  return (typeof value === "number" && Number.isFinite(value) ? value : 3600) * 1000;
}

/** The email claim of an ID token received straight from Google's token endpoint over TLS (not a token from a third party). */
function emailFromIdToken(idToken: unknown): string | undefined {
  if (typeof idToken !== "string") return undefined;
  const payload = idToken.split(".")[1];
  if (!payload) return undefined;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { email?: unknown };
    return typeof claims.email === "string" ? claims.email : undefined;
  } catch {
    return undefined;
  }
}

