import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { renameWithRetry } from "../platform/atomic-file.js";

/** `<appSupportDir>/Host/meetings`: one folder per meeting (docs/meeting-mode-plan.md 5.1). */
export function meetingsDir(appSupportDir: string): string {
  return path.join(appSupportDir, "Host", "meetings");
}

export interface MeetingFolder {
  /** `<meetings>/<id>`. */
  root: string;
  /** Archived files: `system.m4a`, `mic.m4a`, or `original.<ext>`. */
  audio: string;
  /** Where the app writes the ADTS pieces while it records. */
  recording: string;
  /** The original of a text transcript that was imported: `original.<ext>` (txt, md, srt, vtt). */
  transcript: string;
}

export function meetingFolder(rootDir: string, meetingId: string): MeetingFolder {
  const root = path.join(rootDir, meetingId);
  return { root, audio: path.join(root, "audio"), recording: path.join(root, "recording"), transcript: path.join(root, "transcript") };
}

/** A text transcript has no audio to archive and nothing to record, so its folder holds `transcript/` only. */
export async function createMeetingFolder(rootDir: string, meetingId: string, kind: "audio" | "text" = "audio"): Promise<MeetingFolder> {
  const folder = meetingFolder(rootDir, meetingId);
  if (kind === "text") {
    await mkdir(folder.transcript, { recursive: true });
    return folder;
  }
  await mkdir(folder.audio, { recursive: true });
  await mkdir(folder.recording, { recursive: true });
  return folder;
}

export async function removeMeetingFolder(rootDir: string, meetingId: string): Promise<void> {
  await rm(meetingFolder(rootDir, meetingId).root, { recursive: true, force: true });
}

/** Whether `file` is inside `folder` (not the folder itself, and no `..` escape). */
export function isInsideFolder(folder: string, file: string): boolean {
  const relative = path.relative(folder, path.resolve(file));
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

/** Media files the app can open (docs/meeting-mode-plan.md 4.3). The Host does not decode them; the app's transcriber says so when it cannot. */
export const IMPORT_EXTENSIONS: ReadonlySet<string> = new Set([
  "m4a", "mp3", "wav", "aac", "caf", "flac", "mp4", "mov", "m4v", "aiff", "aif", "ogg", "opus", "webm", "3gp", "amr",
]);

/** Transcripts the Host reads as they are (docs/meeting-mode-implementation.md): no transcriber is involved, the notes are written at once. */
export const TEXT_IMPORT_EXTENSIONS: ReadonlySet<string> = new Set(["txt", "md", "srt", "vtt"]);

/** Hashes a file without keeping it in memory. */
export async function hashFile(file: string): Promise<{ sha256: string; bytes: number }> {
  const hash = createHash("sha256");
  let bytes = 0;
  await pipeline(createReadStream(file), new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      hash.update(chunk);
      bytes += chunk.length;
      callback(null, chunk);
    },
  }), new NullSink());
  return { sha256: hash.digest("hex"), bytes };
}

/**
 * Copies the user's file to `audio/original.<ext>` (`transcript/original.<ext>` for a text transcript) the way the mailbox copies an attachment: into a temporary name next to the target,
 * then renamed, so a half-copied file never has the final name. The user's file is left alone. Returns the new file's path and size.
 */
export async function copyOriginal(source: string, folder: MeetingFolder, extension: string): Promise<{ path: string; bytes: number }> {
  const directory = TEXT_IMPORT_EXTENSIONS.has(extension) ? folder.transcript : folder.audio;
  await mkdir(directory, { recursive: true });
  const target = path.join(directory, `original.${extension}`);
  const temporary = path.join(directory, `.original.${extension}.tmp-${randomUUID().slice(0, 8)}`);
  try {
    await pipeline(createReadStream(source), createWriteStream(temporary, { flags: "wx", mode: 0o600 }));
    await renameWithRetry(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
  return { path: target, bytes: (await stat(target)).size };
}

/** Clears what a crash in the middle of an import left in the folders: temporary copies only, never a finished file. */
export async function removeLeftoverCopies(rootDir: string): Promise<void> {
  let ids: string[];
  try {
    ids = await readdir(rootDir);
  } catch {
    return;
  }
  for (const id of ids) {
    const folder = meetingFolder(rootDir, id);
    for (const directory of [folder.audio, folder.transcript]) {
      let names: string[];
      try {
        names = await readdir(directory);
      } catch {
        continue;
      }
      for (const name of names) {
        if (/^\.original\..+\.tmp-[0-9a-f]{8}$/.test(name)) await rm(path.join(directory, name), { force: true }).catch(() => undefined);
      }
    }
  }
}

class NullSink extends Writable {
  override _write(_chunk: unknown, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    callback();
  }
}
