/**
 * What the meeting card and its hand-off sheet show for each state, a port of the policies in Picky/HUD/Meetings/
 * (PickyMeetingCardPresentation, PickyVirtualMeetingPresentation, PickyMeetingCopy, PickyMeetingHandoffSheet,
 * PickyMeetingCardPanelController). Recording, transcription and the conversation itself are native: their state arrives here.
 */
import type { SymbolName } from "../../icon/Icon";
import { currentLocale, t } from "../copy";
import { homeRelative, type PathPlace } from "./paths";
import type { Rect } from "./report";

/* Times ----------------------------------------------------------------------------------------------------------------------- */

/** "23:41", and "1:02:41" past an hour. */
export function elapsedText(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const two = (value: number): string => String(value).padStart(2, "0");
  const [hours, minutes] = [Math.floor(total / 3600), Math.floor(total / 60) % 60];
  return hours > 0 ? `${hours}:${two(minutes)}:${two(total % 60)}` : `${two(minutes)}:${two(total % 60)}`;
}

/** Wall-clock time in the app's language, not the system's. */
export const clockText = (at: string): string => new Intl.DateTimeFormat(currentLocale(), { hour: "numeric", minute: "2-digit" }).format(new Date(at));
export const rangeText = (start: string, end: string | undefined): string => (end === undefined ? clockText(start) : `${clockText(start)}\u2013${clockText(end)}`);

/* Actions --------------------------------------------------------------------------------------------------------------------- */

export type ActionOwner = { kind: "me" } | { kind: "other"; name?: string } | { kind: "unknown" };

/** The Host keeps `open` with a reason for a failed hand-off and for a deleted Pickle; the page tells those two apart. */
export type ActionState =
  | { kind: "open" }
  | { kind: "handing" }
  | { kind: "running"; pickleTitle?: string }
  /** The title is missing when the dock no longer knows the Pickle. */
  | { kind: "done"; pickleTitle?: string }
  | { kind: "doneWithoutPickle" }
  | { kind: "failed"; reason: string }
  | { kind: "pickleDeleted" };

export interface MeetingAction { number: number; title: string; owner: ActionOwner; state: ActionState; /** Where in the recording the promise was made. */ evidenceMs?: number; quote?: string }

export type ActionLeading = "open" | "done" | "creating" | "working" | "attention";

export function actionLeading({ state }: MeetingAction): ActionLeading {
  switch (state.kind) {
    case "open": case "pickleDeleted": return "open";
    case "done": case "doneWithoutPickle": return "done";
    case "handing": return "creating";
    case "running": return "working";
    case "failed": return "attention";
  }
}

export const isActionDone = (action: MeetingAction): boolean => actionLeading(action) === "done";
/** One a Pickle has, or is about to get, stays until that ends: the Host refuses its deletion. */
export const canRemoveAction = ({ state }: MeetingAction): boolean => state.kind !== "handing" && state.kind !== "running";

export type ActionTrailing = { kind: "none" } | { kind: "tag"; text: string; isPerson: boolean } | { kind: "pickle"; text: string; pickleTitle?: string; isFinished: boolean; canOpen: boolean } | { kind: "retry"; text: string };

export function actionTrailing({ state, owner }: MeetingAction): ActionTrailing {
  switch (state.kind) {
    case "open": case "pickleDeleted": {
      const text = ownerText(owner);
      return text === undefined ? { kind: "none" } : { kind: "tag", text, isPerson: true };
    }
    case "handing": return { kind: "tag", text: t("meeting.action.chip.handing"), isPerson: false };
    // A running Pickle can always be opened; a finished one only while the dock knows it.
    case "running": return { kind: "pickle", text: t("meeting.action.chip.running"), ...named(state.pickleTitle), isFinished: false, canOpen: true };
    case "done": return { kind: "pickle", text: t("meeting.action.chip.done"), ...named(state.pickleTitle), isFinished: true, canOpen: state.pickleTitle !== undefined };
    case "doneWithoutPickle": return { kind: "tag", text: t("meeting.action.chip.doneMine"), isPerson: false };
    case "failed": return { kind: "retry", text: t("meeting.action.chip.retry") };
  }
}

