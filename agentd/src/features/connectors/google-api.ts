import { GoogleAccessError, type GoogleAccessRequest } from "./google-account.js";

/**
 * A thin Google REST client for the connector tools. The token comes from a callback and is never kept here. When Google
 * answers 401 the token is asked for again, forced fresh, and the request is sent once more.
 */

export class GoogleApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "GoogleApiError";
  }
}

export interface GoogleRequest {
  query?: Record<string, string | number | boolean | readonly string[] | undefined>;
  /** JSON body. */
  body?: unknown;
  /** A prebuilt body (multipart upload); `contentType` must go with it. */
  rawBody?: string;
  contentType?: string;
}

export class GoogleApi {
  constructor(
    private readonly getToken: (request?: GoogleAccessRequest) => Promise<string>,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  /** `T` is the part of Google's JSON reply the caller reads; the reply is not validated against it. */
  async request<T extends object = Record<string, unknown>>(method: "GET" | "POST" | "PUT" | "PATCH", url: string, request: GoogleRequest = {}): Promise<T> {
    const target = new URL(url);
    for (const [key, value] of Object.entries(request.query ?? {})) {
      if (Array.isArray(value)) for (const item of value) target.searchParams.append(key, item);
      else if (value !== undefined) target.searchParams.set(key, String(value));
    }
    let body: string | undefined;
    const headers: Record<string, string> = { accept: "application/json" };
    if (request.rawBody !== undefined) {
      body = request.rawBody;
      headers["content-type"] = request.contentType ?? "application/octet-stream";
    } else if (request.body !== undefined) {
      body = JSON.stringify(request.body);
      headers["content-type"] = "application/json";
    }
    const response = await this.sendWithRefresh(method, target, headers, body);
    const text = await response.text();
    let json: (T & { error?: { message?: unknown } }) | undefined;
    try {
      json = (text === "" ? {} : JSON.parse(text)) as T;
    } catch {
      json = undefined;
    }
    if (!response.ok) {
      const detail = typeof json?.error?.message === "string" ? json.error.message : response.statusText;
      throw new GoogleApiError(response.status, `Google API error ${response.status}: ${detail}`);
    }
    return json ?? ({} as T);
  }

  private async sendWithRefresh(method: string, target: URL, headers: Record<string, string>, body: string | undefined): Promise<Response> {
    const send = (token: string) => this.fetchImpl(target, { method, headers: { ...headers, authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body }) });
    let token = await this.getToken();
    let response = await send(token);
    // A 401 means the token was revoked or replaced behind our back. Ask for a forced refresh; a fresh token that is rejected
    // too makes the owner of the tokens end the sign-in (it throws `needsReauth`).
    for (let attempt = 0; response.status === 401 && attempt < 2; attempt += 1) {
      void response.body?.cancel().catch(() => undefined);
      token = await this.getToken({ forceRefresh: true, rejectedToken: token });
      response = await send(token);
    }
    if (response.status === 401) throw new GoogleAccessError("needsReauth", "Google no longer accepts this sign-in.");
    return response;
  }
}

/** Replies longer than this are cut, so one call cannot fill the model's context. */
export const MAX_TOOL_TEXT_CHARS = 20_000;

export function limitText(text: string, max = MAX_TOOL_TEXT_CHARS): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n[truncated: ${text.length - max} more characters]`;
}

/** A Docs, Sheets, or Drive id, from the id itself or from a link that contains `/d/<id>`. */
export function extractGoogleFileId(input: string): string {
  const trimmed = input.trim();
  const fromUrl = /\/d\/([A-Za-z0-9_-]{10,})/.exec(trimmed)?.[1];
  if (fromUrl) return fromUrl;
  if (/^[A-Za-z0-9_-]{10,}$/.test(trimmed)) return trimmed;
  throw new Error("Not a Google document id or link.");
}
