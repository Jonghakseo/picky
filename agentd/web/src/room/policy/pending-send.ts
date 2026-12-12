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

export interface PendingImage {
  name: string;
  /** The composer chip's local preview (an object URL): the upload is on the Mac, the picture is still on the phone. */
  previewUrl: string;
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
 * The same text. With images the gateway adds their paths to the draft (`submissionText` in gateway/submission-text.ts):
 * after it, or before it when the draft starts with `!` so the paths never become shell arguments.
 */
function sameText(sent: PendingSend, candidate: string | undefined): boolean {
  if (candidate === undefined) return false;
  const want = normalizedText(sent.text);
  const got = normalizedText(candidate);
  return got === want || (sent.images.length > 0 && (got.startsWith(want) || got.endsWith(`\n${want}`)));
}

/**
 * The row in the conversation that is this send, as a key (`m:` a message id, `q:` a queue key), or `undefined`. Keys in
 * `taken` belong to an earlier send of the same words and are passed over.
 */
export function deliveredRow(sent: PendingSend, target: PendingTarget, taken: ReadonlySet<string> = new Set()): string | undefined {
  for (const message of target.messages ?? []) {
    const key = `m:${message.id}`;
    if (message.kind === "user_text" && !sent.knownMessageIds.has(message.id) && !taken.has(key) && sameText(sent, message.text)) return key;
  }
  for (const message of target.mainMessages ?? []) {
    const key = `m:${message.id}`;
    if (message.role === "user" && !sent.knownMessageIds.has(message.id) && !taken.has(key) && sameText(sent, message.text)) return key;
  }
  for (const item of target.queued ?? []) {
    const key = `q:${queueKey(item)}`;
    if (!sent.knownQueueKeys.has(queueKey(item)) && !taken.has(key) && sameText(sent, queueItemText(item))) return key;
  }
  return undefined;
}

/** The conversation now shows this send itself. */
export function isDelivered(sent: PendingSend, target: PendingTarget): boolean {
  return deliveredRow(sent, target) !== undefined;
}

/**
 * The bubbles still to draw: not handed over, and not accepted so long ago that their row is not coming. Oldest first, a
 * row hands over one bubble only, so the same words sent twice keep the second bubble until its own row arrives.
 */
export function visiblePendingSends(sends: readonly PendingSend[], target: PendingTarget, nowMs: number): PendingSend[] {
  const taken = new Set<string>();
  return sends.filter((sent) => {
    const row = deliveredRow(sent, target, taken);
    if (row !== undefined) {
      taken.add(row);
      return false;
    }
    return sent.acceptedAt === undefined || nowMs - sent.acceptedAt < ACCEPTED_LINGER_MS;
  });
}

/**
 * The bubbles to keep once the conversation has caught up, for the room's state. Like `visiblePendingSends`, and the rows
 * that took a bubble become rows the remaining ones already knew, so the second "계속" never takes the first one's row
 * after the first bubble is gone. Returns `sends` itself when nothing changed.
 */
export function settlePendingSends(sends: readonly PendingSend[], target: PendingTarget, nowMs: number): readonly PendingSend[] {
  const taken = new Set<string>();
  const kept: PendingSend[] = [];
  for (const sent of sends) {
    const row = deliveredRow(sent, target, taken);
    if (row !== undefined) taken.add(row);
    else if (sent.acceptedAt === undefined || nowMs - sent.acceptedAt < ACCEPTED_LINGER_MS) kept.push(sent);
  }
  if (kept.length === sends.length) return sends;
  if (taken.size === 0) return kept;
  const messageIds = [...taken].filter((key) => key.startsWith("m:")).map((key) => key.slice(2));
  const queueKeys = [...taken].filter((key) => key.startsWith("q:")).map((key) => key.slice(2));
  return kept.map((sent) => ({
    ...sent,
    knownMessageIds: new Set([...sent.knownMessageIds, ...messageIds]),
    knownQueueKeys: new Set([...sent.knownQueueKeys, ...queueKeys]),
  }));
}
