/** What the selected meeting offers and says about itself (`PickyHubMeetingsPresentation`, `PickyMeetingRecordWindow`). */
import { t } from "../../../i18n";
import type { MeetingAttendee, MeetingDetail, MeetingEvent, MeetingSummary } from "../types";
import { failureText } from "./failure";
import { clock, HOUR_MS, ms, timeOfDay, whenText } from "./format";
import { budgetResumesAt } from "./list";

const RECORD_LEAD_MS = 600_000;
export const TRANSCRIBERS = ["apple", "groq:whisper-large-v3-turbo", "groq:whisper-large-v3"] as const;
/** What the speaker menu offers after Automatic (`MEETING_SPEAKER_COUNT_MAX`). */
export const SPEAKER_COUNTS = Array.from({ length: 20 }, (_, index) => index + 1);

export const isCapturing = ({ status }: MeetingSummary): boolean => status === "recording" || status === "paused";
const isVirtual = ({ source }: MeetingSummary): boolean => source === "virtual";

/** The model behind a Groq transcriber's name, for a tooltip. */
export const transcriberModel = (transcriber: string): string | undefined => (transcriber.startsWith("groq:") ? transcriber.slice("groq:".length) : undefined);
const listed = (transcriber: string | undefined): string | undefined => TRANSCRIBERS.find((one) => one === transcriber);
export const importTranscriber = (setting: string | undefined): string => listed(setting) ?? "apple";
/** Transcribing again starts on the transcriber the meeting had, when the chooser lists it. */
export const retranscriber = (meeting: MeetingSummary, setting: string | undefined): string => listed(meeting.transcriber) ?? importTranscriber(setting);

/** A chip's or a menu's word for a person: the name, or the address when there is no other name. */
export function attendeeLabel({ name, email = "", self }: MeetingAttendee): string {
  if (self) return t("hub.meetings.speaker.me");
  const own = name.trim();
  return own === "" || own.toLowerCase() === email.toLowerCase() ? email || own : own;
}
/** The names, the user first. */
export function attendeeNames({ attendees }: Pick<MeetingSummary, "attendees">): string | undefined {
  if (attendees.length === 0) return undefined;
  return [...attendees.filter(({ self }) => self), ...attendees.filter(({ self }) => !self)].map(({ self, name }) => (self ? t("hub.meetings.speaker.me") : name)).join(", ");
}
export const headerMeta = (meeting: MeetingSummary): string => [whenText(meeting), attendeeNames(meeting)].filter(Boolean).join(" \u00b7 ");

/** A failed meeting with a transcript is summarized again, one without is transcribed again; a conversation has nothing to transcribe. */
export function retryStep(meeting: MeetingSummary): "summarize" | "retranscribe" | undefined {
  if (meeting.status !== "failed") return undefined;
  if (meeting.visibleRunId !== undefined) return "summarize";
  return isVirtual(meeting) ? undefined : "retranscribe";
}

/** What the meeting is doing or why it stopped. `liveElapsedMs` is the capture's own clock; without it the time since the start counts. */
export function banner(meeting: MeetingSummary, now: number, liveElapsedMs?: number): string | undefined {
  const resumeAt = budgetResumesAt(meeting);
  if (resumeAt) return t("hub.meetings.banner.waitingBudget", timeOfDay(resumeAt));
  switch (meeting.status) {
    case "recording": return t("hub.meetings.banner.recording", clock(liveElapsedMs ?? now - ms(meeting.startedAt ?? meeting.createdAt)));
    case "paused": return t("hub.meetings.banner.paused");
    case "transcribing": return t("hub.meetings.banner.transcribing");
    case "waitingApp": return t("hub.meetings.banner.waitingApp");
    case "summarizing": return t("hub.meetings.banner.summarizing");
    case "failed": return failureText(meeting.failure, retryStep(meeting), isVirtual(meeting));
    default: return undefined;
  }
}
/** A spinner stands for work. Waiting for Groq's next share is none. */
export const isWorking = (meeting: MeetingSummary): boolean => !budgetResumesAt(meeting) && (meeting.status === "transcribing" || meeting.status === "summarizing");

