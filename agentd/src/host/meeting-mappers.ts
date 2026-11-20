import type { MeetingAction, MeetingEvent, MeetingTranscriptRun } from "../domain/meeting.js";
import type { MeetingMaterial } from "../domain/meeting-material.js";
import type { MeetingActionRecord, MeetingEventRecord, MeetingMaterialRecord, TranscriptRunRecord } from "./meeting-store.js";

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
    ...(record.location !== undefined ? { location: record.location } : {}),
    ...(record.seriesRef !== undefined ? { seriesRef: record.seriesRef } : {}),
  };
}

export function toAction(record: MeetingActionRecord): MeetingAction {
  return {
    meetingId: record.meetingId,
    number: record.number,
    title: record.title,
    owner: record.owner,
    ...(record.owner === "other" && record.ownerName !== undefined ? { ownerName: record.ownerName } : {}),
    status: record.status,
    ...(record.evidenceMs !== undefined ? { evidenceMs: record.evidenceMs } : {}),
    ...(record.quote !== undefined ? { quote: record.quote } : {}),
    ...(record.pickleSessionId !== undefined ? { pickleSessionId: record.pickleSessionId } : {}),
    ...(record.reason !== undefined ? { reason: record.reason } : {}),
    updatedAt: iso(record.updatedAt),
  };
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
    ...(run.voiceNames !== undefined && run.voiceNames.length > 0 ? { voiceNames: run.voiceNames } : {}),
  };
}

export function toMaterial(record: MeetingMaterialRecord): MeetingMaterial {
  return {
    id: record.id,
    origin: record.origin,
    ...(record.url !== undefined ? { url: record.url } : {}),
    title: record.title,
    state: record.state,
    ...(record.text !== undefined ? { text: record.text } : {}),
    ...(record.textBy !== undefined ? { textBy: record.textBy } : {}),
    ...(record.failure !== undefined ? { failure: record.failure } : {}),
    ...(record.readAt !== undefined ? { readAt: iso(record.readAt) } : {}),
    createdAt: iso(record.createdAt),
    updatedAt: iso(record.updatedAt),
  };
}
