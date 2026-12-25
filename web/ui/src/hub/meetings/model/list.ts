/** The list's sections and the words of a row (`PickyHubMeetingsPresentation`). */
import { t } from "../../../i18n";
import type { BriefingPostState, MeetingSearchHit, MeetingSettings, MeetingSummary } from "../types";
import { addDays, dayLabel, durationText, HOUR_MS, monthDay, monthTitle, ms, referenceTime, startOfDay, timeOfDay, timeRange } from "./format";
import { virtualRowMeta } from "./virtual";

export type SectionKind = "upcoming" | "today" | "yesterday" | "thisWeek" | "lastWeek" | "month";
export interface Section {
  kind: SectionKind;
  /** Its kind, and for a month which one. */
  id: string;
  title: string;
  meetings: MeetingSummary[];
}

const TITLE_KEY: Record<Exclude<SectionKind, "month">, string> = {
  upcoming: "hub.meetings.section.upcoming",
  today: "hub.meetings.section.today",
  yesterday: "hub.meetings.section.yesterday",
  thisWeek: "hub.meetings.section.thisWeek",
  lastWeek: "hub.meetings.section.lastWeek",
};

/** The first day of the week where the user lives, 0 for Sunday. */
export function firstWeekday(language = globalThis.navigator?.language ?? "en-US"): number {
  const locale = new Intl.Locale(language) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
  return (locale.getWeekInfo?.().firstDay ?? locale.weekInfo?.firstDay ?? 7) % 7;
}

/** A planned meeting that has not ended. One without an end is taken to last an hour. */
export function isUpcoming(meeting: MeetingSummary, now: number): boolean {
  return meeting.status === "planned" && (meeting.event?.end ? ms(meeting.event.end) : referenceTime(meeting) + HOUR_MS) > now;
}

export function pastKind(at: number, now: number, weekStartsOn = firstWeekday()): Exclude<SectionKind, "upcoming"> {
  const today = startOfDay(now);
  if (at >= today) return "today";
  if (at >= addDays(today, -1)) return "yesterday";
  const week = addDays(today, -((new Date(today).getDay() - weekStartsOn + 7) % 7));
  if (at >= week) return "thisWeek";
  return at >= addDays(week, -7) ? "lastWeek" : "month";
}

/** Upcoming soonest first, then what is past, newest first, in finer sections the closer it is. Empty sections are left out. */
export function sections(meetings: readonly MeetingSummary[], now: number, weekStartsOn = firstWeekday()): Section[] {
  const upcoming = meetings.filter((meeting) => isUpcoming(meeting, now)).sort((one, other) => referenceTime(one) - referenceTime(other));
  const result: Section[] = upcoming.length > 0 ? [{ kind: "upcoming", id: "upcoming", title: t(TITLE_KEY.upcoming), meetings: upcoming }] : [];
  for (const meeting of meetings.filter((one) => !isUpcoming(one, now)).sort((one, other) => referenceTime(other) - referenceTime(one))) {
    const at = referenceTime(meeting);
    const kind = pastKind(at, now, weekStartsOn);
    const id = kind === "month" ? `month-${new Date(at).getFullYear()}-${new Date(at).getMonth() + 1}` : kind;
    const last = result.at(-1);
    if (last?.id === id) last.meetings.push(meeting);
    else result.push({ kind, id, title: kind === "month" ? monthTitle(at, now) : t(TITLE_KEY[kind]), meetings: [meeting] });
  }
  return result;
}

/** When a Groq transcription goes on after its share is used up. The Host keeps the meeting `transcribing` with the wait beside it. */
export function budgetResumesAt({ status, wait }: MeetingSummary): string | undefined {
  return (status === "transcribing" || status === "waitingApp" || status === "summarizing") && wait?.reason === "groqBudget" ? wait.resumeAt : undefined;
}

export function statusLabel(meeting: MeetingSummary): string | undefined {
  if (budgetResumesAt(meeting)) return t("hub.meetings.status.waitingBudget");
  switch (meeting.status) {
    case "recording": return t("hub.meetings.status.recording");
    case "paused": return t("hub.meetings.status.paused");
    case "transcribing": return t("hub.meetings.status.transcribing");
    case "waitingApp": return t("hub.meetings.status.waitingApp");
    case "summarizing": return t("hub.meetings.status.summarizing");
    case "failed": return t("hub.meetings.status.failed");
    default: return undefined;
  }
}

