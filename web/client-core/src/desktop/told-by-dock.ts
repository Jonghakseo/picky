import type { MeetingSettings, MeetingSummary } from "@src/domain/meeting";

const MINUTE = 60_000;
/** `dockChoice` in web/desktop/src/hud/meeting-rules.ts, for the row of a meeting that is about to start. */
const [DEFAULT_LEAD_MINUTES, GRACE_MINUTES] = [10, 10];

/**
 * The meeting whose row in the dock says that its briefing is there or being written (`isToldByDock`), if there is such a row now. A
 * recording has the row for itself.
 */
export function briefedInDock(meetings: readonly MeetingSummary[], dismissed: readonly string[], settings: MeetingSettings | null, now: number): string | undefined {
  if (settings?.briefings === false || meetings.some(({ status }) => status === "recording" || status === "paused")) return undefined;
  const lead = (settings?.briefingLeadMinutes ?? DEFAULT_LEAD_MINUTES) * MINUTE;
  const startOf = ({ event }: MeetingSummary): number => Date.parse(event?.start ?? "");
  const [next] = meetings
    .filter((meeting) => meeting.status === "planned" && !dismissed.includes(meeting.id) && startOf(meeting) - now <= lead && now - startOf(meeting) <= GRACE_MINUTES * MINUTE)
    .sort((one, other) => startOf(one) - startOf(other));
  return next && (next.briefingWriting || next.briefingItemId !== undefined) ? next.id : undefined;
}
