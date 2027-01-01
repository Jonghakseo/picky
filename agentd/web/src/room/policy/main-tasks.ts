/**
 * The Picky room's Tasks and "hand this to a Pickle?" questions, placed inside
 * the conversation where each one started.
 *
 * Product rules: docs/picky-task-routing-plan.md 3, 6.2 and 9. A question the
 * user has not answered blocks the work, so it stays on screen even when the
 * messages around it have left the transcript; an answered one stays as one
 * line so the conversation keeps what was decided. The daemon decides what may
 * be stopped or resumed (`canStop` / `canResume`); the phone only draws what it
 * is told. The Mac applies the same placement, display states, caution lines and
 * details in `Picky/MainAgent/PickyMainTaskPresentation.swift` and
 * `Picky/Hub/Pages/PickyHubMainTaskBlocks.swift`.
 */
import type { RemoteMainDelegation, RemoteMainMessage, RemoteMainState, RemoteMainTask } from "../../../../src/remote/protocol";
import { delegationDecisionIdOf } from "../../../../src/domain/pickle-delegation-question";
import { parseTimestamp } from "../format";
import { t } from "../i18n";
import { failureText } from "./presentation-copy";

export type MainTaskTone = "running" | "attention" | "done";

/**
 * `evaluating` (choosing a model) and `waiting` (the worker waits on its own
 * background job, not on the user) read as plain "running": the user has
 * nothing to do in either, matching the Mac.
 */
export const TASK_STATUS_KEY: Record<TaskDisplayState, string> = {
  queued: "hub.tasks.status.queued",
  evaluating: "hub.tasks.status.working",
  running: "hub.tasks.status.working",
  waiting: "hub.tasks.status.working",
  stopping: "hub.tasks.status.stopping",
  completed: "hub.tasks.status.completed",
  failed: "hub.tasks.status.failed",
  blocked: "hub.tasks.status.blocked",
  cancelled: "hub.tasks.status.cancelled",
  interrupted: "hub.tasks.status.interrupted",
  handedOff: "hub.tasks.status.handedOff",
};

/** The wire status, except a blocked Task a Pickle took over, which reads as history. */
export type TaskDisplayState = RemoteMainTask["status"] | "handedOff";

/**
 * A blocked Task that a Pickle took over needs nothing more from the user: it reads as finished history, not as
 * "needs input". `PickyMainTaskPresentation.displayState(for:)`.
 */
export function taskDisplayState(task: RemoteMainTask): TaskDisplayState {
  return task.status === "blocked" && task.handoffSessionId !== undefined ? "handedOff" : task.status;
}

export function taskStatusKey(task: RemoteMainTask): string {
  return TASK_STATUS_KEY[taskDisplayState(task)];
}

/** The level names the Mac uses on Task blocks and in Settings (shared catalog). */
export const TASK_TIER_KEY: Record<NonNullable<RemoteMainTask["tier"]>, string> = {
  fast: "hub.tasks.tier.fast",
  balanced: "hub.tasks.tier.balanced",
  powerful: "hub.tasks.tier.powerful",
};

const ACTIVE: ReadonlySet<RemoteMainTask["status"]> = new Set(["queued", "evaluating", "running", "waiting", "stopping"]);
const ATTENTION: ReadonlySet<RemoteMainTask["status"]> = new Set(["failed", "blocked", "interrupted"]);

export function isActiveTask(task: RemoteMainTask): boolean {
  return ACTIVE.has(task.status);
}

export function taskTone(task: RemoteMainTask): MainTaskTone {
  if (ACTIVE.has(task.status)) return "running";
  if (taskDisplayState(task) === "handedOff") return "done";
  return ATTENTION.has(task.status) ? "attention" : "done";
}

/**
 * Where the elapsed clock starts: only while the Task works (choosing a model, running, or waiting on its own
 * background job). Queued and stopping Tasks show none. `PickyMainTaskPresentation.rows`.
 */
export function taskElapsedSince(task: RemoteMainTask): number | null {
  if (task.status !== "evaluating" && task.status !== "running" && task.status !== "waiting") return null;
  return task.revisionStartedAt ? parseTimestamp(task.revisionStartedAt) : null;
}

