/**
 * The rules of the main conversation in the Hub (`PickyHubConversationPolicy`, `PickyHubConversationReplyTarget`,
 * `PickyHubOnboardingNextStepsPolicy`, `PickyHubPickleCardModel`). Where a Task or a question stands among the messages, and what
 * it says, is the conversation room's own policy (room/policy/main-tasks.ts).
 */
import type { MainDelegationDecision, MainTask } from "@src/features/main-tasks/schema";
import type { PickyMainAgentMessage } from "@src/protocol";
import type { RemoteMainTask, RemoteRoom, RemoteRoomStatus } from "@src/remote/protocol";
import type { SymbolName } from "../../icon/Icon";
import { hubTokens } from "../../desktop/tokens/hub";
import { currentLocale, t } from "../../i18n";
import { decisionNeedsUser, mainTimeline, taskDisplayState, taskStatusKey, type MainTimelineEntry, type TaskDisplayState } from "../../room/policy/main-tasks";
import { PICKLE_CARD_DETAIL_KEY, PICKLE_CARD_STATUS_KEY, pickleCardModel, type PickleCardPhase } from "../../room/policy/pickle-card";
import { localizedPresentationText } from "../../room/policy/presentation-copy";
import { clock, dateFormat } from "../calendar/model/clock";
import { addDays, isSameDay, startOfDay } from "../calendar/model/days";

/** `id` is stable while the conversation grows (client-core's `main` topic). */
export type ConversationMessage = PickyMainAgentMessage & { id: string };

/** Picky's own sentences follow the app's language; everything else is what was written. */
export const messageText = (message: ConversationMessage): string => (message.role === "assistant" && localizedPresentationText(message)) || message.text;

/** A Task as the room's policy reads it. */
export function roomTask(task: MainTask): RemoteMainTask {
  const { instructions, handoff, revision: _, decisionId: __, ...rest } = task;
  return { ...rest, instructions: instructions.join("\n"), ...(handoff ? { handoffStarted: true } : {}), ...(handoff?.pickleSessionId === undefined ? {} : { handoffSessionId: handoff.pickleSessionId }) };
}

export type TimelineEntry = MainTimelineEntry;
const DECISION_STATES: ReadonlySet<string> = new Set<MainDelegationDecision["state"]>(["pending", "pickle", "task", "cancelled"]);
/** A decision in a state only a newer daemon knows is left out: there is nothing true to say about it. */
export const timeline = (messages: readonly ConversationMessage[], tasks: readonly MainTask[], decisions: readonly MainDelegationDecision[]): TimelineEntry[] =>
  mainTimeline({ messages: [...messages], tasks: tasks.map(roomTask), decisions: decisions.filter(({ state }) => DECISION_STATES.has(state)) });

/** Within this of the end, a new entry scrolls into view. */
const NEAR_END = 32;
export const isNearEnd = ({ scrollTop, scrollHeight, clientHeight }: Pick<Element, "scrollTop" | "scrollHeight" | "clientHeight">): boolean => scrollHeight - scrollTop - clientHeight <= NEAR_END;

const { waitingQuestionBottomMargin } = hubTokens.conversation;
/** A question that only peeks over the lower edge shows no buttons yet. Edges are measured from the top of the view. */
export const isQuestionInView = ({ top, bottom }: { top: number; bottom: number }, viewHeight: number): boolean => bottom > 0 && top < viewHeight - waitingQuestionBottomMargin;

/** The newest question that waits, for the bar above the field. */
export function waitingQuestion(entries: readonly TimelineEntry[]): { key: string; text: string } | undefined {
  for (const entry of [...entries].reverse()) if (entry.kind === "decision" && decisionNeedsUser(entry.decision)) return { key: entry.key, text: entry.decision.question || entry.decision.title };
  return undefined;
}

/** The answer written at `at`: ids are not kept over restarts, times are, to the millisecond. */
export const replyWrittenAt = (entries: readonly TimelineEntry[], at: number): string | undefined =>
  entries.filter((entry) => entry.kind === "message" && entry.message.role === "assistant" && Math.abs(Date.parse(entry.message.createdAt) - at) < 1).at(-1)?.key;

export type ScrollTarget = { kind: "wait" | "end" } | { kind: "entry"; key: string };
/** Where a request leads. The transcript may come after it; one that came without the reply shows its end instead of waiting for ever. */
export function scrollTarget(entries: readonly TimelineEntry[], replyDate: number | undefined, isLoaded: boolean): ScrollTarget {
  const key = replyDate === undefined ? undefined : replyWrittenAt(entries, replyDate);
  if (key !== undefined) return { kind: "entry", key };
  return { kind: isLoaded ? "end" : "wait" };
}

