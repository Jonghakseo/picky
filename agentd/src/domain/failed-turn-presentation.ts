import type { PickyMessagePresentation } from "../protocol-message-presentation.js";
import { errorExplanation, withoutStackTrace } from "./error-text.js";
import { isAccountProviderId } from "./provider-names.js";

/**
 * Pi's own wording when a prompt is refused before it reaches any model because no account can
 * authenticate: no credentials for the provider (`formatNoApiKeyFoundMessage`), an OAuth sign-in
 * that expired (`Authentication failed for ... Run '/login'`), or no usable model at all
 * (`formatNoModelSelectedMessage`). Pi throws these from `AgentSession.prompt()` before the user
 * message joins the transcript, so the request was never delivered. Pi's text tells the user to
 * run `/login`, which Picky does not offer; the app shows its own sentence, a way to connect an
 * account, and resends the original request. A provider's HTTP 401 or a refused
 * token refresh comes after delivery and is `providerSignInRequired`.
 */
const PROVIDER_AUTH_FAILURE_PATTERNS = [
  /^No API key found for\b/i,
  /^Authentication failed for\b/i,
  /^No model selected\b/i,
];

export function isProviderAuthFailure(summary: string): boolean {
  const trimmed = summary.trim();
  return PROVIDER_AUTH_FAILURE_PATTERNS.some((pattern) => pattern.test(trimmed));
}

/**
 * Pi's wording for the Google AI Ultra plan's errors (`pi-ai` `api/google-interactions-errors.js` and
 * `auth/oauth/google-ai-ultra.js`, 1.12.0). Each ends in a hint written for Pi's terminal (sign in again, a Gemini API key),
 * so the app says what to do in Picky and keeps Pi's text, which holds Google's own message and reset time, as detail.
 * A model the plan does not include is a plain `modelUnavailable` with Pi's sentence as the explanation.
 * A pattern with `needsProvider` does not name the plan, so it counts only when the plan's own request failed: any
 * provider can write "Please sign in again."
 */
const GOOGLE_AI_ULTRA_PROVIDER = "google-ai-ultra";
const GOOGLE_AI_ULTRA_FAILURES: ReadonlyArray<{ pattern: RegExp; code: GoogleAiUltraFailureCode; needsProvider?: true }> = [
  { pattern: /does not have an eligible Google AI Ultra plan/i, code: "googleAiUltraNotEligible" },
  { pattern: /Google AI Ultra plan is currently unavailable in Pi/i, code: "googleAiUltraUnavailable" },
  { pattern: /Google AI Ultra plan sign-in is no longer valid/i, code: "googleAiUltraSignInRequired" },
  { pattern: /\bPlease sign in again\.$/i, code: "googleAiUltraSignInRequired", needsProvider: true },
  { pattern: /Monthly Google AI Ultra allowance reached|reached your monthly Google AI Ultra allowance/i, code: "googleAiUltraAllowanceReached" },
];

type GoogleAiUltraFailureCode = "googleAiUltraNotEligible" | "googleAiUltraUnavailable" | "googleAiUltraSignInRequired" | "googleAiUltraAllowanceReached";

/** Picky's presentation for a failed request on the Google AI Ultra plan, or `undefined` for any other failure. `provider` is the failed request's, when known. */
export function googleAiUltraFailurePresentation(summary: string, provider: string | undefined): PickyMessagePresentation | undefined {
  const detail = summary.trim();
  const match = GOOGLE_AI_ULTRA_FAILURES.find((failure) => (!failure.needsProvider || provider === GOOGLE_AI_ULTRA_PROVIDER) && failure.pattern.test(detail));
  return match ? { code: match.code, params: { detail } } : undefined;
}

/** The stored sign-in that was in use when a request failed (`runtime/provider-account-store.ts`). */
export interface FailedAccount {
  id: string;
  /** What the user calls it: the name they gave it, or its email address. */
  label?: string;
}

/** Where a failure came from, as far as the runtime knows. */
export interface FailureOrigin {
  /** Pi provider id of the model whose request failed. */
  provider?: string | undefined;
  account?: FailedAccount | undefined;
}

export type RequestFailureReason = Extract<PickyMessagePresentation, { code: "requestFailed" }>["params"]["reason"];

/**
 * The one place that turns a failure into what the user reads, for the main agent, Pickles, and Tasks. Every failure gets a
 * code, so no surface has to fall back to the raw text: the sign-in that has to be renewed, a cause the user can act on, or
 * `unknown`. The raw text (without credentials) stays beside it for the CLI, for error matching, and for "Show details".
 */
