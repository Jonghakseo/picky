/**
 * The ringing alarm and the inbox's arrival notice: fixed chrome before the list, one row or cell each
 * (Picky/HUD/Dock/PickyHUDDockAlarmViews.swift, PickyHUDDockMailViews.swift).
 */
import type { JSX } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { t } from "@ui/i18n";
import { Checkmark, ClockArrowCirclepath } from "@ui/room/icons";
import { useHover } from "../page/hover";
import { Glyph } from "@ui/icon/Glyph";
import { alarm as alarmMissed, alarmWavesLeftAndRightFill, envelopeFill } from "@ui/icon/glyphs.generated";
import { Icon } from "@ui/icon/Icon";
import type { AlarmNotice, DockModel, MailNotice, MeetingNotice, MeetingNoticeButton } from "./model";
import { alarmStatus } from "./text";

export interface NoticeActions {
  snoozeAlarm(): void;
  dismissAlarm(): void;
  openMail(): void;
  dismissMail(): void;
  /** The meeting's card, or away with it. */
  openMeeting(): void;
  pressMeeting(role: MeetingNoticeButton["role"]): void;
}

function Others({ count, kind }: { count: number; kind: "alarm" | "mail" }): JSX.Element | null {
  return count > 0 ? <span class={`dock-others is-${kind}`}>+{count}</span> : null;
}

export function AlarmGlyph({ alarm, side }: { alarm: AlarmNotice; side: number }): JSX.Element {
  return (
    <span class={`dock-alarm-glyph${alarm.ringing ? " is-ringing" : ""}`} style={{ height: `${side}px` }} aria-hidden="true">
      <Glyph glyph={alarm.ringing ? alarmWavesLeftAndRightFill : alarmMissed} size={side * 0.92} />
      <Others count={alarm.others} kind="alarm" />
    </span>
  );
}

export function MailGlyph({ mail, side }: { mail: MailNotice; side: number }): JSX.Element {
  return <span class="dock-mail-glyph" style={{ height: `${side}px` }} aria-hidden="true"><Glyph glyph={envelopeFill} size={side * 0.8} /><Others count={mail.others} kind="mail" /></span>;
}

const FULL = 0;
const SHORTEST = 3;

/** Labels shorten in steps instead of truncating: the clock icon goes, OK becomes a check, then snooze becomes "5 min". */
export function AlarmButtons({ alarm, actions, fills = false }: { alarm: AlarmNotice; actions: NoticeActions; fills?: boolean }): JSX.Element {
  const row = useRef<HTMLSpanElement>(null);
  const [step, setStep] = useState(FULL);
  useLayoutEffect(() => {
    const node = row.current;
    if (node && step < SHORTEST && node.scrollWidth > node.clientWidth) setStep(step + 1);
  });
  const snooze = t(step < SHORTEST ? "alarm.card.snooze" : "alarm.dock.snooze.short");
  return (
    <span ref={row} class={`dock-alarm-buttons${fills ? " is-filling" : ""}`} data-control>
      {alarm.ringing ? (
        <button type="button" title={t("alarm.card.snooze.help")} onClick={() => actions.snoozeAlarm()}>
          {step === FULL ? <ClockArrowCirclepath size={14} /> : null}
          <span>{snooze}</span>
        </button>
      ) : null}
      <button type="button" class="is-prominent" title={t("alarm.card.dismiss")} aria-label={t("alarm.card.dismiss")} onClick={() => actions.dismissAlarm()}>
        {step < 2 ? <span>{t("alarm.card.dismiss")}</span> : <Checkmark size={11} />}
      </button>
    </span>
  );
}

export function AlarmRow({ alarm, model, actions, expanded }: { alarm: AlarmNotice; model: DockModel; actions: NoticeActions; expanded: boolean }): JSX.Element {
  const node = useRef<HTMLDivElement>(null);
  const hovered = useHover(node);
  return (
    <div ref={node} class={`dock-notice is-alarm${alarm.ringing ? " is-ringing" : ""}`} data-notice="alarm" data-control title={alarm.message} role="group" aria-label={`${t(alarm.ringing ? "alarm.dock.ringing" : "alarm.card.missed")}, ${alarm.message}`}>
      <span class="dock-lane-icon"><AlarmGlyph alarm={alarm} side={model.metrics.rowGlyphSide + 7} /></span>
      <span class="dock-lane-label">
        {hovered && expanded ? <AlarmButtons alarm={alarm} actions={actions} fills /> : (
          <span class="dock-row-text">
            <span class="dock-title">{alarm.message}</span>
            {model.metrics.showsDetailLine ? <span class="dock-detail">{alarmStatus(alarm, model.now, model.locale)}</span> : null}
          </span>
        )}
      </span>
    </div>
  );
}

/** The Mac's "Dismiss" action of the notice: only somebody who listens to the dock meets it. */
export const MailDismiss = ({ actions }: { actions: NoticeActions }): JSX.Element => <button type="button" class="dock-mail-dismiss" tabIndex={-1} onClick={() => actions.dismissMail()}>{t("common.dismiss")}</button>;

