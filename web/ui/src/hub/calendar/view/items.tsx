/** A meeting or an event in each of the calendar's shapes (`PickyHubCalendarItemViews`, `PickyHubCalendarTimeBlock`). */
import type { JSX } from "preact";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { classes, px, useHub } from "../../components/environment";
import { clock, fullDate, fullDateTime } from "../model/clock";
import { answerOf, isUndecided, itemMark, itemTime, meetingFact, secondLine, titleOf, type CalendarItem } from "../model/items";
import { drawnEnd } from "../model/timeline";
import { useCalendar } from "./context";

/** Everything the item's look says, in words. */
export function itemLabel(item: CalendarItem): string {
  const kind = item.kind === "planned" ? t("hub.calendar.legend.upcoming") : item.kind === "meeting" ? t("hub.calendar.legend.recorded") : t("hub.calendar.legend.event");
  return [titleOf(item), item.isAllDay ? fullDate(item.start) : fullDateTime(item.start), kind, meetingFact(item)].filter(Boolean).join(", ");
}

export function ItemMark({ item }: { item: CalendarItem }): JSX.Element {
  const { icon, tone } = itemMark(item);
  return <span class={`hc-mark hb-tone-${tone}`}><Icon name={icon} size={icon.startsWith("circle") ? 6 : 12} /></span>;
}

/** One line: a mark, the time, and the title, which gives way. */
export function ItemLine({ item, isCompact = false }: { item: CalendarItem; isCompact?: boolean }): JSX.Element {
  const { openItem } = useCalendar();
  return (
    <button type="button" class={classes("hc-line hb-focus", isCompact && "hc-line-compact")} data-kind={item.kind} data-answer={answerOf(item)} title={item.title} aria-label={itemLabel(item)} onClick={() => openItem(item)}>
      <ItemMark item={item} />
      {!item.isAllDay && <span class="hc-line-time">{clock(item.start, { isShort: isCompact })}</span>}
      <span class="hc-line-title">{titleOf(item)}</span>
    </button>
  );
}

/** A card in the agenda. */
export function ItemChip({ item }: { item: CalendarItem }): JSX.Element {
  const { openItem } = useCalendar();
  const fact = meetingFact(item);
  return (
    <button type="button" class="hc-chip hb-focus" data-kind={item.kind} title={titleOf(item)} aria-label={itemLabel(item)} onClick={() => openItem(item)}>
      <span class="hc-chip-time"><ItemMark item={item} />{itemTime(item, { isRange: true })}</span>
      <strong>{titleOf(item)}</strong>
      {fact && <em>{fact}</em>}
    </button>
  );
}

/** Points at a font scale of 1 above which a block has room for more (`PickyHubCalendarTimeBlock`). */
const ROOM = { padding: 24, secondLine: 32, longTitle: 40 } as const;

export function TimeBlock({ item, title, height, style }: { item: CalendarItem; title?: string; height: number; style: Record<string, string> }): JSX.Element {
  const { fontScale } = useHub();
  const { now, selectedItemId, openItem } = useCalendar();
  const answer = answerOf(item);
  const has = (points: number): boolean => height > points * fontScale;
  const line = secondLine(item);
  return (
    <button
      type="button" class="hc-block hb-focus" style={{ ...style, height: px(height) }} data-item={item.id} data-kind={item.kind} data-answer={answer} aria-pressed={item.id === selectedItemId} title={item.title} aria-label={itemLabel(item)}
      {...(isUndecided(answer) ? { "data-undecided": "" } : {})} {...(drawnEnd(item, now) <= now ? { "data-past": "" } : {})} {...(has(ROOM.padding) ? { "data-roomy": "" } : {})}
      onClick={() => openItem(item)}
    >
      <strong style={{ WebkitLineClamp: has(ROOM.longTitle) ? "2" : "1" }}>{title ?? titleOf(item)}</strong>
      {has(ROOM.secondLine) && line && <em>{line}</em>}
    </button>
  );
}
