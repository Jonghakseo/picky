/** The AI accounts on client-core's topic, as the settings, the plan limits and first-run setup show them. */
import { t } from "@ui/i18n";
import type { AccountLimits as CheckedLimits, LimitsSnapshot, LimitWindow as CheckedWindow } from "@ui/hub/limits/rules";
import { accountName, LOGIN_PROVIDERS, type Account, type AccountLimits, type AccountsState, type LimitWindow, type LoginProvider, type ProviderState } from "@ui/hub/settings/model/accounts";
import type { SettingsActions } from "@ui/hub/settings/model/types";
import type { AccountFailure, AccountsTopicState, CommandFailure, CommandName, CommandArgs, ProviderAccounts } from "../../../../client-core/src/page/protocol";
import type { HubHost } from "../host";
import { copyText } from "./home";
import { limits } from "./limits";

/** `PickyPiOAuthLoginError`. */
export function accountFailureText({ kind, detail = "" }: AccountFailure): string {
  switch (kind) {
    case "timedOut": return t("settings.oauth.timedOut");
    case "disconnected": return t("settings.oauth.disconnected");
    case "invalidUrl": return t("settings.oauth.invalidURL", detail);
    case "browserNotOpened": return t("settings.oauth.browserOpenFailed", detail);
    case "browserUnavailable": return t("settings.oauth.browserUnavailable");
    case "codeUnavailable": return t("settings.oauth.deviceCodeUnavailable");
    case "codeMissing": return t("settings.oauth.deviceCodeMissing");
    case "service": return detail;
  }
}

const KINDS: Record<AccountFailure["kind"], true> = { timedOut: true, disconnected: true, invalidUrl: true, browserNotOpened: true, browserUnavailable: true, codeUnavailable: true, codeMissing: true, service: true };

/** Why an account command was refused; undefined when the user called it off. */
export function refusalText({ code, message, uncertain }: CommandFailure): string | undefined {
  if (code === "cancelled") return undefined;
  if (Object.hasOwn(KINDS, code)) return accountFailureText({ kind: code as AccountFailure["kind"], detail: message });
  if (uncertain) return t("desktop.action.uncertain");
  return code === "notConnected" ? t("desktop.hub.saveOffline") : t("desktop.action.failed", message);
}

const windowOf = ({ usedPercent, resetsAt }: CheckedWindow): LimitWindow => ({ usedPercent, ...(resetsAt === null ? {} : { resetsAt: Date.parse(resetsAt) }) });
function limitsOf(checked: CheckedLimits): AccountLimits {
  const { plan, needsLogin, session, weekly, models } = checked;
  return {
    needsLogin, ...(plan === null ? {} : { plan }), ...(session ? { session: windowOf(session) } : {}), ...(weekly ? { weekly: windowOf(weekly) } : {}),
    ...(models ? { models: models.map((window) => ({ ...windowOf(window), model: window.model })) } : {}),
  };
}

function providerState(provider: LoginProvider, { status, accounts: stored, notice, switchingTo }: ProviderAccounts, snapshot: LimitsSnapshot | undefined): ProviderState {
  const accounts = stored.map(({ id, label, name, importedFromPi, active }): Account => {
    const checked = snapshot?.accounts?.find((known) => known.provider === provider && known.accountId === id);
    return { id, isActive: active, ...(label === undefined ? {} : { label }), ...(name === undefined ? {} : { name }), ...(importedFromPi ? { isImportedFromPi: true } : {}), ...(checked ? { limits: limitsOf(checked) } : {}) };
  });
  return {
    accounts,
    status: status.kind === "failed" ? { kind: "failed", message: accountFailureText(status.failure) } : status,
    ...(notice ? { notice: notice.kind === "failed" ? { kind: "failed" as const, message: accountFailureText(notice.failure) } : { kind: notice.kind, name: accountName(accounts, notice.accountId) } } : {}),
    ...(switchingTo === undefined ? {} : { switchingTo }),
  };
}

export function accountProviders(topic: AccountsTopicState | undefined, snapshot?: LimitsSnapshot): AccountsState["providers"] {
  return topic ? Object.fromEntries(LOGIN_PROVIDERS.map((provider) => [provider, providerState(provider, topic.providers[provider], snapshot)])) : {};
}

/** What came of each is in the topic, also a refusal; the window itself says when nothing reaches client-core. */
export function accountActions(host: HubHost): SettingsActions["accounts"] {
  /** The limits belong to the accounts from before. */
  const change = async <N extends Extract<CommandName, `accounts.${string}`>>(name: N, args: CommandArgs<N>): Promise<void> => {
    if ((await host.source.command(name, args)).ok) await host.shared(limits).refresh();
  };
  return {
    refresh: () => void host.source.command("accounts.refresh", {}),
    signIn: (provider, how) => void change("accounts.signIn", { provider, ...how }),
    cancelSignIn: (provider) => void host.source.command("accounts.cancelSignIn", { provider }),
    signOut: (provider, accountId) => void change("accounts.signOut", { provider, ...(accountId === undefined ? {} : { accountId }) }),
    use: (provider, accountId) => void change("accounts.switch", { provider, accountId }),
    rename: (provider, accountId, name) => void change("accounts.rename", { provider, accountId, name }),
    copyCode: (code) => void copyText(host, code),
  };
}