export function failedTurnPresentation(summary: string | undefined, origin: FailureOrigin = {}): PickyMessagePresentation {
  const text = summary?.trim() ?? "";
  if (!text || GENERIC_FAILURES.has(text)) return { code: "agentFailedWithoutDetail" };
  if (isProviderAuthFailure(text)) return { code: "providerAuthRequired" };
  const ultra = googleAiUltraFailurePresentation(text, origin.provider);
  if (ultra) {
    return ultra.code === "googleAiUltraSignInRequired" && origin.account
      ? { code: ultra.code, params: { ...ultra.params, ...accountParams(origin.account) } }
      : ultra;
  }
  const signIn = requiredSignIn(text, origin.provider);
  if (signIn) return { code: "providerSignInRequired", params: { ...signIn, ...accountParams(origin.account) } };
  const reason = requestFailureReason(text);
  const explanation = EXPLAINED_REASONS.has(reason) ? errorExplanation(text) : undefined;
  return { code: "requestFailed", params: { reason, ...(explanation ? { explanation } : {}) } };
}

/** The provider a failure names itself, for a failure that reached Picky without one. */
export function failedProviderOf(summary: string | undefined, provider: string | undefined): string | undefined {
  return provider ?? OAUTH_FAILURE.exec(summary?.trim() ?? "")?.[1];
}

/** Written by Picky when Pi gave no reason (`pi-event-normalizer.ts`, `runtime-event-handler.ts`). */
const GENERIC_FAILURES = new Set(["Agent error", "Agent failed", "Pi runtime error"]);

function accountParams(account: FailedAccount | undefined): { accountId?: string; accountLabel?: string } {
  return account ? { accountId: account.id, ...(account.label ? { accountLabel: account.label } : {}) } : {};
}

/**
 * Pi's `ModelsError` prefix for a failed token refresh. It carries `code: "oauth"`, but the stream keeps only its message, so
 * the prefix is the structured part that reaches Picky (`pi-contract.test.ts` holds Pi to it).
 */
const OAUTH_FAILURE = /^OAuth (?:refresh|auth derivation) failed for ([^:\s]+)/;
const NOT_CONFIGURED = /^Provider is not configured: (\S+)/;

/** A failure that only a new sign-in fixes. A refresh the provider could not be asked about is not one. */
function requiredSignIn(text: string, provider: string | undefined): { provider: string; cause: "expired" | "signedOut" } | undefined {
  const missing = NOT_CONFIGURED.exec(text)?.[1];
  if (missing) return { provider: missing, cause: "signedOut" };
  const refreshed = OAUTH_FAILURE.exec(text)?.[1];
  if (refreshed) return isRejectedRefresh(text) ? { provider: refreshed, cause: "expired" } : undefined;
  // The token was accepted for refresh but the request itself was refused: a revoked sign-in. Only for providers whose
  // accounts are sign-ins; a wrong API key is not fixed by one.
  if (!provider || !isAccountProviderId(provider) || /api[ -]key/i.test(text)) return undefined;
  const status = httpStatus(text);
  if (status === 401 || ((status === undefined || status === 403) && REVOKED_ACCESS.test(text))) return { provider, cause: "expired" };
  return undefined;
}

/** OAuth error codes (RFC 6749 and the providers' own) that say the stored grant is gone. */
const REJECTED_GRANT = /\b(?:invalid_grant|unauthorized_client|invalid_refresh_token|refresh_token_(?:expired|reused|revoked|invalidated|not_found)|token_(?:expired|revoked|invalidated)|app_session_terminated)\b/i;

/**
 * The provider refused to renew the stored sign-in, as opposed to a refresh that did not get an answer or hit a limit.
 * The status decides first: a gateway's 502 page or a Wi-Fi login page can say "unauthorized" about itself. A 400 counts
 * only with a grant error code, since a provider also answers 400 for a request it cannot handle right now.
 */
export function isRejectedRefresh(text: string): boolean {
  const message = withoutStackTrace(text);
  if (/returned invalid JSON|response missing fields/i.test(message)) return false;
  const status = httpStatus(message);
  if (status === 401) return true;
  if (status === 403) return REJECTED_GRANT.test(message) || /refresh unauthorized/i.test(message);
  return (status === undefined || status === 400) && REJECTED_GRANT.test(message);
}

/** A provider's words for an access token it stopped accepting, when Pi kept only the message (ChatGPT's stream). */
const REVOKED_ACCESS = /\b(?:oauth|authentication|access) token\b.{0,40}\b(?:invalidated|expired|revoked)\b|\btoken_(?:invalidated|expired|revoked)\b|try signing in again/i;