const named = (pickleTitle: string | undefined): { pickleTitle?: string } => (pickleTitle === undefined ? {} : { pickleTitle });

const OWNER_CHARACTERS = 20;

/** Who does the action; undefined when nobody is certain. A long name is cut so it never pushes the title aside. */
export function ownerText(owner: ActionOwner): string | undefined {
  if (owner.kind === "me") return t("meeting.action.owner.me");
  if (owner.kind === "unknown") return undefined;
  const name = [...(owner.name?.trim() ?? "")];
  if (name.length === 0) return t("meeting.action.owner.someone");
  return t("meeting.action.owner.named", name.length > OWNER_CHARACTERS ? `${name.slice(0, OWNER_CHARACTERS - 1).join("")}\u2026` : name.join(""));
}

/** The Host's own sentences (Picky/Meetings/PickyMeetingFailureCopy.swift). */
const HOST_REASONS = { folderMissing: "Working folder does not exist: ", restarted: "Picky restarted before the Pickle could be created.", pickleDeleted: "The Pickle was deleted." } as const;

/** Why an action went back to open. `detail` is the Host's own text for a reason this does not know, for the tooltip. */
export function actionReason({ state }: MeetingAction, place: PathPlace): { text: string; isWarning: boolean; detail?: string } | undefined {
  if (state.kind === "pickleDeleted" || (state.kind === "failed" && state.reason === HOST_REASONS.pickleDeleted)) return { text: t("meeting.action.reason.pickleDeleted"), isWarning: false };
  if (state.kind !== "failed") return undefined;
  if (state.reason === HOST_REASONS.restarted) return { text: t("meeting.action.reason.restarted"), isWarning: true };
  const folder = state.reason.startsWith(HOST_REASONS.folderMissing) ? state.reason.slice(HOST_REASONS.folderMissing.length).trim() : "";
  if (folder !== "") return { text: t("meeting.action.reason.folderMissing", homeRelative(folder, place)), isWarning: true };
  return { text: t("meeting.action.reason.failed"), isWarning: true, detail: state.reason };
}

export const actionTime = ({ evidenceMs }: MeetingAction): string | undefined => (evidenceMs === undefined ? undefined : elapsedText(evidenceMs / 1000));

/* Hand-off -------------------------------------------------------------------------------------------------------------------- */

/** A Pickle that works or finished already has its action; a failed hand-off and a deleted Pickle's can go again. */
export const canHandOff = ({ state }: MeetingAction): boolean => state.kind === "open" || state.kind === "failed" || state.kind === "pickleDeleted";

/** Everything that can go starts checked except someone else's; "Hand off again" starts with that one alone. */
export const checkedAtFirst = (actions: readonly MeetingAction[], only?: number): Set<number> =>
  new Set(actions.filter((action) => canHandOff(action) && (only === undefined ? action.owner.kind !== "other" : action.number === only)).map((action) => action.number));

export const handoffTitle = (count: number): string => (count > 0 ? t("meeting.handoff.confirm.pickles", count) : t("meeting.handoff.confirm.none"));

/** Beside the card toward the middle of its screen, tops aligned; the other side without room, inside the screen when neither has it. */
export function handoffFrame(sheet: { width: number; height: number }, card: Rect, workArea: Rect): Rect {
  const [gap, margin] = [12, 12];
  const [least, most] = [workArea.x + margin, workArea.x + workArea.width - margin - sheet.width];
  const [left, right] = [card.x - gap - sheet.width, card.x + card.width + gap];
  const sides = card.x + card.width / 2 >= workArea.x + workArea.width / 2 ? [left, right] : [right, left];
  const x = sides.find((side) => side >= least && side <= most) ?? sides[0]!;
  return { x: Math.max(least, Math.min(x, most)), y: Math.min(Math.max(card.y, workArea.y + margin), workArea.y + workArea.height - margin - sheet.height), ...sheet };
}