const { maximumUserMessages } = hubTokens.onboardingNextSteps;
/** While the first answer is still in a short conversation without a Task or a handoff: then the user has found the next step. */
export const showsNextSteps = (entries: readonly TimelineEntry[], firstReplyAt: number | undefined): boolean =>
  firstReplyAt !== undefined && replyWrittenAt(entries, firstReplyAt) !== undefined && entries.every(({ kind }) => kind === "message") && entries.filter((entry) => entry.kind === "message" && entry.message.role === "user").length <= maximumUserMessages;

const capitalized = (text: string): string => text.charAt(0).toLocaleUpperCase() + text.slice(1);
/** "Today at 3:20 PM", "Yesterday at ...", then "Jul 14, 2026 at 12:33 PM". */
export function messageTime(at: number, now: number): string {
  const daysAgo = isSameDay(at, now) ? 0 : isSameDay(at, addDays(startOfDay(now), -1)) ? -1 : undefined;
  const day = daysAgo === undefined ? dateFormat({ dateStyle: "medium" }).format(at) : capitalized(new Intl.RelativeTimeFormat(currentLocale(), { numeric: "auto" }).format(daysAgo, "day"));
  return currentLocale() === "ko" ? `${day} ${clock(at)}` : `${day} at ${clock(at)}`;
}

export type StateTone = "tertiary" | "action" | "success" | "warning" | "danger";
const TASK_LOOK: Record<TaskDisplayState, { icon: SymbolName; tone: StateTone }> = {
  queued: { icon: "clock", tone: "tertiary" }, evaluating: { icon: "gearshape.2", tone: "action" }, running: { icon: "gearshape.2", tone: "action" }, waiting: { icon: "gearshape.2", tone: "action" }, stopping: { icon: "stop.circle", tone: "action" },
  completed: { icon: "checkmark.circle.fill", tone: "success" }, failed: { icon: "exclamationmark.triangle.fill", tone: "danger" }, blocked: { icon: "hand.raised.fill", tone: "warning" }, handedOff: { icon: "arrow.turn.up.right", tone: "tertiary" },
  cancelled: { icon: "stop.circle.fill", tone: "tertiary" }, interrupted: { icon: "pause.circle.fill", tone: "warning" },
};
/** A state only a newer daemon knows still shows its Task. */
const UNKNOWN_LOOK: { icon: SymbolName; tone: StateTone } = { icon: "questionmark.circle", tone: "tertiary" };
export function taskLook(task: RemoteMainTask): { icon: SymbolName; tone: StateTone; status: string } {
  const look: { icon: SymbolName; tone: StateTone } | undefined = TASK_LOOK[taskDisplayState(task)];
  return { ...(look ?? UNKNOWN_LOOK), status: t(look ? taskStatusKey(task) : "hub.tasks.status.unknown") };
}

/** A Pickle in the dock or the archive, as its card needs it. */
export interface HandedPickle {
  title: string;
  status: Exclude<RemoteRoomStatus, "idle">;
  lastSummary?: string;
  /** `notifyMacOSOnCompletion`. */
  notifies: boolean;
}
const PICKLE_LOOK: Record<PickleCardPhase, { icon: SymbolName; tone: StateTone }> = {
  unavailable: { icon: "questionmark.circle", tone: "tertiary" }, queued: { icon: "clock", tone: "tertiary" }, running: { icon: "circle.dotted", tone: "action" }, waiting: { icon: "questionmark.bubble.fill", tone: "warning" },
  blocked: { icon: "exclamationmark.triangle.fill", tone: "warning" }, completed: { icon: "checkmark.circle.fill", tone: "success" }, failed: { icon: "xmark.octagon.fill", tone: "danger" }, cancelled: { icon: "stop.circle", tone: "tertiary" },
};

export interface PickleCardView {
  phase: PickleCardPhase;
  icon: SymbolName;
  tone: StateTone;
  title: string;
  status: string;
  detail: string;
  summary?: string;
  canOpen: boolean;
  notifies: boolean;
  /** A notification can still matter only while the work can still end. */
  canNotify: boolean;
}
const ENDED = new Set<PickleCardPhase>(["unavailable", "completed", "failed", "cancelled"]);
/** Plain values only: a card whose view is the same is not drawn again, however fast its Pickle works. */
export function pickleCardView(pickle: HandedPickle | undefined, fallbackTitle: string): PickleCardView {
  // The room's card reads a title, a status and the newest line.
  const room = pickle && ({ title: pickle.title, status: pickle.status, preview: pickle.lastSummary ?? "" } as RemoteRoom);
  const { phase, title, summary, canOpen } = pickleCardModel(room, fallbackTitle);
  return { phase, ...PICKLE_LOOK[phase], title, status: t(PICKLE_CARD_STATUS_KEY[phase]), detail: t(PICKLE_CARD_DETAIL_KEY[phase]), ...(summary === undefined ? {} : { summary }), canOpen, notifies: pickle?.notifies ?? false, canNotify: !ENDED.has(phase) };
}