export function actionProgress({ total, open, done }: MeetingSummary["actionCounts"]): string {
  if (total === 0) return t("hub.meetings.row.actions.none");
  if (done === total) return t("hub.meetings.row.actions.allDone", total);
  if (open === 0) return t("hub.meetings.row.actions.allHandled", total);
  return open === total ? t("hub.meetings.row.actions.open", total) : t("hub.meetings.row.actions.partial", total, total - open);
}

/** The second line of a row, joined by middle dots. */
export function rowMeta(meeting: MeetingSummary): string {
  if (meeting.source === "virtual") return virtualRowMeta(meeting);
  if (meeting.status === "planned") return timeRange(referenceTime(meeting), meeting.event?.end);
  const isOver = meeting.status === "ready" || meeting.status === "failed";
  return [
    meeting.source === "imported" && t("hub.meetings.row.imported"),
    statusLabel(meeting),
    isOver && meeting.durationMs !== undefined && durationText(meeting.durationMs),
    meeting.status === "ready" && actionProgress(meeting.actionCounts),
  ].filter(Boolean).join(" \u00b7 ");
}

/** The right edge: the day of an upcoming meeting, the time of one of today or yesterday, the date of an older one. */
export function rowTime(meeting: MeetingSummary, now: number): string {
  const at = referenceTime(meeting);
  if (isUpcoming(meeting, now)) return dayLabel(at, now);
  const kind = pastKind(at, now);
  return kind === "today" || kind === "yesterday" ? timeOfDay(at) : monthDay(at);
}

/** Finished notes the user has not opened. The Host keeps the mark while they are written again, when there is nothing to read yet. */
export const hasUnreadNotes = ({ status, notesUnread }: MeetingSummary): boolean => status === "ready" && notesUnread;

export const showsAutoRecordMark = ({ status, autoRecord }: MeetingSummary): boolean => status === "planned" && autoRecord;

export type Briefing =
  /** Nothing written: offered in the dock, or written by itself, `lead` minutes before the start. */
  | { kind: "none" | "scheduled" | "arrived" | "failed" }
  | { kind: "offered" | "automatic"; lead: number }
  /** `hasPost`: an earlier one can be opened meanwhile. */
  | { kind: "writing"; hasPost: boolean };

/** Being written, else its post in the mailbox, else a failed run, else what the settings will do. */
export function briefingOf(meeting: MeetingSummary, post: BriefingPostState | undefined, settings: MeetingSettings | undefined): Briefing {
  if (meeting.status !== "planned") return { kind: "none" };
  const held = meeting.briefingItemId === undefined ? undefined : post;
  if (meeting.briefingWriting) return { kind: "writing", hasPost: held !== undefined };
  if (held) return { kind: held === "scheduled" ? "scheduled" : "arrived" };
  if (meeting.briefingFailure) return { kind: "failed" };
  if (!settings?.briefings) return { kind: "none" };
  // The Host writes by itself only for a meeting with someone else in it.
  const isAutomatic = settings.briefingAuto && meeting.attendees.some(({ self }) => !self);
  return { kind: isAutomatic ? "automatic" : "offered", lead: settings.briefingLeadMinutes };
}

/** A row's extra line. One that is only offered or due adds nothing to it. */
export function briefingLabel({ kind }: Briefing): string | undefined {
  switch (kind) {
    case "writing": return t("hub.meetings.briefing.writing");
    case "scheduled": return t("hub.meetings.briefing.scheduled");
    case "arrived": return t("hub.meetings.briefing.arrived");
    case "failed": return t("hub.meetings.briefing.failed");
    default: return undefined;
  }
}
export function briefingLine(briefing: Briefing): string | undefined {
  if (briefing.kind === "offered") return t("hub.meetings.briefing.offered", briefing.lead);
  return briefing.kind === "automatic" ? t("hub.meetings.briefing.automatic", briefing.lead) : briefingLabel(briefing);
}
export const canOpenBriefing = (briefing: Briefing): boolean => briefing.kind === "scheduled" || briefing.kind === "arrived" || (briefing.kind === "writing" && briefing.hasPost);
export const canPrepareBriefing = ({ kind }: Briefing): boolean => kind === "offered" || kind === "automatic" || kind === "failed";

export interface HitGroup {
  meetingId: string;
  title: string;
  hits: MeetingSearchHit[];
}
/** Hits of one meeting together, in the order the Host ranked the meetings. */
export function hitGroups(hits: readonly MeetingSearchHit[]): HitGroup[] {
  const groups = new Map<string, HitGroup>();
  for (const hit of hits) {
    const group = groups.get(hit.meetingId) ?? { meetingId: hit.meetingId, title: hit.meetingTitle, hits: [] };
    group.hits.push(hit);
    groups.set(hit.meetingId, group);
  }
  return [...groups.values()];
}
