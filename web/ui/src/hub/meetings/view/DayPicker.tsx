/** A button with a day on it that opens a month (the Mac's graphical `DatePicker`). Picking a day closes it. */
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Icon, type SymbolName } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { classes } from "../../components/environment";
import { addDays, dayText, fullDay, isSameDay, monthYear, startOfDay, weekdayInitial } from "../model/format";
import { firstWeekday } from "../model/list";
import { Popover } from "./Popover";

/** The face of a day or time button. */
export function PickerButton({ buttonRef, icon, text, mark, label, isOpen, onPress }: { buttonRef: { current: HTMLButtonElement | null }; icon?: SymbolName; text: string; mark: SymbolName; label: string; isOpen: boolean; onPress: () => void }): JSX.Element {
  return <button ref={buttonRef} type="button" class="hm-picker hb-focus" aria-label={`${label}: ${text}`} aria-haspopup="dialog" aria-expanded={isOpen} onClick={onPress}>{icon && <Icon name={icon} size={11} />}<span>{text}</span><Icon name={mark} size={9} /></button>;
}

const DAY_KEYS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

function Month({ day, onPick }: { day: number; onPick: (day: number) => void }): JSX.Element {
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
  useEffect(() => { if (hasKeys.current) grid.current!.querySelector<HTMLElement>("[tabindex='0']")?.focus(); }, [at]);
  return (
    <>
      <header class="hm-month"><strong aria-live="polite">{monthYear(first)}</strong><button type="button" class="hb-focus" aria-label={monthYear(new Date(year, month - 1, 1))} onClick={() => turn(-1)}><Icon name="chevron.left" size={11} /></button><button type="button" class="hb-focus" aria-label={monthYear(new Date(year, month + 1, 1))} onClick={() => turn(1)}><Icon name="chevron.right" size={11} /></button></header>
      <div ref={grid} class="hm-days" role="group" aria-label={monthYear(first)} onKeyDown={(event) => {
        const by = DAY_KEYS[event.key];
        if (by === undefined) return;
        event.preventDefault();
        hasKeys.current = true;
        setAt(addDays(at, by));
      }}>
        {cells.slice(0, 7).map((cell) => <span key={cell} aria-hidden="true">{weekdayInitial(cell)}</span>)}
        {cells.map((cell) => (
          <button key={cell} type="button" class={classes("hb-focus", new Date(cell).getMonth() !== month && "hm-other-month")} data-today={isSameDay(cell, Date.now()) || undefined} {...(cell === at ? { "data-first": "" } : {})} tabIndex={cell === at ? 0 : -1} aria-pressed={isSameDay(cell, day)} aria-label={fullDay(cell)} onClick={() => onPick(cell)}>{new Date(cell).getDate()}</button>
        ))}
      </div>
    </>
  );
}

export function DayPicker({ day, onPick }: { day: number; onPick: (day: number) => void }): JSX.Element {
  const [isOpen, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const label = t("hub.meetings.time.editor.date");
  return (
    <>
      <PickerButton buttonRef={button} icon="calendar" text={dayText(day, Date.now())} mark="chevron.down" label={label} isOpen={isOpen} onPress={() => setOpen(!isOpen)} />
      {isOpen && <Popover at={button} label={label} class="hm-calendar" onClose={() => setOpen(false)}><Month day={day} onPick={(picked) => { setOpen(false); onPick(picked); }} /></Popover>}
    </>
  );
}
