/** The dock's wording that depends on data: statuses, group names, times. */
import type { DockGroup, DockRow, SessionStatus } from "../../../client-core/src/page/protocol";
import { shownPickleTitle } from "@src/domain/pickle-placeholder-title";
import { t } from "@ui/i18n";
import { nextSchedule, nextScheduleText } from "@ui/schedule-marks";
import { rowTitle } from "./interaction";

/** `PickyHUDDockRowStatusPresentation.label`. */
const STATUS_KEYS: Record<SessionStatus, string> = {
  queued: "hud.state.queued",
  running: "hud.conversation.status.running",
  waiting_for_input: "hud.event.awaitingInput",
  blocked: "hud.state.blocked",
  completed: "hud.activity.summary.completed",
  failed: "hud.conversation.status.failed",
  cancelled: "hud.state.cancelled",
};

export function statusText(status: SessionStatus): string {
  return t(STATUS_KEYS[status]);
}

export function pickleName(row: Pick<DockRow, "title" | "titleOrigin" | "cwd">): string {
  const title = rowTitle(row) || t("common.pickle");
  return row.titleOrigin === "user" ? title : shownPickleTitle(title, t("pickle.placeholderTitle"));
}

export function groupName(group: Pick<DockGroup, "name">): string {
  return group.name.trim() || t("dock.group.untitled");
}

/** `PickyDockGroupColor` by raw value, and the order its menu lists them in. */
const COLORS = ["teal", "amber", "blue", "pink", "purple", "red", "gray"] as const;
export const GROUP_COLOR_ORDER: readonly number[] = [6, 1, 0, 2, 4, 3, 5];

/** A number this build does not know is drawn as teal, as `PickyDockGroup.color` does. */
export function groupAccent(colorRaw: number): string {
  return `var(--ds-group-${COLORS[colorRaw] ?? "teal"})`;
}

/** A Pickle that is in no group (`PickyDockGroupColor.defaultColor`). */
export const NO_GROUP_ACCENT = groupAccent(6);

const COLOR_KEYS = ["group.color.teal", "group.color.amber", "group.color.blue", "group.color.pink", "group.color.purple", "group.color.red", "group.color.gray"] as const;
export function groupColorName(colorRaw: number): string {
  return t(COLOR_KEYS[colorRaw] ?? COLOR_KEYS[0]);
}

const UNITS: ReadonlyArray<[Intl.RelativeTimeFormatUnit, number]> = [["year", 31_557_600], ["month", 2_629_800], ["week", 604_800], ["day", 86_400], ["hour", 3_600], ["minute", 60]];

/** "Just now" under a minute, else the largest whole unit, always as a number (`RelativeDateTimeFormatter`). */
export function relativeTime(at: string, now: number, locale: string): string {
  const seconds = (Date.parse(at) - now) / 1_000;
  const unit = UNITS.find(([, size]) => Math.abs(seconds) >= size);
  if (!unit || !Number.isFinite(seconds)) return t("hud.groupList.time.justNow");
  return new Intl.RelativeTimeFormat(locale, { numeric: "always" }).format(Math.trunc(seconds / unit[1]), unit[0]);
}

export function scheduleText(row: Pick<DockRow, "nextScheduledAt" | "cronRuns">, now: number, locale: string): string | undefined {
  const next = nextSchedule({ ...(row.nextScheduledAt ? { nextScheduledMessageAt: row.nextScheduledAt } : {}), ...(row.cronRuns ? { cronRuns: row.cronRuns } : {}) }, now);
  return next ? nextScheduleText(next, now, locale) : undefined;
}

/** "Alarm · 6:20 PM", with the day when it is not today. */
export function alarmStatus(alarm: { firedAt: string; ringing: boolean }, now: number, locale: string): string {
  const at = new Date(alarm.firedAt);
  const today = at.toDateString() === new Date(now).toDateString();
  const time = at.toLocaleString(locale, { ...(today ? {} : { month: "short", day: "numeric" }), hour: "numeric", minute: "2-digit" });
  return `${t(alarm.ringing ? "alarm.dock.ringing" : "alarm.card.missed")} · ${time}`;
}
