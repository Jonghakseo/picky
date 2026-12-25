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
import type { AlarmNotice, DockModel, MailNotice, MeetingNotice } from "./model";
import { alarmStatus } from "./text";

export interface NoticeActions {
  snoozeAlarm(): void;
  dismissAlarm(): void;
  openMail(): void;
  /** The meeting's card, or away with it. */
  openMeeting(): void;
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

export function MailRow({ mail, model, actions }: { mail: MailNotice; model: DockModel; actions: NoticeActions }): JSX.Element {
  return (
    <button type="button" class="dock-notice is-mail" data-notice="mail" data-control title={mail.title} aria-label={t("inbox.dock.accessibility", mail.title)} onClick={() => actions.openMail()}>
      <span class="dock-lane-icon"><MailGlyph mail={mail} side={model.metrics.rowGlyphSide + 7} /></span>
      <span class="dock-lane-label">
        <span class="dock-row-text">
          <span class="dock-title">{mail.title}</span>
          {model.metrics.showsDetailLine ? <span class="dock-detail">{t("inbox.dock.detail", mail.source)}</span> : null}
        </span>
      </span>
    </button>
  );
}

export const MeetingGlyph = ({ meeting, side }: { meeting: MeetingNotice; side: number }): JSX.Element => <span class="dock-meeting-glyph" data-tone={meeting.tone} style={{ height: `${side}px` }} aria-hidden="true"><Icon name={meeting.symbol} size={side * 0.8} /></span>;

export const meetingLabel = ({ title, detail, timer }: MeetingNotice): string => t("meeting.dock.accessibility", title, [timer, detail].filter(Boolean).join(" "));

export function MeetingWords({ meeting }: { meeting: MeetingNotice }): JSX.Element {
  return <span class="dock-meeting-words">{meeting.timer ? <span class="dock-meeting-timer">{meeting.timer}</span> : null}<span class={meeting.keepsEnd ? "keeps-end" : ""}><bdi>{meeting.detail}</bdi></span></span>;
}

export function MeetingRow({ meeting, model, actions }: { meeting: MeetingNotice; model: DockModel; actions: NoticeActions }): JSX.Element {
  return (
    <button type="button" class="dock-notice is-meeting" data-tone={meeting.tone} data-notice="meeting" data-control title={meetingLabel(meeting)} aria-label={meetingLabel(meeting)} onClick={() => actions.openMeeting()}>
      <span class="dock-lane-icon"><MeetingGlyph meeting={meeting} side={model.metrics.rowGlyphSide + 7} /></span>
      <span class="dock-lane-label">
        <span class="dock-row-text">
          {model.metrics.showsDetailLine ? <><span class="dock-title">{meeting.title}</span><span class="dock-detail"><MeetingWords meeting={meeting} /></span></> : <span class="dock-title">{`${meeting.timer ?? meeting.detail} \u00b7 ${meeting.title}`}</span>}
        </span>
      </span>
    </button>
  );
}
