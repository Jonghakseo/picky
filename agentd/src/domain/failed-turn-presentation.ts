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
 * Presentation for the journal entry of a failed turn. The runtime summary always stays verbatim in
 * `errorMessage` (for the CLI and older apps); a code is added only when Picky can say it better:
 * no detail at all, or a sign-in problem that stopped the request before delivery.
 */
export function failedTurnPresentation(summary: string | undefined): PickyMessagePresentation | undefined {
  if (!summary) return { code: "agentFailedWithoutDetail" };
  if (isProviderAuthFailure(summary)) return { code: "providerAuthRequired" };
  return undefined;
}
