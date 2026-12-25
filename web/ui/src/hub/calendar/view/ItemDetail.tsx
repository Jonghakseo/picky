/** The details of a meeting or an event, and what can be done with it from here (`PickyHubCalendarItemDetail`). */
import type { JSX } from "preact";
import { Icon, type SymbolName } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton } from "../../components/buttons";
import { HubInlineStatus } from "../../components/states";
import { HubSwitch } from "../../components/toggles";
import { monthDayWeekday } from "../model/clock";
import { actionsText, answerOf, answerText, guestsText, isRecording, itemTime, titleOf, videoLink, warrantsCaution, type CalendarItem } from "../model/items";
import { linkCandidates, recordChoice, recordPhase, startsRecording, type RecordChoice } from "../model/timeline";
import type { CalendarActions, CalendarData, CalendarEvent, CalendarMeeting } from "../model/types";
import { useWrapMark } from "../../components/fit";

export interface ItemDetailProps {
  item: CalendarItem;
  /** Every item of the period: a recording and an event at the same time are offered as a pair. */
  items: readonly CalendarItem[];
  now: number;
  data: CalendarData;
  actions: CalendarActions;
  onOpenBriefing: (inboxItemId: string) => void;
  /** Asks before a recurring event leaves meeting mode. */
  onExclude: (item: CalendarItem, seriesRef: string, title: string) => void;
}

const MOST_PAIRS = 2;
const MINUTE_MS = 60_000;

const Hint = ({ text }: { text: string }): JSX.Element => <p class="hc-hint">{text}</p>;
const Meta = ({ icon, text, isCaution = false }: { icon: SymbolName; text: string; isCaution?: boolean }): JSX.Element => <div class="hc-meta"><Icon name={icon} size={13} /><span class={isCaution ? "hb-tone-warning" : "hb-selectable"}>{text}</span></div>;

function whenText(item: CalendarItem): string {
  const day = monthDayWeekday(item.start);
  if (item.isAllDay) return `${day} \u00b7 ${t("hub.calendar.allDay")}`;
  const minutes = item.kind === "meeting" ? Math.floor((item.meeting.durationMs ?? 0) / MINUTE_MS) : 0;
  return `${day} ${itemTime(item, { isRange: true })}${minutes > 0 ? ` \u00b7 ${t("hub.calendar.item.recordedMinutes", minutes)}` : ""}`;
}

interface PartProps extends ItemDetailProps {
  choice: RecordChoice;
  isBusy: boolean;
}

function RecordButton({ item, choice, isBusy, actions, role = "primary" }: PartProps & { role?: "primary" | "secondary" }): JSX.Element {
  const target = item.kind === "event" ? { event: item.googleEvent } : { meetingId: item.meeting.id };
  return <HubButton title={t("hub.meetings.startRecording")} role={role} icon="mic" isBusy={isBusy && role === "primary"} isEnabled={!isBusy} onPress={() => actions.startRecording(target, choice.kind === "switch")} />;
}
/** Under "start recording" while another meeting records: that one ends. */
const SwitchNote = ({ choice }: { choice: RecordChoice }): JSX.Element | null => (choice.kind === "switch" ? <Hint text={t("hub.calendar.event.switchRecording.detail", titleOf(choice.recording))} /> : null);

function Planned(props: PartProps & { meeting: CalendarMeeting; seriesRef: string | undefined }): JSX.Element {
  const { item, meeting, seriesRef, choice, isBusy, now, actions, onOpenBriefing, onExclude } = props;
  const { event, briefingItemId } = meeting;
  // One thing at a time: the switch before the meeting, the button while it can be recorded, neither once it is over.
  const isBefore = event === undefined || recordPhase(event, now) === "notYet";
  const canRecord = startsRecording(choice);
  return (
    <>
      <hr />
      {isBefore && <div class="hc-switch"><span>{t("hub.meetings.autoRecord")}</span><HubSwitch label={t("hub.meetings.autoRecord")} size="mini" isOn={meeting.autoRecord === true} isEnabled={!isBusy} onChange={(isOn) => actions.setAutoRecord(meeting.id, isOn)} /></div>}
      {(canRecord || briefingItemId !== undefined) && (
        <div class="hc-buttons">
          {canRecord && <RecordButton {...props} />}
          {briefingItemId !== undefined && <HubButton title={t("hub.calendar.item.openBriefing")} role={canRecord ? "secondary" : "primary"} icon="envelope" onPress={() => onOpenBriefing(briefingItemId)} />}
        </div>
      )}
      <SwitchNote choice={choice} />
      <div class="hc-links">
        <button type="button" class="hc-link hb-focus" onClick={() => actions.openMeeting(meeting.id)}>{t("hub.calendar.item.openMeeting")}</button>
        {seriesRef !== undefined && !item.googleEvent?.seriesExcluded && <button type="button" class="hc-link hb-focus" disabled={isBusy} onClick={() => onExclude(item, seriesRef, event?.title ?? meeting.title)}>{t("hub.meetings.series.exclude")}</button>}
      </div>
    </>
  );
}

function Recorded({ meeting, actions }: { meeting: CalendarMeeting; actions: CalendarActions }): JSX.Element {
  const isLive = isRecording(meeting);
  return (
    <>
      <div class="hc-meta"><span class={`hb-tone-${isLive ? "danger" : "action"}`}><Icon name={isLive ? "mic.fill" : "checklist"} size={13} /></span><span>{isLive ? t("hub.meetings.status.recording") : actionsText(meeting.actionCounts)}</span></div>
      <div class="hc-buttons"><HubButton title={t("hub.calendar.item.openMeeting")} icon="arrow.up.right" onPress={() => actions.openMeeting(meeting.id)} /></div>
    </>
  );
}

