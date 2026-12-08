/**
 * "보낼 시점" menu behind the split send button.
 * Port of `PickySendTimingPolicy` and the title/detail wording in
 * `PickyScheduledMessagesPresentation` (Picky/HUD/Conversation/).
 *
 * The phone differs in one way: the Mac shows a ⌥↵ hint on the follow-up row,
 * which a phone has no key for, so the shortcut column is dropped.
 */
import { REMOTE_LIMITS } from "../../../../src/remote/constants";
import { t } from "../i18n";
import { absoluteDetail, isSameDay, timeText } from "../../app/schedule-marks";

export { absoluteDetail, isSameDay, timeText };

export type SendTiming =
  | { kind: "afterCurrentReply" }
  | { kind: "delay"; seconds: number }
  | { kind: "at"; at: number }
  | { kind: "custom" };

export interface SendTimingOption {
  id: string;
  timing: SendTiming;
  title: string;
  /** Absolute send time for timed rows; `undefined` for the follow-up row. */
  detail?: string;
  enabled: boolean;
  /** Why a visible row is disabled, when the row itself does not say so. */
  disabledReason?: string;
}

/** Relative presets; "tomorrow at 10:00" and the custom row follow them (`PickySendTimingPolicy`). */
export const PRESET_DELAY_SECONDS = [15 * 60, 60 * 60];
export const TOMORROW_PRESET_HOUR = 10;

/**
 * Delay for `session.schedule`, measured when the row is picked so a menu left
 * open does not shift an absolute time. `null` for rows that do not schedule.
 * An absolute time that has just passed still sends, after one second.
 */
export function delayMilliseconds(timing: SendTiming, now: number): number | null {
  switch (timing.kind) {
    case "afterCurrentReply":
    case "custom":
      return null;
    case "delay":
      return timing.seconds * 1000;
    case "at":
      return Math.max(1000, Math.round(timing.at - now));
  }
}

/** Tomorrow at 10:00 local time, even shortly after midnight. */
export function tomorrowPreset(now: number): number {
  const date = new Date(now);
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() + 1);
  date.setHours(TOMORROW_PRESET_HOUR, 0, 0, 0);
  return date.getTime();
}

/** The gateway rejects anything past the limit, so the UI must not offer it. */
export function isWithinScheduleLimit(delayMs: number): boolean {
  return delayMs > 0 && delayMs <= REMOTE_LIMITS.scheduleMaxDelayMs;
}

export type CustomTimeResolution =
  | { kind: "valid"; at: number; delayMs: number }
  | { kind: "invalid" }
  | { kind: "past" }
  | { kind: "tooFar" };

/**
 * What a `datetime-local` value means as a send time, like `PickyCustomSendTimePolicy.resolve`
 * (`invalidTime` / `past`) plus the phone's own seven-day ceiling: the gateway refuses a longer
 * delay, so the editor says why instead of letting the button do nothing.
 */
export function resolveCustomTime(value: string, now: number): CustomTimeResolution {
  const at = Date.parse(value);
  if (value.length === 0 || Number.isNaN(at)) return { kind: "invalid" };
  if (at <= now) return { kind: "past" };
  const delayMs = Math.max(1000, Math.round(at - now));
  if (!isWithinScheduleLimit(delayMs)) return { kind: "tooFar" };
  return { kind: "valid", at, delayMs };
}

/** `YYYY-MM-DDTHH:mm` in local time, the format of a `datetime-local` value, `min` and `max`. */
export function localDateTimeValue(at: number): string {
  const date = new Date(at);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function relativeTitle(now: number, dueAt: number): string {
  const seconds = (dueAt - now) / 1000;
  if (seconds < 60) return t("hud.scheduled.relative.soon");
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return t("hud.scheduled.relative.minutes", minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("hud.scheduled.relative.hours", hours);
  const days = Math.floor(hours / 24);
  return t(days === 1 ? "hud.scheduled.relative.days.one" : "hud.scheduled.relative.days.other", days);
}

/**
 * `canSendAfterCurrentReply` is false for a cancelled or failed Pickle. Timed
 * rows stay available with attachments: the gateway writes their file paths
 * into the scheduled text, as the Mac does since 2026-11-03.
 */
export function sendTimingOptions(input: {
  now: number;
  locale: string;
  canSendAfterCurrentReply: boolean;
}): SendTimingOption[] {
  const { now, locale, canSendAfterCurrentReply } = input;
  const options: SendTimingOption[] = [
    {
      id: "after-current-reply",
      timing: { kind: "afterCurrentReply" },
      title: t("hud.scheduled.group.afterCurrentReply"),
      enabled: canSendAfterCurrentReply,
    },
  ];
  for (const seconds of PRESET_DELAY_SECONDS) {
    const dueAt = now + seconds * 1000;
    options.push({
      id: `delay-${seconds}`,
      timing: { kind: "delay", seconds },
      title: relativeTitle(now, dueAt),
      detail: absoluteDetail(dueAt, now, locale),
      enabled: true,
    });
  }
  const tomorrow = tomorrowPreset(now);
  options.push({
    id: `at-${tomorrow}`,
    timing: { kind: "at", at: tomorrow },
    title: t("hud.composer.sendTiming.tomorrowAt", timeText(tomorrow, locale)),
    detail: new Date(tomorrow).toLocaleDateString(locale, { month: "long", day: "numeric", weekday: "short" }),
    enabled: true,
  });
  options.push({
    id: "custom",
    timing: { kind: "custom" },
    title: t("hud.composer.sendTiming.custom"),
    enabled: true,
  });
  return options;
}

