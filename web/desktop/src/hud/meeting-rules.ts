/**
 * Which meeting the dock shows, and what its row and card say: a port of PickyMeetingPresentationBuilder.swift, PickyMeetingRecordWindow.swift,
 * PickyMeetingBriefingStatus.swift and the policy in PickyHUDDockMeetingViews.swift. The Host's records come from the `meetings` topic. What
 * only a recorder knows (the words, the sound, whose turn it is) is a `MeetingLive`; until something records on this PC there is none.
 */
import type { MeetingAction, MeetingDetail, MeetingSettings, MeetingStatus, MeetingSummary } from "@src/domain/meeting";
import type { SymbolName } from "@ui/icon/Icon";
import { t } from "@ui/i18n";
import { clockText, elapsedText, isMicOpen, type ActionState, type BriefingState, type Floor, type MeetingAction as CardAction, type MeetingCardModel, type MeetingHealth, type MeetingLine, type MeetingPhase, type TalkMode } from "@ui/hud-panels/model/meeting";
import type { MeetingNotice, MeetingNoticeButton } from "../dock/model";

const MINUTE = 60_000;
const DEFAULT_LEAD_MINUTES = 10;

export interface MeetingLive {
  meetingId: string;
  /** Seconds, without the pauses. */
  elapsed: number;
  lines: MeetingLine[];
  health: MeetingHealth;
  /** A conversation's turn and what went wrong with the last answer. */
  floor?: Floor;
  failure?: "reply" | "voice";
}

/* What the page remembers ------------------------------------------------------------------------------------------------------ */

export interface MeetingMemory {
  /** Seen recording or on the way to their first notes: only these come back when they are ready or failed. */
  observed: ReadonlySet<string>;
  /** Conversations continued after they had notes, until their new notes were seen. */
  continued: ReadonlySet<string>;
  openedFailures: ReadonlySet<string>;
  /** Planned meetings the recording does not move to. */
  declined: ReadonlySet<string>;
  /** Planned meetings whose row was closed. */
  dismissed: ReadonlySet<string>;
}
export const NO_MEMORY: MeetingMemory = { observed: new Set(), continued: new Set(), openedFailures: new Set(), declined: new Set(), dismissed: new Set() };

const isRecording = (status: MeetingStatus): boolean => status === "recording" || status === "paused";
const isProcessing = (status: MeetingStatus): boolean => status === "transcribing" || status === "waitingApp" || status === "summarizing";

/** After one more look at the list. Rewritten notes belong to a meeting the user looks at in the Hub, so they do not come back. */
export function remember(memory: MeetingMemory, meetings: readonly MeetingSummary[]): MeetingMemory {
  const observed = new Set(memory.observed);
  const continued = new Set([...memory.continued].filter((id) => meetings.some((meeting) => meeting.id === id)));
  for (const { id, status, hasNotes, virtual } of meetings) {
    if (isRecording(status)) {
      observed.add(id);
      if (virtual && hasNotes) continued.add(id);
    } else if (isProcessing(status)) {
      if (!hasNotes) observed.add(id);
      else if (!virtual) observed.delete(id);
    }
  }
  const isSame = observed.size === memory.observed.size && continued.size === memory.continued.size && [...observed].every((id) => memory.observed.has(id)) && [...continued].every((id) => memory.continued.has(id));
  return isSame ? memory : { ...memory, observed, continued };
}

export function without(memory: MeetingMemory, list: keyof MeetingMemory, id: string): MeetingMemory {
  return memory[list].has(id) ? { ...memory, [list]: new Set([...memory[list]].filter((held) => held !== id)) } : memory;
}
export const withId = (memory: MeetingMemory, list: keyof MeetingMemory, id: string): MeetingMemory => ({ ...memory, [list]: new Set([...memory[list], id]) });

/* Which one -------------------------------------------------------------------------------------------------------------------- */

export interface DockChoice {
  meeting: MeetingSummary;
  /** The planned meeting whose time came while this one records. */
  next?: MeetingSummary;
}

