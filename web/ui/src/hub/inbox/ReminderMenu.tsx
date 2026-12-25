/** When an item should come back: three times to press, or one of the user's own (`PickyHubInboxReminderMenu`, `PickyCustomSendTimeView`). */
import type { JSX, RefObject } from "preact";
import { useReducer, useState } from "preact/hooks";
import { Icon } from "../../icon/Icon";
import { t } from "../../i18n";
import { relativeTitle } from "../../room/policy/schedule";
import { HubButton, HubGlyphButton } from "../components/buttons";
import { HubTextField } from "../components/fields";
import { HubMenuPicker } from "../components/menus";
import { HubPopover } from "../components/popover";
import { clock, fullDate, monthDayWeekday } from "../calendar/model/clock";
import { isSameDay } from "../calendar/model/days";
import { answerOf, canShowMonth, dayTitle, listedDays, monthDays, monthTitle, openDraft, reduceDraft, timeSlots, weekdayInitials } from "./custom-time";
import { REMINDERS, reminderAt } from "./presentation";

/** The last row of the days: any other date, from the month. */
const OTHER_DATE = -1;

function CustomTime({ title, arrival, onBack, onCancel, onConfirm }: { title: string; arrival?: number; onBack: () => void; onCancel: () => void; onConfirm: (at: number) => void }): JSX.Element {
  const [now] = useState(Date.now);
  const [draft, send] = useReducer(reduceDraft, undefined, () => openDraft(arrival, now));
  const answer = answerOf(draft, now);
  const listed = listedDays(now);
  const days = listed.includes(draft.day) ? listed : [...listed, draft.day].sort((one, other) => one - other);
  const slots = timeSlots(draft.day, now);
  const confirm = (): void => {
    send({ type: "committed", now });
    if (answer.kind === "valid") onConfirm(answer.at);
  };
  return (
    <div class="hin-custom">
      <button type="button" class="hin-remind-title hb-focus" aria-label={t("hud.composer.sendTiming.custom.back")} onClick={onBack}><Icon name="chevron.left" size={11} />{t("hud.composer.sendTiming.custom")}</button>
      <div class="hin-custom-row">
        <HubMenuPicker label={t("hud.composer.sendTiming.custom.day")} value={draft.day} options={[...days.map((day) => ({ value: day, title: dayTitle(day, now) })), { value: OTHER_DATE, title: t("hud.composer.sendTiming.custom.otherDate") }]} onChange={(day) => send(day === OTHER_DATE ? { type: "openMonth" } : { type: "day", day })} />
        <span class="hin-custom-time">
          <HubTextField label={t("hud.composer.sendTiming.custom.time")} value={draft.text} isInvalid={draft.showsError} onInput={(text) => send({ type: "typed", text })} onSubmit={confirm} onFocusChange={(isFocused) => { if (!isFocused) send({ type: "committed", now }); }} />
          <span class="hin-custom-slots"><HubMenuPicker label={t("hud.composer.sendTiming.custom.timeSlots")} value={answer.kind === "valid" && slots.includes(answer.at) ? answer.at : undefined} options={slots.map((at) => ({ value: at, title: clock(at) }))} isEnabled={slots.length > 0} onChange={(at) => at !== undefined && send({ type: "slot", at })} /></span>
        </span>
      </div>
      {/* Not `HubMonth`: the Mac has a month of its own here, six weeks high, that leaves out the past (`PickyCustomSendTimeView`). */}
      {draft.showsMonth && (
        <div class="hin-month">
          <header><strong>{monthTitle(draft)}</strong>{([-1, 1] as const).map((by) => <HubGlyphButton key={by} icon={by < 0 ? "chevron.left" : "chevron.right"} size={12} isRound label={t(by < 0 ? "hud.composer.sendTiming.custom.previousMonth" : "hud.composer.sendTiming.custom.nextMonth")} isEnabled={canShowMonth(draft, by, now)} onPress={() => send({ type: "month", by })} />)}</header>
          <div aria-hidden="true">{weekdayInitials().map((initial, index) => <span key={index}>{initial}</span>)}</div>
          <div>{monthDays(draft, now).map(({ day, isInMonth, isSelectable }) => <button key={day} type="button" class="hb-focus" disabled={!isSelectable} data-outside={!isInMonth || undefined} data-today={isSameDay(day, now) || undefined} aria-pressed={isInMonth && day === draft.day} aria-label={fullDate(day)} onClick={() => send({ type: "day", day })}>{new Date(day).getDate()}</button>)}</div>
        </div>
      )}
      <footer>
        <span data-error={answer.kind === "past" || draft.showsError || undefined} aria-live="polite">{answer.kind === "valid" ? relativeTitle(now, answer.at) : answer.kind === "past" ? t("hud.composer.sendTiming.custom.past") : draft.showsError && t("hud.composer.sendTiming.custom.timeExample")}</span>
        <HubButton title={t("common.cancel")} role="secondary" onPress={onCancel} />
        <HubButton title={title} isEnabled={answer.kind === "valid"} onPress={confirm} />
      </footer>
    </div>
  );
}

export interface ReminderMenuProps {
  anchor: RefObject<HTMLElement | null>;
  /** The button that opened it, and the one that ends the custom time. */
  title: string;
  /** When the item arrives now. */
  arrival?: number;
  onConfirm: (at: number) => void;
  onClose: () => void;
}
export function ReminderMenu({ anchor, title, arrival, onConfirm, onClose }: ReminderMenuProps): JSX.Element {
  const [isCustom, setCustom] = useState(false);
  const [now] = useState(Date.now);
  const finish = (at: number): void => {
    onClose();
    onConfirm(at);
  };
  return (
    // Each of the two takes the focus when it opens.
    <HubPopover key={String(isCustom)} edge="above" anchor={anchor} label={title} onClose={onClose}>
      {isCustom ? <CustomTime title={title} {...(arrival === undefined ? {} : { arrival })} onBack={() => setCustom(false)} onCancel={onClose} onConfirm={finish} /> : (
        <div class="hin-remind">
          <h3 class="hin-remind-title">{title}</h3>
          {REMINDERS.map(({ days, titleKey }) => {
            const at = reminderAt(days, now);
            return <button key={days} type="button" class="hin-remind-row hb-focus" onClick={() => finish(at)}><span>{t(titleKey)}</span><em>{monthDayWeekday(at)} {clock(at)}</em></button>;
          })}
          <hr />
          <button type="button" class="hin-remind-row hb-focus" onClick={() => setCustom(true)}><span>{t("hud.composer.sendTiming.custom")}</span><Icon name="chevron.right" size={11} /></button>
        </div>
      )}
    </HubPopover>
  );
}
