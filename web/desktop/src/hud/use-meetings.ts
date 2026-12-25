/**
 * The meeting row and card (Picky/Meetings/PickyMeetingHUDController.swift): what the buttons ask for. Which card is open and what the
 * user closed is client-core's to keep, for all displays; the rules are in meeting-rules.ts.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import type { MeetingSummary } from "@src/domain/meeting";
import { errorMessage } from "@ui/hub/meetings/model/failure";
import { elapsedText, type MeetingCardModel } from "@ui/hud-panels/model/meeting";
import { t } from "@ui/i18n";
import type { CommandArgs, CommandFailure, CommandName, CommandOutcome, MeetingLiveState, MeetingsState, MeetingState } from "../../../client-core/src/page/protocol";
import type { MeetingNotice, MeetingNoticeButton } from "../dock/model";
import { followWhole } from "../hub/shared/home";
import type { PageSource } from "../page/source";
import type { MeetingRequests } from "./MeetingPanel";
import { callCard, callCardId, callNotice, callToAsk, dockChoice, dockMeeting, elapsedOf, meetingCard, NO_DESK, nextWhileRecording } from "./meeting-rules";

type DetectedCall = NonNullable<MeetingLiveState["call"]>;

export interface MeetingsDesk {
  source: PageSource;
  /** The shell's name for this display: the card is on the one it was opened from. */
  display: string;
  /** Drawings only: a clock that stands. */
  fixedNow: number | undefined;
  isMinimized: boolean;
  failed(title: string, reason: string): void;
  openHub(page: string, more?: { itemId?: string }): void;
  openUrl(url: string): void;
  openPickle(sessionId: string): void;
  pickleTitle(sessionId: string): string | undefined;
}

export interface Meetings {
  notice: MeetingNotice | undefined;
  card: MeetingCardModel | undefined;
  /** The folder a hand-off starts with is the page's to choose. */
  requests: MeetingRequests;
  /** The dock's row: the card, or away with it. */
  open(): void;
  press(role: MeetingNoticeButton["role"]): void;
  close(): void;
  /** The New menu's entry: starts a recording, or opens the card of the one that runs. `elapsed` is its clock. */
  record: { elapsed?: string; press(): void };
}

