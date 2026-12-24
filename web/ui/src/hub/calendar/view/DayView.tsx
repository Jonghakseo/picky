/** One day: a strip that shows how full it is, then its events and its jobs as two lists (`PickyHubCalendarDayView`). */
import type { JSX } from "preact";
import { t } from "../../../i18n";
import { classes, px, useHub } from "../../components/environment";
import { clock } from "../model/clock";
import { addDays, HOUR_MS, hourOf, isSameDay } from "../model/days";
import { answerOf, itemTime, secondLine, titleOf, type CalendarItem, type DayItems } from "../model/items";
import { daySummary, hasFailed, rowTitle, type LaneRow } from "../model/lane";
import { drawnEnd } from "../model/timeline";
import { useCalendar } from "./context";
import { ItemLine, itemLabel } from "./items";
import { useWidth } from "./use-width";

const FIRST_HOUR = 8;
const LAST_HOUR = 21;
const LEAST_LABEL = 56;
const LABEL_GAP = 6;

/** 8 to 21, wider when an item lies outside. */
export function stripHours(day: number, items: readonly CalendarItem[], now: number): [first: number, last: number] {
  const dayEnd = addDays(day, 1);
  const starts = items.map((item) => hourOf(Math.max(item.start, day)));
  const ends = items.map((item) => {
    const end = drawnEnd(item, now);
    return end >= dayEnd ? 24 : hourOf(end) + (new Date(end).getMinutes() > 0 ? 1 : 0);
  });
  return [Math.min(FIRST_HOUR, ...starts), Math.max(LAST_HOUR, ...ends)];
}

export interface StripLabel {
  id: string;
  x: number;
  width: number;
  row: 0 | 1;
}
/** Titles under the strip in two rows: one without room in the first moves to the second, and is cut where the next begins. */
export function stripLabels(places: readonly { id: string; x: number }[], width: number, least: number): StripLabel[] {
  const ends = [-Infinity, -Infinity];
  const placed: { id: string; x: number; row: 0 | 1 }[] = [];
  for (const { id, x } of places) {
    const row = ends.findIndex((end) => Math.max(0, x) >= end + LABEL_GAP);
    if (row < 0) continue;
    placed.push({ id, x: Math.max(0, x), row: row as 0 | 1 });
    ends[row] = Math.max(0, x) + least;
  }
  return placed.map((label, index) => ({ ...label, width: Math.max(least, (placed.slice(index + 1).find(({ row }) => row === label.row)?.x ?? width) - label.x - LABEL_GAP) }));
}

function Strip({ day, items }: { day: number; items: readonly CalendarItem[] }): JSX.Element {
  const { fontScale } = useHub();
  const { now, selectedItemId, openItem } = useCalendar();
  const [box, width] = useWidth<HTMLDivElement>();
  const [first, last] = stripHours(day, items, now);
  const origin = day + first * HOUR_MS;
  const x = (at: number): number => ((at - origin) / HOUR_MS / (last - first)) * width;
  const isToday = isSameDay(day, now);
  const showsNow = isToday && x(now) >= 0 && x(now) <= width;
  const byId = new Map(items.map((item) => [item.id, item]));
  const rows = items.length > 1 ? 2 : 1;
  return (
    <div ref={box} class="hc-strip" style={{ "--hc-label-rows": rows }}>
      <div class="hc-strip-track">{isToday && <i style={{ width: px(Math.max(0, Math.min(width, x(now)))) }} />}</div>
      {width > 0 && items.map((item) => {
        const start = x(Math.max(item.start, origin));
        return <button key={item.id} type="button" class="hc-strip-item hb-focus" data-kind={item.kind} data-answer={answerOf(item)} aria-pressed={item.id === selectedItemId} title={item.title} aria-label={itemLabel(item)} style={{ left: px(start), width: px(Math.max(4, x(drawnEnd(item, now)) - start)) }} onClick={() => openItem(item)} />;
      })}
      {showsNow && <span class="hc-strip-now" style={{ left: px(x(now)) }} aria-hidden="true"><b>{clock(now)}</b></span>}
      {width > 0 && stripLabels(items.map((item) => ({ id: item.id, x: x(item.start) })), width, LEAST_LABEL * fontScale).map((label) => <span key={label.id} class="hc-strip-label" data-row={label.row} style={{ left: px(label.x), maxWidth: px(label.width) }} aria-hidden="true">{titleOf(byId.get(label.id)!)}</span>)}
      {Array.from({ length: Math.floor((last - first) / 2) + 1 }, (_, index) => first + index * 2).map((hour) => <span key={hour} class="hc-strip-hour" style={{ left: px(((hour - first) / (last - first)) * width - 6) }} aria-hidden="true">{String(hour).padStart(2, "0")}</span>)}
    </div>
  );
}

interface RowProps {
  title: string;
  time?: string;
  detail?: string;
  look: string;
  isDeclined?: boolean;
  isSelected?: boolean;
  label?: string;
  onOpen: () => void;
}
function DayRow({ title, time, detail, look, isDeclined, isSelected = false, label, onOpen }: RowProps): JSX.Element {
  return (
    <button type="button" class={classes("hc-day-row hb-focus", look, isDeclined && "hc-declined")} aria-pressed={isSelected} title={title} aria-label={label} onClick={onOpen}>
      <strong>{title}</strong>
      <span>{time && <time>{time}</time>}{time && detail && <span>{"\u00b7"}</span>}{detail && <em>{detail}</em>}</span>
    </button>
  );
}

export function DayView({ day, items, rows }: { day: number; items: DayItems | undefined; rows: readonly LaneRow[] }): JSX.Element {
  const { selectedItemId, openItem, openCell } = useCalendar();
  const { allDay, timed } = items ?? { allDay: [], timed: [] };
  const jobs = rows.flatMap((row) => (row.cells.has(day) ? [{ row, cell: row.cells.get(day)! }] : []));
  return (
    <div class="hc-day">
      {allDay.length > 0 && <div class="hc-day-all"><span>{t("hub.calendar.allDay")}</span>{allDay.map((item) => <ItemLine key={item.id} item={item} />)}</div>}
      <Strip day={day} items={timed} />
      <div class="hc-day-lists">
        <section>
          <h3>{t("hub.calendar.day.events", allDay.length + timed.length)}</h3>
          {allDay.length + timed.length === 0 && <p>{t("hub.calendar.day.noEvents")}</p>}
          {[...allDay, ...timed].map((item) => {
            const detail = secondLine(item);
            return <DayRow key={item.id} title={titleOf(item)} time={itemTime(item, { isRange: true })} {...(detail ? { detail } : {})} look={item.kind === "event" ? "hc-bar-event" : "hc-bar-meeting"} isDeclined={answerOf(item) === "declined"} isSelected={item.id === selectedItemId} label={itemLabel(item)} onOpen={() => openItem(item)} />;
          })}
        </section>
        <section>
          <h3>{t("hub.calendar.day.jobs")}</h3>
          {jobs.length === 0 && <p>{t("hub.calendar.day.noJobs")}</p>}
          {jobs.map(({ row, cell }) => <DayRow key={row.id} title={rowTitle(row)} detail={daySummary(cell)} look={hasFailed(cell) ? "hc-bar-failed" : "hc-bar-job"} onOpen={() => openCell(row, day, cell)} />)}
        </section>
      </div>
    </div>
  );
}
