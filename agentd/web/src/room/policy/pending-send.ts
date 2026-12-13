/**
 * The bubble a send shows before the Mac has it: the HUD's optimistic message, on the phone.
 *
 * Swift sources: `PickyComposerOptimisticMessage`, `PickyComposerOptimisticMessageVisibility` and
 * `acceptOptimisticMessage` (Picky/Sessions/PickySessionComposerDraftController.swift), and the choice of sends that get
 * one (`PickyComposerAcknowledgementPolicy.acknowledgesOnlyAfterRunning`, Picky/HUD/Conversation/PickyComposerSender.swift).
 *
 * - The bubble shows the moment the text leaves the composer, dimmed with the "sending" clock, with the chosen images.
 * - It hands over to the conversation's own row as soon as that row exists: the journaled message, or the queued steer or
 *   follow-up the Pickle holds. Never both at once.
 * - Once the Mac accepted the send, a bubble whose row never appears (the daemon did not put the message in the thread)
 *   leaves after `ACCEPTED_LINGER_MS`, as on the Mac.
 * - A refused send drops the bubble; the composer puts the text and images back and says why (policy/send-failure.ts).
 * - `!` shell commands and slash commands get no bubble: the Pickle writes their receipt itself once they run. Timed
 *   messages get none either: the scheduled row is theirs.
 *
 * One difference from the Mac. The Mac matches its bubble to a journaled message by text and by time (sent at or after the
 * bubble, within a second), on one machine's clock. The phone's clock is not the Mac's, so it matches by what is new
 * instead: a message or queue item that was not there when the text went out, with the same text. Messages carry no
 * command id, so the id cannot be what matches them.
 */
import type { PickyQueueItem, PickySessionMessage } from "../../../../src/protocol";
import type { RemoteMainMessage } from "../../../../src/remote/protocol";
import { effectiveBashMode, queueItemText } from "./composer";

/** `acceptedOptimisticLinger` in PickySessionComposerDraftController.swift. */
export const ACCEPTED_LINGER_MS = 5_000;

/** An attachment that went with a send. */
export interface PendingImage {
  name: string;
  /**
   * The composer chip's local preview (an object URL): the upload is on the Mac, the picture is still on the phone.
   * None for a PDF or a text file, which the bubble names instead.
   */
  previewUrl?: string;
}

export interface PendingSend {
  /** Local only; the bubble's key. */
  id: string;
  /** The draft as sent, without the attachment paths the gateway adds. */
  text: string;
  images: readonly PendingImage[];
  /** What the room held when the text went out: only something not in here can be this send. */
  knownMessageIds: ReadonlySet<string>;
  knownQueueKeys: ReadonlySet<string>;
  /** When the Mac accepted it (phone clock). */
  acceptedAt?: number;
  /**
   * The queued steer or follow-up this send became. The bubble is no longer drawn (the queued row is), but it holds on to
   * that row, and then to the message the row turns into, so a later send of the same words never takes either.
   */
  queuedAs?: string;
  /** When `queuedAs` left the queue with no message of its own yet (phone clock). */
  queueLeftAt?: number;
}

/** What a room holds that a send can turn into. A Pickle room has all three; the Picky room has messages only. */
export interface PendingTarget {
  messages?: readonly PickySessionMessage[];
  mainMessages?: readonly RemoteMainMessage[];
  queued?: readonly PickyQueueItem[];
}

/** Sends that show a bubble. In the Picky room `!` and `/` are plain text, so every send does. */
export function showsPendingBubble(text: string, imageCount: number, isMain: boolean): boolean {
  if (isMain) return true;
  if (effectiveBashMode(text, imageCount) !== "none") return false;
  if (/^\s*\/skill:/.test(text)) return true;
  // `isNonSkillSlashCommand` (agentd domain/slash-commands.ts, mirrored by the Mac).
  return !/^\s*\/[a-zA-Z][\w-]*(:[\w-]+)*(\s|$)/.test(text);
}

/** `PickyQueuedInputText.normalized`. */
export function normalizedText(text: string): string {
  return text.replace(/\r\n/g, "\n").trim();
}

function queueKey(item: PickyQueueItem): string {
  return item.id ?? `${item.enqueuedAt}\u0000${item.text}`;
}

/** Notes what the room holds now, for a send about to go out. */
export function pendingSend(id: string, text: string, images: readonly PendingImage[], target: PendingTarget): PendingSend {
  return {
    id,
    text,
    images,
    knownMessageIds: new Set([...(target.messages ?? []), ...(target.mainMessages ?? [])].map((message) => message.id)),
    knownQueueKeys: new Set((target.queued ?? []).map(queueKey)),
  };
}

/**
 * The same text. With attachments the gateway adds their paths to the draft (`submissionText` in gateway/submission-text.ts):
 * after it, or before it when the draft starts with `!` so the paths never become shell arguments.
 */
function sameText(sent: PendingSend, candidate: string | undefined): boolean {
  if (candidate === undefined) return false;
  const want = normalizedText(sent.text);
  const got = normalizedText(candidate);
  return got === want || (sent.images.length > 0 && (got.startsWith(want) || got.endsWith(`\n${want}`)));
}