const startOf = ({ event }: MeetingSummary): number => Date.parse(event?.start ?? "");
const newest = (meetings: MeetingSummary[]): MeetingSummary | undefined => meetings.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];
const soonest = (meetings: readonly MeetingSummary[], skipped: ReadonlySet<string>, lead: number, grace: number, now: number): MeetingSummary | undefined =>
  meetings.filter((meeting) => meeting.status === "planned" && !skipped.has(meeting.id) && startOf(meeting) - now <= lead && now - startOf(meeting) <= grace).sort((a, b) => startOf(a) - startOf(b))[0];

export const nextWhileRecording = (meetings: readonly MeetingSummary[], { declined }: MeetingMemory, now: number): MeetingSummary | undefined => soonest(meetings, declined, MINUTE, 15 * MINUTE, now);

export function dockChoice(meetings: readonly MeetingSummary[], memory: MeetingMemory, { settings, openId, now }: { settings: MeetingSettings | null; openId?: string | undefined; now: number }): DockChoice | undefined {
  const recording = meetings.find(({ status }) => isRecording(status));
  if (recording) {
    // A conversation is one the user chose to have now.
    const next = recording.virtual ? undefined : nextWhileRecording(meetings, memory, now);
    return { meeting: recording, ...(next ? { next } : {}) };
  }
  const { observed, continued, openedFailures, dismissed } = memory;
  // Before notes and progress of earlier ones; a failure asks for a retry, so it comes before notes that only wait.
  const meeting = soonest(meetings, dismissed, (settings?.briefingLeadMinutes ?? DEFAULT_LEAD_MINUTES) * MINUTE, 10 * MINUTE, now)
    ?? newest(meetings.filter(({ id, status, hasNotes }) => isProcessing(status) && (!hasNotes || continued.has(id))))
    ?? newest(meetings.filter(({ id, status }) => status === "failed" && observed.has(id) && !openedFailures.has(id)))
    ?? newest(meetings.filter(({ id, status, notesUnread }) => status === "ready" && observed.has(id) && (notesUnread || id === openId || continued.has(id))));
  return meeting && { meeting };
}

/* What it says ------------------------------------------------------------------------------------------------------------------ */

/** Ten minutes before the start until the end (an hour later without one). */
export function canRecordNow({ status, event }: MeetingSummary, now: number): boolean {
  if (status !== "planned" || !event) return false;
  const start = Date.parse(event.start);
  return now >= start - 10 * MINUTE && now < (event.end ? Date.parse(event.end) : start + 60 * MINUTE);
}

/** Settings that did not arrive hold back the offer only. */
export function briefingState(meeting: MeetingSummary, settings: MeetingSettings | null): BriefingState {
  if (meeting.status !== "planned" || settings?.briefings === false) return "off";
  if (meeting.briefingWriting) return "preparing";
  if (meeting.briefingItemId !== undefined) return "ready";
  if (meeting.briefingFailure) return "failed";
  return settings?.briefingAuto === false ? "offered" : "off";
}

const liveOf = ({ id }: MeetingSummary, live: MeetingLive | undefined): MeetingLive | undefined => (live?.meetingId === id ? live : undefined);
const minutesUntil = (meeting: MeetingSummary, now: number): number => Math.max(0, Math.ceil((startOf(meeting) - now) / MINUTE));
export function elapsedOf(meeting: MeetingSummary, live: MeetingLive | undefined, now: number): number {
  return liveOf(meeting, live)?.elapsed ?? Math.max(0, (now - Date.parse(meeting.startedAt ?? new Date(now).toISOString())) / 1_000);
}
const modeOf = (meeting: MeetingSummary): TalkMode => meeting.virtual?.mode ?? "pushToTalk";
/** The Host's pause wins. Without the engine's own word the conversation waits for the user. */
function floorOf(meeting: MeetingSummary, live: MeetingLive | undefined): Floor {
  if (meeting.status === "paused") return meeting.virtual?.pausedBySilence ? "pausedBySilence" : "paused";
  return liveOf(meeting, live)?.floor ?? (modeOf(meeting) === "pushToTalk" ? "waitingForKey" : "listening");
}
const groqWaitUntil = ({ wait }: MeetingSummary): string | undefined => (wait?.reason === "groqBudget" ? wait.resumeAt : undefined);

