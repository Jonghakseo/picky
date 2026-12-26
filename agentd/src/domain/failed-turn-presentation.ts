import type { PickyMessagePresentation } from "../protocol.js";

/**
 * Pi's own wording when a prompt is refused before it reaches any model because no account can
 * authenticate: no credentials for the provider (`formatNoApiKeyFoundMessage`), an OAuth sign-in
 * that expired (`Authentication failed for ... Run '/login'`), or no usable model at all
 * (`formatNoModelSelectedMessage`). Pi throws these from `AgentSession.prompt()` before the user
 * message joins the transcript, so the request was never delivered. Pi's text tells the user to
 * run `/login`, which Picky does not offer; the app shows its own sentence, a way to connect an
 * account, and resends the original request. A provider's HTTP 401 comes after delivery and keeps
 * the provider's own message.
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
 * A model the plan does not include keeps Pi's text: "<model> is not available on the Google AI Ultra plan" says it all.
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

/**
 * Presentation for the journal entry of a failed turn. The runtime summary always stays verbatim in
 * `errorMessage` (for the CLI and older apps); a code is added only when Picky can say it better:
 * no detail at all, a sign-in problem that stopped the request before delivery, or a Google AI Ultra plan error.
 */
export function failedTurnPresentation(summary: string | undefined, provider: string | undefined): PickyMessagePresentation | undefined {
  if (!summary) return { code: "agentFailedWithoutDetail" };
  if (isProviderAuthFailure(summary)) return { code: "providerAuthRequired" };
  return googleAiUltraFailurePresentation(summary, provider);
}