export function MailRow({ mail, model, actions }: { mail: MailNotice; model: DockModel; actions: NoticeActions }): JSX.Element {
  return (
    <>
      <button type="button" class="dock-notice is-mail" data-notice="mail" data-control title={mail.title} aria-label={t("inbox.dock.accessibility", mail.title)} onClick={() => actions.openMail()}>
        <span class="dock-lane-icon"><MailGlyph mail={mail} side={model.metrics.rowGlyphSide + 7} /></span>
        <span class="dock-lane-label">
          <span class="dock-row-text">
            <span class="dock-title">{mail.title}</span>
            {model.metrics.showsDetailLine ? <span class="dock-detail">{t("inbox.dock.detail", mail.source)}</span> : null}
          </span>
        </span>
      </button>
      <MailDismiss actions={actions} />
    </>
  );
}

export const MeetingGlyph = ({ meeting, side }: { meeting: MeetingNotice; side: number }): JSX.Element => (
  <span class={`dock-meeting-glyph${meeting.symbol === "mic.fill" ? (meeting.tone === "recording" ? " is-live" : " needs-attention") : ""}`} data-tone={meeting.tone} style={{ height: `${side}px` }} aria-hidden="true"><Icon name={meeting.symbol} size={side * 0.8} /></span>
);

export const meetingLabel = ({ title, detail, timer }: MeetingNotice): string => t("meeting.dock.accessibility", title, [timer, detail].filter(Boolean).join(" \u00b7 "));

export function MeetingWords({ meeting }: { meeting: MeetingNotice }): JSX.Element {
  return <span class={`dock-meeting-words${meeting.isSaid ? " is-said" : ""}`}>{meeting.timer ? <span class="dock-meeting-timer">{`${meeting.timer} \u00b7`}</span> : null}<span class={meeting.keepsEnd ? "keeps-end" : ""}><bdi>{meeting.detail}</bdi></span></span>;
}

/** Every button as text, then the secondary ones as icons, then all, then tighter ones. None is ever dropped. */
export function MeetingButtons({ meeting, actions, fills = false }: { meeting: MeetingNotice; actions: NoticeActions; fills?: boolean }): JSX.Element {
  const row = useRef<HTMLSpanElement>(null);
  const [step, setStep] = useState(FULL);
  const buttons = meeting.buttons ?? [];
  const words = buttons.map(({ title }) => title).join("\n");
  useLayoutEffect(() => setStep(FULL), [words]);
  useLayoutEffect(() => {
    const node = row.current;
    if (node && step < SHORTEST && node.scrollWidth > node.clientWidth) setStep(step + 1);
  });
  return (
    <span ref={row} class={`dock-alarm-buttons is-meeting-buttons${fills ? " is-filling" : ""}${step === SHORTEST ? " is-tight" : ""}`} data-control>
      {buttons.map(({ role, title, symbol, isProminent }, index) => {
        const isIcon = step >= 2 || (step === 1 && index < buttons.length - 1);
        return <button key={role} type="button" class={`${isProminent ? "is-prominent" : ""}${isIcon && step === 1 ? " is-own-width" : ""}`} title={title} aria-label={title} onClick={() => actions.pressMeeting(role)}>{isIcon ? <Icon name={symbol} size={11} /> : <span>{title}</span>}</button>;
      })}
    </span>
  );
}

export function MeetingRow({ meeting, model, actions, expanded }: { meeting: MeetingNotice; model: DockModel; actions: NoticeActions; expanded: boolean }): JSX.Element {
  const node = useRef<HTMLDivElement>(null);
  const hovered = useHover(node);
  // Buttons only show under the pointer; the keyboard finds them by the focus inside the row.
  const [hasFocus, setFocus] = useState(false);
  const { showsDetailLine, rowHeight, twoLineRowHeight, rowGlyphSide } = model.metrics;
  const showsDetail = showsDetailLine || meeting.needsDetailLine === true;
  const timer = meeting.titleTimer ?? (showsDetail ? undefined : meeting.compactTimer);
  const showsButtons = expanded && (hovered || hasFocus) && (meeting.buttons?.length ?? 0) > 0;
  const label = meetingLabel(meeting);
  return (
    <div
      ref={node} class="dock-notice is-meeting" data-tone={meeting.tone} data-notice="meeting" data-control title={label} role="group" aria-label={label} style={{ height: `${meeting.needsDetailLine ? twoLineRowHeight : rowHeight}px` }}
      onFocusCapture={() => setFocus(true)} onBlurCapture={(event) => { if (!node.current?.contains(event.relatedTarget as Node | null)) setFocus(false); }}
    >
      <button type="button" class="dock-meeting-open" aria-label={`${t("meeting.dock.open")}, ${label}`} onClick={() => actions.openMeeting()} />
      <span class="dock-lane-icon"><MeetingGlyph meeting={meeting} side={rowGlyphSide + 7} /></span>
      <span class="dock-lane-label">
        {showsButtons ? <MeetingButtons meeting={meeting} actions={actions} fills /> : (
          <span class="dock-row-text">
            <span class="dock-meeting-title"><span class="dock-title">{meeting.title}</span>{timer ? <span class="dock-meeting-timer">{timer}</span> : null}</span>
            {showsDetail ? <span class="dock-detail"><MeetingWords meeting={meeting} /></span> : null}
          </span>
        )}
      </span>
    </div>
  );
}
