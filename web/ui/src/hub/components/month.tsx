/** A month to pick a day from (the Mac's graphical `DatePicker`), and the button that opens it. */
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../../icon/Icon";
import { currentLocale } from "../../i18n";
import { classes } from "./environment";
import { HubPopover } from "./popover";

const startOfDay = (at: number | Date): number => new Date(at).setHours(0, 0, 0, 0);
/** By the calendar, so a day of 23 or 25 hours counts as one. */
function addDays(at: number | Date, days: number): number {
  const date = new Date(at);
  return date.setDate(date.getDate() + days);
}
const written = (at: number | Date, options: Intl.DateTimeFormatOptions): string => new Intl.DateTimeFormat(currentLocale() === "ko" ? "ko-KR" : "en-US", options).format(at);
const monthYear = (at: number | Date): string => written(at, { month: "long", year: "numeric" });
/** "Wed, Nov 4", with the year when it is not this year. */
const dayText = (at: number): string => written(at, { month: "short", day: "numeric", weekday: "short", ...(new Date(at).getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) });

/** The day a week starts on where the user lives; Sunday is 0. */
export function firstWeekday(language = globalThis.navigator?.language ?? "en-US"): number {
  const locale = new Intl.Locale(language) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
  return (locale.getWeekInfo?.().firstDay ?? locale.weekInfo?.firstDay ?? 7) % 7;
}

const DAY_KEYS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

export interface HubMonthProps {
  /** Any time of the chosen day. */
  day: number;
  /** Days that cannot be picked are drawn faint. */
  canPick?: (day: number) => boolean;
  /** The start of the picked day. */
  onPick: (day: number) => void;
}

export function HubMonth({ day, canPick = () => true, onPick }: HubMonthProps): JSX.Element {
  /** The day the arrow keys are on; its month is the one shown. */
  const [at, setAt] = useState(() => startOfDay(day));
  const grid = useRef<HTMLDivElement>(null);
  const hasKeys = useRef(true);
  const [year, month] = [new Date(at).getFullYear(), new Date(at).getMonth()];
  const first = new Date(year, month, 1);
  const lead = (first.getDay() - firstWeekday() + 7) % 7;
  const count = new Date(year, month + 1, 0).getDate();
  const cells = Array.from({ length: Math.ceil((lead + count) / 7) * 7 }, (_, index) => addDays(first, index - lead));
  const turn = (by: number): void => {
    hasKeys.current = false;
    // The 31st goes to the last day of a shorter month, not into the one after.
    setAt(new Date(year, month + by, Math.min(new Date(at).getDate(), new Date(year, month + by + 1, 0).getDate())).getTime());
  };
  useEffect(() => { if (hasKeys.current) grid.current!.querySelector<HTMLElement>("[tabindex='0']")?.focus({ preventScroll: true }); }, [at]);
  return (
    <div class="hb-month">
      <header>
        <strong aria-live="polite">{monthYear(first)}</strong>
        {([-1, 1] as const).map((by) => <button key={by} type="button" class="hb-focus" aria-label={monthYear(new Date(year, month + by, 1))} onClick={() => turn(by)}><Icon name={by < 0 ? "chevron.left" : "chevron.right"} size={11} /></button>)}
      </header>
      <div ref={grid} class="hb-month-days" role="group" aria-label={monthYear(first)} onKeyDown={(event) => {
        const by = DAY_KEYS[event.key];
        if (by === undefined) return;
        event.preventDefault();
        hasKeys.current = true;
        setAt(addDays(at, by));
      }}>
        {cells.slice(0, 7).map((cell) => <span key={cell} aria-hidden="true">{written(cell, { weekday: "narrow" })}</span>)}
        {cells.map((cell) => (
          // `aria-disabled` and not `disabled`: the arrow keys pass over a day that cannot be picked.
          <button
            key={cell} type="button" class={classes("hb-focus", new Date(cell).getMonth() !== month && "hb-month-outside")} data-today={cell === startOfDay(Date.now()) || undefined} {...(cell === at ? { "data-first": "" } : {})} tabIndex={cell === at ? 0 : -1}
            aria-pressed={cell === startOfDay(day)} aria-disabled={!canPick(cell) || undefined} aria-label={written(cell, { dateStyle: "full" })} onClick={() => canPick(cell) && onPick(cell)}
          >{new Date(cell).getDate()}</button>
        ))}
      </div>
    </div>
  );
}

/** A button with the day on it. Picking a day closes the month. */
export function HubDayPicker({ label, day, canPick, onPick }: HubMonthProps & { label: string }): JSX.Element {
  const [isOpen, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const text = dayText(day);
  return (
    <>
      <button ref={button} type="button" class="hb-day-button hb-focus" aria-label={`${label}: ${text}`} aria-haspopup="dialog" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}><Icon name="calendar" size={11} /><span>{text}</span><Icon name="chevron.down" size={9} /></button>
      {isOpen && (
        <HubPopover anchor={button} edge="below" label={label} class="hb-month-popover" onClose={() => setOpen(false)}>
          <HubMonth day={day} {...(canPick ? { canPick } : {})} onPick={(picked) => { setOpen(false); onPick(picked); }} />
        </HubPopover>
      )}
    </>
  );
}
