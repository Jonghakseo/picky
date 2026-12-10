import type { Command } from "commander";
import type { EventEnvelope } from "../protocol.js";
import type { UsageLimitsSnapshot } from "../features/usage-limits/schema.js";
import { formatAlarmTime } from "./alarm-time.js";
import { printResult, type CliDeps } from "./cli-deps.js";
import { PickyCliServerError } from "./ws-client.js";

/** `picky usage`, `picky account-list`, and `picky account-switch`: plan limits and the provider sign-ins Picky keeps. */

const PROVIDERS = ["anthropic", "openai-codex", "google-ai-ultra"] as const;
type ProviderId = (typeof PROVIDERS)[number];
type PiOAuthStatus = Extract<EventEnvelope, { type: "piOAuthStatus" }>;
type PiOAuthAccount = NonNullable<PiOAuthStatus["accounts"]>[number];
type UsageWindow = { usedPercent: number; resetsAt: string | null } | null;

const PROVIDER_ALIASES: Record<string, ProviderId> = {
  anthropic: "anthropic",
  claude: "anthropic",
  "openai-codex": "openai-codex",
  chatgpt: "openai-codex",
  openai: "openai-codex",
  codex: "openai-codex",
  "google-ai-ultra": "google-ai-ultra",
  google: "google-ai-ultra",
  gemini: "google-ai-ultra",
  ultra: "google-ai-ultra",
};

export function parseProvider(raw: string): ProviderId | undefined {
  return PROVIDER_ALIASES[raw.trim().toLowerCase()];
}

/** The account `raw` names: its id, or its name or label ignoring case. Several matches by name or label are ambiguous. */
export function findAccount(raw: string, accounts: readonly PiOAuthAccount[]): { kind: "found"; account: PiOAuthAccount } | { kind: "none" | "ambiguous" } {
  const byId = accounts.find((account) => account.id === raw);
  if (byId) return { kind: "found", account: byId };
  const wanted = raw.trim().toLowerCase();
  const matches = accounts.filter((account) => account.name?.trim().toLowerCase() === wanted || account.label?.trim().toLowerCase() === wanted);
  if (matches.length === 1) return { kind: "found", account: matches[0]! };
  return { kind: matches.length === 0 ? "none" : "ambiguous" };
}

function accountName(account: PiOAuthAccount): string {
  return account.name ?? account.label ?? account.id;
}

function accountLine(provider: string, account: PiOAuthAccount): string {
  return `${provider}\t${account.id}\t${accountName(account)}${account.active ? "\t(in use)" : ""}`;
}

function windowText(name: string, window: UsageWindow, now: Date): string | undefined {
  if (!window) return undefined;
  const left = Math.max(0, Math.round(100 - window.usedPercent));
  return `${name} ${left}% left${window.resetsAt ? ` (resets ${formatAlarmTime(window.resetsAt, now)})` : ""}`;
}

const NO_PROVIDER = "No subscribed provider. Sign in to Claude or ChatGPT in Picky's settings to see plan limits.";

/** Per provider: the plan, the session and weekly windows as percent left, per-model windows, then the other stored accounts. */
export function formatUsage(snapshot: UsageLimitsSnapshot, now: Date): string[] {
  const lines = snapshot.providers.flatMap((provider) => [
    ...providerLines(provider, now),
    ...(snapshot.accounts ?? []).filter((account) => account.provider === provider.provider && !account.active).map((account) => otherAccountLine(account, now)),
  ]);
  return lines.length > 0 ? lines : [NO_PROVIDER];
}

function providerLines(provider: UsageLimitsSnapshot["providers"][number], now: Date): string[] {
  const lines = [`${provider.provider}${provider.plan ? `\t${provider.plan}` : ""}`];
  const windows = [windowText("session", provider.session, now), windowText("weekly", provider.weekly, now)].filter(Boolean);
  if (windows.length > 0) lines.push(`  ${windows.join("  ")}`);
  for (const model of provider.models ?? []) lines.push(`  ${windowText(`${model.model} weekly`, model, now)}`);
  if (provider.resets && provider.resets.available > 0) lines.push(`  resets available: ${provider.resets.available}`);
  if (provider.errorMessage) lines.push(`  last check failed: ${provider.errorMessage}`);
  return lines;
}

function otherAccountLine(account: NonNullable<UsageLimitsSnapshot["accounts"]>[number], now: Date): string {
  const name = account.name ?? account.label ?? account.accountId;
  const state = account.needsLogin
    ? "sign-in expired"
    : [windowText("session", account.session, now), windowText("weekly", account.weekly, now)].filter(Boolean).join("  ") || "no limits known";
  return `  other account ${account.accountId}\t${name}${account.plan ? `\t${account.plan}` : ""}\t${state}`;
}

