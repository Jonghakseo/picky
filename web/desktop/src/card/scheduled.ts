/**
 * What has not been sent yet, as one line above the composer and the list it opens, a port of
 * Picky/HUD/Conversation/PickyScheduledMessagesPresentation.swift: held messages first, then what waits for this reply, then timed
 * messages and Cron runs by the minute they are due.
 */
import type { PickyAgentSession } from "@src/protocol";
import type { SymbolName } from "@ui/icon/Icon";
import { t } from "@ui/i18n";
import { cronRuleText } from "@ui/schedule-marks";
import type { CronJobsSnapshot } from "../../../client-core/src/page/protocol";
import { queueItemText } from "@ui/room/policy/composer";
import { absoluteDetail, relativeTitle } from "@ui/room/policy/schedule";

export interface ScheduledRow {
  id: string;
  kind: "held" | "followUp" | "timed" | "cron";
  text: string;
  /** At the row's end: screen images, or a Cron job's rule. */
  meta?: string;
  /** Without an id nothing can address it: it is listed and that is all. */
  isActionable: boolean;
  /** On its way: the daemon does not list it yet. */
  isSending?: true;
}
export interface ScheduledGroup { id: string; title: string; detail?: string; rows: ScheduledRow[] }
export interface CronRun { id: string; name: string; at: number; rule: string }

/** The next runs of Cron jobs that write into this conversation. */
export function cronRunsOf(snapshot: CronJobsSnapshot | null | undefined, { id, piSessionFilePath }: { id: string; piSessionFilePath?: string | undefined }, now: number): CronRun[] {
  return (snapshot?.jobs ?? []).flatMap((job) => {
    const { session, isEnabled, nextRunAt } = job;
    const isOwn = session !== undefined && (session.sessionId === id || (session.sessionFile !== undefined && session.sessionFile === piSessionFilePath));
    return isOwn && isEnabled && nextRunAt !== undefined && nextRunAt > now ? [{ id: job.id, name: job.name, at: nextRunAt, rule: cronRuleText({ ...(job.schedule === undefined ? {} : { schedule: job.schedule }), ...(job.once === undefined ? {} : { once: job.once }) }) }] : [];
  });
}

type Waiting = Pick<PickyAgentSession, "heldInputs" | "queuedFollowUps" | "scheduledMessages">;
type Sending = ReadonlyArray<{ id: string; text: string }>;

export function scheduledGroups({ heldInputs = [], queuedFollowUps = [], scheduledMessages = [] }: Waiting, cronRuns: readonly CronRun[], now: number, locale: string, sending: Sending = []): ScheduledGroup[] {
  const groups: ScheduledGroup[] = [];
  if (heldInputs.length > 0) {
    groups.push({ id: "held", title: t("hud.scheduled.group.held"), rows: heldInputs.map(({ id, text, attachedImagesCount: images = 0 }) => ({ id, kind: "held", text, isActionable: true, ...(images > 0 ? { meta: images === 1 ? t("hud.scheduled.row.images.one", images) : t("hud.scheduled.row.images.other", images) } : {}) })) });
  }
  if (queuedFollowUps.length + sending.length > 0) {
    groups.push({ id: "followUp", title: t("hud.scheduled.group.afterCurrentReply"), rows: queuedFollowUps.map((item, index) => ({ id: item.id ?? `follow-up-${index}`, kind: "followUp", text: queueItemText(item), isActionable: item.id !== undefined }) as ScheduledRow).concat(sending.map(({ id, text }) => ({ id, kind: "followUp", text, isActionable: false, isSending: true }))) });
  }
  const timed = [
    ...scheduledMessages.map(({ id, text, dueAt }) => ({ at: Date.parse(dueAt), row: { id, kind: "timed" as const, text, isActionable: true } })),
    ...cronRuns.map(({ id, name, at, rule }) => ({ at, row: { id: `cron:${id}`, kind: "cron" as const, text: name, meta: rule, isActionable: true } })),
  ].sort((a, b) => a.at - b.at);
  for (const { at, row } of timed) {
    const id = `minute-${Math.floor(at / 60_000)}`;
    const last = groups.at(-1);
    if (last?.id === id) last.rows.push(row);
    else groups.push({ id, title: relativeTitle(now, at), detail: absoluteDetail(at, now, locale), rows: [row] });
  }
  return groups;
}

export interface ScheduledSummary { symbol: SymbolName; text: string; next?: string; /** As it is read out. */ spoken: string }

export function scheduledSummary(groups: readonly ScheduledGroup[]): ScheduledSummary | undefined {
  const rows = groups.flatMap((group) => group.rows);
  if (rows.length === 0) return undefined;
  const held = rows.filter(({ kind }) => kind === "held").length;
  if (held > 0) {
    // Nothing sends what is held, so that comes first.
    const text = held === 1 ? t("hud.scheduled.summary.held.one", held) : t("hud.scheduled.summary.held.other", held);
    const next = rows.length > held ? t("hud.scheduled.summary.alsoScheduled", rows.length - held) : undefined;
    return { symbol: "pause.circle", text, ...(next ? { next } : {}), spoken: [text, next].filter(Boolean).join(" ") };
  }
  const { title } = groups[0]!;
  return {
    symbol: rows.every(({ kind }) => kind === "cron") ? "clock" : "calendar.badge.clock",
    // Runs are no messages, so the noun goes once one is listed.
    text: rows.some(({ kind }) => kind === "cron") ? t("hud.scheduled.summary.withRuns", rows.length) : t("hud.scheduled.summary", rows.length),
    next: t("hud.scheduled.summary.next", title), spoken: t("hud.scheduled.summary.accessibilityValue", rows.length, title),
  };
}

/** A stop holds messages: the list opens by itself, and again only when there are more of them. */
export const opensForHeld = (before: number, now: number): boolean => now > before;

/** The list's height: 40% of the card's, which keeps it under the 150 the Mac allows on a low card. */
export const panelMaxHeight = (cardHeight: number): number => cardHeight * 0.4;
