/** The week on a 24-hour grid (`PickyHubCalendarWeekGrid`). Jobs stay off it: the grid answers when the user is busy. */
import type { JSX } from "preact";
import { useLayoutEffect, useMemo, useRef } from "preact/hooks";
import { hubTokens } from "../../../desktop/tokens/hub";
import { t } from "../../../i18n";
import { px, useHub } from "../../components/environment";
import { fullDate, weekday } from "../model/clock";
import { addDays, HOUR_MS, isSameDay } from "../model/days";
import type { CalendarItem, DayItems } from "../model/items";
import { distinguishedTitles, drawnEnd, overlapColumns } from "../model/timeline";
import { useCalendar } from "./context";
import { ItemLine, TimeBlock } from "./items";

/** `hourHeight` in PickyHubCalendarWeekGrid. */
const HOUR_HEIGHT = 38;
const LEAST_HEIGHT = 18;
const { visibleHours } = hubTokens.calendarWeekGrid;

function DayHeading({ day }: { day: number }): JSX.Element {
  const { now } = useCalendar();
  return (
    <div class="hc-day-heading" role="img" aria-label={fullDate(day)} data-today={isSameDay(day, now) || undefined}><span>{weekday(day)}</span><b>{new Date(day).getDate()}</b></div>
  );
}

function DayColumn({ day, items, titles, hourHeight }: { day: number; items: readonly CalendarItem[]; titles: ReadonlyMap<string, string>; hourHeight: number }): JSX.Element {
  const { fontScale } = useHub();
  const { now } = useCalendar();
  const columns = overlapColumns(items, now);
  const dayEnd = addDays(day, 1);
  const place = (at: number): number => ((at - day) / HOUR_MS) * hourHeight;
  return (
    <div class="hc-day-column" data-today={isSameDay(day, now) || undefined}>
      {items.map((item) => {
        const { column, count } = columns.get(item.id)!;
        const [top, bottom] = [place(Math.max(item.start, day)), place(Math.min(drawnEnd(item, now), dayEnd))];
        const title = titles.get(item.id);
        return <TimeBlock key={item.id} item={item} {...(title ? { title } : {})} height={Math.max(LEAST_HEIGHT * fontScale, bottom - top - 2)} style={{ top: px(top + 1), left: `calc(3px + (100% - 6px) * ${column / count})`, width: `calc((100% - 6px) / ${count} - 2px)` }} />;
      })}
      {isSameDay(day, now) && <i class="hc-now" style={{ top: px(place(now)) }} aria-hidden="true" />}
    </div>
  );
}

export interface GridFocus {
  hour: number;
  /** Grows with every request, so the same hour can be asked for again. */
  request: number;
}

export function WeekGrid({ days, items, byDay, focus }: { days: readonly number[]; items: readonly CalendarItem[]; byDay: ReadonlyMap<number, DayItems>; focus: GridFocus }): JSX.Element {
  const { fontScale } = useHub();
  const { now, openDay } = useCalendar();
  const box = useRef<HTMLDivElement>(null);
  const hourHeight = HOUR_HEIGHT * fontScale;
  const titles = useMemo(() => distinguishedTitles(items, now), [items, now]);
  // Before the first paint: the grid never shows midnight first.
  useLayoutEffect(() => { box.current!.scrollTop = Math.min(Math.max(0, focus.hour), 24 - visibleHours) * hourHeight; }, [focus.request, hourHeight]);
  const hasAllDay = days.some((day) => byDay.get(day)?.allDay.length);
  return (
    <div class="hc-week" style={{ "--hc-hour": px(hourHeight) }}>
      <div class="hc-week-row hc-week-heading"><span />{days.map((day) => <DayHeading key={day} day={day} />)}</div>
      {hasAllDay && (
        <div class="hc-week-row hc-all-day">
          <span>{t("hub.calendar.allDay")}</span>
          {days.map((day) => {
            const [first, ...more] = byDay.get(day)?.allDay ?? [];
            return <div key={day}>{first && <ItemLine item={first} />}{more.length > 0 && <button type="button" class="hc-more hb-focus" onClick={() => openDay(day)}>{t("hub.calendar.moreShort", more.length)}</button>}</div>;
          })}
        </div>
      )}
      <div ref={box} class="hc-week-scroll" id="calendar-week-timeline" style={{ height: px(visibleHours * hourHeight) }}>
        <div class="hc-week-row hc-week-body">
          <div class="hc-hours" aria-hidden="true">{Array.from({ length: 24 }, (_, hour) => <span key={hour}>{`${String(hour).padStart(2, "0")}:00`}</span>)}</div>
          {days.map((day) => <DayColumn key={day} day={day} items={byDay.get(day)?.timed ?? []} titles={titles} hourHeight={hourHeight} />)}
        </div>
      </div>
    </div>
  );
}