/** Before the window (ten minutes ahead of the start) a switch, inside it a button, nothing once the meeting is over. */
export function recordControl({ status, event }: MeetingSummary, now: number): "switch" | "start" | undefined {
  if (status !== "planned") return undefined;
  if (!event) return "switch";
  if (now >= (event.end ? ms(event.end) : ms(event.start) + HOUR_MS)) return undefined;
  return now >= ms(event.start) - RECORD_LEAD_MS ? "start" : "switch";
}

export const hasAudio = (meeting: MeetingSummary, detail: MeetingDetail | undefined): boolean => !meeting.textOnly && (detail?.audio.length ?? 0) > 0;
export const canSummarizeAgain = ({ status, visibleRunId }: MeetingSummary): boolean => status === "ready" && visibleRunId !== undefined;
export const canTranscribeAgain = (meeting: MeetingSummary, detail: MeetingDetail | undefined): boolean => !isVirtual(meeting) && (meeting.status === "ready" || meeting.status === "failed") && hasAudio(meeting, detail);

/** Not for text, a conversation, or a transcribed meeting whose recording is gone: the count could never be used. */
export function showsSpeakerCount(meeting: MeetingSummary, detail: MeetingDetail | undefined): boolean {
  if (meeting.textOnly || isVirtual(meeting)) return false;
  return !(detail && detail.audio.length === 0 && meeting.visibleRunId !== undefined);
}
export const speakerCountText = (count: number | undefined): string => (count ? t("hub.meetings.info.speakers.count", count) : t("hub.meetings.info.speakers.auto"));

export type Interrupted = "transcription" | "notes";
/** After a new count: whether to ask about transcribing again, and what that would stop. */
export function speakerCountFollowUp(meeting: MeetingSummary, detail: MeetingDetail | undefined): { interrupts?: Interrupted } | undefined {
  if (!showsSpeakerCount(meeting, detail)) return undefined;
  switch (meeting.status) {
    case "transcribing": return { interrupts: "transcription" };
    case "summarizing": return { interrupts: "notes" };
    case "waitingApp":
    case "ready":
    case "failed": return meeting.visibleRunId === undefined ? undefined : {};
    default: return undefined;
  }
}
export function speakerCountQuestion(count: number, interrupts: Interrupted | undefined): string {
  const key = interrupts === "transcription" ? "hub.meetings.info.speakers.ask.message.transcribing" : interrupts === "notes" ? "hub.meetings.info.speakers.ask.message.summarizing" : "hub.meetings.info.speakers.ask.message";
  return t(key, speakerCountText(count));
}

export const canEditTime = (meeting: MeetingSummary): boolean => meeting.status !== "planned" && !isCapturing(meeting);
/** A planned meeting is its event, and a conversation has none. */
export const canEditEvent = (meeting: MeetingSummary): boolean => meeting.status !== "planned" && !isVirtual(meeting);
/** The linked event's start, when the recording started a minute or more away from it. */
export function eventStartToOffer(meeting: MeetingSummary): number | undefined {
  const { event, startedAt } = meeting;
  if (!canEditTime(meeting) || event?.origin !== "google" || startedAt === undefined) return undefined;
  return Math.abs(ms(event.start) - ms(startedAt)) >= 60_000 ? ms(event.start) : undefined;
}
export function eventOrigin(origin: MeetingEvent["origin"]): string | undefined {
  if (origin === "google") return t("hub.meetings.event.origin.google");
  return origin === "screen" ? t("hub.meetings.event.origin.screen") : undefined;
}

/** The clock button of the memo's editor, only while the meeting records or is paused. */
export const memoTime = (meeting: MeetingSummary, now: number): string | undefined => (isCapturing(meeting) ? clock(meeting.startedAt === undefined ? 0 : now - ms(meeting.startedAt)) : undefined);
