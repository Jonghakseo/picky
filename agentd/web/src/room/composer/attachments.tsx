/**
 * The paperclip's files as chips: each picked or shared file is shrunk when it is a large photo, checked against its kind's
 * limit, and uploaded to the gateway; a failed upload keeps its file for "Retry". A shrunk photo's chip offers "Original",
 * which uploads that one photo as it was taken instead (plan decision 17), unless the original is over the upload limit. The
 * room's composer, the quick capture sheet (screens/InboxAddSheet.tsx) and a share placed in either use the same chips, so a
 * file behaves the same in all of them.
 */
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import type { RemoteUploadResponse } from "../../../../src/remote/protocol";
import { formatBytes } from "../../app/format";
import { TransportError } from "../../app/transport";
import { DocumentIcon } from "../../ui/icons";
import { locale, t } from "../i18n";
import { Refresh, Xmark } from "../icons";
import { REMOTE_LIMITS } from "../../../../src/remote/constants";
import { isImageFile, tooLargeToSend, uploadFailure, type AttachmentFailure } from "../policy/attachment";

export interface Attachment {
  /** Local key before the upload finishes. */
  key: string;
  name: string;
  uploadId?: string;
  /** The chip's picture; none for a PDF or a text file, which shows a document mark. */
  previewUrl?: string;
  /** Bytes sent: the shrunk copy's size when the phone made one (`policy/upload-image.ts`, loaded by `photo-upload.ts`). */
  size?: number;
  failed?: AttachmentFailure | undefined;
  /** Kept so a failed upload can be tried again (a shared file has no other copy on the phone). */
  file?: File;
  /** The phone shrank this photo: the smaller copy, so "Original" can be turned off again, and the original's size. */
  shrunk?: { blob: Blob; name: string; originalSize: number };
  /** "Original" is on: the photo goes as it was picked. */
  original?: boolean;
  /** "Original" was asked for, but the original is over the upload limit: the smaller copy stays, and the chip says why. */
  originalTooLarge?: boolean;
  /** Counts uploads of this chip, so an answer for one it no longer sends is dropped. */
  sendCount?: number;
  /** Added to the waiting message being edited, not to the draft set aside for it. */
  forEdit?: boolean;
}

export interface AttachmentChips {
  /** The chips on screen: the draft's, or those of the waiting message being edited. */
  attachments: Attachment[];
  setAttachments: (update: Attachment[] | ((list: Attachment[]) => Attachment[])) => void;
  attach: (files: ArrayLike<{ file: File; name: string }>) => Promise<void>;
  /** One chip's upload again (its "Retry"). */
  retry: (item: Attachment) => void;
  /** Sends a shrunk photo as it was taken (`on`), or as the smaller copy again. */
  sendOriginal: (item: Attachment, on: boolean) => void;
  remove: (key: string) => void;
  /** The edit took or dropped these of its files (all of them without `keys`). */
  discardEdited: (keys?: readonly string[]) => void;
  /** The edit is over: files it still has were not sent, so they join the draft. */
  keepEdited: () => void;
}

