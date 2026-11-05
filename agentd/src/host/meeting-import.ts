import { randomUUID } from "node:crypto";
import { type Stats } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { MeetingDetail, MeetingEvent } from "../domain/meeting.js";
import type { LogField } from "../local-log.js";
import { copyOriginal, createMeetingFolder, hashFile, IMPORT_EXTENSIONS, removeMeetingFolder, TEXT_IMPORT_EXTENSIONS } from "./meeting-folders.js";
import { MeetingError } from "./meeting-error.js";
import { titleFromFileName } from "./meeting-policy.js";
import type { MeetingCommand } from "./meeting-protocol.js";
import type { MeetingRecord, MeetingStore } from "./meeting-store.js";
import { decodeTranscriptBytes, MAX_TEXT_TRANSCRIPT_BYTES, parseTranscriptText, TranscriptTextError, type ParsedTranscript } from "./meeting-transcript-text.js";

type ImportCommand = Extract<MeetingCommand, { type: "importMeeting" }>;

/** The transcriber label of a meeting made from a text transcript: nothing was transcribed, the file is the transcript. */
export const TEXT_TRANSCRIBER = "file";

/** What the importer needs from the meeting service: its line of changes and the steps that follow a new meeting. */
export interface MeetingImporterPort {
  line<T>(work: () => Promise<T> | T): Promise<T>;
  claimEvent(event: MeetingEvent): Promise<void>;
  detail(record: MeetingRecord): MeetingDetail;
  newId(): string;
  changed(): void;
  transcribe(record: MeetingRecord, transcriber: string): void;
  summarize(record: MeetingRecord): void;
  log(event: string, fields?: Record<string, LogField>): void;
}

export interface MeetingImporterOptions {
  rootDir: string;
  store: MeetingStore;
  now: () => number;
  port: MeetingImporterPort;
}

interface ImportedFile {
  bytes: number;
  relPath: string;
  startedAt: number;
  title: string;
}

/**
 * Imports an audio file or a text transcript as a new meeting. The file is checked, hashed, and copied outside the line of changes (it can
 * be gigabytes, and every other meeting command and the CLI's 60 s wait would queue behind it); only the commit runs inside it. Imports of
 * the same content are made one after the other by hash, so two that race never make two meetings: the second finds the first's meeting
 * and answers `duplicate`.
 */
export class MeetingImporter {
  /** Imports that are hashing or copying, by the file's hash: a second import of the same content waits for the first instead of copying it again. */
  private readonly pending = new Map<string, Promise<unknown>>();

  constructor(private readonly options: MeetingImporterOptions) {}

  async importFile(command: ImportCommand, remote: boolean): Promise<{ meeting: MeetingDetail; duplicate: boolean }> {
    if (!path.isAbsolute(command.path)) throw new MeetingError("meetingImportInvalid", `The file path must be absolute: ${command.path}`);
    const extension = path.extname(command.path).slice(1).toLowerCase();
    const isText = TEXT_IMPORT_EXTENSIONS.has(extension);
    // A text transcript is a file on the Mac that the phone (or a turn it began) chose without seeing it; audio import is unchanged.
    if (isText && remote) throw new MeetingError("meetingRemoteRefused", "A request from the phone cannot import a text transcript from the Mac. Import it on the Mac.");
    if (!isText && !IMPORT_EXTENSIONS.has(extension)) throw new MeetingError("meetingImportInvalid", `This file type is not supported: ${extension === "" ? "no extension" : `.${extension}`}.`);
    let info;
    try {
      info = await stat(command.path);
    } catch {
      throw new MeetingError("meetingImportInvalid", `The file was not found: ${command.path}`);
    }
    if (!info.isFile()) throw new MeetingError("meetingImportInvalid", `This is not a file: ${command.path}`);
    if (isText && info.size > MAX_TEXT_TRANSCRIPT_BYTES) throw new MeetingError("meetingImportInvalid", `A text transcript can be at most ${MAX_TEXT_TRANSCRIPT_BYTES / (1024 * 1024)} MB: ${command.path}`);
    const { sha256 } = await hashFile(command.path);
    const { store, port } = this.options;

    for (;;) {
      const pending = this.pending.get(sha256);
      if (pending) {
        await pending.catch(() => undefined);
        continue;
      }
      const existing = await port.line(() => {
        const found = store.findByHash(sha256);
        return found ? port.detail(found) : undefined;
      });
      if (existing) return { meeting: existing, duplicate: true };
      // Another import of this content may have started while the check waited its turn.
      if (this.pending.has(sha256)) continue;
      const work = isText ? this.commitText(command, extension, info, sha256) : this.commitAudio(command, extension, info, sha256);
      this.pending.set(sha256, work);
      try {
        return await work;
      } finally {
        this.pending.delete(sha256);
      }
    }
  }

