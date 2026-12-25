/** The dialogs of the Info tab: when the meeting began, who was there, where, and its calendar event (`PickyHubMeetingEditors.swift`). */
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton, Spinner } from "../../components/buttons";
import { HubTextField, isComposingKey } from "../../components/fields";
import { HubMiddleCut } from "../../components/fit";
import { initialFocus } from "../../components/modal";
import { HubDayPicker } from "../../components/month";
import { HubPopover } from "../../components/popover";
import { LOCATION_LIMIT } from "../constants";
import { attendeeLabel } from "../model/detail";
import { eventChoices, initialEvent, movedToDay, recordingLength, startChoices, withTyped, type EventChoice } from "../model/editing";
import { addDays, endText, lengthText, referenceTime, startOfDay, timeOfDay, timeRange } from "../model/format";
import type { CalendarEvent, MeetingAttendee, MeetingsActions, MeetingSummary } from "../types";
import { DialogButtons, DialogTitle } from "./parts";

interface EditorProps<Value> {
  onCancel: () => void;
  onSave: (value: Value) => void;
}
const Buttons = ({ onCancel, onSave }: { onCancel: () => void; onSave: () => void }): JSX.Element => <DialogButtons><HubButton title={t("common.cancel")} role="secondary" onPress={onCancel} /><HubButton title={t("hub.meetings.editor.save")} isDefault onPress={onSave} /></DialogButtons>;

function StartTimes({ start, onPick }: { start: number; onPick: (start: number) => void }): JSX.Element {
  const list = useRef<HTMLDivElement>(null);
  // After the popover is shown: a hidden list has nowhere to scroll.
  useEffect(() => { list.current!.querySelector("[aria-selected='true']")!.scrollIntoView({ block: "center" }); }, []);
  const onKeyDown = (event: KeyboardEvent): void => {
    const rows = [...list.current!.children] as HTMLElement[];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const next = event.key === "ArrowDown" ? rows[at + 1] : event.key === "ArrowUp" ? rows[at - 1] : undefined;
    if (!next) return;
    event.preventDefault();
    next.focus();
  };
  return (
    <div ref={list} class="hm-times" role="listbox" aria-label={t("hub.meetings.time.editor.start")} onKeyDown={onKeyDown}>
      {startChoices(start).map((time) => <button key={time} type="button" role="option" class="hb-focus" aria-selected={time === start} tabIndex={time === start ? 0 : -1} {...(time === start ? { "data-first": "" } : {})} onClick={() => onPick(time)}><span>{time === start && <Icon name="checkmark" size={10} />}</span>{timeOfDay(time)}</button>)}
    </div>
  );
}

/** `initial` is the linked event's start when the editor was opened from it, with the event's `eventTitle`. */
export function TimeEditor({ meeting, initial, eventTitle, onCancel, onSave }: EditorProps<number> & { meeting: MeetingSummary; initial?: number; eventTitle?: string }): JSX.Element {
  const [start, setStart] = useState(initial ?? referenceTime(meeting));
  const [isOpen, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const length = recordingLength(meeting);
  const label = t("hub.meetings.time.editor.start");
  return (
    <div class="hm-dialog">
      <DialogTitle title={t("hub.meetings.time.editor.title")} note={t("hub.meetings.time.editor.note")} />
      <div class="hm-time-grid">
        <span>{t("hub.meetings.time.editor.date")}</span><div><HubDayPicker label={t("hub.meetings.time.editor.date")} day={start} onPick={(day) => setStart(movedToDay(start, day))} /></div>
        <span>{label}</span>
        <div>
          <button ref={button} type="button" class="hb-day-button hb-focus" aria-label={`${label}: ${timeOfDay(start)}`} aria-haspopup="dialog" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}><span>{timeOfDay(start)}</span><Icon name="chevron.up.chevron.down" size={9} /></button>
          {isOpen && <HubPopover edge="below" anchor={button} label={label} width={180} class="hm-times-popover" onClose={() => setOpen(false)}><StartTimes start={start} onPick={(time) => { setStart(time); setOpen(false); }} /></HubPopover>}
          {length !== undefined && <span class="hm-end">{t("hub.meetings.time.editor.end", endText(start, start + length, Date.now()), lengthText(length))}</span>}
        </div>
      </div>
      {eventTitle !== undefined && <p class="hm-from-event"><Icon name="info.circle" size={11} />{t("hub.meetings.time.editor.fromEvent", eventTitle)}</p>}
      <Buttons onCancel={onCancel} onSave={() => onSave(start)} />
    </div>
  );
}