function messageRow(sent: PendingSend, target: PendingTarget, taken: ReadonlySet<string>): string | undefined {
  for (const message of target.messages ?? []) {
    const key = `m:${message.id}`;
    if (message.kind === "user_text" && !sent.knownMessageIds.has(message.id) && !taken.has(key) && sameText(sent, message.text)) return key;
  }
  for (const message of target.mainMessages ?? []) {
    const key = `m:${message.id}`;
    if (message.role === "user" && !sent.knownMessageIds.has(message.id) && !taken.has(key) && sameText(sent, message.text)) return key;
  }
  return undefined;
}

function queueRow(sent: PendingSend, target: PendingTarget, taken: ReadonlySet<string>): string | undefined {
  for (const item of target.queued ?? []) {
    const key = `q:${queueKey(item)}`;
    if (!sent.knownQueueKeys.has(queueKey(item)) && !taken.has(key) && sameText(sent, queueItemText(item))) return key;
  }
  return undefined;
}

/**
 * The row in the conversation that is this send, as a key (`m:` a message id, `q:` a queue key), or `undefined`. Keys in
 * `taken` belong to an earlier send of the same words and are passed over.
 */
export function deliveredRow(sent: PendingSend, target: PendingTarget, taken: ReadonlySet<string> = new Set()): string | undefined {
  return messageRow(sent, target, taken) ?? queueRow(sent, target, taken);
}

/** The conversation now shows this send itself. */
export function isDelivered(sent: PendingSend, target: PendingTarget): boolean {
  return deliveredRow(sent, target) !== undefined;
}

export interface PendingReconciliation {
  /** What the room keeps: bubbles still to draw, and sends holding on to their queued row. `sends` itself when unchanged. */
  kept: readonly PendingSend[];
  /** The bubbles to draw. */
  visible: PendingSend[];
}

/**
 * Matches sends to rows, oldest first, one row per send, so the same words sent twice keep the second bubble until its
 * own row comes:
 *
 * - a journaled message ends the send;
 * - a queued row hides the bubble, and the send keeps that row, and after it the message the row turns into (when the
 *   queue item goes with no message, it waits `ACCEPTED_LINGER_MS` for one, then lets go);
 * - an accepted send with no row leaves after `ACCEPTED_LINGER_MS`.
 *
 * The rows taken become rows the remaining sends already knew.
 */
export function reconcilePendingSends(sends: readonly PendingSend[], target: PendingTarget, nowMs: number): PendingReconciliation {
  const taken = new Set<string>();
  const kept: PendingSend[] = [];
  const visible: PendingSend[] = [];
  let changed = false;
  for (const sent of sends) {
    const message = messageRow(sent, target, taken);
    if (message !== undefined) {
      taken.add(message);
      changed = true;
      continue;
    }
    if (sent.queuedAs !== undefined) {
      const stillQueued = (target.queued ?? []).some((item) => `q:${queueKey(item)}` === sent.queuedAs);
      if (stillQueued) {
        taken.add(sent.queuedAs);
        if (sent.queueLeftAt !== undefined) {
          kept.push({ ...sent, queueLeftAt: undefined });
          changed = true;
        } else kept.push(sent);
        continue;
      }
      const leftAt = sent.queueLeftAt ?? nowMs;
      if (nowMs - leftAt >= ACCEPTED_LINGER_MS) {
        changed = true;
        continue;
      }
      if (sent.queueLeftAt === undefined) {
        kept.push({ ...sent, queueLeftAt: leftAt });
        changed = true;
      } else kept.push(sent);
      continue;
    }
    const queued = queueRow(sent, target, taken);
    if (queued !== undefined) {
      taken.add(queued);
      kept.push({ ...sent, queuedAs: queued });
      changed = true;
      continue;
    }
    if (sent.acceptedAt !== undefined && nowMs - sent.acceptedAt >= ACCEPTED_LINGER_MS) {
      changed = true;
      continue;
    }
    kept.push(sent);
    visible.push(sent);
  }
  if (!changed) return { kept: sends, visible };
  const messageIds = [...taken].filter((key) => key.startsWith("m:")).map((key) => key.slice(2));
  const queueKeys = [...taken].filter((key) => key.startsWith("q:")).map((key) => key.slice(2));
  const known = (sent: PendingSend): PendingSend => ({
    ...sent,
    knownMessageIds: new Set([...sent.knownMessageIds, ...messageIds]),
    // Its own queued row stays its own: it must still find the row there to keep holding it.
    knownQueueKeys: new Set([...sent.knownQueueKeys, ...queueKeys.filter((key) => `q:${key}` !== sent.queuedAs)]),
  });
  const keptKnown = kept.map(known);
  return { kept: keptKnown, visible: keptKnown.filter((sent) => visible.some((shown) => shown.id === sent.id)) };
}

/** The bubbles still to draw (`reconcilePendingSends`). */
export function visiblePendingSends(sends: readonly PendingSend[], target: PendingTarget, nowMs: number): PendingSend[] {
  return reconcilePendingSends(sends, target, nowMs).visible;
}

/** What the room keeps (`reconcilePendingSends`). */
export function settlePendingSends(sends: readonly PendingSend[], target: PendingTarget, nowMs: number): readonly PendingSend[] {
  return reconcilePendingSends(sends, target, nowMs).kept;
}
