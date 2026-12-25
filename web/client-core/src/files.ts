/**
 * Files a conversation points at, for a page: an image a tool read, a report, a changed file. The rule is the phone gateway's
 * (`agentd/src/gateway/file-references.ts`, `file-service.ts`): a file can be opened only because the conversation already names it,
 * compared by real path, so there is no way to browse and a link planted in the folder leads nowhere new.
 *
 * `describe` answers what the file is and gives it an id. The id is what a page reads by, in parts (`read`) or, on the loopback
 * page server, as a URL (`open`). It stands for the path, not for the permission: every read asks the conversation again.
 */
import { randomBytes } from "node:crypto";
import { open, stat, type FileHandle } from "node:fs/promises";
import { basename } from "node:path";
import { FileReferenceCache } from "@src/gateway/file-reference-cache";
import type { FileReferenceSource } from "@src/gateway/file-references";
import { describeFile, sniffImageMime } from "@src/gateway/file-service";
import { IMAGE_HEAD_BYTES, imagePixels } from "./image-pixels";
import type { ConversationFile } from "./page/protocol";

/** The answer has to fit one message to a page, as base64. */
export const MAX_FILE_PART_BYTES = 256 * 1024;
/** Larger files open in their own program. */
export const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_IDS = 500;

/** What a conversation is made of; the same objects as long as nothing in it changed. */
export interface Conversation {
  parts: readonly unknown[];
  source(): FileReferenceSource;
}

export class FileRefusal extends Error {
  constructor(readonly code: "notFound" | "notReferenced" | "unavailable" | "tooLarge" | "fileChanged" | "isFolder", message: string) {
    super(message);
  }
}

interface Known {
  conversation: string;
  path: string;
  kind: ConversationFile["kind"];
  mime?: string;
  version: string;
}

export interface OpenFile {
  handle: FileHandle;
  size: number;
  kind: ConversationFile["kind"];
  mime?: string;
  name: string;
}

export class FileAccess {
  private readonly references = new FileReferenceCache();
  private readonly known = new Map<string, Known>();
  private readonly versions = new WeakMap<object, number>();
  private nextVersion = 0;

  constructor(private readonly conversationOf: (id: string) => Conversation | undefined) {}

  async describe(conversation: string, requested: string): Promise<ConversationFile> {
    const path = await this.resolve(conversation, requested);
    const info = await stat(path).catch(() => undefined);
    // Opening a pipe or a device would wait for whoever is on its other end.
    if (!info || !(info.isFile() || info.isDirectory())) throw new FileRefusal("notFound", "This file is not there any more.");
    const { kind, size, modifiedAt, text, truncated } = await describeFile(path);
    const { mime, pixels } = kind === "image" ? await readImageHead(path) : {};
    const fileId = randomBytes(18).toString("base64url");
    this.known.set(fileId, { conversation, path, kind, version: versionOf(info), ...(mime ? { mime } : {}) });
    if (this.known.size > MAX_IDS) this.known.delete(this.known.keys().next().value!);
    return {
      fileId, kind, size, path, name: basename(path),
      ...(modifiedAt ? { modifiedAt } : {}),
      ...(mime ? { mime } : {}),
      ...(pixels ? { pixels } : {}),
      ...(text === undefined ? {} : { text, truncated: truncated === true }),
    };
  }

  /** Reads nothing of them. */
  async exists(conversation: string, requested: string): Promise<boolean> {
    try {
      await this.resolve(conversation, requested);
      return true;
    } catch (error) {
      if (error instanceof FileRefusal && (error.code === "notFound" || error.code === "notReferenced")) return false;
      throw error;
    }
  }

  /** One part of the file `describe` saw. A file that was written since is refused, so parts of two versions never mix. */
  async read(fileId: string, offset: number): Promise<{ base64: string; size: number; next: number | null }> {
    const file = await this.open(fileId);
    try {
      const buffer = Buffer.alloc(Math.min(MAX_FILE_PART_BYTES, Math.max(file.size - offset, 0)));
      const { bytesRead } = await file.handle.read(buffer, 0, buffer.length, offset);
      const end = offset + bytesRead;
      return { base64: buffer.toString("base64", 0, bytesRead), size: file.size, next: bytesRead > 0 && end < file.size ? end : null };
    } finally {
      await file.handle.close();
    }
  }

  /** The caller closes the handle. */
  async open(fileId: string): Promise<OpenFile> {
    const known = this.known.get(fileId);
    if (!known) throw new FileRefusal("notFound", "This file was not opened yet.");
    if (known.kind === "directory") throw new FileRefusal("isFolder", "This is a folder.");
    const path = await this.resolve(known.conversation, known.path);
    if (!(await stat(path).catch(() => undefined))?.isFile()) throw new FileRefusal("notFound", "This file is not there any more.");
    const handle = await open(path, "r").catch(() => { throw new FileRefusal("unavailable", "This file cannot be read."); });
    try {
      const info = await handle.stat();
      if (versionOf(info) !== known.version) throw new FileRefusal("fileChanged", "This file changed. Open it again.");
      if (info.size > MAX_FILE_BYTES) throw new FileRefusal("tooLarge", "This file is too large to show here.");
      return { handle, size: info.size, kind: known.kind, name: basename(path), ...(known.mime ? { mime: known.mime } : {}) };
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  /** The real path of a file or folder the conversation names. */
  async resolve(conversation: string, requested: string): Promise<string> {
    const held = this.conversationOf(conversation);
    const found = held && await this.references.resolve(conversation, this.version(held.parts), held.source, requested);
    if (found?.ok) return found.path;
    if (found?.reason === "notReferenced") throw new FileRefusal("notReferenced", "The conversation does not mention this file.");
    if (found?.reason === "timeout" || found?.reason === "unavailable") throw new FileRefusal("unavailable", "The files of this conversation cannot be looked up now.");
    throw new FileRefusal("notFound", "This file is not there any more.");
  }

  /** Names a state of the conversation: its parts are immutable, so the same objects are the same state. */
  private version(parts: readonly unknown[]): string {
    return parts.map((part) => {
      if (typeof part !== "object" || part === null) return JSON.stringify(part) ?? "";
      let version = this.versions.get(part);
      if (version === undefined) this.versions.set(part, version = (this.nextVersion += 1));
      return `#${version}`;
    }).join("|");
  }
}

function versionOf(info: { ino: number; size: number; mtimeMs: number }): string {
  return `${info.ino}-${info.size}-${info.mtimeMs}`;
}

async function readImageHead(path: string): Promise<Pick<ConversationFile, "mime" | "pixels">> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(IMAGE_HEAD_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const head = buffer.subarray(0, bytesRead);
    const [mime, pixels] = [sniffImageMime(head), imagePixels(head)];
    return { ...(mime ? { mime } : {}), ...(pixels ? { pixels } : {}) };
  } finally {
    await handle.close();
  }
}
