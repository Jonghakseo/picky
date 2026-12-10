import { claudeAccountIdentity, codexAccountIdentity, googleAccountIdentity, type AccountIdentity, type AccountProviderId } from "../domain/provider-accounts.js";
import { CLAUDE_USER_AGENT, type UsageLimitsFetch } from "./usage-limits-service.js";

/** Google's OpenID Connect userinfo endpoint; the AI Ultra plan sign-in grants `openid email profile`. */
export const GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";

/**
 * Asks who a fresh sign-in belongs to, so signing in to an account Picky already stores refreshes
 * that account instead of listing it twice. ChatGPT's access token says so itself; Claude's profile
 * and Google's userinfo have to be read. Resolves `undefined` when the provider does not answer: the
 * sign-in is then kept as an account of its own. A later limits check names a Claude account; Google has no
 * limits check, so a Google account learns its identity when it is signed in again from its row.
 */
export function createAccountIdentifier(options: { fetch?: UsageLimitsFetch; timeoutMs?: number } = {}) {
  const fetch = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
  return async (provider: AccountProviderId, credential: { type: string; access?: unknown }): Promise<AccountIdentity | undefined> => {
    if (credential.type !== "oauth" || typeof credential.access !== "string") return undefined;
    if (provider === "openai-codex") return codexAccountIdentity(credential.access);
    const signal = AbortSignal.timeout(options.timeoutMs ?? 5_000);
    if (provider === "google-ai-ultra") {
      const response = await fetch(GOOGLE_USERINFO_URL, {
        headers: { Authorization: `Bearer ${credential.access}`, Accept: "application/json" },
        signal,
      });
      if (response.status < 200 || response.status >= 300) return undefined;
      return googleAccountIdentity(await response.json());
    }
    const response = await fetch("https://api.anthropic.com/api/oauth/profile", {
      headers: {
        Authorization: `Bearer ${credential.access}`,
        Accept: "application/json",
        "anthropic-beta": "oauth-2025-04-20",
        "User-Agent": CLAUDE_USER_AGENT,
      },
      signal,
    });
    if (response.status < 200 || response.status >= 300) return undefined;
    return claudeAccountIdentity(await response.json());
  };
}