/** An occurrence of a recurring event the user took out of meeting mode: why it is no meeting, and the way back. */
function Excluded(props: PartProps & { event: CalendarEvent; canPlan: boolean }): JSX.Element {
  const { item, event, canPlan, choice, isBusy, actions } = props;
  const row = useWrapMark<HTMLDivElement>();
  return (
    <>
      <hr />
      <Hint text={t("hub.meetings.series.excluded.note")} />
      <div ref={row} class="hc-buttons hc-buttons-stack">
        <HubButton title={t("hub.meetings.series.include")} icon="repeat" isBusy={isBusy} onPress={() => event.seriesRef && actions.setSeriesExcluded(item.id, event.seriesRef, false, event.title)} />
        {startsRecording(choice) ? <RecordButton {...props} role="secondary" /> : canPlan && <HubButton title={t("hub.meetings.series.planOnce")} role="secondary" icon="waveform" isEnabled={!isBusy} onPress={() => actions.planMeeting(event)} />}
      </div>
      <SwitchNote choice={choice} />
    </>
  );
}

function PlainEvent(props: PartProps & { event: CalendarEvent }): JSX.Element | null {
  const { item, event, choice, isBusy, now, data, actions } = props;
  const canPlan = !item.isAllDay && item.start > now;
  const canRecord = startsRecording(choice);
  if (choice.kind === "link") {
    const { id } = choice.recording;
    return <><div class="hc-buttons"><HubButton title={t("hub.calendar.link.toRecording")} icon="link" isBusy={data.busy.has(`meeting:${id}`)} onPress={() => actions.linkMeeting(id, event)} /></div><Hint text={t("hub.calendar.link.hint")} /></>;
  }
  if (event.seriesExcluded) return <Excluded {...props} canPlan={canPlan} />;
  if (!canRecord && !canPlan) return null;
  return (
    <>
      {canPlan && <Hint text={t("hub.calendar.event.hint")} />}
      <div class="hc-buttons">
        {canRecord && <RecordButton {...props} />}
        {canPlan && <HubButton title={t("hub.calendar.event.plan")} role={canRecord ? "secondary" : "primary"} icon="waveform" isBusy={isBusy} onPress={() => actions.planMeeting(event)} />}
      </div>
      <SwitchNote choice={choice} />
    </>
  );
}

/** A recording and an event at the same time are shown twice until the user links them. */
function Pairs({ item, others, isBusy, actions }: { item: CalendarItem; others: readonly CalendarItem[]; isBusy: boolean; actions: CalendarActions }): JSX.Element | null {
  if (others.length === 0) return null;
  const isMeeting = item.kind !== "event";
  return (
    <>
      <hr />
      <h4>{t(isMeeting ? "hub.calendar.link.eventsTitle" : "hub.calendar.link.recordingsTitle")}</h4>
      {others.map((other) => {
        const [meeting, event] = [item.meeting ?? other.meeting, item.kind === "event" ? item.googleEvent : other.googleEvent];
        return meeting && event && (
          <div key={other.id} class="hc-pair">
            <span>{titleOf(other)} {"\u00b7"} {itemTime(other, { isRange: true })}</span>
            <HubButton title={t(isMeeting ? "hub.calendar.link.toEvent" : "hub.calendar.link.toRecording")} role="secondary" icon="link" isBusy={isBusy} onPress={() => actions.linkMeeting(meeting.id, event)} />
          </div>
        );
      })}
      <Hint text={t("hub.calendar.link.hint")} />
    </>
  );
}

export function ItemDetail(props: ItemDetailProps): JSX.Element {
  const { item, items, now, data, actions } = props;
  const candidates = linkCandidates(item, items, now);
  const choice = recordChoice(item, data.recording, candidates, recordPhase(item, now) === "open");
  const part = { ...props, choice, isBusy: data.busy.has(item.id) };
  const [answer, guests, link, failure] = [answerOf(item), guestsText(item), videoLink(item), data.failures[item.id]];
  const seriesRef = item.googleEvent?.seriesRef ?? item.meeting?.event?.seriesRef;
  // The recording at the top is not offered a second time below.
  const others = candidates.filter((other) => choice.kind !== "link" || other.meeting?.id !== choice.recording.id).slice(0, MOST_PAIRS);
  return (
    <div class="hc-detail">
      {choice.kind === "link" && <div class="hc-callout"><Icon name="mic.fill" size={14} /><div><span>{t("hub.calendar.link.recordingNow")}</span><strong>{titleOf(choice.recording)}</strong></div></div>}
      <p class="hc-when">{whenText(item)}</p>
      <h3 class="hb-selectable">{titleOf(item)}</h3>
      {seriesRef !== undefined && <Meta icon="repeat" text={t("hub.meetings.series.repeats")} />}
      {guests !== "" && <Meta icon="person.2" text={guests} />}
      {answer && <Meta icon={answer === "accepted" ? "checkmark.circle" : "questionmark.circle"} text={t("hub.calendar.response", answerText(answer))} isCaution={warrantsCaution(answer)} />}
      {item.googleEvent?.location && <Meta icon="mappin" text={item.googleEvent.location} />}
      {link && <button type="button" class="hc-meta hc-link-row hb-focus" title={link.url} onClick={() => actions.openLink(link.url)}><Icon name="video" size={13} /><span>{link.host}</span></button>}
      {item.kind === "planned" && <Planned {...part} meeting={item.meeting} seriesRef={seriesRef} />}
      {item.kind === "meeting" && <Recorded meeting={item.meeting} actions={actions} />}
      {item.kind === "event" && <PlainEvent {...part} event={item.googleEvent} />}
      <Pairs item={item} others={others} isBusy={part.isBusy} actions={actions} />
      {failure !== undefined && <HubInlineStatus tone="error" message={failure} />}
    </div>
  );
}
