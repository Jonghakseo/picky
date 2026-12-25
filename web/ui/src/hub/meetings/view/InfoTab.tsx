/** The Info tab: the facts of a meeting or a conversation, its calendar event, and the deletions (`infoTab` in PickyHubMeetingDetail.swift). */
import type { ComponentChildren, JSX } from "preact";
import { useRef, useState } from "preact/hooks";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton, HubTextLink } from "../../components/buttons";
import { classes } from "../../components/environment";
import { HubMenu } from "../../components/menu";
import { transcriberName } from "../../settings/model/meetings";
import { useMeetings, useSelected } from "../context";
import { attendeeNames, canEditEvent, canEditTime, eventOrigin, eventStartToOffer, isCapturing, showsSpeakerCount, SPEAKER_COUNTS, speakerCountText, transcriberModel } from "../model/detail";
import { durationText, sizeText, spanText, timeOfDay, whenText } from "../model/format";
import { isVirtual, modeName, NO_PERSONA_NAME, personaLine, recordingValue, transcriberValue } from "../model/virtual";
import type { MeetingSummary } from "../types";
import { Label, Note, SmallLink } from "./parts";

interface FactProps {
  label: string;
  value: string;
  /** Nothing is set: the value is gray. */
  isPlaceholder?: boolean;
  help?: string | undefined;
  /** Under the value. */
  children?: ComponentChildren;
  /** At the row's end. */
  accessory?: ComponentChildren;
}
const Fact = ({ label, value, isPlaceholder, help, children, accessory }: FactProps): JSX.Element => (
  <div class="hm-fact"><dt>{label}</dt><dd><span class={classes("hb-selectable", isPlaceholder && "hb-tone-tertiary")} title={help}>{value}</span>{children}</dd>{accessory}</div>
);

/** A pencil and its word; in the narrowest window the pencil alone. */
function Edit({ title, onPress }: { title: string; onPress: () => void }): JSX.Element {
  const { isCompact } = useMeetings();
  return <button type="button" class="hm-edit hb-focus" aria-label={title} title={title} onClick={onPress}><Icon name="pencil" size={10} />{!isCompact && title}</button>;
}

