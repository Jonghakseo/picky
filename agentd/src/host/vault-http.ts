import type { VaultAgentErrorCode, VaultHttpResponse, VaultTarget } from "../domain/vault.js";

/**
 * The Vault's HTTP route (docs/vault-implementation.md 6): sends the request an agent described with the credential put in the
 * item's header, and returns the answer with the value taken out of it. It runs in the Host, which holds the value only for the
 * length of the call. Nothing here logs, and every error text it builds goes through `redactVaultValue` first.
 */

export const VAULT_HTTP_TIMEOUT_MS = 60_000;
export const VAULT_HTTP_MAX_BODY_BYTES = 200 * 1024;
const REDACTED = "[redacted]";

/**
 * Headers an agent may not set: the credential's own header (named by the item), the ones that belong to the connection, the ones
 * that make a server act on another method than the one the user approved (`X-HTTP-Method-Override: DELETE` on a GET), and
 * `accept-encoding` (an encoding the Host cannot undo would bring the value back where the redaction cannot see it).
 */
const FORBIDDEN_HEADERS = new Set([
  "host", "content-length", "connection", "keep-alive", "transfer-encoding", "upgrade", "te", "trailer", "expect",
  "x-http-method-override", "x-method-override", "x-http-method", "accept-encoding",
]);

export class VaultHttpError extends Error {
  constructor(readonly code: Extract<VaultAgentErrorCode, "vaultValueMissing" | "vaultRequestFailed">, message: string) {
    super(message);
  }
}

export interface VaultHttpCall {
  method: string;
  /** Already checked against the item's target; sent as it is. */
  url: URL;
  headers?: Record<string, string> | undefined;
  body?: string | undefined;
  target: Pick<VaultTarget, "header" | "prefix">;
  /** The credential. Held for this call only. */
  value: string;
}

export interface VaultHttpOptions {
  fetch: typeof fetch;
  timeoutMs?: number;
  maxBodyBytes?: number;
}

/** What the agent asked for, without what it may not set, and with the credential in its header. */
export function buildVaultRequestHeaders(agentHeaders: Record<string, string> | undefined, target: Pick<VaultTarget, "header" | "prefix">, value: string): Headers {
  const credentialHeader = target.header.toLowerCase();
  const headers = new Headers();
  for (const [name, headerValue] of Object.entries(agentHeaders ?? {})) {
    const key = name.toLowerCase();
    if (key === credentialHeader || FORBIDDEN_HEADERS.has(key) || key.startsWith("proxy-")) continue;
    headers.set(name, headerValue);
  }
  headers.set(target.header, `${target.prefix}${value}`);
  return headers;
}

const base64 = (text: string): string => Buffer.from(text, "utf8").toString("base64");
const base64url = (text: string): string => Buffer.from(text, "utf8").toString("base64url");
const hex = (text: string): string => Buffer.from(text, "utf8").toString("hex");

/**
 * Every form the credential could come back in: as it is, with its header prefix, base64 (with and without padding, and the URL-safe
 * alphabet), hex (lower and upper case), URL-encoded, and JSON-escaped. Longest first, so `Bearer <value>` goes before `<value>`.
 */
export function vaultRedactionVariants(value: string, prefix: string): string[] {
  const secret = value.trim();
  if (secret === "") return [];
  const header = `${prefix}${secret}`;
  const variants = new Set<string>();
  for (const form of [secret, header]) {
    variants.add(form);
    variants.add(base64(form));
    variants.add(base64(form).replace(/=+$/u, ""));
    variants.add(base64url(form));
    variants.add(hex(form));
    variants.add(hex(form).toUpperCase());
    variants.add(encodeURIComponent(form));
    variants.add(JSON.stringify(form).slice(1, -1));
  }
  variants.delete("");
  return [...variants].sort((a, b) => b.length - a.length);
}

/** Replaces the credential, in every form `vaultRedactionVariants` lists, with `[redacted]`. */
export function redactVaultValue(text: string, value: string, prefix: string): string {
  let result = text;
  for (const variant of vaultRedactionVariants(value, prefix)) result = result.split(variant).join(REDACTED);
  return result;
}

/** A cut body must not end in the first part of the credential: drops the longest tail that starts one of the forms. */
function dropTrailingPartial(text: string, variants: readonly string[]): string {
  let longest = 0;
  for (const variant of variants) {
    for (let length = Math.min(variant.length - 1, text.length); length > longest; length -= 1) {
      if (text.endsWith(variant.slice(0, length))) {
        longest = length;
        break;
      }
    }
  }
  return longest > 0 ? text.slice(0, text.length - longest) : text;
}

