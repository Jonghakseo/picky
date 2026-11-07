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
/**
 * Google no longer knows the OAuth client (`invalid_client`, `deleted_client`, `unauthorized_client`). With a user's own Gmail
 * client this means the client or its project was deleted, so a new sign-in with the same client cannot work.
 */
export class GoogleInvalidClientError extends GoogleOAuthError {
  constructor() { super("Google no longer accepts this OAuth client."); this.name = "GoogleInvalidClientError"; }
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
    if (json.error === "invalid_client" || json.error === "deleted_client" || json.error === "unauthorized_client") throw new GoogleInvalidClientError();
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
          sendPage(req, res, 400, "invalid");
          return;
        }
        if (settled || handling) {
          sendPage(req, res, 410, "invalid");
          return;
        }
        const error = url.searchParams.get("error");
        const code = url.searchParams.get("code");
        if (error !== null || code === null) {
          sendPage(req, res, 200, "declined");
          finish(() => reject(error === "access_denied" ? new GoogleOAuthDeniedError() : new GoogleOAuthError(`Google sign-in failed (${error ?? "no code"}).`)));
          return;
        }
        handling = true;
        void options.complete(code).then((result) => {
          if (result.ok && settled) {
            options.discard(result.value);
            sendPage(req, res, 200, "failed");
          } else if (result.ok) {
            sendPage(req, res, 200, "done");
            finish(() => resolve(result.value));
          } else {
            sendPage(req, res, 200, "failed");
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

type PageLanguage = "en" | "ko";

const PAGE_TEXT: Record<"done" | "declined" | "failed" | "invalid", Record<PageLanguage, readonly [string, string]>> = {
  done: { en: ["Picky is connected.", "You can close this tab."], ko: ["Picky에 연결됐어요.", "이 탭은 닫아도 돼요."] },
  declined: { en: ["Nothing was connected.", "You can close this tab."], ko: ["연결하지 않았어요.", "이 탭은 닫아도 돼요."] },
  failed: { en: ["Picky could not finish connecting.", "Go back to Picky and try again."], ko: ["Picky에서 연결을 끝내지 못했어요.", "Picky로 돌아가 다시 시도해 주세요."] },
  invalid: { en: ["This link is not valid.", ""], ko: ["유효하지 않은 링크예요.", ""] },
};

/** The Picky wordmark, same paths as `Picky/Assets.xcassets/PickyHubBrandLogo.imageset`. */
const PICKY_LOGO_SVG = `<svg role="img" aria-label="Picky" viewBox="0 0 1940 512" xmlns="http://www.w3.org/2000/svg"><g fill="#6699FF">`
  + `<path d="M136.16,94.9h132.7c80.38,0,128.9,45.66,128.9,119.38s-48.51,119.38-128.9,119.38h-50.89v83.44h-81.81V94.9ZM260.3,266.12c34.72,0,55.17-19.02,55.17-50.89s-20.45-50.89-55.17-50.89h-43.76v101.78h43.76Z"/>`
  + `<path d="M425.51,94.9h79.17v322.21h-79.17V94.9Z"/>`
  + `<path d="M533.65,256c0-93.9,64.44-167.09,164.33-167.09,52.47,0,98.5,21.17,136.25,63.98l-48.33,50.63c-21.63-27.16-50.63-42.35-82.85-42.35-52.93,0-88.38,39.12-88.38,94.82s35.44,94.82,89.76,94.82c36.36,0,65.82-16.11,88.38-44.65l48.33,50.63c-35.9,46.03-87.92,66.28-141.77,66.28-100.34,0-165.71-70.89-165.71-167.09Z"/>`
  + `<path d="M968.86,289.6h-25.32v127.5h-79.17V94.9h79.17v124.28h25.32l75.95-124.28h92.06l-100.34,157.88,104.03,164.33h-92.98l-78.71-127.5Z"/>`
  + `<path d="M1252.86,297.89l-115.99-202.99h90.22l36.36,66.74,29.46,57.54,30.84-57.54,36.82-66.74h87.46l-115.99,202.99v119.22h-79.17v-119.22Z"/>`
  + `<path d="M1873.96,187.45c-12.19-18.42-37.01-23.48-55.43-11.29l-200.27,132.5-68.13-91.38c-13.2-17.71-38.26-21.36-55.98-8.16s-21.37,38.27-8.16,55.98l113.33,152.02,263.34-174.23c18.42-12.19,23.48-37.01,11.29-55.43Z"/>`
  + `<ellipse cx="1603.03" cy="154.08" rx="40" ry="50"/><ellipse cx="1711.47" cy="154.08" rx="40" ry="50"/>`
  + `</g></svg>`;

/** Korean when the browser ranks Korean above English, English otherwise. */
function pageLanguage(acceptLanguage: string | undefined): PageLanguage {
  let best: { language: PageLanguage; q: number } | undefined;
  for (const part of (acceptLanguage ?? "").split(",")) {
    const [tag = "", ...params] = part.trim().toLowerCase().split(";");
    const language = tag.startsWith("ko") ? "ko" : tag.startsWith("en") ? "en" : undefined;
    if (!language) continue;
    const qParam = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    const q = qParam ? Number(qParam.slice(2)) : 1;
    if (Number.isFinite(q) && q > 0 && (!best || q > best.q)) best = { language, q };
  }
  return best?.language ?? "en";
}

function sendPage(req: IncomingMessage, res: ServerResponse, status: number, kind: keyof typeof PAGE_TEXT): void {
  const language = pageLanguage(req.headers["accept-language"]);
  const [title, hint] = PAGE_TEXT[kind][language];
  const html = `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><title>Picky</title>`
    + `<meta name="color-scheme" content="light dark">`
    + `<style>body{font:16px -apple-system,system-ui,sans-serif;margin:20vh auto;max-width:28em;padding:0 1em;text-align:center}`
    + `svg{display:block;height:40px;margin:0 auto 32px}h1{font-size:26px;margin:0 0 12px}p{margin:0;opacity:.6}</style></head>`
    + `<body>${PICKY_LOGO_SVG}<h1>${title}</h1>${hint ? `<p>${hint}</p>` : ""}</body></html>`;
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-language": language }).end(html);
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