function SpeakerCount(): JSX.Element {
  const { busy, isCompact } = useMeetings();
  const { meeting, setSpeakerCount } = useSelected();
  const [isOpen, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const title = t("hub.meetings.info.speakers.edit");
  const count = meeting.speakerCount ?? 0;
  return (
    <Fact label={t("hub.meetings.info.speakers")} value={speakerCountText(meeting.speakerCount)} accessory={(
      <>
        <button ref={button} type="button" class="hm-edit hb-focus" aria-label={title} title={title} aria-haspopup="menu" aria-expanded={isOpen} disabled={busy.has("speakers")} onClick={() => setOpen(!isOpen)}><Icon name="pencil" size={10} />{!isCompact && title}</button>
        {isOpen && <HubMenu anchor={button} align="end" class="hm-count-menu" label={t("hub.meetings.info.speakers")} items={[0, ...SPEAKER_COUNTS].map((one) => ({ title: speakerCountText(one), isChecked: one === count, onSelect: () => setSpeakerCount(one) }))} onClose={() => setOpen(false)} />}
      </>
    )}>{meeting.speakerCountFromAttendees && <Note text={t("hub.meetings.info.speakers.fromAttendees")} />}</Fact>
  );
}

const timeValue = (meeting: MeetingSummary): string => [whenText(meeting), meeting.durationMs !== undefined && durationText(meeting.durationMs)].filter(Boolean).join(" \u00b7 ");

function Facts(): JSX.Element {
  const { meeting, detail, editTime, editAttendees, editLocation } = useSelected();
  const { attendees, location, transcriber, bytes } = meeting;
  const eventStart = eventStartToOffer(meeting);
  const hasPeople = attendees.length > 0;
  return (
    <dl class="hm-panel hm-facts">
      <Fact label={t("hub.meetings.info.time")} value={timeValue(meeting)} accessory={canEditTime(meeting) && <Edit title={t("hub.meetings.info.time.edit")} onPress={() => editTime()} />}>
        {eventStart !== undefined && <><Note text={t("hub.meetings.info.time.eventStarts", timeOfDay(eventStart))} /><SmallLink title={t("hub.meetings.info.time.useEvent")} onPress={() => editTime(eventStart)} /></>}
      </Fact>
      <Fact label={t("hub.meetings.info.attendees")} value={attendeeNames(meeting) ?? t("hub.meetings.info.attendees.none")} isPlaceholder={!hasPeople} accessory={<Edit title={t(hasPeople ? "hub.meetings.info.attendees.edit" : "hub.meetings.info.attendees.add")} onPress={editAttendees} />} />
      <Fact label={t("hub.meetings.info.location")} value={location ?? t("hub.meetings.info.location.none")} isPlaceholder={location === undefined} accessory={<Edit title={t(location === undefined ? "hub.meetings.info.location.add" : "hub.meetings.info.location.edit")} onPress={editLocation} />} />
      {showsSpeakerCount(meeting, detail) && <SpeakerCount />}
      {transcriber && <Fact label={t("hub.meetings.info.transcriber")} value={transcriberName(transcriber)} help={transcriberModel(transcriber)} />}
      <Fact label={t("hub.meetings.info.size")} value={bytes > 0 ? sizeText(bytes) : t("hub.meetings.info.size.none")} />
    </dl>
  );
}

function CalendarEvent(): JSX.Element {
  const { actions, attempt, busy } = useMeetings();
  const { meeting, isCalendarConnected, linkEvent, connectGoogle } = useSelected();
  const { event } = meeting;
  const isBusy = busy.has("event");
  return (
    <section class="hm-event">
      <Label text={t("hub.meetings.event.title")} />
      <div class="hm-panel">
        {event ? <div><p class="hm-event-title hb-selectable">{event.title}</p><Note text={[spanText(event.start, event.end), eventOrigin(event.origin)].filter(Boolean).join(" \u00b7 ")} /></div>
          : <p class="hm-empty-note">{t(isCalendarConnected === false ? "hub.meetings.event.notConnected" : "hub.meetings.event.none")}</p>}
        {canEditEvent(meeting) && (!event && isCalendarConnected === false ? <div class="hm-buttons"><HubButton title={t("hub.meetings.event.connect")} role="secondary" icon="arrow.up.forward.app" onPress={connectGoogle} /></div> : (
          <div class="hm-buttons">
            <HubButton title={t(event ? "hub.meetings.event.change" : "hub.meetings.event.link")} role="secondary" icon={event ? "arrow.left.arrow.right" : "link"} isBusy={isBusy} onPress={linkEvent} />
            {event && <HubButton title={t("hub.meetings.event.unlink")} role="secondary" icon="minus.circle" isBusy={isBusy} onPress={() => void attempt("event", () => actions.unlinkEvent(meeting.id))} />}
          </div>
        ))}
      </div>
    </section>
  );
}

/** With whom, how, when, who wrote the words, and the recording. */
function ConversationFacts(): JSX.Element {
  const { meeting, detail, confirmDeleteAudio } = useSelected();
  const { virtual, bytes } = meeting;
  return (
    <dl class="hm-panel hm-facts">
      <Fact label={t("hub.meetings.virtual.info.persona")} value={virtual?.personaName ?? NO_PERSONA_NAME}><Note text={personaLine(detail?.persona?.description) ?? t("hub.meetings.virtual.persona.picky.line")} /></Fact>
      {virtual && <Fact label={t("hub.meetings.virtual.info.mode")} value={modeName(virtual.mode)} />}
      <Fact label={t("hub.meetings.info.time")} value={timeValue(meeting)} />
      <Fact label={t("hub.meetings.info.transcriber")} value={transcriberValue(virtual?.mode)}><Note text={t("hub.meetings.virtual.info.transcriber.hint")} /></Fact>
      <Fact label={t("hub.meetings.virtual.info.recording")} value={recordingValue(bytes)} isPlaceholder={bytes === 0} accessory={!isCapturing(meeting) && (detail?.audio.length ?? 0) > 0 && <HubTextLink title={t("hub.meetings.deleteAudio")} onPress={confirmDeleteAudio} />} />
    </dl>
  );
}

export function InfoTab(): JSX.Element {
  const { busy } = useMeetings();
  const { meeting, detail, confirmDelete, confirmDeleteAudio } = useSelected();
  const [isTalk, isLive] = [isVirtual(meeting), isCapturing(meeting)];
  return (
    <div class="hm-scroll">
      {isTalk ? <ConversationFacts /> : <><Facts /><CalendarEvent /></>}
      <div class="hm-deletions">
        <div class="hm-buttons">
          {!isTalk && <HubButton title={t("hub.meetings.deleteAudio")} role="secondary" icon="waveform.slash" isBusy={busy.has("deleteAudio")} isEnabled={!isLive && (detail?.audio.length ?? 0) > 0} onPress={confirmDeleteAudio} />}
          <HubButton title={t("hub.meetings.delete")} role="danger" icon="trash" isBusy={busy.has("delete")} isEnabled={!isLive} onPress={confirmDelete} />
        </div>
        {isLive && <Note text={t(isTalk ? "hub.meetings.virtual.delete.talkingNote" : "hub.meetings.delete.recordingNote")} />}
      </div>
    </div>
  );
}