/* The dock's row --------------------------------------------------------------------------------------------------------------- */

const button = (role: MeetingNoticeButton["role"], title: string, symbol: SymbolName, isProminent = false): MeetingNoticeButton => ({ role, title, symbol, isProminent });
const oneLine = (words: string | undefined): string | undefined => words?.trim().replace(/\s+/g, " ") || undefined;

function upcomingDetail(minutes: number, briefing: BriefingState): string {
  const isDue = minutes <= 0;
  switch (briefing) {
    case "off": return isDue ? t("meeting.dock.upcoming.now") : t("meeting.dock.upcoming", minutes);
    case "ready": return isDue ? t("meeting.dock.upcoming.now.briefing") : t("meeting.dock.upcoming.briefing", minutes);
    case "offered": return isDue ? t("meeting.dock.upcoming.now.offer") : t("meeting.dock.upcoming.offer", minutes);
    case "preparing": return isDue ? t("meeting.dock.upcoming.now.preparing") : t("meeting.dock.upcoming.preparing", minutes);
    case "failed": return isDue ? t("meeting.dock.upcoming.now.failed") : t("meeting.dock.upcoming.failed", minutes);
  }
}

const FLOOR_ROWS: Readonly<Record<Exclude<Floor, "paused" | "pausedBySilence">, { symbol: SymbolName; text: (timer: string) => string }>> = {
  preparing: { symbol: "clock", text: (timer) => t("meeting.virtual.dock.preparing", timer) },
  listening: { symbol: "mic.fill", text: (timer) => t("meeting.dock.listening", timer) },
  speaking: { symbol: "waveform", text: (timer) => t("meeting.virtual.dock.speaking", timer) },
  thinking: { symbol: "ellipsis", text: (timer) => t("meeting.virtual.dock.thinking", timer) },
  waitingForKey: { symbol: "mic", text: (timer) => t("meeting.virtual.dock.waitingForKey", timer) },
};

