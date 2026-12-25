/** What a plan limit says and how it looks (`PickyUsageLimitsModels.swift`). The answer to `getUsageLimits` is read as it comes. */
import { currentLocale, t } from "../../i18n";

/** In display order. */
export const LIMIT_PROVIDERS = ["anthropic", "openai-codex"] as const;
export type LimitProviderId = (typeof LIMIT_PROVIDERS)[number];

export const PROVIDER_FACE = {
  anthropic: { name: "Claude", logo: "ProviderClaudeLogo", statusUrl: "https://status.claude.com", usageUrl: "https://claude.ai/settings/usage" },
  "openai-codex": { name: "ChatGPT", logo: "ProviderOpenAILogo", statusUrl: "https://status.openai.com", usageUrl: "https://chatgpt.com/settings/usage?tab=overview" },
} as const satisfies Record<LimitProviderId, object>;

export interface LimitWindow {
  usedPercent: number;
  resetsAt: string | null;
}
export interface LimitResets {
  available: number;
  nextExpiresAt: string | null;
}
export interface Credits {
  balance: number | null;
  availability: "available" | "blocked" | "unknown";
}
interface Windows {
  session: LimitWindow | null;
  weekly: LimitWindow | null;
  /** Weekly shares that single models draw from. */
  models?: readonly (LimitWindow & { model: string })[] | undefined;
}
export interface ProviderLimits extends Windows {
  provider: LimitProviderId;
  plan: string | null;
  /** The last check that worked. */
  checkedAt: string | null;
  /** Why the latest check failed; the windows then hold the last known values. */
  errorMessage: string | null;
  resets: LimitResets | null;
  modelResets?: readonly (LimitResets & { model: string })[] | undefined;
  credits?: Credits | undefined;
}
/** A stored sign-in, the one in use included. */
export interface AccountLimits extends Windows {
  provider: LimitProviderId;
  accountId: string;
  label: string | null;
  name: string | null;
  active: boolean;
  plan: string | null;
  errorMessage: string | null;
  needsLogin: boolean;
}
export interface LimitsSnapshot {
  providers: readonly ProviderLimits[];
  accounts?: readonly AccountLimits[] | undefined;
}

/** Whether limits read as what is left or as what was used. Colors and warnings go by what is left either way. */
export type LimitMode = "remaining" | "used";
export type LimitTone = "normal" | "warning" | "danger" | "unknown";
export type WindowKind = "session" | "weekly";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const LENGTH: Record<WindowKind, number> = { session: 5 * HOUR, weekly: 7 * DAY };
/** A few points of slack keep the pace warning from flickering on normal bursts. */
const PACE_TOLERANCE_PERCENT = 5;

export const remainingPercent = ({ usedPercent }: LimitWindow): number => Math.round(Math.max(0, Math.min(100, 100 - usedPercent)));
/** Both views always add up to 100. */
export const shownPercent = (window: LimitWindow, mode: LimitMode): number => (mode === "remaining" ? remainingPercent(window) : 100 - remainingPercent(window));

export function valueText(window: LimitWindow | null, mode: LimitMode): string {
  if (!window) return "\u2014";
  return mode === "remaining" ? t("usageLimits.remaining", shownPercent(window, mode)) : t("usageLimits.used", shownPercent(window, mode));
}
export const shortValueText = (window: LimitWindow | null, mode: LimitMode): string => (window ? `${shownPercent(window, mode)}%` : "\u2014");

export function toneOf(window: LimitWindow | null | undefined): LimitTone {
  if (!window) return "unknown";
  const left = remainingPercent(window);
  return left <= 10 ? "danger" : left <= 30 ? "warning" : "normal";
}

export interface Pace {
  /** What would be left now if usage were spread evenly until the reset, 0 to 1. */
  expectedRemaining: number;
  /** Less is left than that, by more than the tolerance. */
  isAhead: boolean;
}
export function paceOf(window: LimitWindow | null, kind: WindowKind, now: number): Pace | undefined {
  if (!window?.resetsAt) return undefined;
  const left = Date.parse(window.resetsAt) - now;
  if (!(left > 0 && left <= LENGTH[kind])) return undefined;
  const expectedRemaining = left / LENGTH[kind];
  return { expectedRemaining, isAhead: remainingPercent(window) < expectedRemaining * 100 - PACE_TOLERANCE_PERCENT };
}
/** Where the tick stands on a bar, 0 to 1. */
export const paceMarker = ({ expectedRemaining }: Pace, mode: LimitMode): number => (mode === "remaining" ? expectedRemaining : 1 - expectedRemaining);
export function paceHelp(pace: Pace, mode: LimitMode): string {
  const percent = Math.round(paceMarker(pace, mode) * 100);
  return mode === "remaining" ? t("usageLimits.pace.help", percent) : t("usageLimits.pace.help.used", percent);
}

