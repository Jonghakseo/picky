/** When to send: after this reply, at one of the usual times, or at one of the user's own (PickySendTimingMenuView, PickyCustomSendTimeView.swift). */
import type { ReadonlySignal, Signal } from "@preact/signals";
import type { ComponentType, JSX } from "preact";
import { useEffect, useReducer, useRef, useState } from "preact/hooks";
import { Icon } from "@ui/icon/Icon";
import { t } from "@ui/i18n";
import { clock, fullDate } from "@ui/hub/calendar/model/clock";
import { isSameDay } from "@ui/hub/calendar/model/days";
import { answerOf, canShowMonth, dayTitle, listedDays, monthDays, monthTitle, openDraft, reduceDraft, timeSlots, weekdayInitials } from "@ui/hub/inbox/custom-time";
import type { SendTimingMenuProps } from "@ui/room/composer/SendTimingMenu";
import { delayMilliseconds, relativeTitle } from "@ui/room/policy/schedule";
import type { Anchor } from "../../dock/model";
import { Layer, Menu, type MenuItem } from "../../hud/Popups";

/** The Host takes a message this far ahead. */
const MAX_DAYS = 365;

export interface TimingContext {
  /** `plugin`: nothing here can send later until it is installed. `textOnly`: the screen goes with the next message, which a timed one cannot take. */
  blocked: ReadonlySignal<"plugin" | "textOnly" | undefined>;
  install: { state: ReadonlySignal<{ isRunning: boolean; failure?: string }>; run(): void; isWatched: Signal<boolean> };
  /** The arrow beside the send button. */
  anchor(): Anchor | undefined;
  hint: string;
}

export const sendTimingOf = (context: TimingContext): ComponentType<SendTimingMenuProps> => (props) => <SendTiming {...context} {...props} />;

function SendTiming({ blocked, install, anchor, hint, options, onAfterCurrentReply, onSchedule, onDismiss }: TimingContext & SendTimingMenuProps): JSX.Element | null {
  const [isCustom, setCustom] = useState(false);
  const [at] = useState(anchor);
  useEffect(() => { install.isWatched.value = true; return () => { install.isWatched.value = false; }; }, []);
  if (!at) return null;
  const reason = blocked.value;
  const { isRunning, failure } = install.state.value;
  const schedule = (time: number): void => onSchedule(Math.max(1_000, Math.round(time - Date.now())));
  return (
    <Layer key={String(isCustom)} at={at} side="bottom" role="dialog" label={t("hud.composer.sendTiming.title")} class="tm" width={264} onClose={onDismiss} onEscape={() => { if (isCustom) setCustom(false); return isCustom; }}>
      {isCustom ? <CustomTime onBack={() => setCustom(false)} onCancel={onDismiss} onSchedule={schedule} /> : (
        <>
          <h2>{t("hud.composer.sendTiming.title")}</h2>
          {options.map(({ id, timing, title, detail, enabled }, index) => {
            const isOn = enabled && (timing.kind === "afterCurrentReply" || reason === undefined);
            return (
              <>
                {index === 1 || timing.kind === "custom" ? <hr key={`${id}-rule`} /> : null}
                <button key={id} type="button" class="st-row" disabled={!isOn} title={timing.kind !== "afterCurrentReply" && reason === "textOnly" ? t("hud.composer.sendTiming.textOnly") : undefined} onClick={() => {
                  if (timing.kind === "afterCurrentReply") onAfterCurrentReply();
                  else if (timing.kind === "custom") setCustom(true);
                  else onSchedule(delayMilliseconds(timing, Date.now())!);
                }}><span>{title}</span>{timing.kind === "afterCurrentReply" ? <kbd aria-hidden="true">{hint}</kbd> : null}{detail ? <em>{detail}</em> : null}{timing.kind === "custom" ? <Icon name="chevron.right" size={8} /> : null}</button>
              </>
            );
          })}
          {reason === "plugin" ? (
            <div class="tm-plugin">
              <p>{t("hud.composer.sendTiming.pluginRequired")}</p>
              {failure ? <p class="st-error" role="alert">{failure}</p> : null}
              <button type="button" class="st-button" disabled={isRunning} onClick={install.run}>{isRunning ? t("hud.composer.sendTiming.installing") : t("hud.composer.sendTiming.install")}</button>
            </div>
          ) : null}
        </>
      )}
    </Layer>
  );
}