/** Only a row that needs an answer has buttons; the others open with a click. A recording has no End here: a stray click would end it. */
export function dockMeeting({ meeting, next }: DockChoice, { live, settings, now }: { live?: MeetingLive | undefined; settings: MeetingSettings | null; now: number }): MeetingNotice {
  const { title, status, virtual } = meeting;
  const row = (symbol: SymbolName, tone: MeetingNotice["tone"], detail: string, more: Partial<MeetingNotice> = {}): MeetingNotice => ({ title, detail, tone, symbol, ...more });
  const timer = elapsedText(elapsedOf(meeting, live, now));
  if (isRecording(status) && virtual) {
    const [floor, mode] = [floorOf(meeting, live), modeOf(meeting)];
    const end = button("stop", t("meeting.virtual.end"), "stop.fill");
    if (floor === "paused" || floor === "pausedBySilence") {
      const buttons = [end, button("resume", t("meeting.virtual.resume"), "play.fill", true)];
      return floor === "paused" ? row("pause.fill", "neutral", t("meeting.dock.paused", timer), { compactTimer: timer, buttons }) : row("pause.fill", "caution", t("meeting.virtual.dock.pausedBySilence"), { needsDetailLine: true, buttons });
    }
    const said = floor === "speaking" ? oneLine(liveOf(meeting, live)?.lines.filter(({ speaker }) => speaker === "them").at(-1)?.text) : undefined;
    const { symbol, text } = FLOOR_ROWS[floor];
    return row(symbol, isMicOpen(floor, mode) ? "recording" : "neutral", said ?? text(timer), { compactTimer: timer, ...(said ? { timer, keepsEnd: true, isSaid: true } : {}), buttons: [end, button("pause", t("meeting.virtual.pause"), "pause.fill")] });
  }
  switch (status) {
    case "recording": {
      if (next) {
        return row("mic.fill", "recording", next.title ? t("meeting.dock.handover", next.title) : t("meeting.dock.handover.noTime"), {
          titleTimer: timer, needsDetailLine: true, buttons: [button("keepRecording", t("meeting.dock.continue"), "xmark"), button("switchRecording", t("meeting.dock.switch"), "mic.fill", true)],
        });
      }
      const sound = liveOf(meeting, live);
      if (sound?.health === "stalled") return row("mic.fill", "caution", t("meeting.dock.stalled", timer), { compactTimer: timer });
      if (sound?.health === "silent") return row("mic.fill", "warning", t("meeting.dock.silent", timer), { compactTimer: timer });
      const words = oneLine(sound?.lines.at(-1)?.text);
      return words ? row("mic.fill", "recording", words, { timer, compactTimer: timer, keepsEnd: true }) : row("mic.fill", "recording", t("meeting.dock.listening", timer), { compactTimer: timer });
    }
    case "paused": return row("pause.fill", "neutral", t("meeting.dock.paused", timer), { compactTimer: timer });
    case "transcribing": case "waitingApp": case "summarizing": {
      if (virtual) return row("sparkles", "accent", t("meeting.dock.summarizing"));
      const resumeAt = groqWaitUntil(meeting);
      if (resumeAt !== undefined) return row("clock", "caution", t("meeting.dock.groqWait", clockText(resumeAt)));
      return status === "waitingApp" ? row("clock", "caution", t("meeting.dock.waitingApp")) : row("sparkles", "accent", t("meeting.dock.summarizing"));
    }
    case "ready": return row("checklist", "success", meeting.actionCounts.total > 0 ? t("meeting.dock.ready", meeting.actionCounts.total) : t("meeting.dock.ready.none"));
    case "failed": return row("exclamationmark.triangle.fill", "warning", virtual ? t("meeting.virtual.dock.failed") : t("meeting.dock.failed"), { needsDetailLine: true });
    case "planned": {
      const [briefing, isOpen] = [briefingState(meeting, settings), canRecordNow(meeting, now)];
      // Before the record window the briefing is the row's real answer, so its button is the prominent one and comes last.
      const prepare = briefing === "failed" ? [button("prepareBriefing", t("meeting.dock.briefing.retry"), "arrow.clockwise", !isOpen)] : briefing === "offered" ? [button("prepareBriefing", t("meeting.dock.briefing.prepare"), "sparkles", !isOpen)] : [];
      return row("calendar", briefing === "failed" ? "caution" : "accent", upcomingDetail(minutesUntil(meeting, now), briefing), {
        needsDetailLine: true,
        buttons: [
          ...(briefing === "ready" ? [button("briefing", t("meeting.dock.briefing"), "doc.text")] : []),
          ...(isOpen ? prepare : []),
          button("decline", t("meeting.dock.decline"), "xmark"),
          ...(isOpen ? [button("start", t("meeting.dock.startRecording"), "mic.fill", true)] : prepare),
        ],
      });
    }
  }
}

/* The card --------------------------------------------------------------------------------------------------------------------- */

/** The Host's own sentence (`PickyMeetingFailureCopy.pickleDeletedReason`). */
const PICKLE_DELETED = "The Pickle was deleted.";

export function cardAction({ number, title, owner, ownerName, status, reason, pickleSessionId, evidenceMs, quote }: MeetingAction, pickleTitle: (sessionId: string) => string | undefined): CardAction {
  const known = pickleSessionId === undefined ? undefined : pickleTitle(pickleSessionId);
  const named = known === undefined ? {} : { pickleTitle: known };
  const state = ((): ActionState => {
    switch (status) {
      case "open": return !reason ? { kind: "open" } : reason === PICKLE_DELETED ? { kind: "pickleDeleted" } : { kind: "failed", reason };
      case "handing": return { kind: "handing" };
      case "running": return { kind: "running", ...named };
      case "done": return pickleSessionId === undefined ? { kind: "doneWithoutPickle" } : { kind: "done", ...named };
    }
  })();
  return { number, title, state, owner: owner === "other" ? { kind: "other", ...(ownerName === undefined ? {} : { name: ownerName }) } : { kind: owner }, ...(evidenceMs === undefined ? {} : { evidenceMs }), ...(quote === undefined ? {} : { quote }) };
}

