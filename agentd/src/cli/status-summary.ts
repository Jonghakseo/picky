import type { Alarm } from "../features/alarms/schema.js";
import type { MeetingSummary } from "../domain/meeting.js";
import type { InboxItemSummary } from "../domain/inbox.js";
import type { EventEnvelope, PickyAgentSession } from "../protocol.js";

/** `picky status`: which Pickles, alarms, meetings, and inbox items wait for the user, counted and ordered. Pure, for tests. */

export const STATUS_PICKLES_SHOWN = 10;
export const STATUS_INBOX_TITLES_SHOWN = 5;
const ACTIVE_TASK_STATUSES = new Set(["queued", "evaluating", "running", "waiting", "stopping"]);

type MainAgentStatus = Extract<EventEnvelope, { type: "mainAgentStatus" }>;

export interface StatusMain {
  name: string;
  working: boolean;
  question?: string;
  /** Tasks that run or wait. */
  activeTasks: number;
  pendingDecisions: number;
}

export function summarizeMain(status: Omit<MainAgentStatus, "id" | "protocolVersion" | "timestamp" | "type" | "commandId">): StatusMain {
  const question = status.pendingQuestion ? status.pendingQuestion.title ?? status.pendingQuestion.prompt ?? status.pendingQuestion.method : undefined;
  return {
    name: status.name,
    working: status.working,
    ...(question ? { question } : {}),
    activeTasks: status.tasks.filter((task) => ACTIVE_TASK_STATUSES.has(task.status)).length,
    pendingDecisions: status.decisions.filter((decision) => decision.state === "pending").length,
  };
}

export interface StatusPickle {
  id: string;
  title: string;
  status: PickyAgentSession["status"];
  unread: boolean;
  /** Why it is listed: `question`, `failed`, or `unread`. */
  reason: "question" | "failed" | "unread";
  questionTitle?: string;
}

export interface StatusPickles {
  running: number;
  waitingForYou: number;
  unread: number;
  failed: number;
  needsYou: StatusPickle[];
}

/** A Pickle waits for the user when it is `waiting_for_input` with a pending request: the dashboard's rule. */
export function waitsForAnswer(session: Pick<PickyAgentSession, "status" | "pendingExtensionUiRequest">): boolean {
  return session.status === "waiting_for_input" && session.pendingExtensionUiRequest !== undefined;
}

/**
 * Pickles that are not archived: counts, then the ones that need the user, at most ten. First those waiting for an answer, then
 * failed ones the user has not seen, then other unread ones; most recently updated first within each.
 */
export function summarizePickles(sessions: readonly PickyAgentSession[]): StatusPickles {
  const visible = sessions.filter((session) => session.archived !== true);
  const recentFirst = [...visible].sort((left, right) => (left.updatedAt < right.updatedAt ? 1 : left.updatedAt > right.updatedAt ? -1 : 0));
  const waiting = recentFirst.filter(waitsForAnswer);
  const failedUnread = recentFirst.filter((session) => !waitsForAnswer(session) && session.status === "failed" && session.unread === true);
  const otherUnread = recentFirst.filter((session) => !waitsForAnswer(session) && session.status !== "failed" && session.unread === true);
  const row = (session: PickyAgentSession, reason: StatusPickle["reason"]): StatusPickle => {
    const request = session.pendingExtensionUiRequest;
    const questionTitle = reason === "question" && request ? request.title ?? request.prompt ?? request.method : undefined;
    return { id: session.id, title: session.title, status: session.status, unread: session.unread === true, reason, ...(questionTitle ? { questionTitle } : {}) };
  };
  return {
    running: visible.filter((session) => session.status === "running" || session.status === "queued").length,
    waitingForYou: waiting.length,
    unread: visible.filter((session) => session.unread === true).length,
    failed: visible.filter((session) => session.status === "failed").length,
    needsYou: [
      ...waiting.map((session) => row(session, "question")),
      ...failedUnread.map((session) => row(session, "failed")),
      ...otherUnread.map((session) => row(session, "unread")),
    ].slice(0, STATUS_PICKLES_SHOWN),
  };
}

export interface StatusInbox {
  new: number;
  titles: string[];
}

export function summarizeInbox(items: readonly InboxItemSummary[]): StatusInbox {
  const fresh = items.filter((item) => item.state === "new");
  return { new: fresh.length, titles: fresh.slice(0, STATUS_INBOX_TITLES_SHOWN).map((item) => item.title) };
}

export interface StatusAlarms {
  /** Ringing or missed: shown until the user dismisses them. */
  attention: Alarm[];
  next?: Alarm;
}

export function summarizeAlarms(alarms: readonly Alarm[]): StatusAlarms {
  const next = alarms.filter((alarm) => alarm.state === "scheduled").sort((left, right) => (left.fireAt < right.fireAt ? -1 : left.fireAt > right.fireAt ? 1 : 0))[0];
  return { attention: alarms.filter((alarm) => alarm.state !== "scheduled"), ...(next ? { next } : {}) };
}

export interface StatusMeeting {
  id: string;
  title: string;
  status: MeetingSummary["status"];
  start?: string;
}

export interface StatusMeetings {
  /** Recording or paused now. */
  current?: StatusMeeting;
  nextPlanned?: StatusMeeting;
}

export function summarizeMeetings(recent: readonly MeetingSummary[], upcoming: readonly MeetingSummary[], now: Date): StatusMeetings {
  const brief = (meeting: MeetingSummary): StatusMeeting => {
    const start = meeting.event?.start ?? meeting.startedAt;
    return { id: meeting.id, title: meeting.title, status: meeting.status, ...(start ? { start } : {}) };
  };
  const current = [...recent, ...upcoming].find((meeting) => meeting.status === "recording" || meeting.status === "paused");
  const nextPlanned = upcoming
    .filter((meeting) => meeting.status === "planned" && meeting.event !== undefined && Date.parse(meeting.event.end ?? meeting.event.start) >= now.getTime())
    .sort((left, right) => (left.event!.start < right.event!.start ? -1 : left.event!.start > right.event!.start ? 1 : 0))[0];
  return { ...(current ? { current: brief(current) } : {}), ...(nextPlanned ? { nextPlanned: brief(nextPlanned) } : {}) };
}