/** People as chips. What is typed becomes one on Return, a comma or a line break, and is saved also before that. */
export function AttendeeEditor({ attendees: initial, isFromCalendar, onCancel, onSave }: EditorProps<MeetingAttendee[]> & { attendees: readonly MeetingAttendee[]; isFromCalendar: boolean }): JSX.Element {
  const [attendees, setAttendees] = useState<readonly MeetingAttendee[]>(initial);
  const [typed, setTyped] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const isComposing = useRef(false);
  const commit = (text: string): void => {
    setAttendees(withTyped(attendees, text));
    setTyped("");
  };
  const take = (text: string): void => (/[,\n]/.test(text) && !isComposing.current ? commit(text) : setTyped(text));
  const title = t("hub.meetings.attendees.editor.title");
  return (
    <div class="hm-dialog">
      <DialogTitle title={title} note={t(isFromCalendar ? "hub.meetings.attendees.editor.fromCalendar" : "hub.meetings.attendees.editor.note")} />
      <div class="hm-chips" onClick={(event) => { if (event.target === event.currentTarget) input.current!.focus(); }}>
        {attendees.map((attendee, index) => {
          const label = attendeeLabel(attendee);
          return <span key={index} class="hm-chip-person" title={attendee.email === label ? undefined : attendee.email}><HubMiddleCut class="hm-name" text={label} tip={attendee.email ?? label} /><button type="button" class="hb-focus" aria-label={t("hub.meetings.attendees.editor.remove", label)} onClick={() => { setAttendees(attendees.filter((_, at) => at !== index)); input.current!.focus(); }}><Icon name="xmark" size={9} /></button></span>;
        })}
        <input
          ref={(node) => { input.current = node; initialFocus(node); }} type="text" autocomplete="off" spellcheck={false} aria-label={title} data-alone={attendees.length === 0 || undefined} placeholder={t(attendees.length === 0 ? "hub.meetings.attendees.editor.placeholder" : "hub.meetings.attendees.editor.add")} value={typed}
          onInput={(event) => take(event.currentTarget.value)} onCompositionStart={() => { isComposing.current = true; }} onCompositionEnd={(event) => { isComposing.current = false; take(event.currentTarget.value); }}
          // A one-line field drops line breaks from what is pasted into it, and with them the ends of the names.
          onPaste={(event) => { const text = event.clipboardData?.getData("text/plain") ?? ""; if (!/[\r\n]/.test(text)) return; event.preventDefault(); commit(`${typed}${text.replace(/\r\n?/g, "\n")}`); }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || isComposingKey(event) || typed.trim() === "") return;
            event.preventDefault();
            event.stopPropagation();
            commit(typed);
          }}
        />
      </div>
      <Buttons onCancel={onCancel} onSave={() => onSave(withTyped(attendees, typed))} />
    </div>
  );
}

export function LocationEditor({ location, isFromCalendar, onCancel, onSave }: EditorProps<string> & { location: string; isFromCalendar: boolean }): JSX.Element {
  const [text, setText] = useState(location);
  const save = (): void => onSave(text.trim().slice(0, LOCATION_LIMIT));
  const title = t("hub.meetings.location.editor.title");
  return (
    <div class="hm-dialog">
      <DialogTitle title={title} note={t(isFromCalendar ? "hub.meetings.location.editor.fromCalendar" : "hub.meetings.location.editor.note")} />
      <HubTextField label={title} placeholder={t("hub.meetings.location.editor.placeholder")} value={text} inputRef={initialFocus} onInput={setText} onSubmit={save} />
      <Buttons onCancel={onCancel} onSave={save} />
    </div>
  );
}

type Phase = { state: "loading" | "notConnected" | "failed" } | { state: "listed"; choices: readonly EventChoice[] };