/** `editing`: the composer holds a waiting message, so the draft's own chips are set aside and new ones belong to the edit. */
export function useAttachmentChips(upload: (file: Blob, name: string) => Promise<RemoteUploadResponse>, editing = false): AttachmentChips {
  // The draft's and the edit's chips share one list, so an upload under way finds its chip whichever is on screen.
  const [all, setAttachments] = useState<Attachment[]>([]);
  const shown = (item: Attachment): boolean => (item.forEdit === true) === editing;

  async function attach(files: ArrayLike<{ file: File; name: string }>): Promise<void> {
    // Every chip at once: one added after an earlier upload could miss the end of the edit it belongs to.
    const added = Array.from(files).map(({ file, name }) => ({
      key: `${name}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name,
      previewUrl: isImageFile(file) ? URL.createObjectURL(file) : undefined,
      file,
      ...(editing ? { forEdit: true } : {}),
    }));
    setAttachments((list) => [...list, ...added]);
    for (const { key, file, name } of added) await send(key, file, name);
  }

  const change = (key: string, update: (item: Attachment) => Attachment): void =>
    setAttachments((list) => list.map((item) => (item.key === key ? update(item) : item)));

  /** One chip's upload; a failed one can be tried again from its chip while the file is still here. */
  async function send(key: string, file: File, name: string, original = false): Promise<void> {
    let count = 0;
    change(key, (item) => {
      count = (item.sendCount ?? 0) + 1;
      return { ...item, failed: undefined, uploadId: undefined, sendCount: count };
    });
    // Removed while an earlier file was going up.
    if (count === 0) return;
    const current = (item: Attachment) => item.key === key && item.sendCount === count;
    try {
      // A large camera photo goes as a smaller JPEG, unless the person asked for the original; anything else, or a failure,
      // goes as it is.
      // The shrinking code may not arrive (offline before it was cached, a page left on an older build after an update): the
      // file then goes as it is, as when shrinking fails.
      const prepared = original
        ? { blob: file, name, shrunk: false }
        : await import("./photo-upload").then((module) => module.preparePhoto(file, name), () => ({ blob: file, name, shrunk: false }));
      setAttachments((list) => list.map((item) => current(item)
        ? { ...item, name: prepared.name, size: prepared.blob.size, ...(prepared.shrunk ? { shrunk: { blob: prepared.blob, name: prepared.name, originalSize: file.size } } : {}) }
        : item));
      // A size the gateway refuses for sure is not sent at all; a photo is measured after it was shrunk.
      if (tooLargeToSend({ type: prepared.blob.type || file.type, name: prepared.name, size: prepared.blob.size })) {
        setAttachments((list) => list.map((item) => (current(item) ? { ...item, failed: "tooLarge" } : item)));
        return;
      }
      const response = await upload(prepared.blob, prepared.name);
      setAttachments((list) => list.map((item) => (current(item) ? { ...item, uploadId: response.uploadId } : item)));
    } catch (error) {
      const failed = uploadFailure(error instanceof TransportError ? error.status : undefined);
      setAttachments((list) => list.map((item) => (current(item) ? { ...item, failed } : item)));
    }
  }

  /** The smaller copy again: already made, so it goes up as it is. */
  async function sendShrunk(item: Attachment): Promise<void> {
    if (!item.shrunk) return;
    const { blob, name } = item.shrunk;
    let count = 0;
    change(item.key, (entry) => {
      count = (entry.sendCount ?? 0) + 1;
      return { ...entry, failed: undefined, uploadId: undefined, original: false, name, size: blob.size, sendCount: count };
    });
    try {
      const response = await upload(blob, name);
      change(item.key, (entry) => (entry.sendCount === count ? { ...entry, uploadId: response.uploadId } : entry));
    } catch (error) {
      const failed = uploadFailure(error instanceof TransportError ? error.status : undefined);
      change(item.key, (entry) => (entry.sendCount === count ? { ...entry, failed } : entry));
    }
  }

  return {
    attachments: all.filter(shown),
    setAttachments: (update) =>
      setAttachments((list) => [...list.filter((item) => !shown(item)), ...(typeof update === "function" ? update(list.filter(shown)) : update)]),
    attach,
    retry: (item) => {
      if (!item.file) return;
      if (item.original || !item.shrunk) void send(item.key, item.file, item.original ? item.file.name : item.name, item.original === true);
      else void sendShrunk(item);
    },
    sendOriginal: (item, on) => {
      if (!item.file || !item.shrunk) return;
      if (!on) {
        void sendShrunk(item);
        return;
      }
      // Over the limit the gateway would refuse it: the smaller copy stays, and the chip says why.
      if (item.shrunk.originalSize > REMOTE_LIMITS.uploadBytes) {
        change(item.key, (entry) => ({ ...entry, originalTooLarge: true }));
        return;
      }
      change(item.key, (entry) => ({ ...entry, original: true, originalTooLarge: false }));
      void send(item.key, item.file, item.file.name, true);
    },
    remove: (key) => setAttachments((list) => list.filter((entry) => entry.key !== key)),
    discardEdited: (keys) => setAttachments((list) => list.filter((item) => !item.forEdit || (keys !== undefined && !keys.includes(item.key)))),
    keepEdited: () =>
      setAttachments((list) =>
        list.some((item) => item.forEdit)
          ? [...list.filter((item) => item.forEdit).map(({ forEdit: _, ...item }) => item), ...list.filter((item) => !item.forEdit)]
          : list),
  };
}

export function AttachmentChipList({ chips }: { chips: AttachmentChips }): JSX.Element | null {
  if (chips.attachments.length === 0) return null;
  // Not a failure: the photo still goes, smaller. Said under the chips wherever they are (composer, quick capture).
  const keptSmall = chips.attachments.some((item) => item.originalTooLarge);
  return (
    <>
    <div class="composer-attachments">
      {chips.attachments.map((item) => (
        <div class={`attachment-chip${item.failed ? " is-failed" : ""}${item.previewUrl ? "" : " is-file"}`} key={item.key}>
          <span class="attachment-thumb">
            {item.previewUrl ? <img src={item.previewUrl} alt="" decoding="async" /> : <DocumentIcon size={16} />}
          </span>
          <span class="attachment-name">{item.name}</span>
          {item.size !== undefined ? <span class="attachment-size">{formatBytes(item.size, locale())}</span> : null}
          {item.shrunk && (item.uploadId || item.failed || item.originalTooLarge) ? (
            <button
              class={`attachment-original${item.original ? " is-on" : ""}`}
              type="button"
              aria-pressed={item.original === true}
              aria-label={t("originalPhoto.send")}
              onClick={() => chips.sendOriginal(item, !item.original)}
            >
              {t("originalPhoto.short")}
            </button>
          ) : null}
          {item.failed === "other" && item.file ? (
            <button class="attachment-remove attachment-retry" type="button" aria-label={t("remote.room.attachment.retry")} onClick={() => chips.retry(item)}>
              <Refresh />
            </button>
          ) : null}
          <button class="attachment-remove" type="button" aria-label={t("remote.room.attachment.remove")} onClick={() => chips.remove(item.key)}>
            <Xmark />
          </button>
        </div>
      ))}
    </div>
    {keptSmall ? <p class="attachment-note" role="status">{t("originalPhoto.tooLarge")}</p> : null}
    </>
  );
}

/** Why a file did not go up, for the line under the field; undefined while none failed. */
export function attachmentFailureText(attachments: readonly Attachment[]): string | undefined {
  const failed = attachments.find((item) => item.failed)?.failed;
  if (!failed) return undefined;
  return t(failed === "unsupported" ? "remote.room.attachment.unsupported" : failed === "tooLarge" ? "remote.room.attachment.tooLarge" : "remote.room.attachment.failed");
}
