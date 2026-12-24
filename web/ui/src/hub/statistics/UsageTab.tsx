/** Statistics > AI usage (`PickyHubStatisticsUsageTab`). */
import type { ComponentChildren, JSX } from "preact";
import { useMemo, useState } from "preact/hooks";
import { hubTokens } from "../../desktop/tokens/hub";
import { t } from "../../i18n";
import { px, useHub } from "../components/environment";
import { HubMenuPicker } from "../components/menus";
import { HubEmptyState, HubInlineStatus, HubSubsectionTitle } from "../components/states";
import { HubSegments } from "../components/toggles";
import { columnCount } from "../model/layout";
import { CacheHitChart, UsageChart } from "./charts";
import type { StatisticsSnapshot } from "./snapshot";
import { StatisticsTable, type Column } from "./Table";
import { costText, DEFAULT_USAGE_PERIOD, hitRate, ownerSplit, ownerTitle, percentText, scopeOptions, shareText, splitWidths, tokenText, usageSummary, USAGE_PERIODS, type ModelUsage, type OwnerShare, type UsagePeriod, type UsageScope, type UsageSummary } from "./usage";

/** A fixed set of cards, never with a lone one in the last row. */
export function CardGrid({ count, children }: { count: number; children: ComponentChildren }): JSX.Element {
  const { contentWidth, fontScale } = useHub();
  return <div class="st-cards" style={{ gridTemplateColumns: `repeat(${columnCount(contentWidth / fontScale, { maximum: 4, spacing: hubTokens.space.field, itemCount: count })}, minmax(0, 1fr))` }}>{children}</div>;
}

const periodTitle = (period: UsagePeriod): string => ({ day: t("hub.stats.usage.period.day"), week: t("hub.stats.usage.period.week"), month: t("hub.stats.usage.period.month") })[period];
const recentTitle = (period: UsagePeriod): string => ({ day: t("hub.stats.usage.recent.title.day"), week: t("hub.stats.usage.recent.title.week"), month: t("hub.stats.usage.recent.title") })[period];

function SummaryCards({ summary }: { summary: UsageSummary }): JSX.Element {
  const { tokens, input, output, costUsd, cache } = summary;
  const rate = hitRate(cache);
  const card = (label: string, value: string, detail?: string): JSX.Element => <div class="hb-card st-usage-card hb-selectable"><span>{label}</span><strong>{value}</strong>{detail && <span class="hb-cut hb-tone-tertiary" title={detail}>{detail}</span>}</div>;
  return (
    <CardGrid count={4}>
      {card(t("hub.stats.usage.total"), tokenText(tokens), costUsd === undefined ? undefined : t("hub.stats.usage.cost.detail", costText(costUsd)))}
      {card(t("hub.stats.usage.input"), tokenText(input))}
      {card(t("hub.stats.usage.output"), tokenText(output))}
      {card(t("hub.stats.usage.cacheHitRate"), percentText(rate), rate === undefined ? undefined : t("hub.stats.usage.cacheHitRate.detail", tokenText(cache.read), tokenText(cache.write)))}
    </CardGrid>
  );
}

function OwnerCard({ shares }: { shares: readonly OwnerShare[] }): JSX.Element {
  const { contentWidth, mainAgentName } = useHub();
  const widths = splitWidths(shares.map(({ share }) => share), contentWidth - 2 * hubTokens.space.cardInset);
  return (
    <div class="hb-card st-owners">
      <div class="st-owner-bar" aria-hidden="true">{shares.map(({ owner }, index) => <i key={owner} data-owner={owner} style={{ width: px(widths[index]!) }} />)}</div>
      <div class="st-owner-legend">
        {shares.map(({ owner, tokens, share, costUsd }) => (
          <div key={owner}>
            <span class="st-key"><i data-owner={owner} /><span class="hb-cut">{ownerTitle(owner, mainAgentName)}</span></span>
            <p class="hb-selectable"><strong>{tokenText(tokens)}</strong> {shareText(share, shares.length)}</p>
            {costUsd !== undefined && <span class="hb-selectable hb-tone-tertiary">{t("hub.stats.usage.cost.approx", costText(costUsd))}</span>}
          </div>
        ))}
      </div>
    </div>
  );
}