function CustomTime({ onBack, onCancel, onSchedule }: { onBack: () => void; onCancel: () => void; onSchedule: (at: number) => void }): JSX.Element {
  const [now] = useState(Date.now);
  const [draft, send] = useReducer(reduceDraft, undefined, () => openDraft(undefined, now));
  const [menu, setMenu] = useState<{ kind: "day" | "time"; at: Anchor } | undefined>(undefined);
  const field = useRef<HTMLInputElement>(null);
  const answer = answerOf(draft, now);
  const schedule = (): void => {
    send({ type: "committed", now });
    if (answer.kind === "valid") onSchedule(answer.at);
  };
  const toggle = (kind: "day" | "time") => (event: MouseEvent): void => setMenu(menu?.kind === kind ? undefined : { kind, at: (event.currentTarget as HTMLElement).getBoundingClientRect() });
  const near = answer.kind === "valid" ? answer.at : undefined;
  const items: MenuItem[] = menu?.kind === "time"
    ? timeSlots(draft.day, now).map((at) => ({ label: clock(at), checked: at === near, isNear: near !== undefined && Math.abs(at - near) < 450_000, onSelect: () => send({ type: "slot", at }) }))
    : [...listedDays(now).map((day): MenuItem => ({ label: dayTitle(day, now), checked: isSameDay(day, draft.day), onSelect: () => send({ type: "day", day }) })), "separator", { label: t("hud.composer.sendTiming.custom.otherDate"), checked: false, onSelect: () => send({ type: "openMonth" }) }];
  return (
    <form class="tm-custom" onSubmit={(event) => { event.preventDefault(); schedule(); }}>
      <button type="button" class="st-back" aria-label={t("hud.composer.sendTiming.custom.back")} onClick={onBack}><Icon name="chevron.left" size={9} />{t("hud.composer.sendTiming.custom")}</button>
      <div class="tm-chips">
        <button type="button" class={`tm-chip is-day${draft.showsMonth ? " is-open" : ""}`} aria-haspopup="menu" aria-expanded={menu?.kind === "day"} aria-label={`${t("hud.composer.sendTiming.custom.day")}, ${dayTitle(draft.day, now)}`} onClick={toggle("day")}><span>{dayTitle(draft.day, now)}</span><Icon name="chevron.up.chevron.down" size={9} /></button>
        <span class={`tm-chip is-time${draft.showsError ? " has-error" : ""}`}>
          <input ref={field} data-autofocus value={draft.text} aria-label={t("hud.composer.sendTiming.custom.time")} aria-invalid={draft.showsError} spellcheck={false} onInput={(event) => send({ type: "typed", text: event.currentTarget.value })} onBlur={() => send({ type: "committed", now })} onKeyDown={(event) => {
            // A form whose button is off takes no Return, and this one says what is wrong.
            if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            schedule();
          }} />
          <button type="button" aria-haspopup="menu" aria-expanded={menu?.kind === "time"} aria-label={t("hud.composer.sendTiming.custom.timeSlots")} onClick={toggle("time")}><Icon name="chevron.up.chevron.down" size={9} /></button>
        </span>
      </div>
      {draft.showsMonth ? (
        <div class="tm-month">
          <header><strong>{monthTitle(draft)}</strong>{([-1, 1] as const).map((by) => <button key={by} type="button" aria-label={by < 0 ? t("hud.composer.sendTiming.custom.previousMonth") : t("hud.composer.sendTiming.custom.nextMonth")} disabled={!canShowMonth(draft, by, now, MAX_DAYS)} onClick={() => send({ type: "month", by })}><Icon name={by < 0 ? "chevron.left" : "chevron.right"} size={11} /></button>)}</header>
          <div aria-hidden="true">{weekdayInitials().map((initial, index) => <span key={index}>{initial}</span>)}</div>
          <div>{monthDays(draft, now, MAX_DAYS).map(({ day, isInMonth, isSelectable }) => <button key={day} type="button" disabled={!isSelectable} data-outside={!isInMonth || undefined} data-today={isSameDay(day, now) || undefined} aria-pressed={isInMonth && day === draft.day} aria-label={fullDate(day)} onClick={() => send({ type: "day", day })}>{new Date(day).getDate()}</button>)}</div>
        </div>
      ) : null}
      <footer>
        <span class={answer.kind === "past" || draft.showsError ? "st-error" : ""} aria-live="polite">{answer.kind === "valid" ? relativeTitle(now, answer.at) : answer.kind === "past" ? t("hud.composer.sendTiming.custom.past") : draft.showsError ? t("hud.composer.sendTiming.custom.timeExample") : ""}</span>
        <button type="button" class="st-button" onClick={onCancel}>{t("common.cancel")}</button>
        <button type="submit" class="st-button is-primary" disabled={answer.kind !== "valid"}>{t("hud.composer.sendTiming.custom.schedule")}</button>
      </footer>
      {menu ? <Menu items={items} at={menu.at} side="bottom" label={menu.kind === "day" ? t("hud.composer.sendTiming.custom.day") : t("hud.composer.sendTiming.custom.timeSlots")} onClose={() => setMenu(undefined)} /> : null}
    </form>
  );
}
