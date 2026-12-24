/**
 * Whether the temporary Cloudflare address really reaches this computer's gateway (docs/remote-pwa-implementation.md 3.1). A port of
 * `Picky/Remote/PickyEntranceReachability.swift`; `scripts/remote-access-fixture` records the Swift classifier's answers.
 *
 * `unreachable` needs Cloudflare itself to answer twice with something that is not the gateway. Whatever says neither (no DNS yet, a
 * timeout, a sign-in wall) is `unknown` and is shown as connected: not having checked must never hide a working address.
 */
import { randomBytes } from "node:crypto";

export type Reachability = { kind: "unchecked" | "reachable" | "unknown" } | { kind: "unreachable"; status: number };

/** One HTTP answer, with header names in lower case. */
export interface ReachabilityResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/**
 * What one request said. `dnsFailure` ends the check: asking again soon would only renew the system's cached "no such name", also for the
 * user's own browser.
 */
export type ReachabilityAttempt = { kind: "picky" | "dnsFailure" | "unknown" } | { kind: "notPicky"; status: number };

/** Answers of an access policy, a proxy, or a rate limit: they may be about this computer only. */
const POLICY_STATUSES: ReadonlySet<number> = new Set([401, 403, 407, 429, 451, 511]);

export function classifyResponse({ status, headers, body }: ReachabilityResponse, nonce: string): ReachabilityAttempt {
  if (headers["cf-mitigated"] !== undefined || POLICY_STATUSES.has(status)) return { kind: "unknown" };
  const json = parseObject(body);
  const isSuccess = status >= 200 && status < 300;
  if (isSuccess && json?.picky === "gateway" && json.nonce === nonce) return { kind: "picky" };
  if (isGatewayError(json, headers)) return { kind: "picky" };
  const crossedCloudflare = headers["cf-ray"] !== undefined || headers.server?.toLowerCase() === "cloudflare";
  if (!crossedCloudflare) return { kind: "unknown" };
  return isSuccess || [404, 502, 503, 504, 530].includes(status) ? { kind: "notPicky", status } : { kind: "unknown" };
}

/** A gateway from before `/api/reachability` answers with its own `notFound`: still Picky, by the headers of every gateway response. */
function isGatewayError(json: Record<string, unknown> | undefined, headers: Record<string, string>): boolean {
  const error = json?.error as { code?: unknown; message?: unknown } | null | undefined;
  return typeof error?.code === "string" && typeof error.message === "string" && headers["permissions-policy"]?.startsWith("camera=(self), microphone=(self)") === true;
}

function parseObject(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

export function classifyFailure(error: unknown): ReachabilityAttempt {
  for (let current: unknown = error; current instanceof Error; current = current.cause) {
    const { code } = current as NodeJS.ErrnoException;
    if (code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "ENODATA") return { kind: "dnsFailure" };
  }
  return { kind: "unknown" };
}

/** Before the first request: a lookup before the name exists would be remembered as "no such name" for up to a minute. */
export const REACHABILITY_INITIAL_DELAY_MS = 10_000;
export const REACHABILITY_RETRY_DELAY_MS = 5_000;
const ATTEMPTS = 3;
/** One 502 while the gateway restarts is not enough. */
const NOT_PICKY_ANSWERS_NEEDED = 2;

export interface ReachabilityCheckOptions {
  fetch?: (url: string, signal: AbortSignal) => Promise<ReachabilityResponse>;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  makeNonce?: () => string;
}

export type ReachabilityCheck = (address: string, signal: AbortSignal) => Promise<Reachability>;

export function createReachabilityCheck(options: ReachabilityCheckOptions = {}): ReachabilityCheck {
  const { fetch = fetchOnce, sleep = sleepFor, makeNonce = () => randomBytes(16).toString("hex") } = options;
  return async (address, signal) => {
    if (!/^https:\/\/[^/]/i.test(address)) return { kind: "unknown" };
    let notPicky = 0;
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      await sleep(attempt === 0 ? REACHABILITY_INITIAL_DELAY_MS : REACHABILITY_RETRY_DELAY_MS, signal);
      if (signal.aborted) return { kind: "unchecked" };
      const nonce = makeNonce();
      const url = new URL("/api/reachability", address);
      url.searchParams.set("nonce", nonce);
      const result = await fetch(url.href, signal).then((response) => classifyResponse(response, nonce), classifyFailure);
      if (signal.aborted) return { kind: "unchecked" };
      if (result.kind === "picky") return { kind: "reachable" };
      if (result.kind === "dnsFailure") return { kind: "unknown" };
      if (result.kind === "notPicky" && (notPicky += 1) >= NOT_PICKY_ANSWERS_NEEDED) return { kind: "unreachable", status: result.status };
    }
    return { kind: "unknown" };
  };
}

const REQUEST_TIMEOUT_MS = 8_000;
/** The gateway's answer is a few dozen bytes; a stranger's page is not read to its end. */
const MAX_BODY_BYTES = 64 * 1024;

/** No cookie, no cache, and a redirect is an answer in itself (some other service's sign-in page). */
export async function fetchOnce(url: string, signal: AbortSignal): Promise<ReachabilityResponse> {
  const response = await globalThis.fetch(url, { redirect: "manual", cache: "no-store", credentials: "omit", signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]) });
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Leaving the loop cancels the rest of the body.
  for await (const chunk of response.body ?? []) {
    chunks.push(chunk);
    if ((size += chunk.byteLength) >= MAX_BODY_BYTES) break;
  }
  return { status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.concat(chunks).toString("utf8") };
}

/** Resolves early when the check is given up. */
function sleepFor(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const finish = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    timer.unref();
    signal.addEventListener("abort", finish);
  });
}
