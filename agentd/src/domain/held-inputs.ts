import type { PickyContextPacket, PickyHeldInput, PickyQueueItem } from "../protocol.js";
import { queueItemDisplayText, type PendingQueueDelivery } from "./queue-policy.js";

/** What a held input is sent again with: what its sender gave. Kept in memory only, like `PendingQueueDelivery.resend`. */
export interface HeldInputResend {
  context?: PickyContextPacket;
  visualDslEnabled: boolean;
}

export interface HeldQueuedInput {
  held: PickyHeldInput;
  resend?: HeldInputResend;
}

/**
 * The queued inputs a stop sets aside instead of discarding, in the order they were queued, or `undefined` when none of them
 * carries screen images. Then the stop discards the queue as before, and the app has already put their words in the composer,
 * which holds text only. One image is enough to hold them all: putting the plain ones in the composer and the rest here would
 * lose the order between them.
 */
export function queuedInputsToHold(
  queues: { steering: readonly PickyQueueItem[]; followUp: readonly PickyQueueItem[] },
  pendingDeliveries: readonly PendingQueueDelivery[],
  heldAt: string,
  makeId: () => string,
): HeldQueuedInput[] | undefined {
  const entries = [
    ...queues.steering.map((item) => ({ item, kind: "steering" as const })),
    ...queues.followUp.map((item) => ({ item, kind: "followUp" as const })),
  ].map(({ item, kind }, order) => {
    const delivery = item.id ? pendingDeliveries.find((entry) => entry.id === item.id) : undefined;
    return { item, kind, order, delivery, images: delivery?.attachedImagesCount ?? item.attachedImagesCount ?? 0 };
  });
  if (!entries.some((entry) => entry.images > 0)) return undefined;
  // The app lists queued inputs by when they were queued, steers and follow-ups together; held inputs keep that order.
  entries.sort((left, right) => left.item.enqueuedAt.localeCompare(right.item.enqueuedAt) || left.order - right.order);
  return entries.map(({ item, kind, delivery, images }) => ({
    held: {
      id: item.id ?? makeId(),
      kind,
      text: delivery?.text ?? item.displayText ?? queueItemDisplayText(item.text),
      enqueuedAt: item.enqueuedAt,
      heldAt,
      ...(images > 0 ? { attachedImagesCount: images } : {}),
      ...(delivery?.screenContext ? { screenContext: delivery.screenContext } : {}),
    },
    ...(delivery?.resend ? { resend: delivery.resend } : {}),
  }));
}

/**
 * What a held input is sent with. The sender's own context when this daemon still has it; after a restart, a context rebuilt
 * from the screenshots the held input names, so its images still reach the model once. That rebuilt context lacks what only
 * the original packet had (cursor, ink, inbox item, reply).
 */
export function heldInputResend(held: PickyHeldInput, stashed: HeldInputResend | undefined): HeldInputResend {
  if (stashed) return stashed;
  const screen = held.screenContext;
  if (!screen || screen.screenshots.length === 0) return { visualDslEnabled: false };
  return {
    visualDslEnabled: false,
    context: {
      id: `context-held-${held.id}`,
      source: "text-follow-up",
      capturedAt: screen.capturedAt ?? held.heldAt,
      ...(screen.appName ? { activeApp: { name: screen.appName } } : {}),
      ...(screen.windowTitle ? { activeWindow: { title: screen.windowTitle } } : {}),
      ...(screen.url ? { browser: { url: screen.url } } : {}),
      ...(screen.selectedText ? { selectedText: screen.selectedText } : {}),
      screenshots: screen.screenshots.map((shot, index) => ({
        id: `shot-${index + 1}`,
        label: shot.label ?? `Screen ${index + 1}`,
        path: shot.path,
        ...(shot.widthInPixels ? { screenshotWidthInPixels: shot.widthInPixels } : {}),
        ...(shot.heightInPixels ? { screenshotHeightInPixels: shot.heightInPixels } : {}),
        ...(shot.isCursorScreen ? { isCursorScreen: true } : {}),
      })),
      inkMarks: [],
      warnings: [],
    },
  };
}
