/** Tokens, costs and cache hits over a window (`PickyHubStatisticsAggregator`, `PickyHubCostFormatter`, `PickyHubTokenFormatter`). */
import { t } from "../../i18n";
import { addDays, dayKey, dayOfKey, dayStart, hourName, hourStart, hourStarts } from "./calendar";
import { OWNERS, type StatisticsSnapshot, type UsageOwner, type UsageSample } from "./snapshot";

export const USAGE_PERIODS = ["day", "week", "month"] as const;
export type UsagePeriod = (typeof USAGE_PERIODS)[number];
export const DEFAULT_USAGE_PERIOD: UsagePeriod = "month";
export type UsageScope = "all" | UsageOwner;

/** The keys of a window's points, oldest first: 24 hours (epoch time of each), or whole local days ending today. */
export function windowKeys(period: UsagePeriod, now: number): string[] {
  if (period === "day") return hourStarts(now).map(String);
  const length = period === "week" ? 7 : 30;
  return Array.from({ length }, (_, index) => dayKey(addDays(dayStart(now), index - length + 1)));
}

type Sample = Omit<UsageSample, "day"> & { key: string };
/** The hours come from the daemon's list of the last day, the days from its history. */
function windowSamples({ usageSamples, recentUsageSamples = [] }: StatisticsSnapshot, period: UsagePeriod, now: number): Sample[] {
  const keys = new Set(windowKeys(period, now));
  const samples: Sample[] = period === "day" ? recentUsageSamples.map((sample) => ({ ...sample, key: String(hourStart(Date.parse(sample.hourStart))) })) : usageSamples.map((sample) => ({ ...sample, key: sample.day }));
  return samples.filter(({ key }) => keys.has(key));
}
const tokensOf = ({ inputTokens, outputTokens, cacheTokens }: Pick<UsageSample, "inputTokens" | "outputTokens" | "cacheTokens">): number => inputTokens + outputTokens + cacheTokens;

/** Usage recorded with separate cache reads and writes. */
export interface CacheUsage {
  input: number;
  read: number;
  write: number;
}
/** Undefined when nothing was read or written: a provider that does not report its cache does not miss every time. */
export const hitRate = ({ input, read, write }: CacheUsage): number | undefined => (read + write > 0 ? read / (input + read + write) : undefined);

export interface UsagePoint {
  key: string;
  tokens: number;
  /** Absent when nothing in it had a price. */
  costUsd?: number;
}
export interface HitPoint {
  key: string;
  rate?: number;
}
export interface ModelUsage {
  provider: string;
  model: string;
  input: number;
  /** With reasoning. */
  output: number;
  tokens: number;
  cache: CacheUsage;
}
export interface UsageSummary {
  tokens: number;
  input: number;
  output: number;
  costUsd?: number;
  /** One for each hour or day of the window, zero where nothing was spent. */
  points: UsagePoint[];
  /** Without a rate where none was recorded. */
  hits: HitPoint[];
  models: ModelUsage[];
  /** Of the models that report their cache; the others would water the rate down. */
  cache: CacheUsage;
  /** Cached tokens from before reads and writes were told apart are not in the rate. */
  excludesUnsplitCache: boolean;
}

const added = (one: number | undefined, other: number | undefined): number | undefined => (one === undefined && other === undefined ? undefined : (one ?? 0) + (other ?? 0));
const withCost = <Entry extends object>(entry: Entry, costUsd: number | undefined): Entry & { costUsd?: number } => (costUsd === undefined ? entry : { ...entry, costUsd });

export function usageSummary(snapshot: StatisticsSnapshot, period: UsagePeriod, scope: UsageScope, now: number): UsageSummary {
  const samples = windowSamples(snapshot, period, now).filter(({ owner }) => scope === "all" || owner === scope);
  const total = { input: 0, output: 0, tokens: 0, excludesUnsplitCache: false };
  const cache: CacheUsage = { input: 0, read: 0, write: 0 };
  let cost: number | undefined;
  const byKey = new Map<string, { tokens: number; cost?: number | undefined; cache: CacheUsage }>();
  const byModel = new Map<string, ModelUsage>();
  const modelKey = ({ provider, model }: Pick<UsageSample, "provider" | "model">): string => `${provider}/${model}`;
  const isSplit = (sample: Sample): boolean => sample.cacheReadTokens !== undefined && sample.cacheWriteTokens !== undefined;
  const add = (into: CacheUsage, sample: Sample): void => {
    into.input += sample.inputTokens;
    into.read += sample.cacheReadTokens!;
    into.write += sample.cacheWriteTokens!;
  };
  for (const sample of samples) {
    total.input += sample.inputTokens;
    total.output += sample.outputTokens;
    total.tokens += tokensOf(sample);
    cost = added(cost, sample.costUsd);
    if (!isSplit(sample) && sample.cacheTokens > 0) total.excludesUnsplitCache = true;
    const point = byKey.get(sample.key) ?? { tokens: 0, cache: { input: 0, read: 0, write: 0 } };
    byKey.set(sample.key, { ...point, tokens: point.tokens + tokensOf(sample), cost: added(point.cost, sample.costUsd) });
    const model = byModel.get(modelKey(sample)) ?? { provider: sample.provider, model: sample.model, input: 0, output: 0, tokens: 0, cache: { input: 0, read: 0, write: 0 } };
    model.input += sample.inputTokens;
    model.output += sample.outputTokens;
    model.tokens += tokensOf(sample);
    if (isSplit(sample)) add(model.cache, sample);
    byModel.set(modelKey(sample), model);
  }
  for (const sample of samples) {
    if (!isSplit(sample) || hitRate(byModel.get(modelKey(sample))!.cache) === undefined) continue;
    add(cache, sample);
    add(byKey.get(sample.key)!.cache, sample);
  }
  const keys = windowKeys(period, now);
  return withCost({
    ...total, cache,
    points: keys.map((key) => withCost({ key, tokens: byKey.get(key)?.tokens ?? 0 }, byKey.get(key)?.cost)),
    hits: keys.map((key) => {
      const rate = byKey.has(key) ? hitRate(byKey.get(key)!.cache) : undefined;
      return rate === undefined ? { key } : { key, rate };
    }),
    models: [...byModel.values()].sort((one, other) => other.tokens - one.tokens),
  }, cost);
}

