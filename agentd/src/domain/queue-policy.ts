import type { PickyContextPacket, PickyQueueItem, PickyScreenContextAttachment } from "../protocol.js";
import type { PickyGithubActivityReference } from "../protocol-github-activity.js";
import type { PickyInboxItemReference } from "../protocol-inbox-item.js";
import type { PickyReplyReference } from "../protocol-reply-reference.js";

export interface PendingQueueDeliveryIdentity {
  id: string;
  text: string;
  /**
   * Runtime queue text when Pi queued a built prompt envelope rather than the raw user text.
   * Internal to agentd: it is only used to recognize this delivery inside a runtime queue
   * snapshot, never projected to the app.
   */
  queueText?: string;
  /** Number of structured screenshots submitted with this delivery. Display evidence only. */
  attachedImagesCount?: number;
  /** The screenshots and details this delivery sends: shown on its waiting row, then recorded on its user bubble. Never queued. */
  screenContext?: PickyScreenContextAttachment;
}

export interface MaterializedQueueDeliveryIdentity extends PendingQueueDeliveryIdentity {
  kind: "steering" | "followUp";
}

export interface PendingQueueDelivery extends MaterializedQueueDeliveryIdentity {
  originatedBy: "user" | "main_agent";
  /** The inbox item this delivery was written about, recorded on its user bubble. Never queued. */
  inboxItem?: PickyInboxItemReference;
  /** The pull request activity this delivery handed over, recorded on its user bubble. Never queued. */
  githubActivity?: PickyGithubActivityReference;
  /** The earlier message this delivery replies to, recorded on its user bubble. Never queued. */
  replyTo?: PickyReplyReference;
  visualDslLeaseId?: string;
  /** What the sender gave, kept in memory so the delivery can be sent again after a turn was stopped for a newer message. Never queued or stored. */
  resend?: { context?: PickyContextPacket; visualDslEnabled: boolean };
}

/** What a delivery was sent with, recorded on its user bubble once the model takes it. */
export type DeliveryReferences = Pick<PendingQueueDelivery, "attachedImagesCount" | "screenContext" | "inboxItem" | "githubActivity" | "replyTo">;

export function deliveryReferences(entry: PendingQueueDelivery): DeliveryReferences {
  return { attachedImagesCount: entry.attachedImagesCount, screenContext: entry.screenContext, inboxItem: entry.inboxItem, githubActivity: entry.githubActivity, replyTo: entry.replyTo };
}

export function resendInputs(context: PickyContextPacket | undefined, visualDslEnabled: boolean): NonNullable<PendingQueueDelivery["resend"]> {
  return context ? { context, visualDslEnabled } : { visualDslEnabled };
}

/** One queued steer taken back out of the runtime queue, as it has to be sent again. */
export interface QueuedInputResend {
  /** The queue item id it had. A message sent again gets a new one. */
  id?: string;
  text: string;
  context?: PickyContextPacket;
  visualDslEnabled: boolean;
}

export function queueSubmissionSummary(isCompacting: boolean | undefined, fallback: string): string {
  return isCompacting ? "Compacting session…" : fallback;
}

/**
 * Positions in each runtime queue that are still waiting to be delivered, i.e. the entries the
 * projection shows. An entry whose user bubble was already recorded stays in Pi's queue snapshot
 * for a moment; it is hidden here so projected items and runtime positions describe the same
 * messages. Addressing a queue entry by position (per-item edits) has to use these indices.
 */
export function visibleQueueEntryIndices<T extends MaterializedQueueDeliveryIdentity>(
  queues: { steering: readonly string[]; followUp: readonly string[] },
  pendingDeliveries: readonly T[],
  materializedDeliveries: readonly T[],
): { steering: number[]; followUp: number[]; remainingMaterialized: T[] } {
  const pendingCounts = new Map<string, number>();
  for (const delivery of pendingDeliveries) {
    const key = `${delivery.kind}\u0000${delivery.text}`;
    pendingCounts.set(key, (pendingCounts.get(key) ?? 0) + 1);
  }

  const remainingMaterialized = [...materializedDeliveries];
  const keepForKind = (kind: T["kind"], texts: readonly string[]): number[] => {
    const result: number[] = [];
    for (const [index, text] of texts.entries()) {
      const key = `${kind}\u0000${text}`;
      const pendingCount = pendingCounts.get(key) ?? 0;
      if (pendingCount > 0) {
        pendingCounts.set(key, pendingCount - 1);
        result.push(index);
        continue;
      }

      const materializedIndex = remainingMaterialized.findIndex((entry) => entry.kind === kind && entry.text === text);
      if (materializedIndex >= 0) {
        remainingMaterialized.splice(materializedIndex, 1);
      } else {
        result.push(index);
      }
    }
    return result;
  };

  return {
    steering: keepForKind("steering", queues.steering),
    followUp: keepForKind("followUp", queues.followUp),
    remainingMaterialized,
  };
}

