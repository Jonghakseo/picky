/**
 * What a phone already holds of a room, told to the gateway as content digests, so a snapshot carries only the rest.
 *
 * The phone keeps its rooms on the device (`web/phone/src/app/offline-cache.ts`). When the gateway cannot resume it from the
 * frames it kept (`gateway/room-backlog.ts`: another epoch after a Pickle's daemon restarted, a gateway that restarted,
 * frames trimmed away), the phone sends `room.open.known`: its message count, a digest per block of
 * `MESSAGE_BLOCK` messages, and a digest of each large collection. The gateway sends the messages after the leading
 * blocks that match and leaves out the collections that match (`session.snapshot.kept`); the phone checks the digests
 * of what it keeps before it uses them, and asks for a whole snapshot when they differ.
 *
 * Digests of content rather than a time: a message already sent can change (an answered question, a cancellation) or go
 * (a rewind), which a "messages after this time" request would miss. Most changes land at the end of a conversation, so
 * the leading blocks still match and the snapshot carries the last block or two.
 *
 * Shared by the gateway and the PWA, which must compute the same digests: plain TypeScript, no Node or DOM API.
 */
import type { PickyAgentSession, PickySessionMessage } from "../protocol.js";

/** Messages per digest. A change resends at most the block it lands in and everything after it. */
export const MESSAGE_BLOCK = 32;
/** The most blocks a phone describes (64k messages); a longer room is described from its start up to this. */
export const MAX_KNOWN_BLOCKS = 2_048;

/** Collections that can be large and change rarely; the smaller sections always travel with a snapshot. */
export const KEPT_FIELDS = ["subagentRuns", "asyncTasks", "completionTickets", "asyncControl", "artifacts", "changedFiles"] as const;
export type KeptField = (typeof KEPT_FIELDS)[number];

/** What a phone holds of a room: `count` messages in blocks, and the large collections. */
export interface RoomKnown {
  count: number;
  blocks: string[];
  fields: Partial<Record<KeptField, string>>;
}

/** What a snapshot left out because the phone said it holds it: the first `messages.count` messages and these fields. */
export interface RoomKept {
  messages: { count: number; digest: string };
  fields: Partial<Record<KeptField, string>>;
}

/** 53-bit string hash (cyrb53): fast, stable across engines, and wide enough that a match is the same content. */
function hash53(text: string): number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** A message object does not change once received (the reducer replaces it), so its digest is worked out once. */
const messageDigests = new WeakMap<object, string>();

export function messageDigest(message: PickySessionMessage): string {
  let digest = messageDigests.get(message);
  if (digest === undefined) {
    digest = hash53(JSON.stringify(message)).toString(36);
    messageDigests.set(message, digest);
  }
  return digest;
}

/** One digest for `messages[start, end)`. */
function rangeDigest(messages: readonly PickySessionMessage[], start: number, end: number): string {
  const parts: string[] = [];
  for (let index = start; index < end; index += 1) parts.push(messageDigest(messages[index]));
  return hash53(`${end - start}:${parts.join(",")}`).toString(36);
}

/** The digest of the first `count` messages, which the phone checks before it keeps them. */
export function prefixDigest(messages: readonly PickySessionMessage[], count: number): string {
  return rangeDigest(messages, 0, Math.min(count, messages.length));
}

export function valueDigest(value: unknown): string {
  return hash53(JSON.stringify(value) ?? "undefined").toString(36);
}

/** What the phone tells the gateway it holds. */
export function knownOf(session: Pick<PickyAgentSession, KeptField | "messages">): RoomKnown {
  const messages = session.messages ?? [];
  const count = Math.min(messages.length, MAX_KNOWN_BLOCKS * MESSAGE_BLOCK);
  const blocks: string[] = [];
  for (let start = 0; start < count; start += MESSAGE_BLOCK) blocks.push(rangeDigest(messages, start, Math.min(start + MESSAGE_BLOCK, count)));
  const fields: RoomKnown["fields"] = {};
  for (const field of KEPT_FIELDS) {
    if (session[field] !== undefined) fields[field] = valueDigest(session[field]);
  }
  return { count, blocks, fields };
}

/**
 * The snapshot for a phone that holds `known`: the messages after the leading blocks it holds as they are, and the
 * session without the collections it holds. `kept` is undefined when nothing matched: a whole snapshot.
 */
export function snapshotAgainst(session: PickyAgentSession, known: RoomKnown): { projection: PickyAgentSession; kept?: RoomKept } {
  const messages = session.messages ?? [];
  let count = 0;
  for (let block = 0; block < known.blocks.length; block += 1) {
    const start = block * MESSAGE_BLOCK;
    const end = Math.min(start + MESSAGE_BLOCK, known.count);
    if (end <= start || end > messages.length || rangeDigest(messages, start, end) !== known.blocks[block]) break;
    count = end;
  }
  const projection: PickyAgentSession = { ...session, messages: messages.slice(count) };
  const fields: RoomKept["fields"] = {};
  for (const field of KEPT_FIELDS) {
    const held = known.fields[field];
    if (held === undefined || session[field] === undefined) continue;
    if (valueDigest(session[field]) !== held) continue;
    fields[field] = held;
    delete (projection as Partial<PickyAgentSession>)[field];
  }
  if (count === 0 && Object.keys(fields).length === 0) return { projection: session };
  return { projection, kept: { messages: { count, digest: prefixDigest(messages, count) }, fields } };
}

/**
 * The whole session from a snapshot that left out what the phone holds (`held`), or undefined when what the phone holds
 * is not what the snapshot assumed: the phone then asks for a whole snapshot.
 */
export function mergeKept(held: PickyAgentSession | undefined, projection: PickyAgentSession, kept: RoomKept): PickyAgentSession | undefined {
  if (!held) return undefined;
  const messages = held.messages ?? [];
  if (messages.length < kept.messages.count || prefixDigest(messages, kept.messages.count) !== kept.messages.digest) return undefined;
  const merged: PickyAgentSession = { ...projection, messages: [...messages.slice(0, kept.messages.count), ...(projection.messages ?? [])] };
  for (const field of KEPT_FIELDS) {
    const digest = kept.fields[field];
    if (digest === undefined) continue;
    const value = held[field];
    if (value === undefined || valueDigest(value) !== digest) return undefined;
    (merged as Record<KeptField, unknown>)[field] = value;
  }
  return merged;
}