export function useMeetings(desk: MeetingsDesk): Meetings {
  const { source, isMinimized } = desk;
  const [list, setList] = useState<{ state: MeetingsState; meetings: readonly MeetingSummary[] } | undefined>(undefined);
  const [memory, setMemory] = useState(NO_DESK);
  const [recorder, setRecorder] = useState<MeetingLiveState | undefined>(undefined);
  const [continuing, setContinuing] = useState<string | undefined>(undefined);
  useEffect(() => followWhole(source, "meetings", (state, meetings) => setList({ state, meetings })), []);
  useEffect(() => source.subscribe("meetingDesk", setMemory), []);
  useEffect(() => source.subscribe("meetingLive", setRecorder), []);
  const live = recorder?.live ?? undefined;
  // The Hub does not know the displays: the first dock takes the card it opened.
  const { card: held } = memory;
  useEffect(() => { if (held?.display === "") void source.command("meetingDesk.openCard", { meetingId: held.meetingId, display: desk.display }); }, [held?.display, held?.meetingId]);
  const openId = held?.display === desk.display ? held.meetingId : undefined;
  const meetings = list?.meetings ?? NO_MEETINGS;
  const settings = list?.state.settings ?? null;
  const now = useClock(meetings.some(({ status }) => status === "recording"), meetings.length > 0, desk.fixedNow);

  const choice = dockChoice(meetings, memory, { settings, now });
  const call = callToAsk(recorder?.call ?? null, choice, memory);
  const opened = meetings.find(({ id }) => id === openId);
  const detail = useDetail(source, openId);
  const briefingBody = useBriefing(source, opened?.status === "planned" ? opened.briefingItemId : undefined);
  const recordsOpened = opened !== undefined && !opened.virtual && opened.status === "recording";
  const shownCall = recorder?.call && openId === callCardId(recorder.call) ? recorder.call : undefined;
  const card = shownCall ? callCard(shownCall) : opened && meetingCard(opened, {
    detail: detail?.availability === "ready" ? detail.meeting : undefined, live, groqFinishedMs: recorder?.groqFinishedMs[opened.id], settings, briefingBody, isContinuing: continuing === openId, pickleTitle: desk.pickleTitle, now,
    next: recordsOpened ? nextWhileRecording(meetings, memory, now) : undefined,
  });

  // Notes on a card the user can see are read.
  const isRead = card?.phase.kind === "done" && opened!.notesUnread && !isMinimized;
  useEffect(() => { if (isRead) void source.command("meeting.markNotesRead", { meetingId: openId! }); }, [isRead, openId]);

  const show = (meetingId: string): void => void source.command("meetingDesk.openCard", { meetingId, display: desk.display });
  const close = (): void => void source.command("meetingDesk.closeCard", {});
  const note = (as: "openedFailures" | "declined" | "dismissed", meetingId: string): void => void source.command("meetingDesk.note", { meetingId, as });
  /** The card may not be on screen, so a refusal is a notice of the system, or of this page where no shell shows one. */
  const send = async <N extends CommandName>(name: N, args: CommandArgs<N>, words = (error: CommandFailure): string => error.message): Promise<CommandOutcome<N>> => {
    const outcome = await source.command(name, args);
    if (outcome.ok) return outcome;
    const text = words(outcome.error);
    const told = await source.command("meetingDesk.problem", { meetingId: (args as { meetingId?: string }).meetingId ?? "new", text });
    if (!told.ok) desk.failed(t("meeting.error.title"), text);
    return outcome;
  };
  const start = async (args: CommandArgs<"meeting.startRecording">): Promise<boolean> => {
    const outcome = await send("meeting.startRecording", args);
    if (outcome.ok && outcome.value?.meeting) show(outcome.value.meeting.meetingId);
    return outcome.ok;
  };
  const startCall = ({ appName }: DetectedCall): void => void start({ title: t("meeting.dock.detected.title", appName) });
  const decline = (meeting: MeetingSummary): void => {
    // One that records by itself would overrule the answer when it starts.
    if (meeting.autoRecord) void send("meeting.setAutoRecord", { meetingId: meeting.id, on: false });
    if (openId === meeting.id) close();
    note("dismissed", meeting.id);
  };
  const switchTo = (id: string): void => void start({ meetingId: id, switchRecording: true }).then((isOk) => { if (isOk) note("declined", id); });
  const prepare = (meetingId: string): void => void send("meeting.writeBriefing", { meetingId, deliverAt: new Date().toISOString() });
  const openBriefing = ({ briefingItemId }: MeetingSummary): void => { if (briefingItemId !== undefined) desk.openHub("inbox", { itemId: briefingItemId }); };

  const press = (role: MeetingNoticeButton["role"]): void => {
    if (call) return role === "start" ? startCall(call) : note("dismissed", callCardId(call));
    if (!choice) return;
    const { meeting, next } = choice;
    const { id: meetingId } = meeting;
    switch (role) {
      case "stop": return void send("meeting.stopRecording", { meetingId });
      case "pause": return void send("meeting.pauseRecording", { meetingId });
      case "resume": return void send("meeting.resumeRecording", { meetingId });
      case "decline": return decline(meeting);
      case "start": return void start({ meetingId });
      case "keepRecording": return next && note("declined", next.id);
      case "switchRecording": return next && switchTo(next.id);
      case "briefing": return openBriefing(meeting);
      case "prepareBriefing": return prepare(meetingId);
    }
  };
  const onCard = (act: (meeting: MeetingSummary) => void) => (): void => { if (opened) act(opened); };
  const requests: MeetingRequests = {
    togglePause: onCard(({ id, status }) => void send(status === "paused" ? "meeting.resumeRecording" : "meeting.pauseRecording", { meetingId: id })),
    stop: onCard(({ id }) => void send("meeting.stopRecording", { meetingId: id })),
    submit: (text) => {
      if (!opened) return;
      const { id: meetingId, title, status, virtual } = opened;
      if (status !== "recording" && status !== "paused") void send("main.send", { text, meeting: { id: meetingId, title } });
      else if (virtual) void send("meeting.say", { meetingId, text });
      else void send("meeting.addMemo", { meetingId, text, atMs: Math.round(elapsedOf(opened, live, now) * 1_000) });
    },
    openPage: onCard(({ id }) => desk.openHub("meetings", { itemId: id })),
    startRecording: () => { if (shownCall) startCall(shownCall); else if (opened) void start({ meetingId: opened.id }); },
    declineRecording: () => { if (shownCall) note("dismissed", callCardId(shownCall)); else if (opened) decline(opened); },
    setAutoRecord: (on) => { if (openId !== undefined) void send("meeting.setAutoRecord", { meetingId: openId, on }); },
    openBriefing: onCard(openBriefing),
    prepareBriefing: onCard(({ id }) => prepare(id)),
    finishHere: onCard(({ id }) => void (card?.phase.kind === "groqWait" ? send("meeting.finishTranscript", { meetingId: id }) : send("meeting.retranscribe", { meetingId: id, transcriber: "apple" }))),
    keepRecording: (id) => note("declined", id),
    switchRecording: switchTo,
    continueConversation: onCard(({ id }) => {
      if (continuing !== undefined) return;
      setContinuing(id);
      void send("meeting.continueVirtual", { meetingId: id }, errorMessage).finally(() => setContinuing(undefined));
    }),
    handOff: (numbers, cwd) => { if (openId !== undefined) void send("meeting.handOff", { meetingId: openId, numbers, mode: "group", ...(cwd === undefined ? {} : { cwd }) }); },
    setActionDone: (number, done) => { if (openId !== undefined) void send("meeting.setActionDone", { meetingId: openId, number, done }); },
    removeAction: (number) => { if (openId !== undefined) void send("meeting.removeAction", { meetingId: openId, number }); },
    openPickle: (number) => {
      const sessionId = detail?.availability === "ready" ? detail.meeting.actions.find((action) => action.number === number)?.pickleSessionId : undefined;
      if (sessionId !== undefined) desk.openPickle(sessionId);
    },
    openUrl: desk.openUrl,
  };
  const recording = meetings.find(({ status }) => status === "recording" || status === "paused");
  return {
    notice: call ? callNotice(call) : choice && dockMeeting(choice, { live, settings, now }), card, requests, press, close,
    record: recording ? { elapsed: elapsedText(elapsedOf(recording, live, now)), press: () => show(recording.id) } : { press: () => void start({}) },
    open: () => {
      const id = call ? callCardId(call) : choice?.meeting.id;
      if (id === undefined) return;
      // The Hub's page says what failed; opening it is how the row retires.
      if (!call && choice?.meeting.status === "failed") {
        note("openedFailures", id);
        desk.openHub("meetings", { itemId: id });
      } else if (openId === id) close();
      else show(id);
    },
  };
}

