/**
 * Search and the "needs answer" filter on the room list (docs/remote-pwa-plan.md "폰에서 바뀌는 것"). Phone only: the Mac
 * dock has neither, and with many Pickles and an archive of hundreds a phone needs a way to find one.
 *
 * Both only hide rooms. Order stays the gateway's dock order, as the room list decided (2026-10-06): a search result never
 * moves a room above another. Everything runs on the list the phone already holds; no query goes to the Mac, and only
 * what the list carries is searched (title, the one-line preview, the working folder), not conversations.
 */
import { MAIN_ROOM_ID } from "../../../src/remote/constants";
import type { RemoteDockGroup, RemoteRoom } from "../../../src/remote/protocol";
import { waitsForAnswer } from "./room-attention";
import { buildRoomSections } from "./room-sections";

export interface RoomFilter {
  /** What is typed in the search field, as typed. */
  query: string;
  /** The "needs answer" chip is on. */
  needsAnswer: boolean;
}

export const NO_FILTER: RoomFilter = { query: "", needsAnswer: false };

/**
 * The words to look for. While an input method is composing (Korean, Japanese), the last word is still being built
 * ("핔" on the way to "피클"), and matching it would flash an empty list at every keystroke; the search goes on with what
 * is settled until the composition ends.
 */
export function searchTerms(query: string, composing = false): string[] {
  const settled = composing ? query.slice(0, -1) : query;
  return fold(settled)
    .split(/\s+/)
    .filter((term) => term.length > 0);
}

/** Case and Unicode form never decide a match: "Picky" finds "picky", and a decomposed "피클" finds a composed one. */
function fold(text: string): string {
  return text.normalize("NFC").toLocaleLowerCase();
}

/** Every term appears in the title, the preview or the working folder. */
export function matchesSearch(room: Pick<RemoteRoom, "title" | "preview" | "cwd">, terms: readonly string[]): boolean {
  if (terms.length === 0) return true;
  const haystack = fold([room.title, room.preview ?? "", room.cwd ?? ""].join("\n"));
  return terms.every((term) => haystack.includes(term));
}

export interface FilteredRooms {
  /** Rooms the filter keeps that are not archived, in the list's order. */
  active: RemoteRoom[];
  /** Archived rooms the search found, in the list's order. Empty unless something is typed. */
  archived: RemoteRoom[];
}

/** Whether the list is narrowed at all: then the archive is searched too and groups show their matches open. */
export function isFiltering(filter: RoomFilter, terms: readonly string[]): boolean {
  return filter.needsAnswer || terms.length > 0;
}

/**
 * Hides what the filter leaves out and keeps the order of what remains. A search also looks in the archive, which is the
 * point on a list of hundreds; the "needs answer" chip never lists an archived room, which cannot wait for anything.
 */
export function filterRooms(rooms: readonly RemoteRoom[], filter: RoomFilter, terms: readonly string[]): FilteredRooms {
  const kept = rooms.filter((room) => (!filter.needsAnswer || waitsForAnswer(room)) && matchesSearch(room, terms));
  return {
    active: kept.filter((room) => !room.archived),
    archived: terms.length > 0 ? kept.filter((room) => room.archived) : [],
  };
}

/** The number on the "needs answer" chip: every room waiting, whatever is typed. */
export function needsAnswerCount(rooms: readonly RemoteRoom[]): number {
  return rooms.filter(waitsForAnswer).length;
}

/**
 * The quick switcher's rows (⌘K in the wide layout): the list's own search, in the order the list draws it (the Picky
 * room first, then the dock order folded into groups), and archived matches after, marked. With nothing typed it lists
 * every room that is not archived, so the arrows alone can walk the list.
 */
export function quickSwitchRooms(
  rooms: readonly RemoteRoom[],
  groups: readonly RemoteDockGroup[],
  query: string,
  composing = false,
): { room: RemoteRoom; archived: boolean }[] {
  const terms = searchTerms(query, composing);
  const ordered = [...rooms.filter((room) => room.id === MAIN_ROOM_ID), ...rooms.filter((room) => room.id !== MAIN_ROOM_ID)];
  const found = filterRooms(ordered, { query, needsAnswer: false }, terms);
  const active = buildRoomSections(found.active, groups).flatMap((entry) => (entry.kind === "room" ? [entry.room] : entry.rooms));
  return [...active.map((room) => ({ room, archived: false })), ...found.archived.map((room) => ({ room, archived: true }))];
}
