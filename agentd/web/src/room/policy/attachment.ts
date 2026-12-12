/**
 * What the composer's attach button offers and what it can send. The Mac attaches any file and puts its path in the
 * message (`PickyComposerPolicy.submissionText`); the phone sends images, PDFs and text files (plain text, Markdown,
 * logs, code, JSON, CSV), which the gateway checks by their bytes (`agentd/src/gateway/uploads.ts`). The phone only
 * spares an upload that is sure to be refused for its size.
 */
import { REMOTE_LIMITS } from "../../../../src/remote/constants";

/** The picker's types for "Files", besides images: what the gateway keeps. Android lists by these; the gateway decides. */
export const FILE_ACCEPT = [
  "application/pdf",
  "text/*",
  "application/json",
  ...[".pdf", ".txt", ".md", ".markdown", ".log", ".json", ".csv", ".tsv", ".yaml", ".yml", ".xml", ".toml", ".ini"],
  ...[".ts", ".tsx", ".js", ".jsx", ".mjs", ".py", ".rb", ".go", ".rs", ".swift", ".kt", ".java", ".c", ".h", ".cpp", ".cs", ".sh", ".sql"],
].join(",");

/** A computer's single picker: images and files together, as the Mac's one open panel. */
export const ANY_ATTACHMENT_ACCEPT = `image/*,${FILE_ACCEPT}`;

export type AttachChoice = "camera" | "photos" | "files";

/**
 * A touch screen asks first: take a photo now (the camera, `capture`), pick photos, or pick files. A computer has no
 * camera to aim and opens its one picker straight away (`null`), and so does iOS, whose own picker already offers
 * "Take Photo", "Photo Library" and "Choose File" for one input: a menu of ours would be a second tap for the same.
 */
export function attachChoices(device: { touchScreen: boolean; ios: boolean }): AttachChoice[] | null {
  return device.touchScreen && !device.ios ? ["camera", "photos", "files"] : null;
}

export function isImageFile(file: { type: string; name: string }): boolean {
  if (file.type.startsWith("image/")) return true;
  return file.type === "" && /\.(png|jpe?g|gif|webp|heic|heif)$/i.test(file.name);
}

export type AttachmentFailure = "unsupported" | "tooLarge" | "other";

/**
 * Over its kind's limit, checked on what would be sent (a large photo after the phone shrank it). Text's lower limit
 * applies only to what is surely text; anything the browser could not type is held to the upload limit and the gateway
 * decides by its bytes.
 */
export function tooLargeToSend(file: { type: string; name: string; size: number }): boolean {
  const limit = isSurelyText(file) ? REMOTE_LIMITS.uploadTextBytes : REMOTE_LIMITS.uploadBytes;
  return file.size > limit;
}

function isSurelyText(file: { type: string; name: string }): boolean {
  if (file.type.startsWith("text/") || file.type === "application/json") return true;
  return file.type === "" && /\.(txt|md|markdown|log|json|csv|tsv)$/i.test(file.name);
}

/** The gateway's refusal, by status: 415 a kind it does not keep, 413 over the limit. */
export function uploadFailure(status: number | undefined): AttachmentFailure {
  if (status === 415) return "unsupported";
  if (status === 413) return "tooLarge";
  return "other";
}
