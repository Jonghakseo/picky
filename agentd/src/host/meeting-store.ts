import type {
  MeetingActionOwner,
  MeetingActionStatus,
  MeetingAttendee,
  MeetingAudioRole,
  MeetingEvent,
  MeetingPersona,
  MeetingSegment,
  MeetingSettings,
  MeetingSource,
  MeetingStatus,
  MeetingTalkMode,
  MeetingVirtualPersona,
  MeetingVoiceName,
} from "../domain/meeting.js";
import { MeetingVoiceNameSchema } from "../domain/meeting.js";
import type { MeetingMaterial, MeetingMaterialFailure, MeetingMaterialOrigin } from "../domain/meeting-material.js";
import { z } from "zod";
import type { PickyDatabase } from "./picky-db.js";
import { parseMeetingReference } from "../domain/meeting-reference.js";

export interface LiveCandidate {
  atMs: number;
  title: string;
}

/** What a virtual meeting keeps beside a recorded one's fields: the persona it started with, how the user talks, and where the talk is. */
export interface MeetingVirtualRecord extends MeetingVirtualPersona {
  mode: MeetingTalkMode;
  personaName: string;
  /** Paused because nobody spoke for a while, not by the user. */
  pausedBySilence: boolean;
  /** The last turn the Host wrote an utterance for (0: none yet). */
  lastTurn: number;
}

/** One row of `meetings`, with times as epoch milliseconds. */
export interface MeetingRecord {
  id: string;
  title: string;
  /** The title came from the user or a linked event, so a summary does not replace it. */
  titleSet: boolean;
  source: MeetingSource;
  status: MeetingStatus;
  generation: number;
  startedAt?: number;
  endedAt?: number;
  durationMs?: number;
  contentHash?: string;
  bytes: number;
  interrupted: boolean;
  /** A stop was accepted and the worker has not yet reported the finished tracks. */
  awaitingCapture: boolean;
  waitReason?: "needsApp" | "groqBudget";
  waitResumeAt?: number;
  failure?: string;
  visibleRunId?: string;
  transcriber?: string;
  /** Notes were written and the user has not opened them in the app yet. */
  notesUnread: boolean;
  nextActionNumber: number;
  autoRecord: boolean;
  briefingItemId?: string;
  /** While recording: promises the live transcript suggests, newest last. Absent when there are none. */
  liveCandidates?: LiveCandidate[];
  /** What the user told about the meeting for its transcript and notes. */
  context?: string;
  /** What the user wrote about the meeting (Markdown). */
  memo?: string;
  /** The attendee list the user set; absent while the meeting follows its event's (`meetingAttendees`). */
  attendees?: MeetingAttendee[];
  /** The place the user wrote, empty for "no place"; absent while the meeting follows its event's (`meetingLocation`). */
  location?: string;
  /** The number of voices the user chose for the diarizer, 0 for "count them yourself"; absent while the attendee list decides. */
  speakerCount?: number;
  /** Only on a virtual meeting (`source: "virtual"`). */
  virtual?: MeetingVirtualRecord;
  createdAt: number;
  updatedAt: number;
}

/** Fields `update` may change. `null` clears an optional field. */
export type MeetingPatch = Partial<{
  title: string;
  titleSet: boolean;
  source: MeetingSource;
  status: MeetingStatus;
  generation: number;
  startedAt: number | null;
  endedAt: number | null;
  durationMs: number | null;
  contentHash: string | null;
  bytes: number;
  interrupted: boolean;
  awaitingCapture: boolean;
  waitReason: "needsApp" | "groqBudget" | null;
  waitResumeAt: number | null;
  failure: string | null;
  visibleRunId: string | null;
  transcriber: string | null;
  notesUnread: boolean;
  nextActionNumber: number;
  autoRecord: boolean;
  briefingItemId: string | null;
  liveCandidates: LiveCandidate[];
  context: string | null;
  memo: string | null;
  attendees: MeetingAttendee[] | null;
  location: string | null;
  speakerCount: number | null;
  /** A virtual meeting's talk mode, its silence pause, and its last turn. */
  talkMode: MeetingTalkMode;
  pausedBySilence: boolean;
  lastTurn: number;
  updatedAt: number;
}>;

const PATCH_COLUMNS: Record<keyof MeetingPatch, { column: string; kind: "text" | "number" | "boolean" | "json" }> = {
  title: { column: "title", kind: "text" },
  titleSet: { column: "title_set", kind: "boolean" },
  source: { column: "source", kind: "text" },
  status: { column: "status", kind: "text" },
  generation: { column: "generation", kind: "number" },
  startedAt: { column: "started_at", kind: "number" },
  endedAt: { column: "ended_at", kind: "number" },
  durationMs: { column: "duration_ms", kind: "number" },
  contentHash: { column: "content_hash", kind: "text" },
  bytes: { column: "bytes", kind: "number" },
  interrupted: { column: "interrupted", kind: "boolean" },
  awaitingCapture: { column: "awaiting_capture", kind: "boolean" },
  waitReason: { column: "wait_reason", kind: "text" },
  waitResumeAt: { column: "wait_resume_at", kind: "number" },
  failure: { column: "failure", kind: "text" },
  visibleRunId: { column: "visible_run_id", kind: "text" },
  transcriber: { column: "transcriber", kind: "text" },
  notesUnread: { column: "notes_unread", kind: "boolean" },
  nextActionNumber: { column: "next_action_number", kind: "number" },
  autoRecord: { column: "auto_record", kind: "boolean" },
  briefingItemId: { column: "briefing_item_id", kind: "text" },
  liveCandidates: { column: "live_candidates", kind: "json" },
  context: { column: "context", kind: "text" },
  memo: { column: "memo", kind: "text" },
  attendees: { column: "attendees", kind: "json" },
  location: { column: "location", kind: "text" },
  speakerCount: { column: "speaker_count", kind: "number" },
  talkMode: { column: "virtual_mode", kind: "text" },
  pausedBySilence: { column: "paused_by_silence", kind: "boolean" },
  lastTurn: { column: "last_turn", kind: "number" },
  updatedAt: { column: "updated_at", kind: "number" },
};