export interface OwnerShare {
  owner: UsageOwner;
  tokens: number;
  share: number;
  costUsd?: number;
}
/** Owners with tokens. A sample whose owner is not known belongs to none. */
export function ownerSplit(snapshot: StatisticsSnapshot, period: UsagePeriod, now: number): OwnerShare[] {
  const samples = windowSamples(snapshot, period, now);
  const shares = OWNERS.map((owner) => {
    const own = samples.filter((sample) => sample.owner === owner && tokensOf(sample) > 0);
    return withCost({ owner, tokens: own.reduce((sum, sample) => sum + tokensOf(sample), 0) }, own.reduce<number | undefined>((sum, sample) => added(sum, sample.costUsd), undefined));
  }).filter(({ tokens }) => tokens > 0);
  const total = shares.reduce((sum, { tokens }) => sum + tokens, 0);
  return shares.map((share) => ({ ...share, share: share.tokens / total }));
}

/** Widths of the split bar's parts that fill `width` with 2 points between them. None is narrower than 4: the others give up the room. */
export function splitWidths(shares: readonly number[], width: number): number[] {
  const [least, gap] = [4, 2];
  const available = Math.max(0, width - gap * (shares.length - 1));
  const raw = shares.map((share) => share * available);
  const large = raw.filter((part) => part >= least).reduce((sum, part) => sum + part, 0);
  const small = raw.filter((part) => part < least).length;
  if (small === 0 || large === 0) return raw.map((part) => Math.max(part, least));
  const scale = Math.max(0, available - small * least) / large;
  return raw.map((part) => (part < least ? least : part * scale));
}
/** No owner reads 0% or 100% while another has usage. */
export function shareText(share: number, owners: number): string {
  if (owners > 1 && share < 0.005) return "<1%";
  return owners > 1 && share >= 0.995 ? ">99%" : percentText(share);
}

/** The points that get a label: the first and the last always, the ones between at least `spacing` apart. */
export function axisIndices(count: number, width: number, spacing: number): number[] {
  if (count <= 1) return count === 1 ? [0] : [];
  const stride = Math.max(1, Math.ceil(((count - 1) * Math.max(1, spacing)) / Math.max(1, width)));
  const indices: number[] = [];
  for (let index = 0; index < count - 1; index += stride) indices.push(index);
  if (indices.at(-1)! > 0 && count - 1 - indices.at(-1)! < stride) indices.pop();
  return [...indices, count - 1];
}

// MARK: Words

/** Halves go to the even digit, as the Mac's formatters round. */
const rounded = (value: number, digits: number, options: Intl.NumberFormatOptions = { useGrouping: false }): string =>
  new Intl.NumberFormat("en-US", { ...options, minimumFractionDigits: digits, maximumFractionDigits: digits, ...({ roundingMode: "halfEven" } as object) }).format(value);

/** `999`, `129.4K`, `1.2M` */
export const tokenText = (tokens: number): string => (tokens >= 1_000_000 ? `${rounded(tokens / 1_000_000, 1)}M` : tokens >= 1_000 ? `${rounded(tokens / 1_000, 1)}K` : String(tokens));
/** Cents below $100, whole dollars from there. Always in US form: it is a US list price. */
export const costText = (usd: number): string => (usd > 0 && usd < 0.005 ? "<$0.01" : rounded(usd, usd >= 100 ? 0 : 2, { style: "currency", currency: "USD" }));
export const percentText = (ratio: number | undefined): string => (ratio === undefined ? "\u2014" : `${Math.round(ratio * 100)}%`);

/** `7/14` for a day, `3 PM` for an hour. */
export function axisText(key: string, isHourly: boolean): string {
  if (isHourly) return hourName(Number(key));
  const day = dayOfKey(key);
  return day === undefined ? key : `${new Date(day).getMonth() + 1}/${new Date(day).getDate()}`;
}
export function pointText({ key, tokens, costUsd }: UsagePoint, isHourly: boolean): string {
  const label = axisText(key, isHourly);
  return costUsd === undefined ? t("hub.stats.usage.chart.point", label, tokenText(tokens)) : t("hub.stats.usage.chart.point.cost", label, tokenText(tokens), costText(costUsd));
}
export const ownerTitle = (owner: UsageOwner, mainAgentName: string): string => ({
  main: mainAgentName, pickle: t("hub.stats.usage.scope.pickles"), task: t("hub.stats.usage.scope.task"), cron: t("hub.stats.usage.scope.cron"), memoryCleanup: t("hub.stats.usage.scope.memoryCleanup"),
})[owner];
/** "All" and who has usage. The chosen one stays listed when a shorter window leaves it without any. */
export function scopeOptions(owners: readonly UsageOwner[], chosen: UsageScope, mainAgentName: string): { value: UsageScope; title: string }[] {
  const scopes: UsageScope[] = ["all", ...owners];
  if (!scopes.includes(chosen)) scopes.push(chosen);
  return scopes.map((value) => ({ value, title: value === "all" ? t("hub.stats.usage.scope.all") : ownerTitle(value, mainAgentName) }));
}