  private commitAudio(command: ImportCommand, extension: string, info: Stats, sha256: string): Promise<{ meeting: MeetingDetail; duplicate: boolean }> {
    const { store, port } = this.options;
    const transcriber = command.transcriber ?? store.settings().transcriber;
    return this.copyAndCommit(command, extension, info, "audio", (id, file, now) => {
      store.insertMeeting({
        id, title: file.title, titleSet: command.title !== undefined || command.event !== undefined, source: "imported", status: "transcribing", generation: 1,
        startedAt: file.startedAt, bytes: file.bytes, contentHash: sha256, interrupted: false, awaitingCapture: false, transcriber,
        nextActionNumber: 1, autoRecord: false, notesUnread: false, createdAt: now, updatedAt: now,
      });
      if (command.event) store.setEvent(id, command.event);
      store.addAudio({ meetingId: id, role: "original", relPath: file.relPath, format: extension, bytes: file.bytes });
    }, (record) => port.transcribe(record, transcriber));
  }

  /**
   * A text transcript has no audio and nothing to transcribe: it is read here, before anything is created (a file with no text leaves no
   * folder), stored as `transcript/original.<ext>`, kept as a finished `file` run, and the meeting goes straight to summarizing.
   */
  private async commitText(command: ImportCommand, extension: string, info: Stats, sha256: string): Promise<{ meeting: MeetingDetail; duplicate: boolean }> {
    let parsed: ParsedTranscript;
    try {
      parsed = parseTranscriptText(decodeTranscriptBytes(await readFile(command.path)), extension);
    } catch (error) {
      throw new MeetingError("meetingImportInvalid", error instanceof TranscriptTextError ? error.message : `The file could not be read: ${error instanceof Error ? error.message : String(error)}`);
    }
    const { store, port } = this.options;
    return this.copyAndCommit(command, extension, info, "text", (id, file, now) => {
      const runId = `run-${randomUUID().slice(0, 12)}`;
      store.insertMeeting({
        id, title: file.title, titleSet: command.title !== undefined || command.event !== undefined, source: "imported", status: "transcribing", generation: 1,
        startedAt: file.startedAt, bytes: file.bytes, contentHash: sha256, interrupted: false, awaitingCapture: false, transcriber: TEXT_TRANSCRIBER,
        visibleRunId: runId, nextActionNumber: 1, autoRecord: false, notesUnread: false, createdAt: now, updatedAt: now,
        ...(parsed.durationMs !== undefined ? { durationMs: parsed.durationMs } : {}),
      });
      if (command.event) store.setEvent(id, command.event);
      store.insertRun({ id: runId, meetingId: id, transcriber: TEXT_TRANSCRIBER, state: "done", createdAt: now });
      store.updateRun(runId, { finishedAt: now });
      store.insertSegments(runId, parsed.segments);
    }, (record) => port.summarize(record));
  }

  /** Copies the file into a new meeting folder, then commits the meeting in one transaction on the line; the folder is removed unless the commit happened. */
  private async copyAndCommit(
    command: ImportCommand,
    extension: string,
    info: Stats,
    kind: "audio" | "text",
    insert: (id: string, file: ImportedFile, now: number) => void,
    next: (record: MeetingRecord) => void,
  ): Promise<{ meeting: MeetingDetail; duplicate: boolean }> {
    const { rootDir, store, port } = this.options;
    const id = port.newId();
    let committed = false;
    try {
      const folder = await createMeetingFolder(rootDir, id, kind);
      const copied = await copyOriginal(command.path, folder, extension);
      const startedAt = command.at !== undefined ? Date.parse(command.at) : info.birthtimeMs > 0 ? info.birthtimeMs : info.mtimeMs;
      const file: ImportedFile = {
        bytes: copied.bytes,
        relPath: path.relative(folder.root, copied.path),
        startedAt: Math.round(startedAt),
        title: command.title ?? command.event?.title ?? titleFromFileName(command.path),
      };
      return await port.line(async () => {
        if (command.event) await port.claimEvent(command.event);
        const now = this.options.now();
        store.transaction(() => insert(id, file, now));
        committed = true;
        port.changed();
        next(store.getMeeting(id)!);
        return { meeting: port.detail(store.getMeeting(id)!), duplicate: false };
      });
    } catch (error) {
      if (!committed) await removeMeetingFolder(rootDir, id).catch(() => undefined);
      if (error instanceof MeetingError) throw error;
      port.log("meeting import failed", { error: error instanceof Error ? error.message : String(error) });
      throw new MeetingError("meetingWriteFailed", `The file could not be imported: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