/** `meetings.source` has a CHECK older than `virtual`: a virtual meeting is stored as `recorded` and told apart by `virtual_mode`. */
const storedSource = (source: MeetingSource): MeetingSource => (source === "virtual" ? "recorded" : source);

export interface MeetingEventRecord extends MeetingEvent {
  version: number;
  /** The user changed this event's title or attendees by hand, so a calendar sync leaves it as it is. */
  userEdited: boolean;
  /** The calendar event's own text, kept only to brief the meeting; it is not part of the event the clients see. */
  description?: string;
  /** The calendar event's call link, kept only to brief the meeting. */
  conferenceUrl?: string;
}

/** A recurring event the user took out of meeting mode. */
export interface ExcludedSeriesRecord {
  ref: string;
  title: string;
  excludedAt: number;
}

export interface MeetingAudioRecord {
  id: number;
  meetingId: string;
  role: MeetingAudioRole;
  /** Relative to the meeting's folder. */
  relPath: string;
  format?: string;
  durationMs?: number;
  bytes: number;
}

/** `transcript_runs.language` exists in the table (picky-db.ts) for a per-run language hint but nothing writes or reads it yet. */
export interface TranscriptRunRecord {
  id: string;
  meetingId: string;
  transcriber: string;
  state: "queued" | "running" | "done" | "failed";
  createdAt: number;
  finishedAt?: number;
  sentSeconds?: number;
  error?: string;
  voiceNames?: MeetingVoiceName[];
}

export interface MeetingNotesRecord {
  meetingId: string;
  summary: string;
  decisions: string[];
  /** A virtual meeting's feedback to the user (Markdown). */
  feedback?: string;
  runId: string;
  createdAt: number;
}

export interface MeetingActionRecord {
  meetingId: string;
  number: number;
  title: string;
  owner: MeetingActionOwner;
  /** Only with `owner: "other"`. */
  ownerName?: string;
  status: MeetingActionStatus;
  evidenceMs?: number;
  quote?: string;
  pickleSessionId?: string;
  reason?: string;
  updatedAt: number;
}

/** What `reason` holds in the row of an action the user removed (see the Actions section of the store). */
const REMOVED_ACTION_REASON = "picky:removed";

export interface ActionCounts {
  total: number;
  open: number;
  handing: number;
  running: number;
  done: number;
}

export interface SearchRow {
  meetingId: string;
  meetingTitle: string;
  runId: string;
  segment: MeetingSegment;
}

/** A material as stored: the wire shape (`MeetingMaterial`) with its meeting and times as milliseconds. */
export interface MeetingMaterialRecord {
  id: string;
  meetingId: string;
  origin: MeetingMaterialOrigin;
  url?: string;
  title: string;
  state: MeetingMaterial["state"];
  text?: string;
  textBy?: "picky" | "user";
  failure?: MeetingMaterialFailure;
  readAt?: number;
  createdAt: number;
  updatedAt: number;
}

type SqlRow = Record<string, unknown>;

const text = (row: SqlRow, column: string): string => {
  const value = row[column];
  if (typeof value !== "string") throw new Error(`${column} is not text`);
  return value;
};
const optionalText = (row: SqlRow, column: string): string | undefined => {
  const value = row[column];
  return typeof value === "string" ? value : undefined;
};
const integer = (row: SqlRow, column: string): number => {
  const value = row[column];
  if (typeof value !== "number") throw new Error(`${column} is not a number`);
  return value;
};
const optionalInteger = (row: SqlRow, column: string): number | undefined => {
  const value = row[column];
  return typeof value === "number" ? value : undefined;
};

function meetingFromRow(row: SqlRow): MeetingRecord {
  const record: MeetingRecord = {
    id: text(row, "id"),
    title: text(row, "title"),
    titleSet: integer(row, "title_set") === 1,
    source: text(row, "source") as MeetingSource,
    status: text(row, "status") as MeetingStatus,
    generation: integer(row, "generation"),
    bytes: integer(row, "bytes"),
    interrupted: integer(row, "interrupted") === 1,
    awaitingCapture: integer(row, "awaiting_capture") === 1,
    nextActionNumber: integer(row, "next_action_number"),
    autoRecord: integer(row, "auto_record") === 1,
    notesUnread: integer(row, "notes_unread") === 1,
    createdAt: integer(row, "created_at"),
    updatedAt: integer(row, "updated_at"),
  };
  const startedAt = optionalInteger(row, "started_at");
  if (startedAt !== undefined) record.startedAt = startedAt;
  const endedAt = optionalInteger(row, "ended_at");
  if (endedAt !== undefined) record.endedAt = endedAt;
  const durationMs = optionalInteger(row, "duration_ms");
  if (durationMs !== undefined) record.durationMs = durationMs;
  const contentHash = optionalText(row, "content_hash");
  if (contentHash !== undefined) record.contentHash = contentHash;
  const waitReason = optionalText(row, "wait_reason");
  if (waitReason !== undefined) record.waitReason = waitReason as "needsApp" | "groqBudget";
  const waitResumeAt = optionalInteger(row, "wait_resume_at");
  if (waitResumeAt !== undefined) record.waitResumeAt = waitResumeAt;
  const failure = optionalText(row, "failure");
  if (failure !== undefined) record.failure = failure;
  const visibleRunId = optionalText(row, "visible_run_id");
  if (visibleRunId !== undefined) record.visibleRunId = visibleRunId;
  const transcriber = optionalText(row, "transcriber");
  if (transcriber !== undefined) record.transcriber = transcriber;
  const briefingItemId = optionalText(row, "briefing_item_id");
  if (briefingItemId !== undefined) record.briefingItemId = briefingItemId;
  const liveCandidates = JSON.parse(optionalText(row, "live_candidates") ?? "[]") as LiveCandidate[];
  if (liveCandidates.length > 0) record.liveCandidates = liveCandidates;
  const context = optionalText(row, "context");
  if (context !== undefined) record.context = context;
  const memo = optionalText(row, "memo");
  if (memo !== undefined) record.memo = memo;
  const attendees = optionalText(row, "attendees");
  if (attendees !== undefined) record.attendees = JSON.parse(attendees) as MeetingAttendee[];
  // An empty text is kept: it is the user's choice of no place.
  const location = optionalText(row, "location");
  if (location !== undefined) record.location = location;
  const speakerCount = optionalInteger(row, "speaker_count");
  if (speakerCount !== undefined) record.speakerCount = speakerCount;
  return Object.assign(record, virtualFields(row));
}