const ChartCard = ({ title, legend, children }: { title: string; legend: string; children: ComponentChildren }): JSX.Element => (
  <>
    <HubSubsectionTitle title={title} />
    <div class="hb-card st-chart-card"><span class="st-key"><i data-owner="pickle" />{legend}</span>{children}</div>
  </>
);

const modelColumns = (): Column<ModelUsage>[] => [
  { title: t("hub.stats.usage.models.model"), width: 170, value: ({ model }) => model },
  { title: t("hub.stats.usage.models.provider"), width: 116, value: ({ provider }) => provider },
  { title: t("hub.stats.usage.models.input"), width: 80, isNumber: true, value: ({ input }) => tokenText(input) },
  { title: t("hub.stats.usage.models.output"), width: 92, isNumber: true, value: ({ output }) => tokenText(output) },
  { title: t("hub.stats.usage.models.cacheReadWrite"), width: 132, isNumber: true, value: ({ cache }) => (hitRate(cache) === undefined ? percentText(undefined) : `${tokenText(cache.read)} / ${tokenText(cache.write)}`) },
  { title: t("hub.stats.usage.models.hitRate"), width: 70, isNumber: true, value: ({ cache }) => percentText(hitRate(cache)), isStrong: ({ cache }) => hitRate(cache) !== undefined },
];

export function UsageTab({ snapshot, now }: { snapshot: StatisticsSnapshot; now: number }): JSX.Element {
  const { mainAgentName } = useHub();
  // A window of its own: the filter of the Rhythm tab does not reach here.
  const [period, setPeriod] = useState<UsagePeriod>(DEFAULT_USAGE_PERIOD);
  const [scope, setScope] = useState<UsageScope>("all");
  const summary = useMemo(() => usageSummary(snapshot, period, scope, now), [snapshot, period, scope]);
  const shares = useMemo(() => ownerSplit(snapshot, period, now), [snapshot, period]);
  const scopes = scopeOptions(shares.map(({ owner }) => owner), scope, mainAgentName);
  const isHourly = period === "day";
  return (
    <>
      <div class="st-usage-head">
        <HubSubsectionTitle title={recentTitle(period)} />
        <div>
          <HubSegments label={t("hub.stats.usage.period.accessibility")} options={USAGE_PERIODS.map((value) => ({ value, title: periodTitle(value) }))} value={period} onChange={setPeriod} />
          {scopes.length > 1 && <HubMenuPicker label={t("hub.stats.usage.scope.accessibility")} options={scopes} value={scope} onChange={setScope} />}
        </div>
      </div>
      {summary.tokens === 0 ? <HubEmptyState icon="chart.line.uptrend.xyaxis" title={t("hub.stats.usage.empty.title")} message={t("hub.stats.usage.empty.message")} /> : (
        <>
          <SummaryCards summary={summary} />
          {scope === "all" && shares.length > 0 && <div class="st-gap-field"><OwnerCard shares={shares} /></div>}
          {summary.excludesUnsplitCache && <div class="st-gap-related"><HubInlineStatus tone="neutral" message={t("hub.stats.usage.cacheHitRate.unsplitNotice")} /></div>}
          <section class="st-gap-group">
            <ChartCard title={isHourly ? t("hub.stats.usage.chart.title.hour") : t("hub.stats.usage.chart.title")} legend={t("hub.stats.usage.chart.legend")}><UsageChart points={summary.points} isHourly={isHourly} /></ChartCard>
            <div class="st-gap-related"><HubInlineStatus tone="neutral" message={t("hub.stats.usage.costNotice")} /></div>
          </section>
          {hitRate(summary.cache) !== undefined && <section class="st-gap-group"><ChartCard title={isHourly ? t("hub.stats.usage.cacheHitChart.title.hour") : t("hub.stats.usage.cacheHitChart.title")} legend={t("hub.stats.usage.cacheHitRate")}><CacheHitChart points={summary.hits} isHourly={isHourly} /></ChartCard></section>}
          <section class="st-gap-group">
            <HubSubsectionTitle title={t("hub.stats.usage.models.title")} />
            <StatisticsTable label={t("hub.stats.usage.models.title")} columns={modelColumns()} rows={summary.models} rowHeight={42} keyOf={({ provider, model }) => `${provider}/${model}`} />
            <div class="st-gap-related"><HubInlineStatus tone="neutral" message={t("hub.stats.usage.cacheHitRate.footnote")} /></div>
          </section>
        </>
      )}
    </>
  );
}
