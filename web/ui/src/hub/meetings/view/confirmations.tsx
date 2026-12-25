/** Questions before a deletion, a new transcription, and taking a series out of the meetings. */
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { t } from "../../../i18n";
import { confirm, HubConfirmDialog } from "../../components/modal";
import { HubRadio, HubRadioGroup } from "../../components/toggles";
import type { ModalHost } from "../../model/modal-host";
import { MEETING_DIALOG_WIDTH } from "../constants";
import { speakerCountQuestion, type Interrupted } from "../model/detail";
import { TranscriberChooser } from "./ImportSheet";

export type DeleteScope = "once" | "series";

/** A planned meeting of a recurring event: this one, or every one from now on. */
export function PlannedDeleteDialog({ title, onCancel, onConfirm }: { title: string; onCancel: () => void; onConfirm: (scope: DeleteScope) => void }): JSX.Element {
  const [scope, setScope] = useState<DeleteScope>("once");
  const question = t("hub.meetings.delete.confirm.title");
  return (
    <HubConfirmDialog title={question} message={t("hub.meetings.delete.confirm.message.planned", title)} confirmTitle={t("hub.meetings.delete.confirm.action")} onCancel={onCancel} onConfirm={() => onConfirm(scope)}>
      <HubRadioGroup label={question} class="hm-scopes">
        <HubRadio look="plain" title={t("hub.meetings.delete.scope.once")} detail={t("hub.meetings.delete.scope.once.detail")} isOn={scope === "once"} onChoose={() => setScope("once")} />
        <HubRadio look="plain" title={t("hub.meetings.delete.scope.series")} detail={t("hub.meetings.delete.scope.series.detail")} isOn={scope === "series"} onChoose={() => setScope("series")} />
      </HubRadioGroup>
    </HubConfirmDialog>
  );
}

/** A new speaker count reaches only a new transcription, which gives up the names and maybe work under way. */
export function SpeakerCountDialog({ count, interrupts, transcriber: initial, onCancel, onConfirm }: { count: number; interrupts: Interrupted | undefined; transcriber: string; onCancel: () => void; onConfirm: (transcriber: string) => void }): JSX.Element {
  const [transcriber, setTranscriber] = useState(initial);
  return (
    <HubConfirmDialog title={t("hub.meetings.info.speakers.ask.title")} message={speakerCountQuestion(count, interrupts)} confirmTitle={t("hub.meetings.context.retranscribe")} confirmRole="primary" cancelTitle={t("common.later")} onCancel={onCancel} onConfirm={() => onConfirm(transcriber)}>
      <div class="hm-in-confirm"><TranscriberChooser value={transcriber} onChange={setTranscriber} /></div>
    </HubConfirmDialog>
  );
}

/**
 * Asks before a recurring event leaves the meetings (`PickyHubMeetingSeriesExclusion.confirm`), for the inbox and the calendar. It can
 * be taken back in the calendar, so its button is not the red one.
 */
export function confirmSeriesExclusion(modals: ModalHost, eventTitle: string, onConfirm: () => void): void {
  confirm(modals, { width: MEETING_DIALOG_WIDTH.confirm, title: t("hub.meetings.series.exclude.confirm.title"), message: t("hub.meetings.series.exclude.confirm.message", eventTitle), confirmTitle: t("hub.meetings.series.exclude.confirm.action"), confirmRole: "primary", onConfirm });
}
