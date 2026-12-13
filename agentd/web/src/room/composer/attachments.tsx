/**
 * The paperclip's files as chips: each picked or shared file is shrunk when it is a large photo, checked against its kind's
 * limit, and uploaded to the gateway; a failed upload keeps its file for "Retry". The room's composer and the quick capture
 * sheet (screens/InboxAddSheet.tsx) use the same chips, so a file behaves the same in both.
 */
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import type { RemoteUploadResponse } from "../../../../src/remote/protocol";
import { formatBytes } from "../../app/format";
import { TransportError } from "../../app/transport";
import { DocumentIcon } from "../../ui/icons";
import { locale, t } from "../i18n";
import { Refresh, Xmark } from "../icons";
import { isImageFile, tooLargeToSend, uploadFailure, type AttachmentFailure } from "../policy/attachment";
import { browserImageCodec, prepareUploadImage } from "../policy/upload-image";

export interface Attachment {
  /** Local key before the upload finishes. */
  key: string;
  name: string;
  uploadId?: string;
  /** The chip's picture; none for a PDF or a text file, which shows a document mark. */
  previewUrl?: string;
  /** Bytes sent: the shrunk copy's size when the phone made one (`policy/upload-image.ts`). */
  size?: number;
  failed?: AttachmentFailure | undefined;
  /** Kept so a failed upload can be tried again (a shared file has no other copy on the phone). */
  file?: File;
}

export interface AttachmentChips {
  attachments: Attachment[];
  setAttachments: (update: Attachment[] | ((list: Attachment[]) => Attachment[])) => void;
  attach: (files: ArrayLike<{ file: File; name: string }>) => Promise<void>;
  /** One chip's upload again (its "Retry"). */
  retry: (item: Attachment) => void;
  remove: (key: string) => void;
}

export function useAttachmentChips(upload: (file: Blob, name: string) => Promise<RemoteUploadResponse>): AttachmentChips {
  const [attachments, setAttachments] = useState<Attachment[]>([]);

  async function attach(files: ArrayLike<{ file: File; name: string }>): Promise<void> {
    for (const { file, name } of Array.from(files)) {
      const key = `${name}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const previewUrl = isImageFile(file) ? URL.createObjectURL(file) : undefined;
      setAttachments((list) => [...list, { key, name, previewUrl, file }]);
      await send(key, file, name);
    }
  }

  /** One chip's upload; a failed one can be tried again from its chip while the file is still here. */
  async function send(key: string, file: File, name: string): Promise<void> {
    setAttachments((list) => list.map((item) => (item.key === key ? { ...item, failed: undefined } : item)));
    try {
      // A large camera photo goes as a smaller JPEG; anything else, or a failure, as it is.
      const prepared = await prepareUploadImage(file, name, browserImageCodec());
      setAttachments((list) => list.map((item) => (item.key === key ? { ...item, name: prepared.name, size: prepared.blob.size } : item)));
      // A size the gateway refuses for sure is not sent at all; a photo is measured after it was shrunk.
      if (tooLargeToSend({ type: prepared.blob.type || file.type, name: prepared.name, size: prepared.blob.size })) {
        setAttachments((list) => list.map((item) => (item.key === key ? { ...item, failed: "tooLarge" } : item)));
        return;
      }
      const response = await upload(prepared.blob, prepared.name);
      setAttachments((list) => list.map((item) => (item.key === key ? { ...item, uploadId: response.uploadId } : item)));
    } catch (error) {
      const failed = uploadFailure(error instanceof TransportError ? error.status : undefined);
      setAttachments((list) => list.map((item) => (item.key === key ? { ...item, failed } : item)));
    }
  }

  return {
    attachments,
    setAttachments,
    attach,
    retry: (item) => {
      if (item.file) void send(item.key, item.file, item.name);
    },
    remove: (key) => setAttachments((list) => list.filter((entry) => entry.key !== key)),
  };
}

export function AttachmentChipList({ chips }: { chips: AttachmentChips }): JSX.Element | null {
  if (chips.attachments.length === 0) return null;
  return (
    <div class="composer-attachments">
      {chips.attachments.map((item) => (
        <div class={`attachment-chip${item.failed ? " is-failed" : ""}${item.previewUrl ? "" : " is-file"}`} key={item.key}>
          <span class="attachment-thumb">
            {item.previewUrl ? <img src={item.previewUrl} alt="" decoding="async" /> : <DocumentIcon size={16} />}
          </span>
          <span class="attachment-name">{item.name}</span>
          {item.size !== undefined ? <span class="attachment-size">{formatBytes(item.size, locale())}</span> : null}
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
  );
}

/** Why a file did not go up, for the line under the field; undefined while none failed. */
export function attachmentFailureText(attachments: readonly Attachment[]): string | undefined {
  const failed = attachments.find((item) => item.failed)?.failed;
  if (!failed) return undefined;
  return t(failed === "unsupported" ? "remote.room.attachment.unsupported" : failed === "tooLarge" ? "remote.room.attachment.tooLarge" : "remote.room.attachment.failed");
}