/** Rounded up to the minute, and at least one. */
export function durationText(until: string, now: number): string {
  const total = Math.max(1, Math.ceil((Date.parse(until) - now) / MINUTE));
  const [days, hours, minutes] = [Math.floor(total / 1_440), Math.floor((total % 1_440) / 60), total % 60];
  if (days > 0) return hours > 0 ? t("usageLimits.duration.daysHours", days, hours) : t("usageLimits.duration.days", days);
  if (hours > 0) return minutes > 0 ? t("usageLimits.duration.hoursMinutes", hours, minutes) : t("usageLimits.duration.hours", hours);
  return t("usageLimits.duration.minutes", minutes);
}
export function resetText(window: LimitWindow | null, now: number): string {
  if (!window) return t("usageLimits.noData");
  return window.resetsAt ? t("usageLimits.reset.in", durationText(window.resetsAt, now)) : t("usageLimits.reset.unknown");
}

export function resetsText(resets: LimitResets | null): string {
  if (!resets) return t("usageLimits.noData");
  return resets.available > 0 ? t("usageLimits.resets.available", resets.available) : t("usageLimits.resets.none");
}
/** When the first of the resets expires: how soon as a color, and in words. */
export function resetsDeadline(resets: LimitResets | null, now: number): { tone: "later" | "week" | "soon"; help: string } | undefined {
  if (!resets?.nextExpiresAt || resets.available <= 0) return undefined;
  const left = Date.parse(resets.nextExpiresAt) - now;
  return { tone: left <= 2 * DAY ? "soon" : left <= 7 * DAY ? "week" : "later", help: t("usageLimits.resets.expires", durationText(resets.nextExpiresAt, now)) };
}

export const isStale = ({ errorMessage }: Pick<ProviderLimits, "errorMessage">): boolean => errorMessage !== null;

export function checkedText({ checkedAt, errorMessage }: Pick<ProviderLimits, "checkedAt" | "errorMessage">, now: number): string {
  if (!checkedAt) return t("usageLimits.checked.never");
  const minutes = Math.trunc((now - Date.parse(checkedAt)) / MINUTE);
  if (errorMessage !== null) return minutes < 1 ? t("usageLimits.checked.staleJustNow") : t("usageLimits.checked.staleMinutes", minutes);
  return minutes < 1 ? t("usageLimits.checked.justNow") : t("usageLimits.checked.minutes", minutes);
}

/** Codex credits: only ChatGPT has them, and an old balance is not shown as today's. */
export function creditsText({ provider, credits: known, errorMessage }: Pick<ProviderLimits, "provider" | "credits" | "errorMessage">): { balance: string; status: string } | undefined {
  if (provider !== "openai-codex") return undefined;
  const credits = errorMessage === null ? known : undefined;
  const balance = credits?.balance ?? undefined;
  return { balance: balance === undefined ? t("usageLimits.credits.noBalance") : t("usageLimits.credits.remaining", amountText(balance)), status: creditStatus(balance, credits?.availability) };
}
/** Never more than there is: rounded down, and a trace is less than the smallest amount shown. */
function amountText(balance: number): string {
  // `roundingMode` is newer than this package's `lib`.
  const format = new Intl.NumberFormat(currentLocale(), { maximumFractionDigits: 3, ...({ roundingMode: "floor" } as object) });
  return balance > 0 && balance < 0.001 ? `<${format.format(0.001)}` : format.format(balance);
}
function creditStatus(balance: number | undefined, availability: Credits["availability"] | undefined): string {
  if (balance === 0) return t("usageLimits.credits.empty");
  if (availability === "blocked") return t("usageLimits.credits.blocked");
  return availability === "available" && balance !== undefined ? t("usageLimits.credits.available") : t("usageLimits.credits.unknown");
}
