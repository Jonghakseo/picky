/** The Notes tab: what the meeting is doing, its notes, what to do, and what the user gave it (`notesTab` in PickyHubMeetingDetail.swift). */
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { Icon, type SymbolName } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton, HubTextLink, Spinner } from "../../components/buttons";
import { HubFramedField } from "../../components/fields";
import { HubInlineStatus } from "../../components/states";
import { HubSwitch } from "../../components/toggles";
import { TICK_MS } from "../constants";
import { Reading } from "../../markdown/Reading";
import { readingBlocks } from "../../../reading/ReadingDocument";
import { useMeetings, useSelected } from "../context";
import { banner, isCapturing, isWorking, recordControl, retryStep } from "../model/detail";
import { briefingLine, canOpenBriefing, canPrepareBriefing } from "../model/list";
import { isVirtual, virtualBanner } from "../model/virtual";
import { ActionItems } from "./ActionItems";
import { Documents } from "./Documents";
import { Label, useNow } from "./parts";

/** The notes are written again because a speaker got a name. */
export const RewritingLine = (): JSX.Element => <p class="hm-working" role="status"><Spinner size={14} />{t("hub.meetings.speaker.rewriting")}</p>;

function Banner(): JSX.Element | null {
  const { actions, busy, isActive } = useMeetings();
  const { meeting, retry } = useSelected();
  const now = useNow(TICK_MS.recording, isActive && meeting.status === "recording");
  const message = (isVirtual(meeting) ? virtualBanner : banner)(meeting, now, actions.liveElapsedMs?.(meeting.id));
  if (!message) return null;
  const isFailure = meeting.status === "failed";
  const step = retryStep(meeting);
  const { openMeetingCard } = actions;
  return (
    <div class="hm-banner" data-failure={isFailure || undefined}>
      {isWorking(meeting) ? <Spinner size={14} /> : <Icon name={isFailure ? "exclamationmark.circle" : "info.circle"} size={11} />}
      <p>{message}</p>
      {step && <HubButton title={t(step === "summarize" ? "hub.meetings.retry.summarize" : "hub.meetings.retry.transcribe")} role="secondary" icon="arrow.clockwise" isBusy={busy.has("retry")} onPress={() => retry(step)} />}
      {isCapturing(meeting) && openMeetingCard && <HubButton title={t("hub.meetings.openCard")} role="secondary" icon="arrow.up.right.square" onPress={() => openMeetingCard(meeting.id)} />}
    </div>
  );
}

const BRIEFING_ICON: Partial<Record<string, SymbolName>> = { writing: "hourglass", failed: "exclamationmark.triangle" };

/** What a planned meeting offers: its briefing, and one way to record it. Nothing once it is over without a briefing. */
function PlannedPanel(): JSX.Element | null {
  const { actions, attempt, briefingFor, busy, isActive } = useMeetings();
  const { meeting, openBriefing } = useSelected();
  // The button takes the switch's place ten minutes before the start, also while the page stays open.
  const control = recordControl(meeting, useNow(TICK_MS.planned, isActive));
  const briefing = briefingFor(meeting);
  const line = briefingLine(briefing);
  if (!line && !control) return null;
  const hasFailed = briefing.kind === "failed";
  return (
    <div class="hm-panel hm-planned">
      {line && (
        <div class="hm-briefing">
          <p data-failed={hasFailed || undefined}><Icon name={BRIEFING_ICON[briefing.kind] ?? "doc.text"} size={11} />{line}</p>
          {canPrepareBriefing(briefing) ? <HubButton title={t(hasFailed ? "hub.meetings.briefing.retry" : "hub.meetings.briefing.prepare")} role="secondary" icon={hasFailed ? "arrow.clockwise" : "sparkles"} isBusy={busy.has("briefing")} onPress={() => void attempt("briefing", () => actions.prepareBriefing(meeting.id))} />
            : canOpenBriefing(briefing) && <HubTextLink title={t("hub.meetings.briefing.open")} onPress={openBriefing} />}
        </div>
      )}
      {control === "start" && <div><HubButton title={t("hub.meetings.startRecording")} icon="record.circle" isBusy={busy.has("start")} onPress={() => void attempt("start", () => actions.startRecording(meeting.id))} /></div>}
      {control === "switch" && <div class="hm-auto-record"><Icon name="mic" size={11} /><span>{t("hub.meetings.autoRecord")}</span><HubSwitch size="small" label={t("hub.meetings.autoRecord")} isOn={meeting.autoRecord} onChange={(isOn) => void attempt(undefined, () => actions.setAutoRecord(meeting.id, isOn))} /></div>}
    </div>
  );
}

/** A question for the main agent. The words stay when the send fails. */
function AskField(): JSX.Element {
  const { ask } = useSelected();
  const [text, setText] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "failed">("idle");
  const canSend = text.trim() !== "" && state !== "sending";
  const send = (): void => {
    if (!canSend) return;
    setState("sending");
    void ask(text.trim()).then((went) => {
      setState(went ? "idle" : "failed");
      if (went) setText("");
    });
  };
  return (
    <div class="hm-ask">
      <HubFramedField label={t("hub.meetings.ask.placeholder")} placeholder={t("hub.meetings.ask.placeholder")} value={text} onInput={setText} onSubmit={send}>
        <button type="button" class="hm-send" aria-label={t("hub.meetings.ask.send")} disabled={!canSend} onClick={send}><Icon name="arrow.up" size={11} /></button>
      </HubFramedField>
      {state === "failed" && <HubInlineStatus tone="error" message={t("hub.meetings.ask.failed")} />}
    </div>
  );
}

function Notes(): JSX.Element | null {
  const { actions } = useMeetings();
  const { meeting, detail } = useSelected();
  const notes = detail?.notes;
  if (!notes) {
    if (meeting.status === "ready") return <p class="hm-empty-note">{t(isVirtual(meeting) ? "hub.meetings.virtual.notes.empty" : "hub.meetings.notes.empty")}</p>;
    return meeting.status === "planned" ? <p class="hm-empty-note">{t("hub.meetings.notes.planned")}</p> : null;
  }
  const feedback = isVirtual(meeting) ? notes.feedback?.trim() : undefined;
  return (
    <>
      <Reading class="hm-notes" text={[...readingBlocks(notes.summary), ...(notes.decisions.length > 0 ? [{ kind: "label" as const, text: t("hub.meetings.decisions") }] : []), ...notes.decisions.map((text) => ({ kind: "bullet" as const, text }))]} onOpenLink={actions.openLink} />
      {feedback && <div class="hm-notes"><Label text={t("hub.meetings.virtual.feedback")} /><Reading text={feedback} onOpenLink={actions.openLink} /></div>}
    </>
  );
}

export function NotesTab(): JSX.Element {
  const { meeting, detail, isRewriting } = useSelected();
  return (
    <>
      <div class="hm-scroll">
        {isRewriting && <RewritingLine />}
        {/* The line above says it already. */}
        {!(isRewriting && meeting.status === "summarizing") && <Banner />}
        {meeting.interrupted && <HubInlineStatus tone="warning" message={t("hub.meetings.interrupted")} />}
        {meeting.status === "planned" && <PlannedPanel />}
        <Notes />
        {detail && detail.actions.length > 0 && <ActionItems actions={detail.actions} />}
        {detail && <Documents detail={detail} />}
      </div>
      {meeting.status === "ready" && <AskField />}
    </>
  );
}
