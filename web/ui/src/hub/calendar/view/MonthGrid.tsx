/** Whole weeks around a month: up to three items a day, and jobs only where one failed (`PickyHubCronCalendarView.monthGrid`). */
import type { JSX } from "preact";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { dateFormat, fullDate, weekday } from "../model/clock";
import { isSameDay, isSameMonth } from "../model/days";
import { itemsOf, type DayItems } from "../model/items";
import { runOutcome } from "../model/jobs";
import type { CronLayout } from "../model/lane";
import type { CronJob } from "../model/types";
import { useCalendar } from "./context";
import { ItemLine } from "./items";

const MOST_LINES = 3;

export function MonthGrid({ days, anchor, byDay, layout, jobs, isWide }: { days: readonly number[]; anchor: number; byDay: ReadonlyMap<number, DayItems>; layout: CronLayout; jobs: readonly CronJob[]; isWide: boolean }): JSX.Element {
  const { now, openDay, openRuns, openJob } = useCalendar();
  const openFailures = (day: number): void => {
    const failed = (layout.runsByDay.get(day) ?? []).filter((run) => runOutcome(run) === "failed");
    const blocked = jobs.find((job) => job.blocker);
    // A day of a job that cannot run has no run of its own.
    if (failed.length > 0) openRuns(day, failed);
    else if (blocked) openJob(blocked);
  };
  return (
    <div class="hc-month">
      <div class="hc-month-heading" aria-hidden="true">{days.slice(0, 7).map((day) => <span key={day}>{weekday(day)}</span>)}</div>
      <div class="hc-month-days">
        {days.map((day) => {
          const items = itemsOf(byDay.get(day));
          const shown = items.length > MOST_LINES ? MOST_LINES - 1 : items.length;
          const failures = layout.failuresByDay.get(day) ?? 0;
          const failureText = t("hub.calendar.lane.failures", failures);
          const date = new Date(day).getDate();
          return (
            <div key={day} class="hc-month-day" data-today={isSameDay(day, now) || undefined} data-outside={!isSameMonth(day, anchor) || undefined} data-failed={failures > 0 || undefined}>
              <header>
                <button type="button" class="hc-date hb-focus" aria-label={fullDate(day)} onClick={() => openDay(day)}><b>{date}</b>{date === 1 && <span>{dateFormat({ month: "short" }).format(day)}</span>}</button>
                {failures > 0 && <button type="button" class="hc-failures hb-focus" title={failureText} aria-label={failureText} onClick={() => openFailures(day)}><Icon name="exclamationmark.triangle.fill" size={11} />{isWide && failureText}</button>}
              </header>
              {items.slice(0, shown).map((item) => <ItemLine key={item.id} item={item} isCompact />)}
              {items.length > shown && <button type="button" class="hc-more hb-focus" onClick={() => openDay(day)}>{t("hub.calendar.moreCount", items.length - shown)}</button>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
