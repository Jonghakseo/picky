/** The streak and the calendar of starts (`PickyHubActivityHabitView`): the whole history, on the statistics page and the dashboard. */
import type { JSX } from "preact";
import { useMemo } from "preact/hooks";
import { hubTokens } from "../../desktop/tokens/hub";
import { Icon } from "../../icon/Icon";
import { t } from "../../i18n";
import { classes, px, useHub } from "../components/environment";
import { dayStart, shortDate, weekdayInitial, type WeekRules } from "./calendar";
import { counted, plural } from "../components/counted";
import { CALENDAR, calendarWeeks, dailyCounts, monthLabels, streaks, weeksThatFit } from "./rhythm";
import type { PickleRecord } from "./snapshot";

const { field, cardInset } = hubTokens.space;
const STREAK_WIDTH = 220;

export function ProgressBar({ fraction, color, height = 6 }: { fraction: number; color: string; height?: number }): JSX.Element {
  return <div class="st-progress" aria-hidden="true" style={{ height: px(height) }}>{fraction > 0 && <i style={{ width: `${Math.min(1, fraction) * 100}%`, minWidth: px(height), background: color }} />}</div>;
}

function StreakCard({ current, longest }: { current: number; longest: number }): JSX.Element {
  return (
    <div class="hb-card st-streak">
      <Icon name={current > 0 ? "flame.fill" : "flame"} size={28} class={current > 0 ? "hb-tone-warning" : "hb-tone-tertiary"} />
      <p class="st-streak-days"><strong>{current}</strong> {counted("hub.stats.rhythm.streak.unit", current)}</p>
      <p class="st-caption">{current > 0 ? t("hub.stats.rhythm.streak.active") : t("hub.stats.rhythm.streak.idle")}</p>
      <div class="st-streak-record">
        <span>{plural(longest, "hub.stats.rhythm.streak.longest.one", "hub.stats.rhythm.streak.longest.other")}</span>
        <span class="hb-tone-tertiary">{current >= longest && longest > 0 ? t("hub.stats.rhythm.streak.record") : plural(Math.max(0, longest - current), "hub.stats.rhythm.streak.toRecord.one", "hub.stats.rhythm.streak.toRecord.other")}</span>
        <ProgressBar fraction={longest === 0 ? 0 : current / longest} color="var(--picky-hub-color-warning)" />
      </div>
    </div>
  );
}

function CalendarCard({ counts, width, now, week }: { counts: ReadonlyMap<number, number>; width: number; now: number; week: WeekRules }): JSX.Element {
  const weeks = calendarWeeks(counts, weeksThatFit(width - 2 * cardInset), now, week);
  const summary = counted("hub.stats.rhythm.calendar.summary", [...counts.values()].reduce((sum, count) => sum + count, 0), counts.size);
  const step = CALENDAR.cell + CALENDAR.gap;
  return (
    <div class="hb-card st-calendar" role="img" aria-label={`${t("hub.stats.rhythm.calendar.title")}: ${summary}`}>
      <div class="st-calendar-head"><strong>{t("hub.stats.rhythm.calendar.title")}</strong><span class="hb-cut">{summary}</span></div>
      <div class="st-calendar-grid">
        <div class="st-months">{monthLabels(weeks).map(({ week: at, text }) => <span key={at} style={{ left: px(CALENDAR.weekdays + at * step) }}>{text}</span>)}</div>
        <div class="st-weeks">
          <div class="st-weekdays">{Array.from({ length: 7 }, (_, row) => <span key={row}>{row % 2 === 1 && weekdayInitial((week.firstDay + row) % 7)}</span>)}</div>
          {weeks.map((days, at) => <div key={at}>{days.map((day, row) => (day ? <i key={row} data-level={day.level} title={counted("hub.stats.rhythm.calendar.dayTooltip", shortDate(day.day), day.count)} /> : <i key={row} class="st-no-day" />))}</div>)}
        </div>
      </div>
      <div class="st-legend">{t("hub.stats.rhythm.calendar.less")}{[0, 1, 2, 3, 4].map((level) => <i key={level} data-level={level} />)}{t("hub.stats.rhythm.calendar.more")}</div>
    </div>
  );
}

export function HabitBlock({ records, now, week }: { records: readonly PickleRecord[]; now: number; week: WeekRules }): JSX.Element {
  const { contentWidth, fontScale } = useHub();
  const today = dayStart(now);
  const counts = useMemo(() => dailyCounts(records, now), [records, today]);
  const streak = useMemo(() => streaks(new Set(counts.keys()), today), [counts]);
  const isWide = contentWidth / fontScale >= 600;
  return (
    <div class={classes("st-habit", !isWide && "st-stacked")}>
      <StreakCard {...streak} />
      <CalendarCard counts={counts} width={isWide ? contentWidth - STREAK_WIDTH - field : contentWidth} now={now} week={week} />
    </div>
  );
}
