/** Providers whose sign-ins Picky stores and can renew (`provider-accounts.ts`). Kept free of Node imports for the phone. */
export const ACCOUNT_PROVIDER_IDS = ["anthropic", "openai-codex", "google-ai-ultra"] as const;
export type AccountProviderId = (typeof ACCOUNT_PROVIDER_IDS)[number];

export function isAccountProviderId(value: string): value is AccountProviderId {
  return (ACCOUNT_PROVIDER_IDS as readonly string[]).includes(value);
}

const DISPLAY_NAMES: Readonly<Record<string, string>> = {
  anthropic: "Claude",
  "openai-codex": "ChatGPT",
  "google-ai-ultra": "Google AI Ultra",
  "github-copilot": "GitHub Copilot",
  "kimi-coding": "Kimi Code",
  xai: "xAI",
  openrouter: "OpenRouter",
};

/** The name the user knows a provider by. `PickyFailureCopy.providerName` is the same list. */
export function providerDisplayName(provider: string): string {
  return DISPLAY_NAMES[provider] ?? provider;
}