/** Next to the dock's visible chrome on the screen side of it, 12 points inside the work area (`PickyMeetingCardPanelLayout`). */
export function meetingCardFrame(chrome: Rect, workArea: Rect, dockSide: "left" | "right" | "top" | "bottom", height: number): Rect {
  const [gap, margin, width] = [10, 12, MEETING_CARD_WIDTH];
  const middle = chrome.x + chrome.width / 2 - width / 2;
  const x = dockSide === "right" ? chrome.x - gap - width : dockSide === "left" ? chrome.x + chrome.width + gap : middle;
  const y = dockSide === "top" ? chrome.y + chrome.height + gap : dockSide === "bottom" ? chrome.y - gap - height : chrome.y;
  return {
    x: Math.max(workArea.x + margin, Math.min(x, workArea.x + workArea.width - margin - width)),
    y: Math.min(workArea.y + workArea.height - margin - height, Math.max(y, workArea.y + margin)), width, height,
  };
}
export const MEETING_CARD_WIDTH = 446;

/* The card -------------------------------------------------------------------------------------------------------------------- */

export interface MeetingLine { id: string; /** Missing when the transcript has no speakers. */ speaker?: "me" | "them"; text: string; isFinal: boolean; /** Possible promises found near this line. */ candidates?: string[] }
/** `stalled`: sound comes in and nothing is written. `silent`: no track has sound. */
export type MeetingHealth = "listening" | "stalled" | "silent";
export type BriefingState = "off" | "offered" | "preparing" | "ready" | "failed";
export type TalkMode = "pushToTalk" | "handsFree";
export type Floor = "preparing" | "listening" | "speaking" | "thinking" | "waitingForKey" | "paused" | "pausedBySilence";

export type MeetingPhase =
  | { kind: "upcoming"; startsAt: string; /** Whole minutes, rounded up; 0 once it is time. */ minutes: number; briefing: BriefingState; briefingBody?: string; /** Inside the record window. */ canRecordNow: boolean; autoRecord: boolean }
  | { kind: "detectedCall" }
  | { kind: "live"; lines: MeetingLine[]; isPaused: boolean; health: MeetingHealth; /** Candidates whose line scrolled away. */ strayCandidates?: string[] }
  /** The system cannot transcribe live: timer and controls only. */
  | { kind: "liveUnavailable"; isPaused: boolean; health: MeetingHealth }
  | { kind: "summarizing"; savedMinutes: number; transcriber: "local" | "groq"; stage: "transcribing" | "summarizing"; /** When Groq got the recording. */ groqStartedAt?: string; hasTranscriptAlready?: boolean }
  /** Groq's share ran out partway. */
  | { kind: "groqWait"; savedMinutes: number; doneMinutes: number; remainingMinutes: number; resumeAt: string }
  | { kind: "done"; summary: string; actions: MeetingAction[]; conversation?: { personaName: string; minutes: number; feedback?: string; hasNotes: boolean; isContinuing: boolean } }
  | { kind: "conversation"; personaName: string; mode: TalkMode; floor: Floor; lines: MeetingLine[]; materialsReading: number; /** The user did not hear the last answer. */ failure?: "reply" | "voice" };

export interface MeetingCardModel {
  id: string;
  title: string;
  startedAt?: string;
  endedAt?: string;
  attendees: string[];
  /** The recording's timer, in seconds. */
  elapsed: number;
  phase: MeetingPhase;
  /** The next meeting's time came while this one records. */
  next?: { id: string; title: string };
}

/** The header's second line. */
export function meetingMeta({ phase, attendees, startedAt, endedAt }: MeetingCardModel): string {
  const people = attendees.join(", ");
  const range = startedAt === undefined ? "" : rangeText(startedAt, endedAt);
  const parts = ((): string[] => {
    switch (phase.kind) {
      case "upcoming": return [phase.minutes > 0 ? t("meeting.card.upcoming.meta", clockText(phase.startsAt), phase.minutes) : t("meeting.card.meta.started", clockText(phase.startsAt)), people];
      case "detectedCall": return [t("meeting.card.call.meta")];
      case "live": case "liveUnavailable": return [startedAt === undefined ? "" : t("meeting.card.meta.started", clockText(startedAt)), people];
      case "summarizing": case "groqWait": return [range, t("meeting.card.meta.recorded", phase.savedMinutes)];
      // A conversation's clock range would count its pauses: who it was with, and how long it ran.
      case "done": return phase.conversation ? [phase.conversation.personaName, t("meeting.virtual.card.minutes", phase.conversation.minutes)] : [range, people];
      case "conversation": return [phase.personaName, phase.mode === "handsFree" ? t("meeting.virtual.mode.handsFree") : t("meeting.virtual.mode.pushToTalk")];
    }
  })();
  return parts.filter(Boolean).join(" \u00b7 ");
}

