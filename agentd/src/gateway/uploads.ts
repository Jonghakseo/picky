/**
 * Composer attachments uploaded from the phone (`POST /api/uploads`).
 *
 * Each upload gets its own directory named by an opaque id, so the original
 * file name survives into the message the agent reads without ever reaching
 * path resolution: the id is the only thing a client sends back, and it is
 * matched against the id pattern before it touches the filesystem.
 *
 * The phone sends images, PDFs and text files (plain text, Markdown, logs, code, JSON, CSV); the kind is read from the
 * bytes, never from the name or the declared type (`classifyAttachment`). Messenger channels keep to images (`save`).
 * Files are written 0600, so nothing uploaded can run, and are deleted after `UPLOAD_RETENTION_MS`.
 */
import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { REMOTE_LIMITS } from "../remote/constants.js";
import type { RemoteUploadResponse } from "../remote/protocol.js";
import { safeFileName } from "../platform/paths.js";
import { dataPath, ensureDirectory, randomId, writeFileAtomic } from "./storage.js";
import { sniffImageMime } from "./file-service.js";

export const UPLOAD_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
export const UPLOAD_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export type AttachmentKind = "image" | "pdf" | "text";

/** Per kind, under the request body's own cap (`REMOTE_LIMITS.uploadBytes`). */
export const ATTACHMENT_MAX_BYTES: Readonly<Record<AttachmentKind, number>> = Object.freeze({
  image: REMOTE_LIMITS.uploadBytes,
  pdf: REMOTE_LIMITS.uploadBytes,
  text: REMOTE_LIMITS.uploadTextBytes,
});

/**
 * Control characters a text file may hold besides tab, line breaks, form feed and ESC (a terminal log keeps its colour
 * codes). A file with more than this share of them is binary that happens to decode.
 */
export const TEXT_CONTROL_CHAR_MAX_RATIO = 0.02;

const TEXT_MIME_BY_EXTENSION: Readonly<Record<string, string>> = Object.freeze({
  md: "text/markdown",
  markdown: "text/markdown",
  json: "application/json",
  csv: "text/csv",
});

/**
 * A text file named like something Finder would run or open as an app, an archive, or a bookmark gets `.txt` added, so
 * its name never says it is one (it is saved 0600 and cannot run, but a person opening it on the Mac goes by the name).
 */
const MISLEADING_TEXT_EXTENSIONS = new Set([
  "exe", "dll", "so", "dylib", "bin", "app", "dmg", "pkg", "msi", "jar", "apk", "ipa", "iso",
  "command", "tool", "terminal", "scpt", "applescript", "workflow", "webloc", "inetloc", "fileloc",
  "zip", "gz", "tgz", "bz2", "xz", "7z", "rar", "tar",
]);

/** The extensions each image type may keep; another one is replaced by the first. */
const IMAGE_EXTENSIONS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "image/png": ["png"],
  "image/jpeg": ["jpg", "jpeg"],
  "image/gif": ["gif"],
  "image/webp": ["webp"],
  "image/heic": ["heic", "heif"],
});

/** Extensions that name a kind of their own: a text file must not carry one. */
const KIND_EXTENSIONS = new Set(["pdf", "png", "jpg", "jpeg", "gif", "webp", "heic", "heif"]);

/** Longest name kept, in characters (well under the 255-byte limit of a macOS file name in UTF-8). */
const UPLOAD_NAME_MAX_CHARS = 80;

export type AttachmentVerdict =
  | { ok: true; kind: AttachmentKind; mime: string }
  | { ok: false; reason: "unsupported" | "tooLarge"; kind?: AttachmentKind };

/** What an uploaded file is, read from its bytes: an image or a PDF by magic bytes, text by decoding it. */
export function classifyAttachment(bytes: Buffer, name: string | undefined): AttachmentVerdict {
  const image = sniffImageMime(bytes);
  const kind: AttachmentKind | undefined = image
    ? "image"
    : bytes.subarray(0, 5).toString("latin1") === "%PDF-"
      ? "pdf"
      : isPlainText(bytes)
        ? "text"
        : undefined;
  if (!kind) return { ok: false, reason: "unsupported" };
  if (bytes.byteLength > ATTACHMENT_MAX_BYTES[kind]) return { ok: false, reason: "tooLarge", kind };
  const mime = image ?? (kind === "pdf" ? "application/pdf" : TEXT_MIME_BY_EXTENSION[extensionOf(name)] ?? "text/plain");
  return { ok: true, kind, mime };
}

/** Valid UTF-8 (an optional BOM), no NUL, and few other control characters. An empty file is not an attachment. */
export function isPlainText(bytes: Buffer): boolean {
  if (bytes.byteLength === 0 || bytes.includes(0)) return false;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return false;
  }
  let controls = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d && code !== 0x0c && code !== 0x1b) || code === 0x7f) controls += 1;
  }
  return controls <= text.length * TEXT_CONTROL_CHAR_MAX_RATIO;
}