/** `m:ss` under an hour, `h:mm:ss` above it. Digits only. `PickyMainTaskPresentation.elapsedText`. */
export function taskElapsedText(sinceMs: number, nowMs: number): string {
  const total = Math.max(0, Math.floor((nowMs - sinceMs) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

/**
 * One line under the title that the status label alone would hide: an unconfirmed cleanup, why the Task stopped,
 * or that continuing needs production code. A Task a Pickle took over has none; its details explain.
 * `PickyMainTaskPresentation.noteKey`.
 */
export function taskNoteKey(task: RemoteMainTask): string | null {
  if (task.status === "cancelled" && task.cleanup === "uncertain") return "hub.tasks.note.cleanupUncertain";
  if (task.handoffStarted) return null;
  if (task.status === "interrupted") return "hub.tasks.note.interrupted";
  if (task.report?.escalation === "production_code") return "hub.tasks.note.productionCode";
  return null;
}

/** Leads the details of a Task a Pickle took over, which the status label only names. */
export function taskDetailNoteKey(task: RemoteMainTask): string | null {
  return task.handoffStarted ? "hub.tasks.note.handoff" : null;
}

export interface TaskDetailSection {
  /** Catalog key of the section's label. */
  labelKey: string;
  lines: string[];
  /** Said instead of `lines` when a report has none: an empty list means nothing was run, not that it passed. */
  emptyKey?: string;
  monospaced?: boolean;
}

/** The names the Mac prints for a thinking level (`PickyMainAgentThinkingLevel.displayName`). */
const THINKING_LABEL_KEY = {
  off: "enum.thinking.off",
  minimal: "enum.thinking.minimal",
  low: "enum.thinking.low",
  medium: "enum.thinking.medium",
  high: "enum.thinking.high",
  xhigh: "enum.thinking.xhigh",
  max: "enum.thinking.max",
} as const;

/** `provider/model · reasoning` for a Task's details. `PickyMainTaskPresentation.modelText`. */
export function taskModelText(selection: NonNullable<RemoteMainTask["selection"]>): string {
  return t("hub.tasks.detail.modelValue", `${selection.provider}/${selection.model}`, t(THINKING_LABEL_KEY[selection.thinking]));
}

/**
 * The expanded Task, in the Mac's order: instructions, summary, artifacts, verification, blockers, error, model,
 * working folder. A report with no artifacts or no checks says so. `PickyHubMainTaskDetails.fieldBlocks`.
 */
export function taskDetailSections(task: RemoteMainTask): TaskDetailSection[] {
  const sections: TaskDetailSection[] = [];
  if (task.instructions) sections.push({ labelKey: "hub.tasks.detail.instructions", lines: [task.instructions] });
  const report = task.report;
  if (report) {
    if (report.summary) sections.push({ labelKey: "hub.tasks.detail.summary", lines: [report.summary] });
    sections.push({ labelKey: "hub.tasks.detail.artifacts", lines: report.artifacts, emptyKey: "hub.tasks.detail.artifacts.none" });
    sections.push({ labelKey: "hub.tasks.detail.verification", lines: report.verification, emptyKey: "hub.tasks.detail.verification.none" });
    if (report.blockers.length > 0) sections.push({ labelKey: "hub.tasks.detail.blockers", lines: report.blockers });
  }
  if (task.failure) sections.push({ labelKey: "hub.tasks.detail.error", lines: [failureText(task.failure)] });
  if (task.selection) sections.push({ labelKey: "hub.tasks.detail.model", lines: [taskModelText(task.selection)] });
  if (task.cwd) sections.push({ labelKey: "hub.tasks.detail.cwd", lines: [task.cwd], monospaced: true });
  return sections;
}

/** The user still has to answer this one: nothing runs until they do. */
export function decisionNeedsUser(decision: RemoteMainDelegation): boolean {
  return decision.state === "pending";
}

/** Creating the Pickle failed, so the choice the user already made did not happen. */
export function decisionFailed(decision: RemoteMainDelegation): boolean {
  return decision.pickle?.state === "failed";
}

/** Creating the Pickle the user chose; it lasts seconds. */
export function decisionCreatingPickle(decision: RemoteMainDelegation): boolean {
  return decision.state === "pickle" && decision.pickle?.state === "creating";
}

/** Work still holding a worker, or a question the user can still answer or retry, or that is still being carried out. */
function isOpen(block: MainTimelineBlock): boolean {
  if (block.kind === "task") return isActiveTask(block.task);
  return decisionNeedsUser(block.decision) || decisionFailed(block.decision) || decisionCreatingPickle(block.decision);
}

export type MainTimelineBlock =
  | { kind: "task"; key: string; at: number; task: RemoteMainTask }
  | { kind: "decision"; key: string; at: number; decision: RemoteMainDelegation };

export type MainTimelineEntry = { kind: "message"; key: string; message: RemoteMainMessage } | MainTimelineBlock;

/**
 * The main conversation with each Task and question in the turn it started in.
 * Messages keep their order. A block older than the oldest message the phone
 * still holds leaves with those messages unless it is still open, and an empty
 * transcript (a new conversation) shows only open blocks.
 */
export function mainTimeline(main: Pick<RemoteMainState, "messages" | "tasks" | "decisions">): MainTimelineEntry[] {
  const times = main.messages.map((message) => ({ role: message.role, at: parseTimestamp(message.createdAt) ?? 0 }));
  const windowStart = times[0]?.at;
  const blocks: MainTimelineBlock[] = [];
  for (const task of main.tasks) {
    const at = parseTimestamp(task.createdAt);
    if (at !== null) blocks.push({ kind: "task", key: `task-${task.id}`, at, task });
  }
  for (const decision of main.decisions) {
    const at = parseTimestamp(decision.createdAt);
    if (at !== null) blocks.push({ kind: "decision", key: `decision-${decision.id}`, at, decision });
  }
  const kept = blocks
    .filter((block) => (windowStart === undefined ? isOpen(block) : block.at >= windowStart || isOpen(block)))
    .sort((left, right) => left.at - right.at || left.key.localeCompare(right.key));

  const bySlot = new Map<number, MainTimelineBlock[]>();
  for (const block of kept) {
    const slot = timelineSlot(block.at, times);
    bySlot.set(slot, [...(bySlot.get(slot) ?? []), block]);
  }
  const entries: MainTimelineEntry[] = [];
  main.messages.forEach((message, index) => {
    entries.push(...(bySlot.get(index) ?? []));
    entries.push({ kind: "message", key: message.id, message });
  });
  entries.push(...(bySlot.get(main.messages.length) ?? []));
  return entries;
}

/**
 * The index of the message a block that started at `at` goes before, or the
 * message count for the end. The block belongs to the turn it started in: the
 * messages after the last user message sent at or before it, up to the next
 * user message. Inside that turn it follows what Picky said last before it
 * started (a sentence Picky writes before calling a tool is recorded first),
 * or else Picky's first reply after it, the sentence announcing the work. With
 * no reply in the turn it closes the turn. Older than every message, it opens
 * the list.
 */
export function timelineSlot(at: number, messages: readonly { role: RemoteMainMessage["role"]; at: number }[]): number {
  const first = messages[0];
  if (!first || at < first.at) return 0;
  let turnStart = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role === "user" && message.at <= at) {
      turnStart = index + 1;
      break;
    }
  }
  let turnEnd = messages.length;
  for (let index = turnStart; index < messages.length; index += 1) {
    if (messages[index]!.role === "user") {
      turnEnd = index;
      break;
    }
  }
  for (let index = turnEnd - 1; index >= turnStart; index -= 1) {
    if (messages[index]!.at <= at) return index + 1;
  }
  for (let index = turnStart; index < turnEnd; index += 1) {
    if (messages[index]!.at > at) return index + 1;
  }
  return turnEnd;
}

/** The newest question still waiting on the user, for the pinned bar above the composer. */
export function waitingDecision(main: Pick<RemoteMainState, "decisions">): RemoteMainDelegation | undefined {
  let newest: RemoteMainDelegation | undefined;
  for (const decision of main.decisions) {
    if (!decisionNeedsUser(decision)) continue;
    if (!newest || decision.createdAt > newest.createdAt) newest = decision;
  }
  return newest;
}

/**
 * The open question the room draws as a form. The "hand this to a Pickle?" form for a decision
 * the conversation already shows as a card is left out, whatever the decision's state: the card
 * answers the same decision, and right after the card is answered the decision changes before the
 * Mac closes the form (a form answer to a settled decision is ignored). With no card the form stays.
 */
export function mainQuestionForm(main: Pick<RemoteMainState, "pendingQuestion" | "decisions">): RemoteMainState["pendingQuestion"] {
  const request = main.pendingQuestion;
  const decisionId = delegationDecisionIdOf(request);
  if (decisionId === undefined) return request;
  return main.decisions.some((decision) => decision.id === decisionId) ? undefined : request;
}