function EventRow({ choice: { event, overlaps, isTaken }, isOn, onChoose }: { choice: EventChoice; isOn: boolean; onChoose: () => void }): JSX.Element {
  const guests = event.attendees.filter(({ self }) => !self);
  const people = guests.length > 2 ? t("hub.meetings.event.picker.people.other", guests.length) : guests.map(({ name }) => name).join(", ");
  return (
    <button type="button" role="radio" class="hm-event-row hb-focus" aria-checked={isOn} disabled={isTaken} onClick={onChoose}>
      <Icon name={isOn ? "largecircle.fill.circle" : "circle"} size={14} />
      <span><span class="hm-event-name"><span>{event.title || t("hub.calendar.event.untitled")}</span>{overlaps && <em>{t("hub.meetings.event.picker.overlaps")}</em>}</span><span class="hm-event-detail">{[timeRange(event.start, event.end), people, isTaken && t("hub.meetings.event.picker.taken")].filter(Boolean).join(" \u00b7 ")}</span></span>
    </button>
  );
}

/** The events of the meeting's day, to link one. Each day is read when it is turned to. */
export function EventPicker({ meeting, meetings, load, onConnect, onCancel, onLink }: { meeting: MeetingSummary; meetings: readonly MeetingSummary[]; load: MeetingsActions["calendarEvents"]; onConnect: () => void; onCancel: () => void; onLink: (event: CalendarEvent) => void }): JSX.Element {
  const [day, setDay] = useState(() => startOfDay(referenceTime(meeting)));
  const [phase, setPhase] = useState<Phase>({ state: "loading" });
  const [selected, setSelected] = useState<string>();
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let isCurrent = true;
    // The last day's events stay until the new ones are here.
    setPhase((before) => (before.state === "listed" ? before : { state: "loading" }));
    load(new Date(day).toISOString(), new Date(addDays(day, 1)).toISOString()).then(({ state, events }) => {
      if (!isCurrent) return;
      if (state === "notConnected") return setPhase({ state });
      const choices = eventChoices(events, meeting, meetings);
      setPhase({ state, choices });
      setSelected((held) => (choices.some(({ event }) => event.ref === held) ? held : initialEvent(choices, meeting)));
    }, () => { if (isCurrent) setPhase({ state: "failed" }); });
    return () => { isCurrent = false; };
  }, [day, tries]);
  const choices = phase.state === "listed" ? phase.choices : [];
  const chosen = choices.find(({ event, isTaken }) => event.ref === selected && !isTaken)?.event;
  return (
    <div class="hm-dialog">
      <DialogTitle title={t("hub.meetings.event.picker.title")} note={t("hub.meetings.event.picker.note")} />
      <div class="hm-day-bar">
        <HubDayPicker label={t("hub.meetings.time.editor.date")} day={day} onPick={(picked) => setDay(startOfDay(picked))} />
        <button type="button" class="hm-step hb-focus" aria-label={t("hub.meetings.event.picker.previousDay")} onClick={() => setDay(addDays(day, -1))}><Icon name="chevron.left" size={11} /></button>
        <button type="button" class="hm-step hb-focus" aria-label={t("hub.meetings.event.picker.nextDay")} onClick={() => setDay(addDays(day, 1))}><Icon name="chevron.right" size={11} /></button>
      </div>
      <div class="hm-events" data-state={phase.state}>
        {phase.state === "loading" && <p role="status"><Spinner size={14} />{t("hub.meetings.event.picker.loading")}</p>}
        {phase.state === "notConnected" && <><p>{t("hub.meetings.event.notConnected")}</p><HubButton title={t("hub.meetings.event.connect")} role="secondary" icon="arrow.up.forward.app" onPress={onConnect} /></>}
        {phase.state === "failed" && <><p role="alert">{t("hub.meetings.event.picker.failed")}</p><HubButton title={t("hub.meetings.event.picker.retry")} role="secondary" icon="arrow.clockwise" onPress={() => setTries(tries + 1)} /></>}
        {phase.state === "listed" && (choices.length === 0 ? <p>{t("hub.meetings.event.picker.empty")}</p> : <div class="hm-event-list" role="radiogroup" aria-label={t("hub.meetings.event.picker.title")}>{choices.map((choice) => <EventRow key={choice.event.ref} choice={choice} isOn={choice.event.ref === selected} onChoose={() => setSelected(choice.event.ref)} />)}</div>)}
      </div>
      <DialogButtons><HubButton title={t("common.cancel")} role="secondary" onPress={onCancel} /><HubButton title={t("hub.meetings.event.picker.link")} isDefault isEnabled={chosen !== undefined} onPress={() => { if (chosen) onLink(chosen); }} /></DialogButtons>
    </div>
  );
}
