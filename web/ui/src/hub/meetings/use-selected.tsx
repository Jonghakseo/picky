/** What the selected meeting's buttons do: commands with something after them, and the dialogs they open. */
import { signal } from "@preact/signals";
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { t } from "../../i18n";
import { confirm } from "../components/modal";
import { MEETING_DIALOG_WIDTH } from "./constants";
import type { SelectedMeeting } from "./context";
import type { PageState } from "./MeetingsPage";
import { canHandOff } from "./model/actions";
import { retranscriber, speakerCountFollowUp } from "./model/detail";
import { documentsStartOpen, isEdited } from "./model/documents";
import { changesVoice, documentSaved, foldChosen, isRewriting, namingFailed, offeredDocument, summarizedAgain, transcriptLeft, voiceNamed } from "./model/follow-up";
import { meetingEvent } from "./model/editing";
import { voiceNameOf } from "./model/transcript";
import type { MeetingSummary } from "./types";
import { HandOffSheet } from "./view/ActionItems";
import { PlannedDeleteDialog, SpeakerCountDialog } from "./view/confirmations";
import { AttendeeEditor, EventPicker, LocationEditor, TimeEditor } from "./view/Editors";

export function useSelectedMeeting(page: PageState, meeting: MeetingSummary): SelectedMeeting {
  const { context: { data, actions, attempt, detail, isActive }, latest, modals, navigator, tab, followUp, setFollowUp } = page;
  const { id } = meeting;
  const notes = detail?.notes;
  const folders = useMemo(() => signal(data.folders), []);
  useLayoutEffect(() => { folders.value = data.folders; }, [data.folders]);

  const [isHandOffOpening, setHandOffOpening] = useState(false);
  /** A second press can come before the first one is drawn. */
  const isAsking = useRef(false);
  const isGone = useRef(false);
  useEffect(() => () => { isGone.current = true; }, []);

  const [isCalendarConnected, setCalendarConnected] = useState<boolean>();
  const readsCalendar = isActive && tab === "info" && meeting.source !== "virtual";
  useEffect(() => {
    if (!readsCalendar) return;
    // The answer to any minute says whether a calendar is there.
    const now = Date.now();
    void actions.calendarEvents(new Date(now).toISOString(), new Date(now + 60_000).toISOString()).then(({ state }) => setCalendarConnected(state === "listed"), () => undefined);
  }, [readsCalendar]);

  /** The meeting as it is now, which a slow answer may have left behind. */
  const current = (): MeetingSummary => latest.current.meetings?.find((one) => one.id === id) ?? meeting;
  const close = (): void => modals.dismiss();
  const show = (width: number, label: string, content: () => JSX.Element): void => void modals.present({ width, label, content });
  const summarizeAgain = (): void => {
    setFollowUp((state) => summarizedAgain(state, id));
    void attempt("retry", () => actions.summarize(id));
  };

  return {
    meeting, detail, tab, setTab: page.setTab, focus: page.focus, focusTaken: () => page.setFocus(undefined),
    isRenaming: page.renamingId === id, setRenaming: (isRenaming) => page.setRenamingId(isRenaming ? id : undefined),
    isCalendarConnected,
    areDocumentsOpen: followUp.isOpen[id] ?? documentsStartOpen(meeting), setDocumentsOpen: (isOpen) => setFollowUp((state) => foldChosen(state, id, isOpen)),
    offer: offeredDocument(followUp, meeting, notes),
    isRewriting: isRewriting(followUp, meeting, notes),
    summarizeAgain,
    retry(step) {
      if (step === "summarize") summarizeAgain();
      else void attempt("retry", () => actions.retranscribe(id, data.settings?.transcriber ?? "apple"));
    },
    async saveDocument(kind, text, base) {
      const before = detail?.[kind];
      const went = await attempt(kind, () => (kind === "context" ? actions.setContext(id, text) : actions.setMemo(id, text, base)));
      if (went && isEdited(text, before)) setFollowUp((state) => documentSaved(state, kind, current(), notes));
      return went;
    },
    nameVoice(runId, voice, name, isMe) {
      const since = Date.now();
      if (changesVoice(voiceNameOf(detail?.runs.find((run) => run.id === runId), voice), name, isMe)) setFollowUp((state) => voiceNamed(state, meeting, runId, notes, since) ?? state);
      void attempt("voiceName", () => actions.nameVoice(id, { runId, voice, isMe, ...(name === undefined ? {} : { name }) })).then((went) => { if (!went) setFollowUp((state) => namingFailed(state, id, since)); });
    },
    // Not `attempt`: leaving a tab must not clear the notice. Without an answer the notes keep the old names.
    leftTranscript: () => void actions.summarizeScheduled(id).then((status) => status, () => undefined).then((status) => setFollowUp((state) => transcriptLeft(state, id, status))),
    async setSpeakerCount(count) {
      if (count === (meeting.speakerCount ?? 0) || !(await attempt("speakers", () => actions.edit(id, { speakerCount: count })))) return;
      const now = current();
      const ask = speakerCountFollowUp(now, latest.current.detail?.id === id ? latest.current.detail : undefined);
      if (!ask) return;
      const transcriber = retranscriber(now, latest.current.settings?.transcriber);
      show(MEETING_DIALOG_WIDTH.confirm, t("hub.meetings.info.speakers.ask.title"), () => <SpeakerCountDialog count={count} interrupts={ask.interrupts} transcriber={transcriber} onCancel={close} onConfirm={(chosen) => { close(); void attempt("retranscribe", () => actions.retranscribe(id, chosen)); }} />);
    },
    async ask(question) {
      try {
        await actions.ask({ id, title: meeting.title }, question);
      } catch {
        return false;
      }
      navigator.send({ type: "showConversation" });
      return true;
    },
    isHandOffOpening,
    async handOff(only) {
      if (isAsking.current || !detail?.actions.some(canHandOff)) return;
      const items = detail.actions;
      // It opens on the first folder that is still there.
      isAsking.current = true;
      setHandOffOpening(true);
      const exist = folders.value ? await actions.folders.exist(Object.values(folders.value).flat()) : {};
      // Another meeting was chosen meanwhile.
      isAsking.current = false;
      if (isGone.current) return;
      setHandOffOpening(false);
      const Sheet = (): JSX.Element => <HandOffSheet items={items} only={only} folders={folders.value} exist={exist} actions={actions} onCancel={close} onConfirm={(numbers, folder) => { close(); void attempt(undefined, () => actions.handOff(id, numbers, folder)); }} />;
      show(MEETING_DIALOG_WIDTH.handOff, t("meeting.handoff.title"), () => <Sheet />);
    },
    editTime(start) {
      const from = start === undefined ? {} : { initial: start, ...(meeting.event ? { eventTitle: meeting.event.title } : {}) };
      show(MEETING_DIALOG_WIDTH.editor, t("hub.meetings.time.editor.title"), () => <TimeEditor meeting={meeting} {...from} onCancel={close} onSave={(at) => { close(); void attempt("time", () => actions.edit(id, { startedAt: new Date(at).toISOString() })); }} />);
    },
    editAttendees() {
      const { attendees, event } = meeting;
      // The event's own list, until the user saves another.
      const isFromCalendar = event?.origin === "google" && attendees.length > 0 && JSON.stringify(attendees) === JSON.stringify(event.attendees);
      show(MEETING_DIALOG_WIDTH.editor, t("hub.meetings.attendees.editor.title"), () => <AttendeeEditor attendees={attendees} isFromCalendar={isFromCalendar} onCancel={close} onSave={(next) => { close(); void attempt("attendees", () => actions.edit(id, { attendees: next })); }} />);
    },
    editLocation() {
      const { location = "", event } = meeting;
      const isFromCalendar = event?.origin === "google" && location !== "" && location === event.location;
      show(MEETING_DIALOG_WIDTH.editor, t("hub.meetings.location.editor.title"), () => <LocationEditor location={location} isFromCalendar={isFromCalendar} onCancel={close} onSave={(next) => { close(); if (next !== location) void attempt("location", () => actions.edit(id, { location: next })); }} />);
    },
    linkEvent: () => show(MEETING_DIALOG_WIDTH.editor, t("hub.meetings.event.picker.title"), () => (
      <EventPicker meeting={meeting} meetings={data.meetings ?? []} load={actions.calendarEvents} onConnect={() => { close(); navigator.send({ type: "select", page: "integrations" }); }} onCancel={close} onLink={(event) => { close(); void attempt("event", () => actions.linkEvent(id, meetingEvent(event))); }} />
    )),
    connectGoogle: () => navigator.send({ type: "select", page: "integrations" }),
    openBriefing: () => { if (meeting.briefingItemId) navigator.send({ type: "open", link: { kind: "inbox", itemId: meeting.briefingItemId } }); },
    confirmDelete() {
      const { event, title } = meeting;
      const [width, question] = [MEETING_DIALOG_WIDTH.confirm, t("hub.meetings.delete.confirm.title")];
      const series = meeting.status === "planned" ? event?.seriesRef : undefined;
      if (series === undefined) return void confirm(modals, { width, title: question, message: t("hub.meetings.delete.confirm.message", title), confirmTitle: t("hub.meetings.delete.confirm.action"), onConfirm: () => void attempt("delete", () => actions.delete(id)) });
      // Taking the series out removes its planned meetings, this one with them.
      show(width, question, () => <PlannedDeleteDialog title={title} onCancel={close} onConfirm={(scope) => { close(); void attempt("delete", () => (scope === "once" ? actions.delete(id) : actions.excludeSeries(series, event?.title ?? title))); }} />);
    },
    confirmDeleteAudio: () => void confirm(modals, { width: MEETING_DIALOG_WIDTH.confirm, title: t("hub.meetings.deleteAudio.confirm.title"), message: t("hub.meetings.deleteAudio.confirm.message"), confirmTitle: t("hub.meetings.deleteAudio.confirm.action"), onConfirm: () => void attempt("deleteAudio", () => actions.deleteAudio(id)) }),
  };
}
