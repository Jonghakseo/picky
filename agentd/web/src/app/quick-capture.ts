/**
 * Quick capture (screens/InboxAddSheet.tsx): what the sheet decides before `inbox.add` leaves. Only the sheet and the share
 * screen import this, so it loads with them and not with the first load.
 *
 * Times: the quick choices are read on this device's clock and calendar, and the command carries an absolute time (ISO in
 * UTC), so a phone in another time zone than the Mac still means the moment the person saw.
 */
import { REMOTE_INBOX_LIMITS } from "../../../src/remote/constants";
import type { RemoteError } from "../../../src/remote/protocol";
import type { SharedItem } from "../share-target";
import { sharedDraft } from "../share-target";
import { newCommandId } from "./commands";

/** `now`: no reminder, the item arrives at once. `custom`: the device's own date and time field. */
export type ReminderChoice = "now" | "inHour" | "tonight" | "tomorrow" | "custom";

/** "This evening" is 18:00 on this device, offered until 17:00 so it is always at least an hour ahead. */
export const TONIGHT_HOUR = 18;
/** "Tomorrow morning" is 09:00 the next calendar day on this device. */
export const TOMORROW_HOUR = 9;

/** The choices to draw at `now`: "this evening" only while it is still an hour or more away. */
export function reminderChoices(now: Date): ReminderChoice[] {
  const tonightOffered = now.getHours() < TONIGHT_HOUR - 1;
  return ["now", "inHour", ...(tonightOffered ? (["tonight"] as const) : []), "tomorrow", "custom"];
}

/**
 * The moment a quick choice means at `now`: an hour later rounded up to the minute, 18:00 today, or 09:00 tomorrow (by the
 * calendar, so a daylight saving change keeps nine o'clock). Undefined for `now`, and for `custom` (the field says).
 */
export function reminderTime(choice: ReminderChoice, now: Date): Date | undefined {
  switch (choice) {
    case "inHour": {
      const at = new Date(now.getTime() + 60 * 60 * 1000);
      if (at.getSeconds() > 0 || at.getMilliseconds() > 0) at.setMinutes(at.getMinutes() + 1, 0, 0);
      return at;
    }
    case "tonight":
      return new Date(now.getFullYear(), now.getMonth(), now.getDate(), TONIGHT_HOUR, 0, 0, 0);
    case "tomorrow":
      return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, TOMORROW_HOUR, 0, 0, 0);
    case "now":
    case "custom":
      return undefined;
  }
}

/** A `datetime-local` value (`2026-12-13T18:30`) on this device's clock; undefined when it is not one. */
export function parseLocalDateTime(value: string): Date | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return undefined;
  const [, year, month, day, hour, minute] = match.map(Number) as [number, number, number, number, number, number];
  const at = new Date(year, month - 1, day, hour, minute, 0, 0);
  return Number.isNaN(at.getTime()) ? undefined : at;
}

/** A date as a `datetime-local` value on this device's clock. */
export function localDateTimeValue(at: Date): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/** The custom field's bounds: from the next minute to 90 days ahead. */
export function customTimeBounds(now: Date): { min: string; max: string } {
  return { min: localDateTimeValue(new Date(now.getTime() + 60_000)), max: localDateTimeValue(new Date(now.getTime() + REMOTE_INBOX_LIMITS.scheduleMaxMs)) };
}

export interface CaptureDraft {
  title: string;
  body: string;
}

/** What is wrong with the sheet, as a `capture.*` key and its argument; undefined when it can be added. */
export type CaptureProblem =
  | { key: "capture.error.titleRequired" }
  | { key: "capture.error.titleTooLong"; limit: number }
  | { key: "capture.error.bodyTooLong"; limit: number }
  | { key: "capture.error.tooManyFiles"; limit: number }
  | { key: "capture.error.timePassed" }
  | { key: "capture.error.timeTooFar" };

