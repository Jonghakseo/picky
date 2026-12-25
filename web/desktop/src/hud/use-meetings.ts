/**
 * The meeting row and card on the Host's records (Picky/Meetings/PickyMeetingHUDController.swift): which card is open, what the user
 * closed, and what the buttons ask for. The rules are in meeting-rules.ts.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import type { MeetingSummary } from "@src/domain/meeting";
import type { MeetingCardModel } from "@ui/hud-panels/model/meeting";
import { t } from "@ui/i18n";
import type { CommandArgs, CommandName, CommandOutcome, MeetingsState, MeetingState } from "../../../client-core/src/page/protocol";
import type { MeetingNotice, MeetingNoticeButton } from "../dock/model";
import { followWhole } from "../hub/shared/home";
import type { PageSource } from "../page/source";
import type { MeetingRequests } from "./MeetingPanel";
import { dockChoice, dockMeeting, elapsedOf, meetingCard, NO_MEMORY, nextWhileRecording, remember, withId, without, type MeetingLive, type MeetingMemory } from "./meeting-rules";

export interface MeetingsDesk {
  source: PageSource;
  /** What a recorder on this PC says. None runs here yet: recordings of the page bring one. */
  live: MeetingLive | undefined;
  /** Drawings only: a clock that stands. */
  fixedNow: number | undefined;
  isMinimized: boolean;
  /** Sends a change and says when it failed. */
  change<N extends CommandName>(name: N, args: CommandArgs<N>): Promise<CommandOutcome<N>>;
  failed(title: string, reason: string): void;
  openHub(page: string, more?: { itemId?: string }): void;
  openUrl(url: string): void;
  openPickle(sessionId: string): void;
  pickleTitle(sessionId: string): string | undefined;
}

/** Commands the Host has and client-core does not pass on yet; refused with `invalid` until it does. */
type RecorderCommand = "meeting.pauseRecording" | "meeting.resumeRecording" | "meeting.stopRecording" | "meeting.addMemo" | "meeting.finishTranscript" | "meeting.say";

export interface Meetings {
  notice: MeetingNotice | undefined;
  card: MeetingCardModel | undefined;
  /** The folder a hand-off starts with is the page's to choose. */
  requests: MeetingRequests;
  /** The dock's row: the card, or away with it. */
  open(): void;
  press(role: MeetingNoticeButton["role"]): void;
  close(): void;
}