export function dropAlreadyMaterializedQueueEntries<T extends MaterializedQueueDeliveryIdentity>(
  queues: { steering: readonly string[]; followUp: readonly string[] },
  pendingDeliveries: readonly T[],
  materializedDeliveries: readonly T[],
): { queues: { steering: string[]; followUp: string[] }; remainingMaterialized: T[] } {
  const visible = visibleQueueEntryIndices(queues, pendingDeliveries, materializedDeliveries);
  return {
    queues: {
      steering: visible.steering.map((index) => queues.steering[index]!),
      followUp: visible.followUp.map((index) => queues.followUp[index]!),
    },
    remainingMaterialized: visible.remainingMaterialized,
  };
}

/**
 * The steers still waiting in the runtime queue, in queue order, each with what its sender gave. Read in the same tick that
 * takes them out of the queue, so a steer is in the result exactly when the model has not been given it. An entry without a
 * delivery record (queued before a restart, or by an extension) keeps its text only.
 */
export function queuedSteersToResend(
  steering: readonly string[],
  pendingDeliveries: readonly PendingQueueDelivery[],
  materializedDeliveries: readonly MaterializedQueueDeliveryIdentity[],
): QueuedInputResend[] {
  const visible = visibleQueueEntryIndices({ steering, followUp: [] }, pendingDeliveries, materializedDeliveries);
  const unmatched = pendingDeliveries.filter((entry) => entry.kind === "steering");
  return visible.steering.map((index) => {
    const queueText = steering[index]!;
    const position = unmatched.findIndex((entry) => (entry.queueText ?? entry.text) === queueText || queueTextMatchesUserText(queueText, entry.text));
    if (position < 0) return { text: extractPickyPromptUserInstruction(queueText) ?? queueText, visualDslEnabled: false };
    const [entry] = unmatched.splice(position, 1);
    return { id: entry!.id, text: entry!.text, ...(entry!.resend?.context ? { context: entry!.resend.context } : {}), visualDslEnabled: entry!.resend?.visualDslEnabled === true };
  });
}

export function matchPreviousQueueItems(
  nextTexts: readonly string[],
  previous: readonly PickyQueueItem[] | undefined = [],
): { matched: Array<PickyQueueItem | undefined>; usedPreviousIndexes: Set<number> } {
  const matched: Array<PickyQueueItem | undefined> = Array(nextTexts.length).fill(undefined);
  const usedPreviousIndexes = new Set<number>();

  if (nextTexts.length > previous.length) {
    let searchStart = 0;
    for (let nextIndex = 0; nextIndex < nextTexts.length; nextIndex += 1) {
      const previousIndex = previous.findIndex((item, index) => index >= searchStart && !usedPreviousIndexes.has(index) && item.text === nextTexts[nextIndex]);
      if (previousIndex < 0) continue;
      matched[nextIndex] = previous[previousIndex];
      usedPreviousIndexes.add(previousIndex);
      searchStart = previousIndex + 1;
    }
  } else {
    let searchEnd = previous.length - 1;
    for (let nextIndex = nextTexts.length - 1; nextIndex >= 0; nextIndex -= 1) {
      let previousIndex = -1;
      for (let index = searchEnd; index >= 0; index -= 1) {
        if (!usedPreviousIndexes.has(index) && previous[index]?.text === nextTexts[nextIndex]) {
          previousIndex = index;
          break;
        }
      }
      if (previousIndex < 0) continue;
      matched[nextIndex] = previous[previousIndex];
      usedPreviousIndexes.add(previousIndex);
      searchEnd = previousIndex - 1;
    }
  }

  return { matched, usedPreviousIndexes };
}

export function queueItems(
  items: readonly string[],
  enqueuedAt: string,
  previous: readonly PickyQueueItem[] | undefined = [],
  pendingDeliveries: readonly PendingQueueDeliveryIdentity[] = [],
  makeId: () => string,
): PickyQueueItem[] {
  const { matched } = matchPreviousQueueItems(items, previous);
  const previousIds = new Set(matched.flatMap((item) => item?.id ? [item.id] : []));
  const pendingByText = new Map<string, PendingQueueDeliveryIdentity[]>();
  for (const delivery of pendingDeliveries) {
    if (previousIds.has(delivery.id)) continue;
    // A screen-attached submission reaches Pi as a built prompt envelope, so the runtime queue
    // snapshot carries that text instead of the raw instruction.
    const runtimeText = delivery.queueText ?? delivery.text;
    const entries = pendingByText.get(runtimeText) ?? [];
    entries.push(delivery);
    pendingByText.set(runtimeText, entries);
  }
  return items.map((text, index) => {
    const previousItem = matched[index];
    if (previousItem) return previousItem;
    const pending = pendingByText.get(text)?.shift();
    return {
      id: pending?.id ?? makeId(),
      text,
      // Picky tracks the raw instruction on the pending delivery, so prefer it over re-parsing
      // the envelope the runtime queued.
      displayText: pending?.text ?? queueItemDisplayText(text),
      enqueuedAt,
      ...(pending?.attachedImagesCount === undefined ? {} : { attachedImagesCount: pending.attachedImagesCount }),
      ...(pending?.screenContext ? { screenContext: pending.screenContext } : {}),
    };
  });
}

