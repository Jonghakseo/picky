/** Statistics > Rhythm (`PickyHubStatisticsRhythmTab`): the habit, then what the filter leaves of the records. */
import type { JSX } from "preact";
import { useMemo } from "preact/hooks";
import { t } from "../../i18n";
import { classes, px, useHub } from "../components/environment";
import { HubMenuPicker } from "../components/menus";
import { HubEmptyState, HubInlineStatus, HubSubsectionTitle } from "../components/states";
import { activityText, type WeekRules } from "./calendar";
import { counted, plural } from "../components/counted";
import { HabitBlock } from "./HabitBlock";
import { hourPattern, PEAK_HOURS, sharePercent, type HourPattern } from "./rhythm";
import { categoryTitle, filteredRecords, lastActivityAt, PERIODS, periodTitle, projects, startedRecords, workDistribution, type PickleRecord, type StatisticsFilter, type StatisticsSnapshot } from "./snapshot";
import { StatisticsTable, type Column } from "./Table";

export const ANCHOR_ID = { workPattern: "hub-statistics-work", pickleRecords: "hub-statistics-records", planLimits: "hub-statistics-limits" } as const;

function FilterCard({ snapshot, filter, onChange }: { snapshot: StatisticsSnapshot; filter: StatisticsFilter; onChange: (filter: StatisticsFilter) => void }): JSX.Element {
  const names = useMemo(() => projects(snapshot), [snapshot]);
  const { period, project } = filter;
  return (
    <div class="hb-card st-filter">
      <div><span>{t("hub.stats.filter.period")}</span><HubMenuPicker label={t("hub.stats.filter.period")} value={period} options={PERIODS.map((value) => ({ value, title: periodTitle(value) }))} onChange={(value) => onChange({ ...filter, period: value })} /></div>
      <div><span>{t("hub.stats.filter.project")}</span><HubMenuPicker<string | undefined> label={t("hub.stats.filter.project")} value={project} options={[{ value: undefined, title: t("hub.stats.filter.allProjects") }, ...names.map((value) => ({ value, title: value }))]} onChange={(value) => onChange(value === undefined ? { period } : { period, project: value })} /></div>
    </div>
  );
}

const hourText = (hour: number, count: number): string => counted("hub.stats.rhythm.hours.tooltip", hour, count);

function HoursCard({ pattern }: { pattern: HourPattern }): JSX.Element {
  const { contentWidth, fontScale } = useHub();
  const { hours, total, peakStart, peakCount, lateNight, weekend } = pattern;
  const most = Math.max(1, ...hours);
  const share = (count: number): string => `${sharePercent(count, total)}%`;
  const fact = (label: string, value: string, detail: string): JSX.Element => <div class="st-fact hb-selectable"><span>{label}</span><p><strong>{value}</strong> {detail}</p></div>;
  const pickles = (count: number): string => plural(count, "hub.stats.rhythm.pickleCount.one", "hub.stats.rhythm.pickleCount.other");
  return (
    <div class={classes("hb-card st-hours", contentWidth / fontScale < 560 && "st-stacked")}>
      <div class="st-hours-chart" role="img" aria-label={`${t("hub.stats.rhythm.hours.title")}: ${hours.flatMap((count, hour) => (count > 0 ? [hourText(hour, count)] : [])).join(", ")}`}>
        <strong>{t("hub.stats.rhythm.hours.title")}</strong>
        <div class="st-bars">{hours.map((count, hour) => <i key={hour} data-peak={(peakStart !== undefined && hour >= peakStart && hour < peakStart + PEAK_HOURS) || undefined} style={{ height: px(Math.max(2, (count / most) * 84)) }} title={hourText(hour, count)} />)}</div>
        <div class="st-hours-axis">{[0, 6, 12, 18, 24].map((hour) => <span key={hour}>{t("hub.stats.rhythm.hours.axis", hour)}</span>)}</div>
      </div>
      <div class="st-facts">
        {peakStart !== undefined && fact(t("hub.stats.rhythm.peak.label"), t("hub.stats.rhythm.peak.value", peakStart, peakStart + PEAK_HOURS), t("hub.stats.rhythm.share", sharePercent(peakCount, total)))}
        {fact(t("hub.stats.rhythm.lateNight.label"), share(lateNight), pickles(lateNight))}
        {fact(t("hub.stats.rhythm.weekend.label"), share(weekend), pickles(weekend))}
      </div>
    </div>
  );
}