export function useMeetings(desk: MeetingsDesk): Meetings {
  const { source, live, isMinimized } = desk;
  const [list, setList] = useState<{ state: MeetingsState; meetings: readonly MeetingSummary[] } | undefined>(undefined);
  const [memory, setMemory] = useState<MeetingMemory>(NO_MEMORY);
  const [openId, setOpenId] = useState<string | undefined>(undefined);
  const [continuing, setContinuing] = useState<string | undefined>(undefined);
  useEffect(() => followWhole(source, "meetings", (state, meetings) => {
    setList({ state, meetings });
    setMemory((held) => remember(held, meetings));
  }), []);
  const meetings = list?.meetings ?? NO_MEETINGS;
  const settings = list?.state.settings ?? null;
  const now = useClock(meetings.some(({ status }) => status === "recording"), meetings.length > 0, desk.fixedNow);

  const choice = dockChoice(meetings, memory, { settings, openId, now });
  const opened = meetings.find(({ id }) => id === openId);
  const detail = useDetail(source, openId);
  const briefingBody = useBriefing(source, opened?.status === "planned" ? opened.briefingItemId : undefined);
  const recordsOpened = opened !== undefined && !opened.virtual && opened.status === "recording";
  const card = opened && meetingCard(opened, {
    detail: detail?.availability === "ready" ? detail.meeting : undefined, live, settings, briefingBody, isContinuing: continuing === openId, pickleTitle: desk.pickleTitle, now,
    next: recordsOpened ? nextWhileRecording(meetings, memory, now) : undefined,
  });

  // A meeting that is gone or failed has no card.
  const isLost = openId !== undefined && list !== undefined && (!opened || opened.status === "failed");
  useEffect(() => { if (isLost) setOpenId(undefined); }, [isLost]);
  // Notes on a card the user can see are read.
  const isRead = card?.phase.kind === "done" && opened!.notesUnread && !isMinimized;
  useEffect(() => { if (isRead) void source.command("meeting.markNotesRead", { meetingId: openId! }); }, [isRead, openId]);

  /** The card moves on, or closes: what it showed was seen. */
  const show = (id: string | undefined): void => {
    if (opened?.status === "ready" && id !== opened.id) setMemory((held) => without(held, "continued", opened.id));
    setOpenId(id);
  };
  const recorder = async (name: RecorderCommand, args: object): Promise<void> => {
    const outcome = await source.command(name as CommandName, args as never) as CommandOutcome;
    if (!outcome.ok) desk.failed(t("desktop.toast.failed"), outcome.error.code === "invalid" ? t("desktop.meeting.unavailable") : outcome.error.message);
  };
  const start = async (args: CommandArgs<"meeting.startRecording">): Promise<void> => {
    const outcome = await desk.change("meeting.startRecording", args);
    if (outcome.ok && outcome.value.meeting) show(outcome.value.meeting.meetingId);
  };
  const decline = (meeting: MeetingSummary): void => {
    // One that records by itself would overrule the answer when it starts.
    if (meeting.autoRecord) void desk.change("meeting.setAutoRecord", { meetingId: meeting.id, on: false });
    if (openId === meeting.id) show(undefined);
    setMemory((held) => withId(held, "dismissed", meeting.id));
  };
  const switchTo = (id: string): void => {
    setMemory((held) => withId(held, "declined", id));
    void start({ meetingId: id, switchRecording: true });
  };
  const prepare = (meetingId: string): void => void desk.change("meeting.writeBriefing", { meetingId, deliverAt: new Date().toISOString() });
  const openBriefing = ({ briefingItemId }: MeetingSummary): void => { if (briefingItemId !== undefined) desk.openHub("inbox", { itemId: briefingItemId }); };

  const press = (role: MeetingNoticeButton["role"]): void => {
    if (!choice) return;
    const { meeting, next } = choice;
    const { id: meetingId } = meeting;
    switch (role) {
      case "stop": return void recorder("meeting.stopRecording", { meetingId });
      case "pause": return void recorder("meeting.pauseRecording", { meetingId });
      case "resume": return void recorder("meeting.resumeRecording", { meetingId });
      case "decline": return decline(meeting);
      case "start": return void start({ meetingId });
      case "keepRecording": return next && setMemory((held) => withId(held, "declined", next.id));
      case "switchRecording": return next && switchTo(next.id);
      case "briefing": return openBriefing(meeting);
      case "prepareBriefing": return prepare(meetingId);
    }
  };
  const onCard = (act: (meeting: MeetingSummary) => void) => (): void => { if (opened) act(opened); };
  const requests: MeetingRequests = {
    togglePause: onCard(({ id, status }) => void recorder(status === "paused" ? "meeting.resumeRecording" : "meeting.pauseRecording", { meetingId: id })),
    stop: onCard(({ id }) => void recorder("meeting.stopRecording", { meetingId: id })),
    submit: (text) => {
      if (!opened) return;
      const { id: meetingId, title, status, virtual } = opened;
      if (status !== "recording" && status !== "paused") void desk.change("main.send", { text, meeting: { id: meetingId, title } });
      else if (virtual) void recorder("meeting.say", { meetingId, text });
      else void recorder("meeting.addMemo", { meetingId, text, atMs: Math.round(elapsedOf(opened, live, now) * 1_000) });
    },
    openPage: onCard(({ id }) => desk.openHub("meetings", { itemId: id })),
    startRecording: onCard(({ id }) => void start({ meetingId: id })),
    declineRecording: onCard(decline),
    setAutoRecord: (on) => { if (openId !== undefined) void desk.change("meeting.setAutoRecord", { meetingId: openId, on }); },
    openBriefing: onCard(openBriefing),
    prepareBriefing: onCard(({ id }) => prepare(id)),
    finishHere: onCard(({ id }) => void recorder("meeting.finishTranscript", { meetingId: id })),
    keepRecording: (id) => setMemory((held) => withId(held, "declined", id)),
    switchRecording: switchTo,
    continueConversation: onCard(({ id }) => {
      if (continuing !== undefined) return;
      setContinuing(id);
      void desk.change("meeting.continueVirtual", { meetingId: id }).finally(() => setContinuing(undefined));
    }),
    handOff: (numbers, cwd) => { if (openId !== undefined) void desk.change("meeting.handOff", { meetingId: openId, numbers, mode: "group", ...(cwd === undefined ? {} : { cwd }) }); },
    setActionDone: (number, done) => { if (openId !== undefined) void desk.change("meeting.setActionDone", { meetingId: openId, number, done }); },
    removeAction: (number) => { if (openId !== undefined) void desk.change("meeting.removeAction", { meetingId: openId, number }); },
    openPickle: (number) => {
      const sessionId = detail?.availability === "ready" ? detail.meeting.actions.find((action) => action.number === number)?.pickleSessionId : undefined;
      if (sessionId !== undefined) desk.openPickle(sessionId);
    },
    openUrl: desk.openUrl,
  };
  return {
    notice: choice && dockMeeting(choice, { live, settings, now }), card, requests, press,
    close: () => show(undefined),
    open: () => {
      if (!choice) return;
      const { id, status } = choice.meeting;
      // The Hub's page says what failed; opening it is how the row retires.
      if (status === "failed") {
        setMemory((held) => withId(held, "openedFailures", id));
        desk.openHub("meetings", { itemId: id });
      } else show(openId === id ? undefined : id);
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
