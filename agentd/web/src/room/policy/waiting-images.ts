/**
 * The images a message that has not been sent yet will send, for its row in the room: the screenshots it carries and the
 * image files attached to its words (PickyScheduledMessagesPresentation.swift, `PickyScheduledRowImages`).
 */
import { attachedImageDisplayText, attachedImagePaths } from "../../../../src/domain/attached-image-paths";
import type { PickyScreenContextAttachment } from "../../../../src/protocol";
import { t } from "../i18n";

export interface WaitingImages {
  /** The row's words without the attached image paths; the files' names when it has no words. */
  text: string;
  screenContext?: PickyScreenContextAttachment;
  /** Image files attached to the words, in order. */
  attachedPaths: string[];
  /** How many images the message sends, also when a file is gone or the list predates `screenContext`. */
  count: number;
}

export function waitingImages(
  text: string,
  carried: { screenContext?: PickyScreenContextAttachment | undefined; attachedImagesCount?: number | undefined } = {},
): WaitingImages {
  const attached = attachedImagePaths(text);
  const screenshots = carried.screenContext?.screenshots.length ?? 0;
  return {
    text: attachedImageDisplayText(attached),
    ...(carried.screenContext ? { screenContext: carried.screenContext } : {}),
    attachedPaths: attached.imagePaths,
    count: Math.max(carried.attachedImagesCount ?? 0, screenshots) + attached.imagePaths.length,
  };
}

/** "이미지 2개", or nothing for a message without images. */
export function waitingImagesNote(count: number): string | undefined {
  if (count <= 0) return undefined;
  return count === 1 ? t("hud.scheduled.row.images.one", count) : t("hud.scheduled.row.images.other", count);
}
