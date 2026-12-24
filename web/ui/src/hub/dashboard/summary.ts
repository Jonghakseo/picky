/** What the dashboard says about the rest of the Hub (`PickyHubDashboardSummaryPolicy`, `PickyHubDashboardPresentation.greeting`). */
import copy from "../../../i18n/lazy/hub-home.json";
import type { SymbolName } from "../../icon/Icon";
import { currentLocale, formatString, t } from "../../i18n";
import { hubTokens } from "../../desktop/tokens/hub";
import { clock, weekday } from "../calendar/model/clock";
import { addDays, isSameDay, startOfDay } from "../calendar/model/days";
import { isRepeating, jobTitle } from "../calendar/model/jobs";
import { projectRuns } from "../calendar/model/projection";
import type { CronJob, JobBlocker, JobsRead } from "../calendar/model/types";
import { counted } from "./counted";

/** A Pickle as the dashboard needs it. */
export interface DashboardSession {
  id: string;
  title: string;
  status: string;
  hasQuestion: boolean;
  updatedAt: number;
}
export type QuestionOwner = { kind: "pickle"; id: string; title: string } | { kind: "main" };

/** One line of "Needs attention". Each has one button that opens where the user can act. */
export type Attention =
  | { kind: "questions"; count: number; newest: QuestionOwner }
  | { kind: "blockedJobs"; count: number; name: string; reason: JobBlocker["reason"] }
  | { kind: "memory"; count: number; summary: string }
  | { kind: "service"; id: string; title: string };

/** A Pickle counts only while it waits with an open question. */
function openQuestions(sessions: readonly DashboardSession[], mainAskedAt: number | undefined): Attention[] {
  const waiting = sessions.filter(({ status, hasQuestion }) => status === "waiting_for_input" && hasQuestion).map(({ id, title, updatedAt }) => ({ at: updatedAt, owner: { kind: "pickle", id, title } as QuestionOwner }));
  if (mainAskedAt !== undefined) waiting.push({ at: mainAskedAt, owner: { kind: "main" } });
  if (waiting.length === 0) return [];
  return [{ kind: "questions", count: waiting.length, newest: waiting.reduce((newest, question) => (question.at > newest.at ? question : newest)).owner }];
}

const jobsOf = (read: JobsRead | undefined): readonly CronJob[] => (read?.kind === "jobs" ? read.jobs : []);

export interface AttentionSources {
  sessions: readonly DashboardSession[];
  /** When the main agent asked, while its question waits. */
  mainAskedAt?: number;
  jobs?: JobsRead;
  /** Suggestions of the memory cleanup that wait for a review. */
  memory?: { count: number; summary: string };
  /** Services whose sign-in has expired. */
  expiredServices: readonly { id: string; title: string }[];
}

/** The most urgent first: a question stops a Pickle, a blocked job misses its runs, then reviews and sign-ins. */
export function attention({ sessions, mainAskedAt, jobs, memory, expiredServices }: AttentionSources): Attention[] {
  const blocked = jobsOf(jobs).filter((job) => job.isEnabled && job.blocker);
  return [
    ...openQuestions(sessions, mainAskedAt),
    ...(blocked[0] ? [{ kind: "blockedJobs" as const, count: blocked.length, name: jobTitle(blocked[0]), reason: blocked[0].blocker!.reason }] : []),
    ...(memory && memory.count > 0 ? [{ kind: "memory" as const, ...memory }] : []),
    ...expiredServices.map(({ id, title }) => ({ kind: "service" as const, id, title })),
  ];
}

