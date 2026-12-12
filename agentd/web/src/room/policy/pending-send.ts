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
 * The same text. With images the gateway appends their paths to the draft (`submissionText`), so the journaled text
 * starts with the draft instead of equalling it.
 */
function sameText(sent: PendingSend, candidate: string | undefined): boolean {
  if (candidate === undefined) return false;
  const want = normalizedText(sent.text);
  const got = normalizedText(candidate);
  return got === want || (sent.images.length > 0 && got.startsWith(want));
}

/** The conversation now shows this send itself. */
export function isDelivered(sent: PendingSend, target: PendingTarget): boolean {
  const journaled = (target.messages ?? []).some(
    (message) => message.kind === "user_text" && !sent.knownMessageIds.has(message.id) && sameText(sent, message.text),
  );
  if (journaled) return true;
  const answered = (target.mainMessages ?? []).some(
    (message) => message.role === "user" && !sent.knownMessageIds.has(message.id) && sameText(sent, message.text),
  );
  if (answered) return true;
  return (target.queued ?? []).some((item) => !sent.knownQueueKeys.has(queueKey(item)) && sameText(sent, queueItemText(item)));
}

/** The bubbles still to draw: not handed over, and not accepted so long ago that their row is not coming. */
export function visiblePendingSends(sends: readonly PendingSend[], target: PendingTarget, nowMs: number): PendingSend[] {
  return sends.filter(
    (sent) => !isDelivered(sent, target) && (sent.acceptedAt === undefined || nowMs - sent.acceptedAt < ACCEPTED_LINGER_MS),
  );
}