function extensionOf(name: string | undefined): string {
  const base = (name ?? "").split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

/**
 * The name an upload is saved under: the last path segment, NFC, letters and digits of any script (`회의록.pdf` stays
 * readable for the agent, which gets the file by its path), `.`, `_`, `-` and spaces; anything else becomes `_`, control
 * and format characters go, leading dots go (no hidden files, no `..`), and the name is cut to 80 characters keeping its
 * extension. The extension then follows the kind found in the bytes: an image keeps one of its type's (else gets it), a
 * PDF ends in `.pdf`, a text file carrying a PDF or image extension gets `.txt` instead and one named like a program,
 * an archive or a Finder bookmark gets `.txt` added.
 */
export function sanitizeUploadName(name: string | undefined, mime: string, kind: AttachmentKind = "image", platform: NodeJS.Platform = process.platform): string {
  // Last, because cutting a name can leave a dot or a space at its end, which Windows drops.
  return safeFileName(alignedName(name, mime, kind), platform);
}

function alignedName(name: string | undefined, mime: string, kind: AttachmentKind): string {
  const safe = cleanedName(name);
  if (!safe && kind === "text") return "text.txt";
  const dot = safe.lastIndexOf(".");
  const stem = dot > 0 ? safe.slice(0, dot) : safe;
  const extension = dot > 0 ? safe.slice(dot + 1) : "";
  const [shownStem, shownExtension] = alignedExtension(safe, stem, extension, mime, kind);
  const finalStem = shownStem || (kind === "image" ? "image" : "document");
  if (!shownExtension) return [...finalStem].slice(0, UPLOAD_NAME_MAX_CHARS).join("");
  const room = Math.max(1, UPLOAD_NAME_MAX_CHARS - [...shownExtension].length - 1);
  return `${[...finalStem].slice(0, room).join("")}.${shownExtension}`;
}

/** The last path segment, NFC, with only letters, marks, digits, `.`, `_`, `-` and spaces; empty when nothing is left. */
function cleanedName(name: string | undefined): string {
  const base = ((name ?? "").split(/[\\/]/).pop() ?? "").normalize("NFC");
  const safe = base
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "")
    .replace(/[^\p{L}\p{M}\p{N}._\- ]/gu, "_")
    .trim()
    .replace(/^\.+/, "");
  return safe.replace(/[._\- ]/g, "") ? safe : "";
}

/** The stem and extension a saved file shows, the extension following the kind its bytes are. */
function alignedExtension(safe: string, stem: string, extension: string, mime: string, kind: AttachmentKind): [string, string] {
  const lower = extension.toLowerCase();
  if (kind === "image") {
    const allowed = IMAGE_EXTENSIONS[mime] ?? [mime.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "bin"];
    return [stem, allowed.includes(lower) ? extension : allowed[0]!];
  }
  if (kind === "pdf") return [stem, "pdf"];
  if (KIND_EXTENSIONS.has(lower)) return [stem, "txt"];
  if (MISLEADING_TEXT_EXTENSIONS.has(lower)) return [safe, "txt"];
  return [stem, extension];
}

export class UploadStore {
  private readonly root: string;

  constructor(dataDir: string) {
    this.root = dataPath(dataDir, "uploads");
  }

  /** An image only: what a messenger channel saves (a photo). */
  async save(bytes: Buffer, name: string | undefined, declaredMime: string): Promise<RemoteUploadResponse> {
    const mime = sniffImageMime(bytes);
    if (!mime) throw new UploadRejected("Only images can be attached from the phone.");
    if (!declaredMime.startsWith("image/")) throw new UploadRejected("Only images can be attached from the phone.");
    return await this.write(bytes, sanitizeUploadName(name, mime), mime);
  }

  /** The phone's composer: an image, a PDF or a text file, whatever the declared type says. */
  async saveAttachment(bytes: Buffer, name: string | undefined): Promise<RemoteUploadResponse> {
    const verdict = classifyAttachment(bytes, name);
    if (!verdict.ok) {
      throw verdict.reason === "tooLarge"
        ? new UploadTooLarge(`That ${verdict.kind === "text" ? "text file" : "file"} is too large to send.`)
        : new UploadRejected("Only images, PDFs and text files can be attached from the phone.");
    }
    return await this.write(bytes, sanitizeUploadName(name, verdict.mime, verdict.kind), verdict.mime);
  }

  private async write(bytes: Buffer, fileName: string, mime: string): Promise<RemoteUploadResponse> {
    const uploadId = randomId(12);
    const directory = join(this.root, uploadId);
    await ensureDirectory(directory);
    await writeFileAtomic(join(directory, fileName), bytes);
    return { uploadId, name: fileName, size: bytes.byteLength, mime };
  }

  /** Absolute path of a stored upload, or undefined when the id is unknown. */
  async pathFor(uploadId: string): Promise<string | undefined> {
    if (!UPLOAD_ID_PATTERN.test(uploadId)) return undefined;
    const directory = join(this.root, uploadId);
    const entries = await readdir(directory).catch(() => undefined);
    const fileName = entries?.find((entry) => !entry.startsWith("."));
    return fileName ? join(directory, fileName) : undefined;
  }

  /** Resolves every id or throws, so a message never loses an attachment silently. */
  async resolveAll(uploadIds: readonly string[]): Promise<string[]> {
    const paths: string[] = [];
    for (const uploadId of uploadIds) {
      const path = await this.pathFor(uploadId);
      if (!path) throw new UploadRejected(`Attachment ${uploadId} is no longer available.`);
      paths.push(path);
    }
    return paths;
  }

  async pruneExpired(now = Date.now()): Promise<number> {
    const entries = await readdir(this.root).catch(() => []);
    let removed = 0;
    for (const entry of entries) {
      const directory = join(this.root, entry);
      const info = await stat(directory).catch(() => undefined);
      if (!info || now - info.mtimeMs < UPLOAD_RETENTION_MS) continue;
      await rm(directory, { recursive: true, force: true });
      removed += 1;
    }
    return removed;
  }
}

export class UploadRejected extends Error {}

/** Over the limit for its kind (`ATTACHMENT_MAX_BYTES`). */
export class UploadTooLarge extends UploadRejected {}