/** What a virtual meeting's row adds: its source and its `virtual` fields. Nothing for any other meeting. */
function virtualFields(row: SqlRow): Pick<MeetingRecord, "source" | "virtual"> | Record<string, never> {
  const virtual = virtualFromRow(row);
  return virtual ? { source: "virtual", virtual } : {};
}

/** A row with `virtual_mode` is a virtual meeting's. */
function virtualFromRow(row: SqlRow): MeetingVirtualRecord | undefined {
  const mode = optionalText(row, "virtual_mode");
  if (mode === undefined) return undefined;
  const personaId = optionalText(row, "persona_id");
  return {
    mode: mode as MeetingTalkMode,
    personaName: optionalText(row, "persona_name") ?? "Picky",
    ...(personaId !== undefined ? { id: personaId } : {}),
    description: optionalText(row, "persona_description") ?? "",
    opens: optionalText(row, "persona_opens") === "persona" ? "persona" : "me",
    feedback: optionalText(row, "persona_feedback") ?? "",
    pausedBySilence: integer(row, "paused_by_silence") === 1,
    lastTurn: integer(row, "last_turn"),
  };
}

/** The virtual columns of `insertMeeting`, in its order; all empty for a meeting that is not virtual. */
function virtualColumns(virtual: MeetingVirtualRecord | undefined): Array<string | number | null> {
  if (!virtual) return [null, null, null, null, null, null, 0, 0];
  return [virtual.mode, virtual.id ?? null, virtual.personaName, virtual.description, virtual.opens, virtual.feedback, virtual.pausedBySilence ? 1 : 0, virtual.lastTurn];
}

function personaFromRow(row: SqlRow): MeetingPersona {
  return {
    id: text(row, "id"),
    name: text(row, "name"),
    description: text(row, "description"),
    opens: text(row, "opens") === "me" ? "me" : "persona",
    feedback: text(row, "feedback"),
    createdAt: new Date(integer(row, "created_at")).toISOString(),
    updatedAt: new Date(integer(row, "updated_at")).toISOString(),
  };
}