function Distribution({ records }: { records: readonly PickleRecord[] }): JSX.Element {
  const shares = workDistribution(records);
  const most = Math.max(...shares.map(({ share }) => share));
  return (
    <div class="hb-card st-distribution">
      {shares.map(({ category, count, share }) => (
        <div key={category} data-category={category}>
          <strong>{categoryTitle(category)}</strong>
          <span class="st-share-bar"><i style={{ width: `${(share / most) * 100}%` }} /></span>
          <span class="hb-selectable">{t("hub.stats.work.distribution.value", count, Math.round(share * 100))}</span>
        </div>
      ))}
    </div>
  );
}

const recordColumns = (now: number): Column<PickleRecord>[] => [
  { title: t("hub.stats.work.records.task"), width: 210, value: (record) => record.title },
  { title: t("hub.stats.work.records.project"), width: 105, value: (record) => record.project },
  { title: t("hub.stats.work.records.followUp"), width: 85, isNumber: true, value: (record) => String(record.followUpCount) },
  { title: t("hub.stats.work.records.delegation"), width: 85, isNumber: true, value: (record) => String(record.delegationCount) },
  { title: t("hub.stats.work.records.review"), width: 70, isNumber: true, value: (record) => String(record.reviewCount) },
  { title: t("hub.stats.work.records.activity"), width: 120, value: (record) => activityText(lastActivityAt(record), now) },
];

export interface RhythmTabProps {
  snapshot: StatisticsSnapshot;
  filter: StatisticsFilter;
  now: number;
  week: WeekRules;
  onFilter: (filter: StatisticsFilter) => void;
  onOpenDashboard: () => void;
}

export function RhythmTab({ snapshot, filter, now, week, onFilter, onOpenDashboard }: RhythmTabProps): JSX.Element {
  const records = useMemo(() => filteredRecords(snapshot, filter, now), [snapshot, filter]);
  const pattern = useMemo(() => hourPattern(startedRecords(snapshot, filter, now), week), [snapshot, filter, week]);
  const pending = snapshot.pendingClassificationCount;
  return (
    <>
      <HabitBlock records={snapshot.records} now={now} week={week} />
      <div class="st-patterns"><HubSubsectionTitle title={t("hub.stats.rhythm.pattern.title")} /><span>{t("hub.stats.rhythm.pattern.scope")}</span></div>
      <FilterCard snapshot={snapshot} filter={filter} onChange={onFilter} />
      {records.length === 0 ? <div class="st-gap-group"><HubEmptyState title={t("hub.stats.work.empty.title")} message={t("hub.stats.work.empty.message")} action={{ title: t("hub.stats.work.empty.action"), icon: "rectangle.grid.1x2", onPress: onOpenDashboard }} /></div> : (
        <>
          <div class="st-gap-field"><HoursCard pattern={pattern} /></div>
          <section class="st-gap-group" id={ANCHOR_ID.workPattern}><HubSubsectionTitle title={t("hub.stats.work.distribution.title")} /><Distribution records={records} /></section>
          {pending > 0 && <div class="st-gap-related"><HubInlineStatus tone="neutral" message={plural(pending, "hub.stats.work.classifying.one", "hub.stats.work.classifying.other")} /></div>}
          <section class="st-gap-group" id={ANCHOR_ID.pickleRecords}>
            <HubSubsectionTitle title={t("hub.stats.work.records.title")} />
            <StatisticsTable label={t("hub.stats.work.records.title")} columns={recordColumns(now)} rows={records} rowHeight={48} keyOf={(record) => record.id} />
            <p class="st-caption st-gap-related hb-tone-tertiary">{t("hub.stats.work.records.caption")}</p>
          </section>
        </>
      )}
    </>
  );
}
