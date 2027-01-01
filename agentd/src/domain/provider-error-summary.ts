import { errorExplanation } from "./error-text.js";

/**
 * Reduces a provider error string to what a user can act on: the HTTP status
 * code and the provider's own message.
 *
 * Pi reports provider failures as the raw response, for example
 * `429 {"type":"error","error":{"type":"rate_limit_error","message":"Usage credits are required for fast mode."},"request_id":"req_..."}`.
 * The JSON envelope and request id mean nothing to a user; the code and the
 * message are the only parts that explain why the request keeps failing.
 */
export interface ProviderErrorSummary {
  /** HTTP status code when the error starts with one, e.g. "429". */
  code?: string;
  message: string;
}

const MESSAGE_CHAR_LIMIT = 240;

export function summarizeProviderError(raw: string): ProviderErrorSummary {
  const trimmed = raw.trim();
  const leadingCode = /^(\d{3})(?=\D|$)/.exec(trimmed);
  const code = leadingCode?.[1];
  // The HUD shows this under the retry line, so a stack, a URL, or a response body never goes through.
  return { ...(code ? { code } : {}), message: truncate(errorExplanation(trimmed) ?? "Request failed") };
}

/** Status for a Pi auto-retry: the attempt plus the summarized cause of the failed request. */
export function autoRetryStatus(attempt: number | undefined, maxAttempts: number | undefined, rawError: string | undefined) {
  if (!attempt || !maxAttempts) return undefined;
  const error = summarizeProviderError(rawError ?? "Unknown error");
  return { attempt, maxAttempts, ...(error.code ? { errorCode: error.code } : {}), errorMessage: error.message };
}

function truncate(text: string): string {
  return text.length > MESSAGE_CHAR_LIMIT ? `${text.slice(0, MESSAGE_CHAR_LIMIT - 1)}…` : text;
}
