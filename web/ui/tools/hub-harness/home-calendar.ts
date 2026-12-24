/** The Calendar page on fixture data. It opens as the Mac's render gallery does: Cron is being set up and Google has not answered. */
import { signal } from "@preact/signals";
import type { CalendarActions, CalendarData, CalendarEvent, CalendarMeeting, CronJob, Instructions } from "../../src/hub/calendar/model/types";
import { recorded } from "./fixture";

/** The gallery's Wednesday, 2026-12-23 9:36. */
export const calendarNow = signal(new Date(2026, 11, 23, 9, 36).getTime());
const at = (day: number, hour: number): number => new Date(2026, 11, 21 + day, 0, hour * 60).getTime();

const nothing = { meetings: [], events: [], busy: new Set<string>(), failures: {}, recovery: {}, cronFolder: "/agent/cron" };
export const calendar = signal<CalendarData>({ ...nothing, google: "loading", cron: { isInstalled: false, isBusy: true, conflicts: [], canRemoveConflicts: false } });
export const changeCalendar = (part: Partial<CalendarData>): void => { calendar.value = { ...calendar.value, ...part }; };

const event = (id: string, day: number, from: number, to: number, part: Partial<CalendarEvent> = {}): CalendarEvent => ({ ref: `google:${id}`, title: id, start: at(day, from), end: at(day, to), allDay: false, status: "confirmed", attendees: [], ...part });
const counts = { total: 0, open: 0, handing: 0, running: 0 };
const meeting = (id: string, part: Partial<CalendarMeeting>): CalendarMeeting => ({ id, title: id, source: "recorded", status: "ready", people: [], actionCounts: counts, ...part });
const invited = (response: string): Partial<CalendarEvent> => ({ attendees: [{ name: "me", self: true, response }, { name: "minji@example.com" }, { name: "Sam" }] });
const job = (id: string, part: Partial<CronJob>): CronJob => ({ id, name: id, status: "active", isEnabled: true, executions: [], ...part });

export const fullCalendar = {
  events: [
    event("Daily stand-up", 2, 10.5, 11, { ...invited("accepted"), conferenceUrl: "https://meet.google.com/abc", seriesRef: "google:standup" }), event("CTO 1:1 - Seo", 1, 13, 13.5), event("CTO 1:1 - Lee", 1, 13.5, 14), event("Planning", 3, 10, 12, invited("needsAction")),
    event("Vendor call", 3, 11, 12, invited("declined")), event("Lunch", 3, 12.5, 13.5, { ...invited("tentative"), location: "Seongsu" }), event("Trip", 1, 0, 0, { allDay: true, end: at(4, 0) }), event("Holiday", 4, 0, 0, { allDay: true, end: at(5, 0) }),
    event("Company day", 4, 0, 0, { allDay: true, end: at(5, 0) }), event("Early call", 2, 9.5, 10.25), event("Series off", 4, 15, 16, { seriesRef: "google:off", seriesExcluded: true }),
  ],
  meetings: [
    meeting("Design review", { source: "planned", status: "planned", event: { title: "Design review", start: at(2, 14), end: at(2, 15), ref: "google:design", seriesRef: "google:weekly" }, briefingItemId: "brief-1", autoRecord: true, people: ["Minji", "Sam"] }),
    meeting("Hiring sync", { startedAt: at(0, 15), durationMs: 50 * 60_000, actionCounts: { ...counts, total: 3, open: 2 } }), meeting("Imported talk", { source: "imported", startedAt: at(0, 9), durationMs: 90 * 60_000 }),
  ],
  google: "listed", cron: { isInstalled: true, isBusy: false, conflicts: [], canRemoveConflicts: false },
  jobs: {
    kind: "jobs", jobs: [
      job("morning-brief", { promptTitle: "Morning brief", schedule: "0 9 * * *", nextRunAt: at(3, 9), executions: [{ at: at(0, 9), exitCode: 0 }, { at: at(1, 9), exitCode: 1 }, { at: at(2, 9), exitCode: 0 }] }),
      job("PR watch", { schedule: "*/30 9-18 * * 1-5", session: {}, executions: [{ at: at(0, 10) }, { at: at(0, 11) }, { at: at(1, 10) }] }),
      job("orphan", { name: "Old worktree check", schedule: "0 * * * *", nextRunAt: at(2, 10), blocker: { reason: "missingFolder", cwd: "/work/gone", streak: 311, since: at(1, 8), lastCheck: at(2, 9), lastError: "ENOENT" } }),
      job("reminder", { name: "Send the invoice", once: true, nextRunAt: at(4, 10) }), job("off", { name: "Paused job", isEnabled: false, status: "disabled", schedule: "0 1 * * *" }),
    ],
  },
} satisfies Partial<CalendarData>;

/** Takes the place of every job's instructions. */
export const instructionsAnswer = signal<Instructions | undefined>(undefined);
export const calendarActions = recorded<CalendarActions>({
  load: () => undefined, installCron: () => undefined, removeCronConflicts: () => undefined, startRecording: () => undefined, openMeeting: () => undefined, linkMeeting: () => undefined, openLink: () => undefined, copy: () => undefined, createJobFolder: () => undefined, deleteJob: () => undefined, setSeriesExcluded: () => undefined,
  setAutoRecord: (id, autoRecord) => changeCalendar({ meetings: calendar.value.meetings.map((one) => (one.id === id ? { ...one, autoRecord } : one)) }),
  planMeeting: ({ ref, title, start, end }) => changeCalendar({ meetings: [...calendar.value.meetings, meeting(`planned ${title}`, { title, source: "planned", status: "planned", event: { ref, title, start, ...(end === undefined ? {} : { end }) } })] }),
  readInstructions: async (jobId, ranAt) => instructionsAnswer.value ?? (jobId === "PR watch" ? { kind: "missing" } : { kind: "loaded", isHistorical: ranAt !== undefined, text: `# ${jobId}\n\nSummarize what changed since yesterday.` }),
  askAboutJob: async () => true,
}, "calendar.");
