/** Connected accounts (`PickySettingsOAuthProviderRow`, `PickyOAuthAccountViews`, `PickyUsageLimitsPresentation`). */
import { t } from "../../../i18n";
import type { TextTone } from "../../components/cards";
import type { StatusTone } from "../../components/states";

export const LOGIN_PROVIDERS = ["openai-codex", "anthropic", "google-ai-ultra"] as const;
export type LoginProvider = (typeof LOGIN_PROVIDERS)[number];
export type LoginMethod = "browser" | "deviceCode";

export interface ProviderInfo {
  titleKey: string;
  subtitleKey: string;
  offersCode: boolean;
  /** Google reports no usage for its plan. */
  readsLimits: boolean;
  /** What the plan asks the user to know, always shown. */
  notes: readonly { textKey: string; link?: { titleKey: string; url: string } }[];
}
export const PROVIDER: Record<LoginProvider, ProviderInfo> = {
  "openai-codex": { titleKey: "settings.oauth.provider.openai.title", subtitleKey: "settings.oauth.provider.openai.subtitle", offersCode: true, readsLimits: true, notes: [] },
  anthropic: { titleKey: "settings.oauth.provider.anthropic.title", subtitleKey: "settings.oauth.provider.anthropic.subtitle", offersCode: false, readsLimits: true, notes: [] },
  "google-ai-ultra": {
    titleKey: "settings.oauth.provider.googleAiUltra.title", subtitleKey: "settings.oauth.provider.googleAiUltra.subtitle", offersCode: false, readsLimits: false,
    notes: [
      { textKey: "settings.oauth.googleAiUltra.terms", link: { titleKey: "settings.oauth.googleAiUltra.terms.link", url: "https://ai.google.dev/gemini-api/terms#unpaid-services" } },
      { textKey: "settings.oauth.googleAiUltra.signInExpiry" },
      { textKey: "settings.oauth.googleAiUltra.allowance" },
    ],
  },
};

export interface LimitWindow {
  usedPercent: number;
  resetsAt?: number;
}
export interface AccountLimits {
  plan?: string;
  needsLogin: boolean;
  session?: LimitWindow;
  weekly?: LimitWindow;
  models?: readonly (LimitWindow & { model: string })[];
}
export interface Account {
  id: string;
  /** What the provider calls it, usually an email. */
  label?: string;
  /** What the user calls it. */
  name?: string;
  /** Its sign-in was copied from the Pi CLI and not made again since. */
  isImportedFromPi?: boolean;
  isActive: boolean;
  limits?: AccountLimits;
}

export type LoginStatus =
  | { kind: "unknown" | "checking" | "notConfigured" | "signingOut" }
  | { kind: "configured"; source?: string }
  | { kind: "signingIn"; method: LoginMethod; code?: { userCode: string; url: string } }
  | { kind: "failed"; message: string };
export type LoginNotice = { kind: "switched" | "alreadyConnected"; name: string } | { kind: "failed"; message: string };

export interface ProviderState {
  status: LoginStatus;
  accounts: readonly Account[];
  notice?: LoginNotice;
  /** A switch that has not been answered. */
  switchingTo?: string;
}
export interface AccountsState {
  providers: Readonly<Partial<Record<LoginProvider, ProviderState>>>;
  /** Whether limits read as what is left or what is used. */
  limitsShow: "remaining" | "used";
}
export const NO_PROVIDER_STATE: ProviderState = { status: { kind: "unknown" }, accounts: [] };

/** The user's name for an account, else the provider's, else its place in the list. */
export function accountName(accounts: readonly Account[], id: string): string {
  const index = accounts.findIndex((account) => account.id === id);
  const account = accounts[index];
  return account ? account.name || account.label || t("settings.oauth.account.numbered", index + 1) : "";
}
/** What the name field shows while it is empty. */
export const namePlaceholder = (accounts: readonly Account[], id: string): string => {
  const index = accounts.findIndex((account) => account.id === id);
  return accounts[index]?.label ?? t("settings.oauth.account.numbered", index + 1);
};

/** A status check leaves listed accounts usable; without any, the buttons wait for the answer. */
export const isProviderBusy = ({ status, accounts }: ProviderState): boolean => status.kind === "signingIn" || status.kind === "signingOut" || (status.kind === "checking" && accounts.length === 0);

export function statusWord(status: LoginStatus): { text: string; tone: TextTone } {
  switch (status.kind) {
    case "unknown":
    case "checking": return { text: t("settings.oauth.status.checking"), tone: "tertiary" };
    case "notConfigured": return { text: t("settings.oauth.status.notConfigured"), tone: "tertiary" };
    case "configured": return { text: t("settings.oauth.status.configured", status.source || t("settings.oauth.status.stored")), tone: "success" };
    case "signingIn":
      if (status.code) return { text: t("settings.oauth.status.waitingForCode"), tone: "action" };
      return { text: status.method === "deviceCode" ? t("settings.oauth.status.preparingCode") : t("settings.oauth.status.signingIn"), tone: "action" };
    case "signingOut": return { text: t("settings.oauth.status.signingOut"), tone: "secondary" };
    case "failed": return { text: t("settings.oauth.status.failed"), tone: "danger" };
  }
}