async function fetchStatus(deps: CliDeps, providerId: ProviderId): Promise<PiOAuthStatus> {
  return await deps.send({ type: "getPiOAuthStatus", providerId }, (event, commandId) => (event.type === "piOAuthStatus" && event.requestId === commandId ? event : null), { timeoutMs: 30_000 });
}

export function registerAccountCommands(program: Command, deps: CliDeps): void {
  program
    .command("usage")
    .description("Show how much of each subscription plan's limits is left: the session and weekly windows, per-model windows, and the other stored accounts.")
    .option("--refresh", "Ask the providers again instead of reusing a check from the last few minutes")
    .option("--json", "Emit { schemaVersion: 1, checkedAt, providers, accounts } to stdout")
    .action(async (options: { refresh?: boolean; json?: boolean }) => {
      await deps.run(async () => {
        const result = await deps.send(
          { type: "getUsageLimits", ...(options.refresh ? { force: true } : {}) },
          (event, commandId) => (event.type === "usageLimitsResult" && event.commandId === commandId ? event : null),
          { timeoutMs: 30_000 },
        );
        if (!result.ok || !result.snapshot) throw new PickyCliServerError("usage_limits_failed", result.errorMessage ?? "Could not read the plan limits");
        printResult(deps, options.json, result.snapshot, formatUsage(result.snapshot, deps.now()));
      });
    });

  program
    .command("account-list")
    .description("List the Claude, ChatGPT, and Google AI Ultra sign-ins Picky keeps, and which one of each is in use.")
    .option("--json", "Emit { schemaVersion: 1, providers: [{ provider, configured, accounts }] } to stdout")
    .addHelpText("after", `
Output: "<provider>\\t<account id>\\t<name or label>", and "\\t(in use)" for the account in use.
`)
    .action(async (options: { json?: boolean }) => {
      await deps.run(async () => {
        const statuses = await Promise.all(PROVIDERS.map((provider) => fetchStatus(deps, provider)));
        const providers = statuses.map((status) => ({ provider: status.providerId, configured: status.configured, accounts: status.accounts ?? [] }));
        const lines = providers.flatMap((provider) => provider.accounts.length > 0 ? provider.accounts.map((account) => accountLine(provider.provider, account)) : [`${provider.provider}\t(not signed in)`]);
        printResult(deps, options.json, { providers }, lines);
      });
    });

  program
    .command("account-switch <provider> <account>")
    .description("Choose which stored sign-in of a provider Picky uses everywhere. <provider>: anthropic (claude), openai-codex (chatgpt, openai, codex), or google-ai-ultra (google, gemini, ultra). <account>: its id, name, or label.")
    .option("--json", "Emit { schemaVersion: 1, provider, accountId, changed } to stdout")
    .addHelpText("after", `
Conversations in progress use the chosen account from their next request.
Accounts are added by signing in from Picky's settings; \`picky account-list\` shows them.

Examples:
  $ picky account-switch claude work@example.com
  $ picky account-switch chatgpt acct-2
`)
    .action(async (rawProvider: string, rawAccount: string, options: { json?: boolean }) => {
      await deps.run(async () => {
        const provider = parseProvider(rawProvider);
        if (!provider) deps.fail(`Unknown provider "${rawProvider}". Use anthropic (claude), openai-codex (chatgpt, openai, codex), or google-ai-ultra (google, gemini, ultra)`, 64);
        const status = await fetchStatus(deps, provider);
        const accounts = status.accounts ?? [];
        const found = findAccount(rawAccount, accounts);
        if (found.kind !== "found") {
          const list = accounts.length > 0 ? accounts.map((account) => accountLine(provider, account)).join("\n") : "(no stored accounts)";
          deps.fail(`${found.kind === "ambiguous" ? "Several accounts match" : "No account matches"} "${rawAccount}". Accounts of ${provider}:\n${list}`, 1);
        }
        const account = found.account;
        if (account.active) {
          printResult(deps, options.json, { provider, accountId: account.id, changed: false }, `${provider} already uses ${accountName(account)} (${account.id})`);
          return;
        }
        const after = await deps.send(
          { type: "switchPiOAuthAccount", providerId: provider, accountId: account.id },
          (event, commandId) => (event.type === "piOAuthStatus" && event.requestId === commandId ? event : null),
          { timeoutMs: 30_000 },
        );
        const active = (after.accounts ?? []).find((candidate) => candidate.active) ?? account;
        printResult(deps, options.json, { provider, accountId: active.id, changed: true }, `${provider} now uses ${accountName(active)} (${active.id})`);
      });
    });
}