/** The gateway's own checks (`gateway/inbox-add.ts`), here so the person hears them before anything leaves. */
export function captureProblem(draft: CaptureDraft, at: Date | undefined, now: Date, files = 0): CaptureProblem | undefined {
  const title = draft.title.replace(/\s+/g, " ").trim();
  if (!title) return { key: "capture.error.titleRequired" };
  if ([...title].length > REMOTE_INBOX_LIMITS.titleChars) return { key: "capture.error.titleTooLong", limit: REMOTE_INBOX_LIMITS.titleChars };
  if (draft.body.length > REMOTE_INBOX_LIMITS.bodyChars) return { key: "capture.error.bodyTooLong", limit: REMOTE_INBOX_LIMITS.bodyChars };
  if (files > REMOTE_INBOX_LIMITS.attachments) return { key: "capture.error.tooManyFiles", limit: REMOTE_INBOX_LIMITS.attachments };
  if (at) {
    if (at.getTime() <= now.getTime()) return { key: "capture.error.timePassed" };
    if (at.getTime() - now.getTime() > REMOTE_INBOX_LIMITS.scheduleMaxMs) return { key: "capture.error.timeTooFar" };
  }
  return undefined;
}

/** Why `inbox.add` failed, as the sheet says it (the gateway's and the Host's reasons). What was written stays either way. */
const FAILURE_KEYS: Record<string, string> = {
  inboxRateLimited: "capture.error.rateLimited",
  // With a time: the Host's cap on items waiting for their time (lifted only by an arrival) or its hourly limit.
  inboxScheduleLimited: "capture.error.scheduleLimited",
  inboxFull: "capture.error.full",
  inboxAttachmentInvalid: "capture.error.attachment",
  inboxTimePassed: "capture.error.timePassed",
  inboxTimeTooFar: "capture.error.timeTooFar",
  inboxTitleRequired: "capture.error.titleRequired",
  inboxTooManyFiles: "capture.error.tooManyFiles",
  // The add left but no answer came: the item may be in the Mac's inbox already.
  inboxOutcomeUnknown: "capture.error.unknown",
};

export function captureFailureKey(error: Pick<RemoteError, "code" | "reason">): string {
  const byReason = error.reason ? FAILURE_KEYS[error.reason] : undefined;
  if (byReason) return byReason;
  if (error.code === "macOffline") return "capture.error.macOffline";
  if (error.code === "notFound") return "capture.error.attachment";
  // The phone's own wait ran out (store.ts): it cannot tell either whether the item arrived.
  if (error.code === "timeout") return "capture.error.unknown";
  return "capture.error.failed";
}

/** Where the sheet keeps what was written on this device until it is added: a closed sheet, a reload, a failure. */
export const CAPTURE_DRAFT_KEY = "picky.captureDraft";

export function loadCaptureDraft(storage: Pick<Storage, "getItem"> | undefined): CaptureDraft {
  try {
    const parsed = JSON.parse(storage?.getItem(CAPTURE_DRAFT_KEY) ?? "null") as Partial<CaptureDraft> | null;
    return { title: typeof parsed?.title === "string" ? parsed.title : "", body: typeof parsed?.body === "string" ? parsed.body : "" };
  } catch {
    return { title: "", body: "" };
  }
}