export interface CardInput {
  detail?: MeetingDetail | undefined;
  live?: MeetingLive | undefined;
  settings: MeetingSettings | null;
  next?: MeetingSummary | undefined;
  briefingBody?: string | undefined;
  /** "Continue Conversation" was pressed and the Host has not answered. */
  isContinuing: boolean;
  pickleTitle(sessionId: string): string | undefined;
  now: number;
}

/** Undefined where there is nothing to show yet: a failed meeting, or notes that are still being read. */
export function meetingCard(meeting: MeetingSummary, input: CardInput): MeetingCardModel | undefined {
  const { detail, settings, next, now } = input;
  const phase = phaseOf(meeting, input);
  if (!phase) return undefined;
  const event = detail?.event ?? meeting.event;
  return {
    id: meeting.id, title: meeting.title, attendees: meeting.virtual && isRecording(meeting.status) ? [] : (event?.attendees ?? []).map(({ name, email }) => name || (email ?? "")).filter(Boolean),
    ...(meeting.startedAt === undefined ? {} : { startedAt: meeting.startedAt }), ...(meeting.endedAt === undefined ? {} : { endedAt: meeting.endedAt }),
    elapsed: elapsedOf(meeting, input.live, now), phase: phase.kind === "upcoming" ? { ...phase, briefing: briefingState(meeting, settings) } : phase,
    ...(next ? { next: { id: next.id, title: next.title } } : {}),
  };
}

function phaseOf(meeting: MeetingSummary, { detail, live, briefingBody, isContinuing, pickleTitle, now }: CardInput): MeetingPhase | undefined {
  const { status, virtual } = meeting;
  const minutes = Math.floor((meeting.durationMs ?? 0) / MINUTE);
  const own = liveOf(meeting, live);
  switch (status) {
    case "recording": case "paused": {
      if (virtual) {
        return { kind: "conversation", personaName: virtual.personaName, mode: virtual.mode, floor: floorOf(meeting, live), lines: own?.lines ?? [], materialsReading: detail?.materials.filter(({ state }) => state === "reading").length ?? 0, ...(own?.failure ? { failure: own.failure } : {}) };
      }
      const isPaused = status === "paused";
      return own ? { kind: "live", lines: own.lines, isPaused, health: own.health } : { kind: "liveUnavailable", isPaused, health: "listening" };
    }
    case "transcribing": case "waitingApp": case "summarizing": {
      if (virtual) return { kind: "summarizing", savedMinutes: minutes, transcriber: "local", stage: "summarizing", hasTranscriptAlready: true };
      const groqStartedAt = detail?.runs.filter(({ state, transcriber }) => (state === "queued" || state === "running") && transcriber.startsWith("groq:")).map(({ createdAt }) => createdAt).sort().at(-1);
      return { kind: "summarizing", savedMinutes: minutes, transcriber: meeting.transcriber?.startsWith("groq:") ? "groq" : "local", stage: status === "summarizing" ? "summarizing" : "transcribing", ...(groqStartedAt === undefined ? {} : { groqStartedAt }) };
    }
    case "ready": {
      if (!detail) return undefined;
      const { notes } = detail;
      const decisions = notes?.decisions.length ? `\n\n**${t("hub.meetings.decisions")}**\n${notes.decisions.map((decision) => `- ${decision}`).join("\n")}` : "";
      return {
        kind: "done", summary: `${notes?.summary ?? ""}${decisions}`, actions: detail.actions.map((action) => cardAction(action, pickleTitle)),
        ...(virtual ? { conversation: { personaName: virtual.personaName, minutes: meeting.durationMs ? Math.max(1, Math.round(meeting.durationMs / MINUTE)) : 0, ...(notes?.feedback?.trim() ? { feedback: notes.feedback } : {}), hasNotes: notes !== undefined, isContinuing } } : {}),
      };
    }
    case "planned": {
      const startsAt = (detail?.event ?? meeting.event)?.start;
      return startsAt === undefined ? undefined : { kind: "upcoming", startsAt, minutes: Math.max(0, Math.ceil((Date.parse(startsAt) - now) / MINUTE)), briefing: "off", ...(briefingBody === undefined ? {} : { briefingBody }), canRecordNow: canRecordNow(meeting, now), autoRecord: meeting.autoRecord };
    }
    case "failed": return undefined;
  }
}
