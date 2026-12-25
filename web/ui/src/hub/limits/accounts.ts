/** What a card says about its provider's stored accounts (`PickyUsageAccountsPresentation.swift`). */
import { t } from "../../i18n";
import type { StatusTone } from "../components/states";
import { remainingPercent, toneOf, type AccountLimits } from "./rules";

/** What the last action on an account came to. */
export type AccountNotice = { kind: "switched" } | { kind: "failed"; message: string };

export interface OtherAccount {
  account: AccountLimits;
  name: string;
  /** Offered first: the account in use is nearly out, and this one has the most of its session left. */
  isSuggested: boolean;
}
export interface CardAccounts {
  /** Undefined when the daemon lists no accounts. */
  activeName?: string;
  others: readonly OtherAccount[];
  notice?: { tone: StatusTone; message: string };
  /** No other switch now: one is under way, or the limits of the new account are still being read. */
  isSwitching: boolean;
}

/** An account with no more of its session left than this is not worth a switch. */
const SUGGESTION_MINIMUM_PERCENT = 30;

const sessionLeft = ({ session }: AccountLimits): number => (session ? remainingPercent(session) : 0);

export interface CardAccountsInput {
  accounts: readonly AccountLimits[];
  notice?: AccountNotice | undefined;
  isSwitching?: boolean;
  /** The limits are being read again, so the card may still show the account from before a switch. */
  isRefreshing?: boolean;
}

export function cardAccounts({ accounts, notice, isSwitching = false, isRefreshing = false }: CardAccountsInput): CardAccounts {
  const nameOf = (account: AccountLimits): string => account.name || account.label || t("settings.oauth.account.numbered", accounts.indexOf(account) + 1);
  const active = accounts.find((account) => account.active);
  const waiting = accounts.filter((account) => !account.active);
  const suggested = toneOf(active?.session) === "danger"
    ? waiting.filter((account) => !account.needsLogin && sessionLeft(account) > SUGGESTION_MINIMUM_PERCENT).reduce<AccountLimits | undefined>((best, account) => (best && sessionLeft(best) >= sessionLeft(account) ? best : account), undefined)
    : undefined;
  const line = noticeLine(notice, isRefreshing, Boolean(active?.session) && sessionLeft(active!) === 0 && waiting.length > 0);
  return {
    ...(active ? { activeName: nameOf(active) } : {}),
    others: waiting.map((account) => ({ account, name: nameOf(account), isSuggested: account === suggested })),
    ...(line ? { notice: line } : {}),
    isSwitching: isSwitching || (isRefreshing && notice !== undefined),
  };
}

function noticeLine(notice: AccountNotice | undefined, isRefreshing: boolean, isSpent: boolean): CardAccounts["notice"] {
  if (notice?.kind === "failed") return { tone: "error", message: notice.message };
  if (notice) return isRefreshing ? undefined : { tone: "success", message: t("usageLimits.accounts.switched") };
  return isSpent ? { tone: "warning", message: t("usageLimits.accounts.limitReached") } : undefined;
}
