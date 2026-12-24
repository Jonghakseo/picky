/** Days as lists: the narrow agenda, and one day opened from its number, its "+N" or a cell of the jobs lane. */
import type { JSX } from "preact";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { clock, fullDateTime, monthDayWeekday } from "../model/clock";
import { startOfDay } from "../model/days";
import { answerOf, itemsOf, itemTime, mergeDay, titleOf, type CalendarItem, type DayItems } from "../model/items";
import { agendaIcon, agendaText, jobTitle, runIcon, runText, runTone, type RunGroup } from "../model/jobs";
import type { CronLayout } from "../model/lane";
import type { Occurrence } from "../model/projection";
import { useCalendar } from "./context";
import { ItemChip, itemLabel, ItemMark } from "./items";

function RunChip({ group: { first, runs } }: { group: RunGroup }): JSX.Element {
  const { openRun, openRuns } = useCalendar();
  const title = jobTitle(first.job);
  return (
    <button type="button" class="hc-chip hb-focus" data-kind="job" data-run={first.kind} title={`${title} \u00b7 ${agendaText(first)}`} aria-label={`${title}, ${fullDateTime(first.at)}, ${agendaText(first)}`} onClick={() => (runs.length > 1 ? openRuns(startOfDay(first.at), runs) : openRun(first))}>
      <span class="hc-chip-time"><span class={`hc-mark hb-tone-${runTone(first)}`}><Icon name={agendaIcon(first)} size={12} /></span>{clock(first.at)}</span>
      <span class="hc-chip-job"><strong>{title}</strong>{runs.length > 1 && <em>{t("hub.calendar.runTimes", runs.length)}</em>}</span>
    </button>
  );
}

export function Agenda({ days, byDay, layout }: { days: readonly number[]; byDay: ReadonlyMap<number, DayItems>; layout: CronLayout }): JSX.Element {
  const isEmpty = byDay.size === 0 && layout.occurrences.length === 0;
  return (
    <div class="hc-agenda" data-empty={isEmpty || undefined}>
      <p>{t("hub.calendar.compactAgenda")}</p>
      {days.map((day) => {
        const entries = mergeDay(itemsOf(byDay.get(day)), layout.groupsByDay.get(day) ?? [], ({ first }) => first.at);
        return entries.length > 0 && <section key={day}><h3>{monthDayWeekday(day)}</h3>{entries.map((entry) => (entry.kind === "item" ? <ItemChip key={entry.item.id} item={entry.item} /> : <RunChip key={entry.job.first.id} group={entry.job} />))}</section>;
      })}
      {isEmpty && <div class="hc-agenda-empty">{t("hub.calendar.nothingInPeriod")}</div>}
    </div>
  );
}

export function DayList({ day, items, runs }: { day: number; items: readonly CalendarItem[]; runs: readonly Occurrence[] }): JSX.Element {
  const { openItem, openRun } = useCalendar();
  return (
    <div class="hc-day-list">
      <h3>{monthDayWeekday(day)}</h3>
      {mergeDay(items, runs, ({ at }) => at).map((entry) => (entry.kind === "item" ? (
        <button key={entry.item.id} type="button" class="hb-focus" data-answer={answerOf(entry.item)} aria-label={itemLabel(entry.item)} onClick={() => openItem(entry.item)}><ItemMark item={entry.item} /><time>{itemTime(entry.item, { isRange: false })}</time><span>{titleOf(entry.item)}</span></button>
      ) : (
        <button key={entry.job.id} type="button" class="hb-focus" aria-label={`${jobTitle(entry.job.job)}, ${clock(entry.job.at)}, ${runText(entry.job)}`} onClick={() => openRun(entry.job)}><span class={`hc-mark hb-tone-${runTone(entry.job)}`}><Icon name={runIcon(entry.job)} size={12} /></span><time>{clock(entry.job.at)}</time><span>{jobTitle(entry.job.job)}</span></button>
      )))}
    </div>
  );
}