const FLOOR_SYMBOLS: Readonly<Record<Floor, SymbolName>> = { preparing: "clock", listening: "mic.fill", speaking: "waveform", thinking: "ellipsis", waitingForKey: "mic", paused: "pause.fill", pausedBySilence: "pause.fill" };

/** Red is only for an open microphone. In hands-free it stays open while the other side answers: cutting in stops the answer. */
export function isMicOpen(floor: Floor, mode: TalkMode): boolean {
  return floor === "listening" || (mode === "handsFree" && (floor === "speaking" || floor === "thinking"));
}

export function meetingGlyph(phase: MeetingPhase): { symbol: SymbolName; tone: "accent" | "recording" | "quiet" | "done" } {
  switch (phase.kind) {
    case "upcoming": return { symbol: "calendar", tone: "accent" };
    case "detectedCall": return { symbol: "phone.fill", tone: "accent" };
    case "live": case "liveUnavailable": return phase.isPaused ? { symbol: "pause.fill", tone: "quiet" } : { symbol: "mic.fill", tone: "recording" };
    case "summarizing": case "groqWait": return { symbol: "sparkles", tone: "accent" };
    case "done": return { symbol: "checkmark.circle.fill", tone: "done" };
    case "conversation": return { symbol: FLOOR_SYMBOLS[phase.floor], tone: isMicOpen(phase.floor, phase.mode) ? "recording" : "quiet" };
  }
}

/** The transcript's tail, not a scrolling log. */
export const newestLines = (lines: readonly MeetingLine[]): readonly MeetingLine[] => lines.slice(-5);

export const healthText = (health: MeetingHealth): string | undefined => (health === "listening" ? undefined : health === "stalled" ? t("meeting.card.health.stalled") : t("meeting.card.health.silent"));

export interface MeetingStep { state: "done" | "running" | "paused" | "waiting"; title: string; detail?: string }

export function meetingSteps(phase: Extract<MeetingPhase, { kind: "summarizing" | "groqWait" }>): MeetingStep[] {
  const saved: MeetingStep = { state: "done", title: t("meeting.card.step.saved") };
  const summarizing: MeetingStep = { state: "running", title: t("meeting.card.step.summarize.running") };
  const later: MeetingStep = { state: "waiting", title: t("meeting.card.step.summarize") };
  if (phase.kind === "groqWait") {
    return [saved, { state: "done", title: t("meeting.card.step.groq.partial", phase.doneMinutes) },
      { state: "paused", title: t("meeting.card.step.groq.waiting", phase.remainingMinutes, clockText(phase.resumeAt)), detail: t("meeting.card.step.groq.waiting.detail") }, later];
  }
  // A conversation was written down while it ran.
  if (phase.hasTranscriptAlready) return [saved, summarizing];
  const isGroq = phase.transcriber === "groq";
  if (phase.stage === "transcribing") return [saved, { state: "running", title: isGroq ? t("meeting.card.step.groq.running") : t("meeting.card.step.apple.running") }, later];
  return [saved, { state: "done", title: isGroq ? t("meeting.card.step.groq.done") : t("meeting.card.step.apple.done") }, summarizing];
}

/** Most Groq runs take seconds, and a button at once would invite cutting short one that is nearly done. */
export const GROQ_SHORTCUT_MS = 30_000;

/** "Don't Wait": from when it shows (epoch ms; 0 is at once), or undefined when there is nothing to cut short. */
export function groqShortcut(phase: MeetingPhase): { title: string; detail: string; from: number } | undefined {
  if (phase.kind === "groqWait") return { title: t("meeting.card.shortcut.rest"), detail: t("meeting.card.shortcut.rest.detail", phase.remainingMinutes), from: 0 };
  if (phase.kind !== "summarizing" || phase.transcriber !== "groq" || phase.stage !== "transcribing" || phase.groqStartedAt === undefined) return undefined;
  return { title: t("meeting.card.shortcut.all"), detail: t("meeting.card.shortcut.all.detail"), from: Date.parse(phase.groqStartedAt) + GROQ_SHORTCUT_MS };
}