/**
 * The instruction a queued entry should show. Picky prompt envelopes carry boilerplate and
 * captured context around the user's text; everything else is already the user's text.
 */
export function queueItemDisplayText(text: string): string {
  return extractPickyPromptUserInstruction(text) ?? text;
}

export function sameQueueItems(left: readonly PickyQueueItem[], right: readonly PickyQueueItem[]): boolean {
  return left.length === right.length && left.every((item, index) => (
    item.id === right[index]?.id
    && item.text === right[index]?.text
    && item.displayText === right[index]?.displayText
    && item.enqueuedAt === right[index]?.enqueuedAt
    && item.attachedImagesCount === right[index]?.attachedImagesCount
    && sameScreenContext(item.screenContext, right[index]?.screenContext)
  ));
}

function sameScreenContext(left: PickyScreenContextAttachment | undefined, right: PickyScreenContextAttachment | undefined): boolean {
  return left === right || JSON.stringify(left) === JSON.stringify(right);
}

/**
 * Compute queue entries that exist in the previous combined queue (steers + follow-ups) but not in
 * the new runtime string snapshot, accounting for duplicate text occurrences. Returning the full
 * previous queue item preserves the Picky delivery id so duplicate texts can be drained one by one.
 */
export function diffQueueRemovedItems(
  previousSteers: readonly PickyQueueItem[],
  previousFollowUps: readonly PickyQueueItem[],
  nextSteers: readonly string[],
  nextFollowUps: readonly string[],
): PickyQueueItem[] {
  const { usedPreviousIndexes: usedSteers } = matchPreviousQueueItems(nextSteers, previousSteers);
  const { usedPreviousIndexes: usedFollowUps } = matchPreviousQueueItems(nextFollowUps, previousFollowUps);
  return [
    ...previousSteers.filter((_, index) => !usedSteers.has(index)),
    ...previousFollowUps.filter((_, index) => !usedFollowUps.has(index)),
  ];
}

/** The rows left once this delivery reached the agent; undefined when it has none. */
export function withoutDelivery(items: readonly PickyQueueItem[], delivery: PendingQueueDeliveryIdentity): PickyQueueItem[] | undefined {
  const indexById = items.findIndex((item) => item.id === delivery.id);
  const index = indexById >= 0 ? indexById : items.findIndex((item) => queueTextMatchesUserText(item.text, delivery.text));
  return index < 0 ? undefined : items.filter((_, position) => position !== index);
}

export function queueTextMatchesUserText(queueText: string, userText: string): boolean {
  return queueText === userText || extractPickyPromptUserInstruction(queueText) === userText;
}

/**
 * Extract the raw user instruction from a Picky steering/follow-up prompt envelope so queue
 * entries materialized from prompt text can be matched back to the original user input.
 */
export function extractPickyPromptUserInstruction(text: string): string | undefined {
  const envelopes: Array<{ parent: string; userSection: string }> = [
    { parent: "# Picky steering message", userSection: "## User steering instruction" },
    { parent: "# Picky follow-up", userSection: "## User follow-up" },
  ];
  const envelope = envelopes.find((candidate) => text.includes(candidate.parent));
  if (!envelope) return undefined;
  const headingIndex = text.indexOf(envelope.userSection);
  if (headingIndex < 0) return undefined;

  const body = text.slice(headingIndex + envelope.userSection.length);
  const lines = body.split("\n");
  const extracted: string[] = [];
  let hasStarted = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!hasStarted && trimmed.length === 0) continue;
    if (hasStarted && trimmed.startsWith("## ")) break;
    hasStarted = true;
    extracted.push(line);
  }

  if (extracted[0]?.trim().startsWith("- Source:")) {
    extracted.shift();
    if (extracted[0]?.trim().startsWith("- Channel:")) extracted.shift();
    if (extracted[0]?.trim().length === 0) extracted.shift();
  }

  const result = extracted.join("\n").trim();
  return result.length > 0 ? result : undefined;
}