export function saveCaptureDraft(storage: Pick<Storage, "setItem" | "removeItem"> | undefined, draft: CaptureDraft): void {
  try {
    if (!draft.title && !draft.body) {
      storage?.removeItem(CAPTURE_DRAFT_KEY);
      storage?.removeItem(CAPTURE_REQUEST_KEY);
    }
    else storage?.setItem(CAPTURE_DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // Private mode or a full quota: the sheet still holds the text while it is open.
  }
}

/**
 * The key of the add being tried (`inbox.add`'s `requestKey`), with what it was made of. An add whose answer was lost (the link
 * dropped, the wait ran out) may be in the Mac's inbox already; sending it again with the same key adds nothing and brings back
 * that item. So the key stays while what is added stays the same, across closing the sheet and reloading, and goes once the add
 * succeeds. Changing the title, the notes, a file, or the time chosen makes it another add with a new key. The time is kept as
 * the choice ("in an hour"), not the moment it gave, which moves with each tap.
 */
export const CAPTURE_REQUEST_KEY = "picky.captureRequest";
// The Host keeps answers for one hour (INBOX_REQUEST_KEY_TTL_MS), allowing another 30 minutes for a slow retry.
const RETRY_WINDOW_MS = 30 * 60_000;

export interface CaptureContent extends CaptureDraft {
  /** One entry per file: what makes the file itself (its name, the size sent, "Original"), not its upload id, which a re-upload changes. */
  files: readonly string[];
  /** The choice, and for `custom` the field's value. */
  when: string;
}

/** A short digest of the content, so the saved key does not keep a second copy of what was written. */
function contentDigest(content: CaptureContent): string {
  const text = JSON.stringify([content.title, content.body, [...content.files], content.when]);
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  return `${text.length}:${(hash >>> 0).toString(36)}`;
}

/** The key for adding `content`: the saved one when it was made for the same content, otherwise a new one, saved. */
export function captureRequestKey(storage: Pick<Storage, "getItem" | "setItem"> | undefined, content: CaptureContent, makeKey: () => string = () => newCommandId().replace(/^c_/, "k_"), now = Date.now()): string {
  const digest = contentDigest(content);
  try {
    const saved = JSON.parse(storage?.getItem(CAPTURE_REQUEST_KEY) ?? "null") as { key?: unknown; digest?: unknown; at?: unknown } | null;
    if (saved && typeof saved.key === "string" && saved.key && saved.digest === digest &&
        typeof saved.at === "number" && now >= saved.at && now - saved.at < RETRY_WINDOW_MS) return saved.key;
  } catch {
    // An unreadable entry is replaced below.
  }
  const key = makeKey();
  try {
    storage?.setItem(CAPTURE_REQUEST_KEY, JSON.stringify({ key, digest, at: now }));
  } catch {
    // Private mode or a full quota: this add still carries the key; a retry after a reload gets a new one.
  }
  return key;
}

/** Snapshot what actually reached storage at send time: quota failures may have left an older draft or key there.
 * Run the returned cleanup only on success. A later sheet's edits or retry must survive the old answer. */
export function captureCleanupOnSuccess(storage: Pick<Storage, "getItem" | "removeItem">): () => boolean {
  try {
    const draft = storage.getItem(CAPTURE_DRAFT_KEY);
    const request = storage.getItem(CAPTURE_REQUEST_KEY);
    return () => {
      try {
        if (storage.getItem(CAPTURE_REQUEST_KEY) !== request) return false;
        storage.removeItem(CAPTURE_REQUEST_KEY);
        if (storage.getItem(CAPTURE_DRAFT_KEY) !== draft) return false;
        storage.removeItem(CAPTURE_DRAFT_KEY);
      } catch {
        // Storage may have become unavailable. The Mac still accepted the item.
      }
      return true;
    };
  } catch {
    return () => true;
  }
}

/** What another app shared, for the sheet: its first line as the title (cut to the limit), the rest as the notes. */
export interface CapturePrefill extends CaptureDraft {
  files: File[];
}

export function capturePrefill(item: Pick<SharedItem, "title" | "text" | "url">, files: readonly File[]): CapturePrefill {
  const text = sharedDraft("", item).trim();
  const newline = text.indexOf("\n");
  const firstLine = (newline < 0 ? text : text.slice(0, newline)).trim();
  const fits = [...firstLine].length <= REMOTE_INBOX_LIMITS.titleChars;
  const title = fits ? firstLine : [...firstLine].slice(0, REMOTE_INBOX_LIMITS.titleChars).join("");
  // A title that was cut keeps the whole text below it, so nothing shared is lost.
  const body = fits ? (newline < 0 ? "" : text.slice(newline + 1).trim()) : text;
  return { title, body, files: [...files] };
}

/** A shared item over a draft the sheet already held: the draft's title wins, the shared notes go after its notes. */
export function mergeCaptureDraft(draft: CaptureDraft, prefill: CaptureDraft | undefined): CaptureDraft {
  if (!prefill) return draft;
  const title = draft.title.trim() ? draft.title : prefill.title;
  const sharedNotes = draft.title.trim() ? [prefill.title, prefill.body].filter(Boolean).join("\n") : prefill.body;
  const body = [draft.body.trim() ? draft.body.replace(/\s+$/, "") : "", sharedNotes].filter(Boolean).join("\n");
  return { title, body };
}
