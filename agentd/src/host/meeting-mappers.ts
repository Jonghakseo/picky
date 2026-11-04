import type { MeetingAction, MeetingActionKind, MeetingEvent, MeetingMemo, MeetingTranscriptRun } from "../domain/meeting.js";
import type { MeetingActionRecord, MeetingEventRecord, MeetingMemoRecord, TranscriptRunRecord } from "./meeting-store.js";

const iso = (ms: number): string => new Date(ms).toISOString();

export function longestDuration(files: ReadonlyArray<{ durationMs?: number | undefined }>): number | undefined {
  const durations = files.flatMap((file) => (file.durationMs !== undefined ? [file.durationMs] : []));
  return durations.length > 0 ? Math.max(...durations) : undefined;
}

export function toEvent(record: MeetingEventRecord): MeetingEvent {
  return {
    title: record.title,
    start: record.start,
    ...(record.end !== undefined ? { end: record.end } : {}),
    attendees: record.attendees,
    origin: record.origin,
    ...(record.ref !== undefined ? { ref: record.ref } : {}),
  };
}

export function toAction(record: MeetingActionRecord): MeetingAction {
  return {
    meetingId: record.meetingId,
    number: record.number,
    title: record.title,
    kind: record.kind as MeetingActionKind,
    status: record.status,
    ...(record.evidenceMs !== undefined ? { evidenceMs: record.evidenceMs } : {}),
    ...(record.quote !== undefined ? { quote: record.quote } : {}),
    ...(record.pickleSessionId !== undefined ? { pickleSessionId: record.pickleSessionId } : {}),
    ...(record.reason !== undefined ? { reason: record.reason } : {}),
    updatedAt: iso(record.updatedAt),
  };
}

export function toMemo(record: MeetingMemoRecord): MeetingMemo {
  return { id: record.id, text: record.text, ...(record.atMs !== undefined ? { atMs: record.atMs } : {}), createdAt: iso(record.createdAt) };
}

export function toRun(run: TranscriptRunRecord): MeetingTranscriptRun {
  return {
    id: run.id,
    meetingId: run.meetingId,
    transcriber: run.transcriber,
    state: run.state,
    createdAt: iso(run.createdAt),
    ...(run.finishedAt !== undefined ? { finishedAt: iso(run.finishedAt) } : {}),
    ...(run.sentSeconds !== undefined ? { sentSeconds: run.sentSeconds } : {}),
    ...(run.error !== undefined ? { error: run.error } : {}),
  };
}