/** The first four lines with something on them. */
export const briefingPreview = (body: string | undefined): string | undefined => body?.split(/\r?\n/).filter((line) => line.trim() !== "").slice(0, 4).join("\n") || undefined;

/** The field under the card; undefined hides it. What it confirms after a send stands in for the placeholder for a moment. */
export function composerText(phase: MeetingPhase): { placeholder: string; sent?: string } | undefined {
  switch (phase.kind) {
    case "live": case "liveUnavailable": return { placeholder: t("meeting.card.composer.memo"), sent: t("meeting.card.composer.memo.done") };
    case "done": return { placeholder: t("meeting.card.composer.ask"), sent: t("meeting.card.composer.ask.done") };
    // Typed words show up as the user's line. Paused or not ready, nobody would answer them.
    case "conversation": return phase.floor === "paused" || phase.floor === "pausedBySilence" || phase.floor === "preparing" ? undefined : { placeholder: t("meeting.virtual.composer") };
    default: return undefined;
  }
}
export const COMPOSER_SENT_MS = 2_000;

/* A virtual meeting ------------------------------------------------------------------------------------------------------------ */

type Conversation = Extract<MeetingPhase, { kind: "conversation" }>;
const isPaused = (floor: Floor): boolean => floor === "paused" || floor === "pausedBySilence";

/** What the floor is doing. An answer the user did not hear takes the line until they speak again. */
export function conversationStatus({ floor, mode, failure }: Conversation): { symbol: SymbolName; text: string; isWarning: boolean } {
  if (failure !== undefined && !isPaused(floor)) return { symbol: "exclamationmark.triangle.fill", text: failure === "reply" ? t("meeting.virtual.failure.reply") : t("meeting.virtual.failure.voice"), isWarning: true };
  const text = {
    preparing: t("meeting.virtual.status.preparing"), listening: t("meeting.virtual.status.listening"), thinking: t("meeting.virtual.status.thinking"),
    speaking: mode === "handsFree" ? t("meeting.virtual.status.speaking.handsFree") : t("meeting.virtual.status.speaking.pushToTalk"),
    waitingForKey: t("meeting.virtual.status.waitingForKey"), paused: t("meeting.virtual.status.paused"), pausedBySilence: t("meeting.virtual.status.paused"),
  }[floor];
  return { symbol: FLOOR_SYMBOLS[floor], text, isWarning: false };
}

export function conversationBanners({ materialsReading, floor }: Conversation): { symbol: SymbolName; text: string; tone: "accent" | "caution" }[] {
  return [
    ...(materialsReading > 0 ? [{ symbol: "doc.text.magnifyingglass" as const, text: t("meeting.virtual.banner.materials", materialsReading), tone: "accent" as const }] : []),
    ...(floor === "pausedBySilence" ? [{ symbol: "pause.circle.fill" as const, text: t("meeting.virtual.banner.silence"), tone: "caution" as const }] : []),
  ];
}

export interface MeetingControl { action: "togglePause" | "stop"; title: string; symbol: SymbolName; role: "primary" | "secondary" | "destructive" }

/** Paused, going on is what the card waits for: that is the primary button, and ending turns neutral. */
export function conversationControls(floor: Floor): MeetingControl[] {
  const end = t("meeting.virtual.end");
  return isPaused(floor)
    ? [{ action: "stop", title: end, symbol: "stop.fill", role: "secondary" }, { action: "togglePause", title: t("meeting.virtual.resume"), symbol: "play.fill", role: "primary" }]
    : [{ action: "togglePause", title: t("meeting.virtual.pause"), symbol: "pause.fill", role: "secondary" }, { action: "stop", title: end, symbol: "stop.fill", role: "destructive" }];
}

export const recordingControls = (isRecordingPaused: boolean): MeetingControl[] => [
  { action: "togglePause", title: isRecordingPaused ? t("meeting.card.resume") : t("meeting.card.pause"), symbol: isRecordingPaused ? "play.fill" : "pause.fill", role: "secondary" },
  { action: "stop", title: t("meeting.card.stop"), symbol: "stop.fill", role: "destructive" },
];
