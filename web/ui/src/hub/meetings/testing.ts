/** Meetings for the tests, in the machine's own time zone: Wednesday, November 4, 2026, 14:00. */
import type { CalendarEvent, MeetingAction, MeetingDetail, MeetingMaterial, MeetingPersona, MeetingSegment, MeetingSummary, MeetingTranscriptRun } from "./types";

export const NOW = new Date(2026, 10, 4, 14).getTime();
export const at = (day: number, hour: number, minute = 0): number => new Date(2026, 10, 4 + day, hour, minute).getTime();
export const iso = (time: number): string => new Date(time).toISOString();

export const meeting = (id: string, part: Partial<MeetingSummary> = {}): MeetingSummary => ({
  id, title: id, source: "recorded", status: "ready", attendees: [], interrupted: false, actionCounts: { total: 0, open: 0, handing: 0, running: 0, done: 0 }, notesUnread: false, hasNotes: false, autoRecord: false,
  liveCandidates: [], bytes: 0, createdAt: part.startedAt ?? iso(at(0, 0)), updatedAt: iso(at(0, 0)), ...part,
});
export const planned = (id: string, start: number, end?: number, part: Partial<MeetingSummary> = {}): MeetingSummary => meeting(id, {
  source: "planned", status: "planned", event: { title: id, start: iso(start), origin: "google", ref: `google:${id}`, attendees: [], ...(end === undefined ? {} : { end: iso(end) }) }, ...part,
});
export const detail = (summary: MeetingSummary, part: Partial<MeetingDetail> = {}): MeetingDetail => ({ ...summary, audio: [], folder: "", actions: [], runs: [], materials: [], ...part });
export const AUDIO: MeetingDetail["audio"] = [{ role: "mic", path: "/m/mic.m4a", bytes: 1 }];
export const segment = (startMs: number, endMs: number, text: string, part: Partial<MeetingSegment> = {}): MeetingSegment => ({ startMs, endMs, text, ...part });
export const run = (id: string, state: MeetingTranscriptRun["state"], created: number, part: Partial<MeetingTranscriptRun> = {}): MeetingTranscriptRun => ({ id, meetingId: "m", transcriber: "apple", state, createdAt: iso(created), ...part });
export const action = (number: number, part: Partial<MeetingAction> = {}): MeetingAction => ({ meetingId: "m", number, title: `action ${number}`, owner: "unknown", status: "open", updatedAt: iso(NOW), ...part });
export const event = (ref: string, start: number, end?: number, part: Partial<CalendarEvent> = {}): CalendarEvent => ({ ref: `google:${ref}`, title: ref, start: iso(start), allDay: false, status: "confirmed", attendees: [], ...(end === undefined ? {} : { end: iso(end) }), ...part });
export const material = (part: Partial<MeetingMaterial> = {}): MeetingMaterial => ({ id: "a", origin: "memo", url: "https://a.example.com", title: "t", state: "read", text: "- text", textBy: "picky", readAt: iso(at(0, 10, 42)), createdAt: iso(NOW), updatedAt: iso(NOW), ...part });
export const persona = (id: string, description = "asks back"): MeetingPersona => ({ id, name: id, description, opens: "persona", feedback: "", createdAt: iso(0), updatedAt: iso(0) });
