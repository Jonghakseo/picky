/** The silent notices about meetings (`PickyMeetingNotesBanner`, `reportProblem` in PickyApp.swift). A click opens the meeting in the Hub. */
import type { MeetingSummary } from "@src/domain/meeting";
import type { Language } from "../settings";
import type { ShellNotice } from "../shell/port";

/** In the words of the app's catalog; a test compares them. */
export const MEETING_BANNER_TEXTS = {
  "hub.nav.meetings": { en: "Meetings", ko: "회의" },
  "meeting.dock.ready": { en: "%lld to do · Ready", ko: "할 일 %lld개 · 정리됐어요" },
  "meeting.dock.ready.none": { en: "Ready", ko: "정리됐어요" },
  "meeting.error.title": { en: "Meeting recording", ko: "회의 기록" },
  "meeting.virtual.failure.listening": { en: "Transcription stopped. Try typing instead.", ko: "받아쓰기가 멈췄어요. 글로 입력해 보세요." },
  "meeting.virtual.failure.audio": { en: "The audio device stopped, so the conversation ended. What you said so far is kept.", ko: "소리 장치가 멈춰서 대화를 끝냈어요. 지금까지 나눈 대화는 남아 있어요." },
} as const;

/** Notes written again for the same meeting take the place of its earlier notice. */
export function notesNotice({ id, title, actionCounts: { total } }: MeetingSummary, language: Language): ShellNotice {
  const body = total > 0 ? MEETING_BANNER_TEXTS["meeting.dock.ready"][language].replace("%lld", String(total)) : MEETING_BANNER_TEXTS["meeting.dock.ready.none"][language];
  return { id: `meeting-notes:${id}`, title, subtitle: MEETING_BANNER_TEXTS["hub.nav.meetings"][language], body, silent: true, about: { kind: "meeting", meetingId: id } };
}

const PROBLEM_ID = "meeting-problem";
export const problemNotice = (meetingId: string, body: string, language: Language): ShellNotice =>
  ({ id: PROBLEM_ID, replaces: PROBLEM_ID, title: MEETING_BANNER_TEXTS["meeting.error.title"][language], body, silent: true, about: { kind: "meeting", meetingId } });
