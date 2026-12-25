/** The question before a file becomes a meeting, and the transcriber line it shares with "Transcribe again?" (`PickyHubMeetingImportSheet`). */
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton, HubTextLink } from "../../components/buttons";
import { HubRadio, HubRadioGroup } from "../../components/toggles";
import { cutMiddle } from "../../settings/model/paths";
import { transcriberName } from "../../settings/model/meetings";
import { TRANSCRIBERS } from "../model/detail";
import { importArguments, importMeta, isTextTranscript } from "../model/editing";
import { spanText } from "../model/format";
import type { ImportArguments, ImportFile, MeetingSummary } from "../types";
import { DialogButtons, DialogTitle, Note } from "./parts";

const DETAIL_KEY: Record<(typeof TRANSCRIBERS)[number], string> = {
  apple: "hub.meetings.import.sheet.transcriber.apple",
  "groq:whisper-large-v3-turbo": "hub.meetings.import.sheet.transcriber.groqTurbo",
  "groq:whisper-large-v3": "hub.meetings.import.sheet.transcriber.groqAccurate",
};

/** One line with the current choice; "Change" lists the three. */
export function TranscriberChooser({ value, onChange }: { value: string; onChange: (transcriber: string) => void }): JSX.Element {
  const [isChoosing, setChoosing] = useState(false);
  const title = t("hub.meetings.import.sheet.transcriber");
  if (!isChoosing) return <div class="hm-transcriber"><h3>{title}</h3><span>{transcriberName(value)}</span><HubTextLink title={t("hub.meetings.import.sheet.transcriber.change")} onPress={() => setChoosing(true)} /></div>;
  return <div class="hm-choice-list"><h3>{title}</h3><HubRadioGroup label={title}>{TRANSCRIBERS.map((transcriber) => <HubRadio key={transcriber} title={transcriberName(transcriber)} detail={t(DETAIL_KEY[transcriber])} isOn={transcriber === value} onChoose={() => onChange(transcriber)} />)}</HubRadioGroup></div>;
}

/** A long name is cut in its middle, so its ending stays. */
function FileName({ name }: { name: string }): JSX.Element {
  const at = Math.max(0, name.length - 12);
  const [head, tail] = name.includes("/") ? cutMiddle(name) : [name.slice(0, at), name.slice(at)];
  return <span class="hm-file-name" title={name}><span>{head}</span><span>{tail}</span></span>;
}

function overlapText({ attendees }: MeetingSummary): string {
  if (attendees.length === 0) return t("hub.meetings.import.sheet.overlaps");
  return t(attendees.length === 1 ? "hub.meetings.import.sheet.overlapsAttendees.one" : "hub.meetings.import.sheet.overlapsAttendees.other", attendees.length);
}

export function ImportSheet({ file, suggestions, transcriber: initial, onCancel, onImport }: { file: ImportFile; /** Planned meetings the recording overlaps, best first. */ suggestions: readonly MeetingSummary[]; transcriber: string; onCancel: () => void; onImport: (options: ImportArguments) => void }): JSX.Element {
  const [planned, setPlanned] = useState<string | undefined>(suggestions[0]?.id);
  const [transcriber, setTranscriber] = useState(initial);
  const isText = isTextTranscript(file.path);
  const question = t("hub.meetings.import.sheet.event");
  return (
    <div class="hm-dialog">
      <DialogTitle title={t("hub.meetings.import.panel.title")} />
      <div class="hm-file"><i><Icon name={isText ? "doc.text" : "waveform"} size={16} /></i><div><FileName name={file.name} /><Note text={importMeta(file)} /></div></div>
      {suggestions.length > 0 && (
        <div class="hm-choice-list">
          <h3>{question}</h3>
          <HubRadioGroup label={question}>
            {suggestions.map((meeting) => <HubRadio key={meeting.id} title={[meeting.event && spanText(meeting.event.start, meeting.event.end), meeting.title].filter(Boolean).join(" ")} detail={overlapText(meeting)} isOn={meeting.id === planned} onChoose={() => setPlanned(meeting.id)} />)}
            <HubRadio title={t("hub.meetings.import.sheet.noEvent")} detail={t("hub.meetings.import.sheet.noEvent.detail")} isOn={planned === undefined} onChoose={() => setPlanned(undefined)} />
          </HubRadioGroup>
        </div>
      )}
      {!isText && <TranscriberChooser value={transcriber} onChange={setTranscriber} />}
      <Note text={t(isText ? "hub.meetings.import.sheet.note.text" : "hub.meetings.import.sheet.note")} />
      {isText && <Note text={t("hub.meetings.import.sheet.note.text.event")} />}
      <DialogButtons>
        <HubButton title={t("common.cancel")} role="secondary" onPress={onCancel} />
        <HubButton title={t("hub.meetings.import.sheet.confirm")} isDefault onPress={() => onImport(importArguments(file, suggestions.find(({ id }) => id === planned)?.event, transcriber))} />
      </DialogButtons>
    </div>
  );
}
