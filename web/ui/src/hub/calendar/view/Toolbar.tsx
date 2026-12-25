/** The period, the ways to move, the next item, and the view (`PickyHubCronCalendarView.toolbar`). */
import type { JSX } from "preact";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { Spinner } from "../../components/buttons";
import { HubSegments } from "../../components/toggles";
import { clock, dateFormat, monthDay, monthDayWeekday } from "../model/clock";
import { isSameDay, type CalendarMode } from "../model/days";
import { headline, offersConnect, titleOf, type CalendarItem } from "../model/items";
import type { GoogleStatus } from "../model/types";
import { useWrapMark } from "../../components/fit";

export function periodTitle(mode: CalendarMode, anchor: number, days: readonly number[]): string {
  if (mode === "week") return `${monthDay(days[0]!)} \u2013 ${monthDay(days.at(-1)!)}`;
  return dateFormat(mode === "day" ? { month: "short", day: "numeric", weekday: "long" } : { year: "numeric", month: "long" }).format(anchor);
}

function UpNext({ google, items, now, onOpen, onRetry }: { google: GoogleStatus; items: readonly CalendarItem[]; now: number; onOpen: (item: CalendarItem) => void; onRetry: () => void }): JSX.Element | null {
  const line = headline(google, items, now);
  switch (line.kind) {
    case "none": return null;
    case "loading": return <span class="hc-up-next"><Spinner size={12} /></span>;
    case "failed": return <span class="hc-up-next" role="status"><span class="hc-up-next-title">{t("hub.calendar.google.failed")}</span><button type="button" class="hc-link hb-focus" onClick={onRetry}>{t("hub.calendar.google.retry")}</button></span>;
    case "next": {
      const { item } = line;
      return <button type="button" class="hc-up-next hb-focus" title={item.title} onClick={() => onOpen(item)}><b>{t("hub.calendar.upNext")}</b><time>{isSameDay(item.start, now) ? clock(item.start) : `${monthDayWeekday(item.start)} ${clock(item.start)}`}</time><span class="hc-up-next-title">{titleOf(item)}</span></button>;
    }
  }
}

export interface ToolbarProps {
  mode: CalendarMode;
  anchor: number;
  days: readonly number[];
  google: GoogleStatus;
  items: readonly CalendarItem[];
  now: number;
  onMode: (mode: CalendarMode) => void;
  onMove: (by: number) => void;
  onToday: () => void;
  onOpen: (item: CalendarItem) => void;
  onConnect: () => void;
  onRetry: () => void;
}

export function Toolbar({ mode, anchor, days, google, items, now, onMode, onMove, onToday, onOpen, onConnect, onRetry }: ToolbarProps): JSX.Element {
  const box = useWrapMark<HTMLDivElement>();
  return (
    <div ref={box} class="hc-toolbar">
      <strong>{periodTitle(mode, anchor, days)}</strong>
      <button type="button" class="hc-step hb-focus" aria-label={t("hub.calendar.previous")} onClick={() => onMove(-1)}><Icon name="chevron.left" size={14} /></button>
      <button type="button" class="hc-step hb-focus" aria-label={t("hub.calendar.next")} onClick={() => onMove(1)}><Icon name="chevron.right" size={14} /></button>
      <button type="button" class="hc-today hb-focus" onClick={onToday}>{t("hub.calendar.today")}</button>
      <div class="hc-modes"><HubSegments label={t("hub.calendar.view")} value={mode} options={[{ value: "day", title: t("hub.calendar.day") }, { value: "week", title: t("hub.calendar.week") }, { value: "month", title: t("hub.calendar.month") }]} onChange={onMode} /></div>
      <UpNext google={google} items={items} now={now} onOpen={onOpen} onRetry={onRetry} />
      {offersConnect(google) && <button type="button" class="hc-connect hb-focus" onClick={onConnect}><Icon name="link" size={13} />{t("hub.calendar.google.connect")}</button>}
    </div>
  );
}