export interface AttentionView {
  id: string;
  icon: SymbolName;
  tone: "action" | "danger" | "warning";
  title: string;
  detail?: string;
  action: string;
}
export function attentionView(item: Attention, mainAgentName: string): AttentionView {
  switch (item.kind) {
    case "questions": return { id: "questions", icon: "questionmark.bubble.fill", tone: "action", title: counted("hub.dashboard.attention.questions.one", "hub.dashboard.attention.questions.other", item.count), detail: item.newest.kind === "main" ? mainAgentName : item.newest.title, action: t("hub.dashboard.attention.questions.action") };
    case "blockedJobs": return { id: "blockedJobs", icon: "calendar.badge.exclamationmark", tone: "danger", title: counted("hub.dashboard.attention.blockedJobs.one", "hub.dashboard.attention.blockedJobs.other", item.count), detail: `${item.name} \u00b7 ${t(item.reason === "missingFolder" ? "hub.dashboard.attention.blockedJobs.missingFolder" : "hub.dashboard.attention.blockedJobs.failingGuard")}`, action: t("hub.dashboard.attention.blockedJobs.action") };
    case "memory": return { id: "memory", icon: "brain", tone: "warning", title: counted("hub.dashboard.attention.memory.one", "hub.dashboard.attention.memory.other", item.count), ...(item.summary ? { detail: item.summary } : {}), action: t("hub.dashboard.attention.memory.action") };
    case "service": return { id: `service.${item.id}`, icon: "link.badge.plus", tone: "warning", title: t("hub.dashboard.attention.connector", item.title), detail: t("hub.dashboard.attention.connector.detail"), action: t("hub.dashboard.attention.connector.action") };
  }
}

export interface UpcomingRun {
  jobId: string;
  name: string;
  at: number;
  repeats: boolean;
}
const { upcomingLimit, upcomingHorizon } = hubTokens.dashboardSummary;

/** The next run of each job that can run, soonest first. Each job is followed by itself, so one that runs every minute hides no other. */
export function upcomingRuns(read: JobsRead | undefined, now: number, limit: number = upcomingLimit): UpcomingRun[] {
  return jobsOf(read).filter((job) => job.isEnabled && !job.blocker).flatMap((job) => {
    const next = projectRuns([job], { start: now, end: now + upcomingHorizon }, now, 3).occurrences.find(({ kind, at }) => kind !== "actual" && at >= now);
    return next ? [{ jobId: job.id, name: jobTitle(job), at: next.at, repeats: isRepeating(job) }] : [];
  }).sort((one, other) => one.at - other.at || (one.name < other.name ? -1 : 1)).slice(0, limit);
}

/** "Today 14:00", "Tomorrow 09:00" or "Fri 09:00". */
export function runTime(at: number, now: number): string {
  if (isSameDay(at, now)) return t("hub.dashboard.upcoming.today", clock(at));
  return isSameDay(at, addDays(startOfDay(now), 1)) ? t("hub.dashboard.upcoming.tomorrow", clock(at)) : `${weekday(at)} ${clock(at)}`;
}

export const startedToday = (createdAt: readonly number[], now: number): number => createdAt.filter((at) => at >= startOfDay(now) && at <= now).length;

const said = (key: keyof typeof copy & `hubGreeting.${string}`): string => copy[key][currentLocale()];

/** By the hour, with the first word of the account's name. */
export function greeting(now: number, userName: string): string {
  const hour = new Date(now).getHours();
  const words = said(hour >= 5 && hour < 12 ? "hubGreeting.morning" : hour >= 12 && hour < 18 ? "hubGreeting.afternoon" : "hubGreeting.evening");
  const name = userName.trim().split(/\s+/)[0]!;
  return name === "" ? words : formatString(said("hubGreeting.named"), [words, name]);
}

const TIPS = ["hubGreeting.tip.0", "hubGreeting.tip.1", "hubGreeting.tip.2"] as const;
/** The greeting's second line: today, then what needs the user or else the next run. With none of them, a tip of the day. */
export function greetingDetail(now: number, { started, needed, next }: { started: number; needed: number; next?: UpcomingRun | undefined }): string {
  const parts = [
    started > 0 && counted("hub.dashboard.summary.today.one", "hub.dashboard.summary.today.other", started),
    needed > 0 ? counted("hub.dashboard.summary.attention.one", "hub.dashboard.summary.attention.other", needed) : next && t("hub.dashboard.summary.next", runTime(next.at, now), next.name),
  ].filter(Boolean);
  if (parts.length > 0) return parts.join(" ");
  const dayOfYear = Math.round((startOfDay(now) - new Date(new Date(now).getFullYear(), 0, 1).getTime()) / 86_400_000) + 1;
  return said(TIPS[dayOfYear % TIPS.length]!);
}

/** For the page that asks: no answer (undefined) keeps what was known, so a line the user still has to act on stays. */
export function keptSources<Sources extends object>(known: Sources, answers: { [Name in keyof Sources]?: Sources[Name] | undefined }): Sources {
  return { ...known, ...Object.fromEntries(Object.entries(answers).filter(([, answer]) => answer !== undefined)) };
}