function eventFromRow(row: SqlRow): MeetingEventRecord {
  const end = optionalText(row, "end_at");
  const ref = optionalText(row, "ref");
  const description = optionalText(row, "description");
  const location = optionalText(row, "location");
  const conferenceUrl = optionalText(row, "conference_url");
  const seriesRef = optionalText(row, "series_ref");
  return {
    version: integer(row, "version"),
    userEdited: integer(row, "user_edited") === 1,
    title: text(row, "title"),
    start: text(row, "start_at"),
    ...(end !== undefined ? { end } : {}),
    attendees: JSON.parse(text(row, "attendees")) as MeetingAttendee[],
    origin: text(row, "origin") as MeetingEvent["origin"],
    ...(ref !== undefined ? { ref } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(location !== undefined ? { location } : {}),
    ...(conferenceUrl !== undefined ? { conferenceUrl } : {}),
    ...(seriesRef !== undefined ? { seriesRef } : {}),
  };
}

function audioFromRow(row: SqlRow): MeetingAudioRecord {
  const format = optionalText(row, "format");
  const durationMs = optionalInteger(row, "duration_ms");
  return {
    id: integer(row, "id"),
    meetingId: text(row, "meeting_id"),
    role: text(row, "role") as MeetingAudioRole,
    relPath: text(row, "rel_path"),
    ...(format !== undefined ? { format } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    bytes: integer(row, "bytes"),
  };
}

function runFromRow(row: SqlRow): TranscriptRunRecord {
  const finishedAt = optionalInteger(row, "finished_at");
  const sent = row.sent_seconds;
  const error = optionalText(row, "error");
  const voiceNames = parseVoiceNames(optionalText(row, "voice_names"));
  return {
    id: text(row, "id"),
    meetingId: text(row, "meeting_id"),
    transcriber: text(row, "transcriber"),
    state: text(row, "state") as TranscriptRunRecord["state"],
    createdAt: integer(row, "created_at"),
    ...(finishedAt !== undefined ? { finishedAt } : {}),
    ...(typeof sent === "number" ? { sentSeconds: sent } : {}),
    ...(error !== undefined ? { error } : {}),
    ...(voiceNames.length > 0 ? { voiceNames } : {}),
  };
}

/** A broken value reads as no names rather than a run that cannot be read. */
function parseVoiceNames(raw: string | undefined): MeetingVoiceName[] {
  if (raw === undefined) return [];
  try {
    const parsed = z.array(MeetingVoiceNameSchema).safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function segmentFromRow(row: SqlRow): MeetingSegment {
  const speaker = optionalText(row, "speaker");
  const voice = optionalInteger(row, "voice");
  return {
    startMs: integer(row, "start_ms"),
    endMs: integer(row, "end_ms"),
    ...(speaker === "me" || speaker === "them" ? { speaker } : {}),
    ...(voice !== undefined ? { voice } : {}),
    text: text(row, "text"),
    ...(integer(row, "suspect") === 1 ? { suspect: true } : {}),
  };
}

function materialFromRow(row: SqlRow): MeetingMaterialRecord {
  const url = optionalText(row, "url");
  const body = optionalText(row, "text");
  const textBy = optionalText(row, "text_by");
  const failure = optionalText(row, "failure");
  const readAt = optionalInteger(row, "read_at");
  return {
    id: text(row, "id"),
    meetingId: text(row, "meeting_id"),
    origin: text(row, "origin") as MeetingMaterialOrigin,
    ...(url !== undefined ? { url } : {}),
    title: text(row, "title"),
    state: text(row, "state") as MeetingMaterial["state"],
    ...(body !== undefined ? { text: body } : {}),
    ...(textBy !== undefined ? { textBy: textBy as "picky" | "user" } : {}),
    ...(failure !== undefined ? { failure: failure as MeetingMaterialFailure } : {}),
    ...(readAt !== undefined ? { readAt } : {}),
    createdAt: integer(row, "created_at"),
    updatedAt: integer(row, "updated_at"),
  };
}

function actionFromRow(row: SqlRow): MeetingActionRecord {
  const evidenceMs = optionalInteger(row, "evidence_ms");
  const quote = optionalText(row, "quote");
  const pickleSessionId = optionalText(row, "pickle_session_id");
  const reason = optionalText(row, "reason");
  const ownerName = optionalText(row, "owner_name");
  return {
    meetingId: text(row, "meeting_id"),
    number: integer(row, "number"),
    title: text(row, "title"),
    owner: text(row, "owner") as MeetingActionOwner,
    ...(ownerName !== undefined ? { ownerName } : {}),
    status: text(row, "status") as MeetingActionStatus,
    ...(evidenceMs !== undefined ? { evidenceMs } : {}),
    ...(quote !== undefined ? { quote } : {}),
    ...(pickleSessionId !== undefined ? { pickleSessionId } : {}),
    ...(reason !== undefined ? { reason } : {}),
    updatedAt: integer(row, "updated_at"),
  };
}

/** `%`, `_`, and the escape character itself mean themselves in a substring search. */
function likePattern(query: string): string {
  return `%${query.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
}

/** The query as one FTS5 phrase, so characters like `-` or `"` are text and not syntax. */
function ftsPhrase(query: string): string {
  return `"${query.replace(/"/g, '""')}"`;
}

/** The SQL behind the meetings (docs/meeting-mode-plan.md 5.2). It applies no rules: `MeetingService` is the one writer and decides. */
export class MeetingStore {
  constructor(private readonly database: PickyDatabase) {}

  private get db() {
    return this.database.db;
  }

  transaction<T>(work: () => T): T {
    return this.database.transaction(work);
  }

  // MARK: Meetings

  insertMeeting(record: MeetingRecord): void {
    this.db.prepare(`INSERT INTO meetings (
      id, title, title_set, source, status, generation, started_at, ended_at, duration_ms, content_hash, bytes, interrupted, awaiting_capture,
      wait_reason, wait_resume_at, failure, visible_run_id, transcriber, notes_unread, next_action_number, auto_record, briefing_item_id, live_candidates, created_at, updated_at,
      virtual_mode, persona_id, persona_name, persona_description, persona_opens, persona_feedback, paused_by_silence, last_turn
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      record.id, record.title, record.titleSet ? 1 : 0, storedSource(record.source), record.status, record.generation,
      record.startedAt ?? null, record.endedAt ?? null, record.durationMs ?? null, record.contentHash ?? null, record.bytes,
      record.interrupted ? 1 : 0, record.awaitingCapture ? 1 : 0, record.waitReason ?? null, record.waitResumeAt ?? null,
      record.failure ?? null, record.visibleRunId ?? null, record.transcriber ?? null, record.notesUnread ? 1 : 0,
      record.nextActionNumber, record.autoRecord ? 1 : 0, record.briefingItemId ?? null, JSON.stringify(record.liveCandidates ?? []), record.createdAt, record.updatedAt,
      ...virtualColumns(record.virtual),
    );
  }

  updateMeeting(id: string, patch: MeetingPatch): void {
    const assignments: string[] = [];
    const values: Array<string | number | null> = [];
    for (const [field, value] of Object.entries(patch) as Array<[keyof MeetingPatch, string | number | boolean | LiveCandidate[] | MeetingAttendee[] | null | undefined]>) {
      if (value === undefined) continue;
      const spec = PATCH_COLUMNS[field];
      assignments.push(`${spec.column} = ?`);
      values.push(spec.kind === "boolean" ? (value ? 1 : 0) : spec.kind === "json" ? (value === null ? null : JSON.stringify(value))
        : field === "source" ? storedSource(value as MeetingSource) : (value as string | number | null));
    }
    if (assignments.length === 0) return;
    this.db.prepare(`UPDATE meetings SET ${assignments.join(", ")} WHERE id = ?`).run(...values, id);
  }

  getMeeting(id: string): MeetingRecord | undefined {
    const row = this.db.prepare("SELECT * FROM meetings WHERE id = ?").get(id) as SqlRow | undefined;
    return row ? meetingFromRow(row) : undefined;
  }

  deleteMeeting(id: string): void {
    // Segments first, so the search index is cleaned by the delete trigger row by row rather than by a cascade.
    this.db.prepare("DELETE FROM transcript_segments WHERE run_id IN (SELECT id FROM transcript_runs WHERE meeting_id = ?)").run(id);
    this.db.prepare("DELETE FROM meetings WHERE id = ?").run(id);
  }

  listMeetings(): MeetingRecord[] {
    return (this.db.prepare("SELECT * FROM meetings").all() as SqlRow[]).map(meetingFromRow);
  }

  meetingsWithStatus(...statuses: MeetingStatus[]): MeetingRecord[] {
    if (statuses.length === 0) return [];
    const marks = statuses.map(() => "?").join(", ");
    return (this.db.prepare(`SELECT * FROM meetings WHERE status IN (${marks}) ORDER BY created_at`).all(...statuses) as SqlRow[]).map(meetingFromRow);
  }

  /** The meeting being captured, if any (`recording` or `paused`). */
  activeRecording(): MeetingRecord | undefined {
    const row = this.db.prepare("SELECT * FROM meetings WHERE status IN ('recording', 'paused') ORDER BY created_at DESC LIMIT 1").get() as SqlRow | undefined;
    return row ? meetingFromRow(row) : undefined;
  }

  findByHash(hash: string): MeetingRecord | undefined {
    const row = this.db.prepare("SELECT * FROM meetings WHERE content_hash = ?").get(hash) as SqlRow | undefined;
    return row ? meetingFromRow(row) : undefined;
  }

  /** The most recently started recorded or imported meeting. */
  latestMeeting(): MeetingRecord | undefined {
    const row = this.db.prepare("SELECT * FROM meetings WHERE source IN ('recorded', 'imported') ORDER BY COALESCE(started_at, created_at) DESC, created_at DESC LIMIT 1").get() as SqlRow | undefined;
    return row ? meetingFromRow(row) : undefined;
  }

  /** The most recently started virtual meeting: what `latest` names for `continueVirtualMeeting`. */
  latestVirtualMeeting(): MeetingRecord | undefined {
    const row = this.db.prepare("SELECT * FROM meetings WHERE virtual_mode IS NOT NULL ORDER BY COALESCE(started_at, created_at) DESC, created_at DESC LIMIT 1").get() as SqlRow | undefined;
    return row ? meetingFromRow(row) : undefined;
  }

  /** An id, `latest`, or a pasted `picky://meeting/<id>` link (`domain/meeting-reference.ts`). */
  meetingByReference(reference: string): MeetingRecord | undefined {
    const { meetingId } = parseMeetingReference(reference);
    return meetingId === "latest" ? this.latestMeeting() : this.getMeeting(meetingId);
  }

  /** Transcribing meetings that wait for Groq's share, soonest first. */
  groqWaits(): MeetingRecord[] {
    return (this.db.prepare("SELECT * FROM meetings WHERE wait_reason = 'groqBudget' AND wait_resume_at IS NOT NULL ORDER BY wait_resume_at").all() as SqlRow[]).map(meetingFromRow);
  }

  // MARK: Events

  getEvent(meetingId: string): MeetingEventRecord | undefined {
    const row = this.db.prepare("SELECT * FROM meeting_events WHERE meeting_id = ?").get(meetingId) as SqlRow | undefined;
    return row ? eventFromRow(row) : undefined;
  }

  allEvents(): Map<string, MeetingEventRecord> {
    const events = new Map<string, MeetingEventRecord>();
    for (const row of this.db.prepare("SELECT * FROM meeting_events").all() as SqlRow[]) events.set(text(row, "meeting_id"), eventFromRow(row));
    return events;
  }

  /**
   * Replaces the event, raising its version; an absent one is removed. The version is what a calendar sync compares: it writes an event it
   * read only if the row still has the version the sync saw. `userEdited` is kept unless the caller says otherwise.
   */
  setEvent(meetingId: string, event: MeetingEvent | undefined, options: { userEdited?: boolean; description?: string | null; location?: string | null; conferenceUrl?: string | null } = {}): void {
    const current = this.getEvent(meetingId);
    if (!event) {
      this.db.prepare("DELETE FROM meeting_events WHERE meeting_id = ?").run(meetingId);
      return;
    }
    const userEdited = options.userEdited ?? current?.userEdited ?? false;
    // Text the caller does not mention stays as it is.
    const kept = (key: "description" | "location" | "conferenceUrl"): string | null => (options[key] !== undefined ? options[key] : current?.[key]) ?? null;
    // The place also comes with the event itself, when a client links one it read from the calendar.
    const [description, location, conferenceUrl] = [kept("description"), options.location !== undefined ? options.location : event.location ?? kept("location"), kept("conferenceUrl")];
    // A caller that does not know the series (an older client) leaves it as it is, while the event is still the same one.
    const seriesRef = event.seriesRef ?? (current !== undefined && current.ref === event.ref ? current.seriesRef : undefined) ?? null;
    this.db.prepare(`INSERT INTO meeting_events (meeting_id, version, title, start_at, end_at, attendees, origin, ref, user_edited, description, location, conference_url, series_ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (meeting_id) DO UPDATE SET version = excluded.version, title = excluded.title, start_at = excluded.start_at, end_at = excluded.end_at,
      attendees = excluded.attendees, origin = excluded.origin, ref = excluded.ref, user_edited = excluded.user_edited, description = excluded.description,
      location = excluded.location, conference_url = excluded.conference_url, series_ref = excluded.series_ref`)
      .run(meetingId, (current?.version ?? 0) + 1, event.title, event.start, event.end ?? null, JSON.stringify(event.attendees ?? []), event.origin, event.ref ?? null, userEdited ? 1 : 0, description, location, conferenceUrl, seriesRef);
  }

  /** The user changed the event by hand: a sync leaves it alone from now on. The version rises, so a sync that read it earlier drops its write. */
  markEventEdited(meetingId: string): void {
    this.db.prepare("UPDATE meeting_events SET user_edited = 1, version = version + 1 WHERE meeting_id = ?").run(meetingId);
  }

  /** The meeting whose event links this external event, if any. */
  findByEventRef(ref: string): MeetingRecord | undefined {
    const row = this.db.prepare("SELECT m.* FROM meetings m JOIN meeting_events e ON e.meeting_id = m.id WHERE e.ref = ? ORDER BY m.created_at LIMIT 1").get(ref) as SqlRow | undefined;
    return row ? meetingFromRow(row) : undefined;
  }

  /** An external event the user cancelled, deleted, or unlinked a meeting from: a calendar sync does not plan it again. */
  dismissEvent(ref: string, at: number): void {
    this.db.prepare("INSERT INTO meeting_dismissed_events (ref, dismissed_at) VALUES (?, ?) ON CONFLICT (ref) DO UPDATE SET dismissed_at = excluded.dismissed_at").run(ref, at);
  }

  isEventDismissed(ref: string): boolean {
    return this.db.prepare("SELECT 1 AS found FROM meeting_dismissed_events WHERE ref = ?").get(ref) !== undefined;
  }

  /** Forgets dismissals older than `before`: the sync only reads a day and a half ahead, so an old one no longer matters. */
  pruneDismissedEvents(before: number): void {
    this.db.prepare("DELETE FROM meeting_dismissed_events WHERE dismissed_at < ?").run(before);
  }

  // MARK: Excluded series

  /** The recurring event is out of meeting mode from now on. Excluding it again keeps the first time and title. */
  excludeSeries(ref: string, title: string, at: number): void {
    this.db.prepare("INSERT INTO meeting_excluded_series (ref, title, excluded_at) VALUES (?, ?, ?) ON CONFLICT (ref) DO NOTHING").run(ref, title, at);
  }

  includeSeries(ref: string): void {
    this.db.prepare("DELETE FROM meeting_excluded_series WHERE ref = ?").run(ref);
  }

  isSeriesExcluded(ref: string): boolean {
    return this.db.prepare("SELECT 1 AS found FROM meeting_excluded_series WHERE ref = ?").get(ref) !== undefined;
  }

  /** Newest first. */
  excludedSeries(): ExcludedSeriesRecord[] {
    return (this.db.prepare("SELECT * FROM meeting_excluded_series ORDER BY excluded_at DESC, ref").all() as SqlRow[])
      .map((row) => ({ ref: text(row, "ref"), title: text(row, "title"), excludedAt: integer(row, "excluded_at") }));
  }

  /** The planned meetings whose event is an occurrence of this recurring event. */
  plannedInSeries(ref: string): MeetingRecord[] {
    return (this.db.prepare("SELECT m.* FROM meetings m JOIN meeting_events e ON e.meeting_id = m.id WHERE e.series_ref = ? AND m.status = 'planned' ORDER BY m.created_at").all(ref) as SqlRow[]).map(meetingFromRow);
  }

  // MARK: Audio

  audioFor(meetingId: string): MeetingAudioRecord[] {
    return (this.db.prepare("SELECT * FROM meeting_audio WHERE meeting_id = ? ORDER BY id").all(meetingId) as SqlRow[]).map(audioFromRow);
  }

  addAudio(record: Omit<MeetingAudioRecord, "id">): void {
    this.db.prepare("INSERT INTO meeting_audio (meeting_id, role, rel_path, format, duration_ms, bytes) VALUES (?, ?, ?, ?, ?, ?)")
      .run(record.meetingId, record.role, record.relPath, record.format ?? null, record.durationMs ?? null, record.bytes);
  }

  clearAudio(meetingId: string): void {
    this.db.prepare("DELETE FROM meeting_audio WHERE meeting_id = ?").run(meetingId);
  }

  // MARK: Transcript runs and segments

  insertRun(run: TranscriptRunRecord): void {
    this.db.prepare("INSERT INTO transcript_runs (id, meeting_id, transcriber, state, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(run.id, run.meetingId, run.transcriber, run.state, run.createdAt);
  }

  getRun(id: string): TranscriptRunRecord | undefined {
    const row = this.db.prepare("SELECT * FROM transcript_runs WHERE id = ?").get(id) as SqlRow | undefined;
    return row ? runFromRow(row) : undefined;
  }

  runsFor(meetingId: string): TranscriptRunRecord[] {
    return (this.db.prepare("SELECT * FROM transcript_runs WHERE meeting_id = ? ORDER BY created_at, rowid").all(meetingId) as SqlRow[]).map(runFromRow);
  }

  /** The run that is waiting for, or being given to, a transcriber: the newest queued or running one. */
  openRun(meetingId: string): TranscriptRunRecord | undefined {
    const row = this.db.prepare("SELECT * FROM transcript_runs WHERE meeting_id = ? AND state IN ('queued', 'running') ORDER BY created_at DESC, rowid DESC LIMIT 1").get(meetingId) as SqlRow | undefined;
    return row ? runFromRow(row) : undefined;
  }

  updateRun(id: string, patch: { state?: TranscriptRunRecord["state"]; transcriber?: string; finishedAt?: number; sentSeconds?: number; error?: string | null }): void {
    const assignments: string[] = [];
    const values: Array<string | number | null> = [];
    if (patch.state !== undefined) { assignments.push("state = ?"); values.push(patch.state); }
    if (patch.transcriber !== undefined) { assignments.push("transcriber = ?"); values.push(patch.transcriber); }
    if (patch.finishedAt !== undefined) { assignments.push("finished_at = ?"); values.push(patch.finishedAt); }
    if (patch.sentSeconds !== undefined) { assignments.push("sent_seconds = ?"); values.push(patch.sentSeconds); }
    if (patch.error !== undefined) { assignments.push("error = ?"); values.push(patch.error); }
    if (assignments.length === 0) return;
    this.db.prepare(`UPDATE transcript_runs SET ${assignments.join(", ")} WHERE id = ?`).run(...values, id);
  }

  /** Replaces who the run's voices are; an empty list clears it. */
  setRunVoiceNames(id: string, voiceNames: readonly MeetingVoiceName[]): void {
    this.db.prepare("UPDATE transcript_runs SET voice_names = ? WHERE id = ?").run(voiceNames.length > 0 ? JSON.stringify(voiceNames) : null, id);
  }

  /** The voice numbers the run's lines carry. */
  runVoices(runId: string): number[] {
    return (this.db.prepare("SELECT DISTINCT voice FROM transcript_segments WHERE run_id = ? AND voice IS NOT NULL ORDER BY voice").all(runId) as SqlRow[]).map((row) => integer(row, "voice"));
  }

  insertSegments(runId: string, segments: readonly MeetingSegment[]): void {
    const insert = this.db.prepare("INSERT INTO transcript_segments (run_id, start_ms, end_ms, speaker, voice, text, suspect) VALUES (?, ?, ?, ?, ?, ?, ?)");
    for (const segment of segments) insert.run(runId, segment.startMs, segment.endMs, segment.speaker ?? null, segment.voice ?? null, segment.text, segment.suspect ? 1 : 0);
  }

  /** Stores `segments` as the whole transcript of the run (the full text index follows the delete and the inserts). */
  replaceSegments(runId: string, segments: readonly MeetingSegment[]): void {
    this.db.prepare("DELETE FROM transcript_segments WHERE run_id = ?").run(runId);
    this.insertSegments(runId, segments);
  }

  /** Every finished run, with the file-text imports left out (the user's own words, not a transcriber's). */
  doneAudioRuns(textTranscriber: string): TranscriptRunRecord[] {
    return (this.db.prepare("SELECT * FROM transcript_runs WHERE state = 'done' AND transcriber <> ? ORDER BY created_at, rowid").all(textTranscriber) as SqlRow[]).map(runFromRow);
  }

  /** A one-time step the Host has taken, recorded in `host_meta` next to the alarms' import. */
  hasHostStep(key: string): boolean {
    return this.db.prepare("SELECT 1 AS found FROM host_meta WHERE key = ?").get(key) !== undefined;
  }

  recordHostStep(key: string): void {
    this.db.prepare("INSERT OR IGNORE INTO host_meta (key, value) VALUES (?, 1)").run(key);
  }

  /** The latest start of a line the run has, or undefined for a run with none. */
  lastSegmentStart(runId: string): number | undefined {
    const row = this.db.prepare("SELECT MAX(start_ms) AS start FROM transcript_segments WHERE run_id = ?").get(runId) as { start: number | null } | undefined;
    return row?.start ?? undefined;
  }

  segments(runId: string, range: { fromMs?: number; toMs?: number } = {}): MeetingSegment[] {
    const rows = this.db.prepare("SELECT * FROM transcript_segments WHERE run_id = ? AND end_ms >= ? AND start_ms <= ? ORDER BY start_ms, id")
      .all(runId, range.fromMs ?? 0, range.toMs ?? Number.MAX_SAFE_INTEGER) as SqlRow[];
    return rows.map(segmentFromRow);
  }

  /** Searches the transcript each meeting shows (not its earlier runs), without the lines marked suspect. Three characters or more use the trigram index; shorter queries scan with `LIKE`. */
  search(query: string, options: { meetingId?: string; limit: number }): SearchRow[] {
    const trimmed = query.trim();
    if (trimmed === "") return [];
    const useIndex = [...trimmed].length >= 3;
    const columns = "s.run_id, s.start_ms, s.end_ms, s.speaker, s.voice, s.text, s.suspect, m.id AS meeting_id, m.title AS meeting_title";
    const filter = options.meetingId !== undefined ? " AND m.id = ?" : "";
    const order = "ORDER BY COALESCE(m.started_at, m.created_at) DESC, s.start_ms, s.id LIMIT ?";
    const extra: Array<string | number> = options.meetingId !== undefined ? [options.meetingId, options.limit] : [options.limit];
    const rows = (useIndex
      ? this.db.prepare(`SELECT ${columns} FROM transcript_segments_fts JOIN transcript_segments s ON s.id = transcript_segments_fts.rowid JOIN meetings m ON m.visible_run_id = s.run_id WHERE s.suspect = 0 AND transcript_segments_fts MATCH ?${filter} ${order}`).all(ftsPhrase(trimmed), ...extra)
      : this.db.prepare(`SELECT ${columns} FROM transcript_segments s JOIN meetings m ON m.visible_run_id = s.run_id WHERE s.suspect = 0 AND s.text LIKE ? ESCAPE '\\'${filter} ${order}`).all(likePattern(trimmed), ...extra)) as SqlRow[];
    return rows.map((row) => ({ meetingId: text(row, "meeting_id"), meetingTitle: text(row, "meeting_title"), runId: text(row, "run_id"), segment: segmentFromRow(row) }));
  }

  // MARK: Notes

  getNotes(meetingId: string): MeetingNotesRecord | undefined {
    const row = this.db.prepare("SELECT * FROM meeting_notes WHERE meeting_id = ?").get(meetingId) as SqlRow | undefined;
    if (!row) return undefined;
    return {
      meetingId,
      summary: text(row, "summary"),
      decisions: JSON.parse(text(row, "decisions")) as string[],
      ...(optionalText(row, "feedback") !== undefined ? { feedback: optionalText(row, "feedback")! } : {}),
      runId: text(row, "run_id"),
      createdAt: integer(row, "created_at"),
    };
  }

  /** The meetings that have notes, for the summaries of a whole list at once. */
  meetingsWithNotes(): Set<string> {
    return new Set((this.db.prepare("SELECT meeting_id FROM meeting_notes").all() as SqlRow[]).map((row) => text(row, "meeting_id")));
  }

  saveNotes(notes: MeetingNotesRecord): void {
    this.db.prepare(`INSERT INTO meeting_notes (meeting_id, summary, decisions, feedback, run_id, created_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (meeting_id) DO UPDATE SET summary = excluded.summary, decisions = excluded.decisions, feedback = excluded.feedback,
      run_id = excluded.run_id, created_at = excluded.created_at`)
      .run(notes.meetingId, notes.summary, JSON.stringify(notes.decisions), notes.feedback ?? null, notes.runId, notes.createdAt);
  }

  // MARK: Personas

  /** Every persona, oldest first: the order the user added them in. */
  personas(): MeetingPersona[] {
    return (this.db.prepare("SELECT * FROM meeting_personas ORDER BY created_at, rowid").all() as SqlRow[]).map(personaFromRow);
  }

  getPersona(id: string): MeetingPersona | undefined {
    const row = this.db.prepare("SELECT * FROM meeting_personas WHERE id = ?").get(id) as SqlRow | undefined;
    return row ? personaFromRow(row) : undefined;
  }

  /** Adds the persona or replaces the one with its id; `createdAt` of an existing one stays. */
  savePersona(persona: { id: string; name: string; description: string; opens: "persona" | "me"; feedback: string; createdAt: number; updatedAt: number }): void {
    this.db.prepare(`INSERT INTO meeting_personas (id, name, description, opens, feedback, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET name = excluded.name, description = excluded.description, opens = excluded.opens, feedback = excluded.feedback,
      updated_at = excluded.updated_at`)
      .run(persona.id, persona.name, persona.description, persona.opens, persona.feedback, persona.createdAt, persona.updatedAt);
  }

  deletePersona(id: string): boolean {
    return Number(this.db.prepare("DELETE FROM meeting_personas WHERE id = ?").run(id).changes) > 0;
  }

  // MARK: Actions
  //
  // An action the user removed stays as a row no reader sees, so the next summary does not bring it back (`removedActionTitles`).
  // The table's CHECK allows no status of its own for it, so the row is kept as `done` with `REMOVED_ACTION_REASON` in `reason`;
  // every query below that lists or counts actions leaves those rows out.

  actionsFor(meetingId: string): MeetingActionRecord[] {
    return (this.db.prepare("SELECT * FROM meeting_actions WHERE meeting_id = ? AND reason IS NOT ? ORDER BY number").all(meetingId, REMOVED_ACTION_REASON) as SqlRow[]).map(actionFromRow);
  }

  getAction(meetingId: string, number: number): MeetingActionRecord | undefined {
    const row = this.db.prepare("SELECT * FROM meeting_actions WHERE meeting_id = ? AND number = ? AND reason IS NOT ?").get(meetingId, number, REMOVED_ACTION_REASON) as SqlRow | undefined;
    return row ? actionFromRow(row) : undefined;
  }

  /** Takes the action out of the meeting's list for good; its title is remembered so a later summary does not write it again. */
  removeAction(meetingId: string, number: number, now: number): void {
    this.db.prepare("UPDATE meeting_actions SET status = 'done', reason = ?, pickle_session_id = NULL, updated_at = ? WHERE meeting_id = ? AND number = ?")
      .run(REMOVED_ACTION_REASON, now, meetingId, number);
  }

  /** The titles of the actions the user removed from this meeting. */
  removedActionTitles(meetingId: string): string[] {
    return (this.db.prepare("SELECT title FROM meeting_actions WHERE meeting_id = ? AND reason IS ? ORDER BY number").all(meetingId, REMOVED_ACTION_REASON) as SqlRow[])
      .map((row) => text(row, "title"));
  }

  saveAction(action: MeetingActionRecord): void {
    this.db.prepare(`INSERT INTO meeting_actions (meeting_id, number, title, owner, owner_name, status, evidence_ms, quote, pickle_session_id, reason, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (meeting_id, number) DO UPDATE SET title = excluded.title, owner = excluded.owner, owner_name = excluded.owner_name, status = excluded.status,
      evidence_ms = excluded.evidence_ms, quote = excluded.quote, pickle_session_id = excluded.pickle_session_id, reason = excluded.reason, updated_at = excluded.updated_at`)
      .run(action.meetingId, action.number, action.title, action.owner, action.owner === "other" ? action.ownerName ?? null : null, action.status,
        action.evidenceMs ?? null, action.quote ?? null, action.pickleSessionId ?? null, action.reason ?? null, action.updatedAt);
  }

  deleteOpenActions(meetingId: string): void {
    this.db.prepare("DELETE FROM meeting_actions WHERE meeting_id = ? AND status = 'open'").run(meetingId);
  }

  /** Actions claimed by a handoff whose Pickle is not recorded yet. */
  handingActions(): MeetingActionRecord[] {
    return (this.db.prepare("SELECT * FROM meeting_actions WHERE status = 'handing' ORDER BY meeting_id, number").all() as SqlRow[]).map(actionFromRow);
  }

  /** Actions a Pickle works on, not yet done. */
  runningActionsOfPickle(sessionId: string): MeetingActionRecord[] {
    return (this.db.prepare("SELECT * FROM meeting_actions WHERE pickle_session_id = ? AND status = 'running' ORDER BY meeting_id, number").all(sessionId) as SqlRow[]).map(actionFromRow);
  }

  actionCounts(): Map<string, ActionCounts> {
    const counts = new Map<string, ActionCounts>();
    for (const row of this.db.prepare("SELECT meeting_id, status, COUNT(*) AS n FROM meeting_actions WHERE reason IS NOT ? GROUP BY meeting_id, status").all(REMOVED_ACTION_REASON) as SqlRow[]) {
      const id = text(row, "meeting_id");
      const entry = counts.get(id) ?? { total: 0, open: 0, handing: 0, running: 0, done: 0 };
      const n = integer(row, "n");
      entry.total += n;
      entry[text(row, "status") as MeetingActionStatus] += n;
      counts.set(id, entry);
    }
    return counts;
  }

  // MARK: Materials

  /** A meeting's materials, oldest first. */
  materialsFor(meetingId: string): MeetingMaterialRecord[] {
    return (this.db.prepare("SELECT * FROM meeting_materials WHERE meeting_id = ? ORDER BY created_at, rowid").all(meetingId) as SqlRow[]).map(materialFromRow);
  }

  getMaterial(id: string): MeetingMaterialRecord | undefined {
    const row = this.db.prepare("SELECT * FROM meeting_materials WHERE id = ?").get(id) as SqlRow | undefined;
    return row ? materialFromRow(row) : undefined;
  }

  /** Links still being read, of every meeting: a Host that stopped in between reads them again. */
  readingMaterials(): MeetingMaterialRecord[] {
    return (this.db.prepare("SELECT * FROM meeting_materials WHERE state = 'reading' ORDER BY created_at, rowid").all() as SqlRow[]).map(materialFromRow);
  }

  saveMaterial(material: MeetingMaterialRecord): void {
    this.db.prepare(`INSERT INTO meeting_materials (id, meeting_id, origin, url, title, state, text, text_by, failure, read_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET origin = excluded.origin, url = excluded.url, title = excluded.title, state = excluded.state, text = excluded.text,
      text_by = excluded.text_by, failure = excluded.failure, read_at = excluded.read_at, updated_at = excluded.updated_at`)
      .run(material.id, material.meetingId, material.origin, material.url ?? null, material.title, material.state, material.text ?? null,
        material.textBy ?? null, material.failure ?? null, material.readAt ?? null, material.createdAt, material.updatedAt);
  }

  deleteMaterial(id: string): void {
    this.db.prepare("DELETE FROM meeting_materials WHERE id = ?").run(id);
  }

  // MARK: Settings

  settings(): MeetingSettings {
    const row = this.db.prepare("SELECT transcriber, calendar_sync, briefings, briefing_auto, briefing_lead_minutes, briefing_instructions, detect_calls, live_candidates FROM meeting_settings WHERE id = 1").get() as SqlRow;
    return {
      transcriber: text(row, "transcriber"),
      calendarSync: integer(row, "calendar_sync") === 1,
      briefings: integer(row, "briefings") === 1,
      briefingAuto: integer(row, "briefing_auto") === 1,
      briefingLeadMinutes: integer(row, "briefing_lead_minutes"),
      briefingInstructions: text(row, "briefing_instructions"),
      detectCalls: integer(row, "detect_calls") === 1,
      liveCandidates: integer(row, "live_candidates") === 1,
    };
  }

  saveSettings(settings: MeetingSettings): void {
    this.db.prepare("UPDATE meeting_settings SET transcriber = ?, calendar_sync = ?, briefings = ?, briefing_auto = ?, briefing_lead_minutes = ?, briefing_instructions = ?, detect_calls = ?, live_candidates = ? WHERE id = 1")
      .run(
        settings.transcriber, settings.calendarSync ? 1 : 0, settings.briefings ? 1 : 0, settings.briefingAuto ? 1 : 0, settings.briefingLeadMinutes, settings.briefingInstructions,
        settings.detectCalls ? 1 : 0, settings.liveCandidates ? 1 : 0,
      );
  }

  revision(): number {
    const row = this.db.prepare("SELECT revision FROM meeting_settings WHERE id = 1").get() as SqlRow;
    return integer(row, "revision");
  }

  bumpRevision(): number {
    this.db.prepare("UPDATE meeting_settings SET revision = revision + 1 WHERE id = 1").run();
    return this.revision();
  }
}