const NO_MEETINGS: readonly MeetingSummary[] = [];

function useDetail(source: PageSource, id: string | undefined): MeetingState | undefined {
  const [held, setHeld] = useState<{ id: string; state: MeetingState } | undefined>(undefined);
  useEffect(() => (id === undefined ? undefined : source.subscribe(`meeting/${id}`, (state) => setHeld({ id, state }))), [id]);
  return held?.id === id ? held?.state : undefined;
}

/** Previewing a briefing does not mark it opened. */
function useBriefing(source: PageSource, itemId: string | undefined): string | undefined {
  const [held, setHeld] = useState<{ itemId: string; body: string } | undefined>(undefined);
  useEffect(() => {
    if (itemId === undefined) return;
    void source.command("mailbox.item", { itemId }).then((outcome) => { if (outcome.ok) setHeld({ itemId, body: outcome.value.body }); });
  }, [itemId]);
  return held?.itemId === itemId ? held?.body : undefined;
}

/** A recording's timer moves each second. A planned meeting's time comes without any event, so the page looks now and then. */
function useClock(isRecording: boolean, isWatching: boolean, fixed: number | undefined): number {
  const [, tick] = useState(0);
  const last = useRef(0);
  useEffect(() => {
    if (fixed !== undefined || !isWatching) return;
    const timer = setInterval(() => tick((last.current += 1)), isRecording ? 1_000 : 20_000);
    return () => clearInterval(timer);
  }, [isRecording, isWatching, fixed]);
  return fixed ?? Date.now();
}