export type ProviderAction = "cancel" | "addWithCode" | "add" | "reconnect" | "disconnect" | "signInWithCode" | "signIn";

/** The buttons at the end of a provider's row, in order. */
export function providerActions(provider: LoginProvider, { status, accounts }: ProviderState): ProviderAction[] {
  const { offersCode } = PROVIDER[provider];
  if (status.kind === "signingIn") return ["cancel"];
  if (accounts.length > 0) return offersCode ? ["addWithCode", "add"] : ["add"];
  // A sign-in that is no listed account: an API key, or a daemon that keeps a single one.
  if (status.kind === "configured") return ["reconnect", "disconnect"];
  return offersCode ? ["signInWithCode", "signIn"] : ["signIn"];
}

const remaining = (window: LimitWindow): number => Math.round(Math.max(0, Math.min(100, 100 - window.usedPercent)));
const isSpent = (limits: AccountLimits | undefined): boolean => limits?.session !== undefined && remaining(limits.session) === 0;

/** What the last action did, and what to know before the next one. */
export function providerNotices({ status, accounts, notice }: ProviderState): { tone: StatusTone; text: string }[] {
  const lines: { tone: StatusTone; text: string }[] = [];
  if (status.kind === "signingIn" && accounts.length > 0 && status.method !== "deviceCode") lines.push({ tone: "neutral", text: t("settings.oauth.account.browserHint") });
  if (notice?.kind === "switched") lines.push({ tone: "success", text: t("settings.oauth.account.switched", notice.name) });
  if (notice?.kind === "alreadyConnected") lines.push({ tone: "neutral", text: t("settings.oauth.account.alreadyConnected", notice.name) });
  if (notice?.kind === "failed") lines.push({ tone: "error", text: notice.message });
  if (accounts.length > 1 && isSpent(accounts.find(({ isActive }) => isActive)?.limits)) lines.push({ tone: "warning", text: t("settings.oauth.account.limitReached") });
  return lines;
}

export interface AccountRow {
  /** With one account there is nothing to choose. */
  showsChoice: boolean;
  showsInUse: boolean;
  needsLogin: boolean;
  /** Always for a provider Picky cannot check. */
  showsSignInAgain: boolean;
  canSwitch: boolean;
}
export function accountRow(provider: LoginProvider, account: Account, state: ProviderState): AccountRow {
  const needsLogin = account.limits?.needsLogin === true;
  const hasOthers = state.accounts.length > 1;
  return {
    showsChoice: hasOthers, showsInUse: account.isActive && hasOthers, needsLogin, showsSignInAgain: needsLogin || !PROVIDER[provider].readsLimits,
    canSwitch: !account.isActive && !needsLogin && state.switchingTo === undefined && !isProviderBusy(state),
  };
}

/** The question before a sign-in is removed. */
export function signOutQuestion(accounts: readonly Account[], id: string | undefined): { title: string; message: string } {
  const account = accounts.find((item) => item.id === id);
  if (!account) return { title: t("settings.oauth.disconnect.confirmation.title"), message: t("settings.oauth.disconnect.confirmation.message") };
  return {
    title: t("settings.oauth.disconnect.confirmation.account.title", accountName(accounts, account.id)),
    message: account.isActive && accounts.length > 1 ? t("settings.oauth.disconnect.confirmation.nextAccount") : t("settings.oauth.disconnect.confirmation.message"),
  };
}

// MARK: Limits

export interface Meter {
  title: string;
  /** Of the bar that is filled. */
  percent: number;
  text: string;
  tone: "normal" | "warning" | "danger";
}
function meter(title: string, window: LimitWindow, shows: AccountsState["limitsShow"]): Meter {
  const left = remaining(window);
  const percent = shows === "remaining" ? left : 100 - left;
  return { title, percent, text: shows === "remaining" ? t("usageLimits.remaining", percent) : t("usageLimits.used", percent), tone: left <= 10 ? "danger" : left <= 30 ? "warning" : "normal" };
}
export function meters({ session, weekly, models = [] }: AccountLimits, shows: AccountsState["limitsShow"]): Meter[] {
  if (!session && !weekly) return [];
  return [
    ...(session ? [meter(t("usageLimits.session"), session, shows)] : []),
    ...(weekly ? [meter(t("usageLimits.weekly"), weekly, shows)] : []),
    ...models.map((window) => meter(t("usageLimits.model.weekly", window.model), window, shows)),
  ];
}

/** When a used-up session starts over. */
export function resetText(limits: AccountLimits | undefined, now: number): string | undefined {
  if (!limits?.session || !isSpent(limits)) return undefined;
  const { resetsAt } = limits.session;
  if (resetsAt === undefined) return t("usageLimits.reset.unknown");
  const total = Math.max(1, Math.ceil((resetsAt - now) / 60_000));
  const [days, hours, minutes] = [Math.floor(total / 1_440), Math.floor((total % 1_440) / 60), total % 60];
  let left: string;
  if (days > 0) left = hours > 0 ? t("usageLimits.duration.daysHours", days, hours) : t("usageLimits.duration.days", days);
  else if (hours > 0) left = minutes > 0 ? t("usageLimits.duration.hoursMinutes", hours, minutes) : t("usageLimits.duration.hours", hours);
  else left = t("usageLimits.duration.minutes", minutes);
  return t("usageLimits.reset.in", left);
}