async function readBodyWindow(response: Response, windowBytes: number): Promise<{ bytes: Uint8Array; sawMore: boolean }> {
  if (!response.body) return { bytes: new Uint8Array(), sawMore: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let sawMore = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
    if (total > windowBytes) {
      sawMore = true;
      await reader.cancel().catch(() => undefined);
      break;
    }
  }
  return { bytes: Buffer.concat(chunks), sawMore };
}

/**
 * Reads at most `maxBytes` of the body for the agent, with the credential removed. The read goes a little past the limit first
 * (the length of the longest form of the credential), so a credential that straddles the limit is still seen whole and replaced.
 */
async function readRedactedBody(response: Response, call: VaultHttpCall, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  const variants = vaultRedactionVariants(call.value, call.target.prefix);
  const margin = variants.reduce((longest, variant) => Math.max(longest, Buffer.byteLength(variant, "utf8")), 0);
  const { bytes, sawMore } = await readBodyWindow(response, maxBytes + margin);
  const truncated = sawMore || bytes.byteLength > maxBytes;
  let text = redactVaultValue(new TextDecoder("utf-8").decode(bytes), call.value, call.target.prefix);
  if (!truncated) return { text, truncated };
  const cut = Buffer.from(text, "utf8");
  if (cut.byteLength > maxBytes) text = cut.subarray(0, maxBytes).toString("utf8");
  return { text: dropTrailingPartial(text, variants), truncated };
}

function redactedHeaders(response: Response, value: string, prefix: string): Record<string, string> {
  const headers: Record<string, string> = {};
  response.headers.forEach((headerValue, name) => {
    const key = redactVaultValue(name, value, prefix);
    const text = redactVaultValue(headerValue, value, prefix);
    // The runtime lists a repeated header once per value (several `set-cookie`): keep them all, cookies on lines of their own.
    headers[key] = key in headers ? `${headers[key]}${name.toLowerCase() === "set-cookie" ? "\n" : ", "}${text}` : text;
  });
  return headers;
}

/** Why a fetch failed, in words an agent can use and without anything the value could be in. */
function failureReason(error: unknown, call: VaultHttpCall): string {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : undefined;
  const code = cause && "code" in cause && typeof cause.code === "string" ? cause.code : undefined;
  const raw = code ?? (error instanceof Error ? error.message : "unknown error");
  return redactVaultValue(raw, call.value, call.target.prefix).slice(0, 200);
}

/**
 * Sends the request. An empty credential sends nothing. A 3xx comes back as it is (`redirect: "manual"`): following it would send the
 * agent's own headers to whatever host it names. Throws `VaultHttpError` for a missing value or a request that did not complete; a
 * response of any status, 4xx and 5xx included, is a result, not an error.
 */
export async function sendVaultHttpRequest(call: VaultHttpCall, options: VaultHttpOptions): Promise<VaultHttpResponse> {
  const value = call.value.trim();
  if (value === "") throw new VaultHttpError("vaultValueMissing", "The credential's value is empty.");
  if (/[\u0000-\u0008\u000a-\u001f\u007f]/u.test(value) || /[\u0000-\u0008\u000a-\u001f\u007f]/u.test(call.target.prefix)) {
    throw new VaultHttpError("vaultRequestFailed", "The stored credential holds characters that cannot be sent in an HTTP header.");
  }
  const secretCall: VaultHttpCall = { ...call, value };
  const timeoutMs = options.timeoutMs ?? VAULT_HTTP_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  try {
    const response = await options.fetch(call.url.href, {
      method: call.method,
      headers: buildVaultRequestHeaders(call.headers, call.target, value),
      redirect: "manual",
      signal: controller.signal,
      ...(call.body !== undefined ? { body: call.body } : {}),
    });
    const body = call.method === "HEAD" ? { text: "", truncated: false } : await readRedactedBody(response, secretCall, options.maxBodyBytes ?? VAULT_HTTP_MAX_BODY_BYTES);
    return {
      status: response.status,
      statusText: redactVaultValue(response.statusText, value, call.target.prefix),
      headers: redactedHeaders(response, value, call.target.prefix),
      body: body.text,
      truncated: body.truncated,
    };
  } catch (error) {
    if (error instanceof VaultHttpError) throw error;
    if (timedOut) throw new VaultHttpError("vaultRequestFailed", `The request timed out after ${Math.round(timeoutMs / 1000)} seconds.`);
    throw new VaultHttpError("vaultRequestFailed", `The request failed: ${failureReason(error, secretCall)}`);
  } finally {
    clearTimeout(timer);
  }
}