/** The HTTP status an error states: leading, `status=400`, `failed (401)`, `HTTP 503`, or after Pi's refresh prefix. */
function httpStatus(text: string): number | undefined {
  const message = withoutStackTrace(text).replace(/^OAuth refresh failed for [^:\s]+:\s*/, "");
  const match = /^(?:Error:\s*)?([1-5]\d{2})(?=\D|$)/.exec(message)
    ?? /\b(?:status(?: code)?|HTTP)[\s=:]+\(?([1-5]\d{2})\b/i.exec(message)
    ?? /\b(?:error|failed|refused|returned)(?:\s*\(|:\s*)([1-5]\d{2})\b/i.exec(message);
  return match ? Number(match[1]) : undefined;
}

/** Reasons whose sentence gains from the provider's own words: when a limit resets, which model is missing. */
const EXPLAINED_REASONS: ReadonlySet<RequestFailureReason> = new Set(["usageLimit", "forbidden", "modelUnavailable", "unknown"]);

/** First match wins: a 429 about used-up credits is a usage limit, and "too many tokens" with a rate limit is not a long conversation. */
const REASONS: ReadonlyArray<{ reason: RequestFailureReason; pattern: RegExp; unless?: RegExp }> = [
  { reason: "busy", pattern: /agent is already processing/i },
  // Google words a model outside the plan as a used-up quota.
  { reason: "modelUnavailable", pattern: /is not available on the .{1,40} plan/i },
  {
    reason: "contextTooLong",
    pattern: /prompt (?:is )?too long|prompt exceeds max length|request_too_large|context[_ ](?:window|length)|maximum (?:context|prompt) length|input token count.*exceeds|input is too long|reduce the length of the messages|too many tokens|token limit exceeded|exceeded model token limit/i,
    unless: /rate.?limit|too many requests|throttl/i,
  },
  {
    reason: "usageLimit",
    pattern: /usage.?limit|insufficient_quota|quota (?:is )?exceeded|exceeded your current quota|out of budget|credit balance|usage credits|available balance|billing|payment required|UsageLimitError|reached (?:your|today's) .*(?:limit|allowance)/i,
  },
  { reason: "rateLimited", pattern: /rate.?limit|too many requests|throttl|slow_down/i },
  { reason: "serverUnavailable", pattern: /overloaded|at capacity|high demand|servers? (?:is|are) (?:currently )?busy|server.?error|internal.?error|service.{0,15}unavailable|bad gateway|"type"\s*:\s*"api_error"|provider.?returned.?(?:an.?)?error|upstream/i },
  { reason: "timedOut", pattern: /timed?[ -]?out|\btimeout\b|deadline exceeded/i },
  { reason: "offline", pattern: /fetch failed|\bterminated\b|connection (?:error|lost|closed|refused|reset)|network (?:error|unavailable|request failed)|socket hang up|other side closed|websocket (?:error|closed)|stream disconnected|\b(?:ENETUNREACH|EHOSTUNREACH|ENETDOWN|ECONNREFUSED|ECONNRESET|ECONNABORTED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|EPIPE|UND_ERR_\w+)\b/i },
  { reason: "modelUnavailable", pattern: /model_not_found|not_found_error|unknown (?:model|provider)|no such model|models?\b.{0,80}\b(?:not found|does not exist|(?:not|isn't|is not) (?:available|supported))/i },
  { reason: "forbidden", pattern: /permission_error|permission[ _-]?denied|\bforbidden\b|does not have (?:access|permission)|authentication_error|unauthorized|invalid (?:x-)?api[ -]key|incorrect api key/i },
];

const STATUS_REASONS: Readonly<Record<number, RequestFailureReason>> = {
  401: "forbidden", 402: "usageLimit", 403: "forbidden", 404: "modelUnavailable", 408: "timedOut", 413: "contextTooLong", 429: "rateLimited",
};

function requestFailureReason(text: string): RequestFailureReason {
  const message = withoutStackTrace(text);
  const status = httpStatus(message);
  // Whatever a failing server or gateway writes in its page is about itself.
  if (status !== undefined && status >= 500) return "serverUnavailable";
  const match = REASONS.find(({ pattern, unless }) => pattern.test(message) && !unless?.test(message));
  // A token refresh names no model and asks no permission; such words come from a page in between.
  if (match && OAUTH_FAILURE.test(text) && (match.reason === "forbidden" || match.reason === "modelUnavailable")) return "unknown";
  if (match) return match.reason;
  if (status === undefined) return "unknown";
  return STATUS_REASONS[status] ?? "unknown";
}
