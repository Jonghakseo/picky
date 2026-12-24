import { createHash } from "node:crypto";
import type { Cut, Newest } from "../page/protocol";
import { jsonBytes, type Share } from "./budget";

interface Weighed {
  item: object;
  bytes: number;
}

/**
 * Items are immutable and belong to one list, so each is weighed and cut once. The cut copy keeps its identity too, which keeps
 * patches small.
 */
const weighed = new WeakMap<object, Weighed>();

/** The newest items (the end of the list) that fit the share. */
export function newest<T extends object>(items: readonly T[], share: Share, end = items.length): Newest<T> {
  const taken: Array<Cut<T>> = [];
  let bytes = 0;
  let index = Math.min(end, items.length);
  while (index > 0 && taken.length < share.count) {
    const next = weigh(items[index - 1]!, share.itemBytes);
    if (bytes + next.bytes > share.bytes) break;
    bytes += next.bytes;
    taken.push(next.item as Cut<T>);
    index -= 1;
  }
  return { items: taken.reverse(), older: index };
}

export function cutToFit<T extends object>(item: T, itemBytes: number): Cut<T> {
  return weigh(item, itemBytes).item as Cut<T>;
}

/**
 * Proof that a page read the whole item, given with it (`session.item`) and asked back before a cut one is overwritten. Not the
 * `fullHash` a cut item carries: that one says which version was cut, to a page that has not seen the rest.
 */
export function readToken(item: object): string {
  return digest(`read\n${JSON.stringify(item)}`);
}

function digest(text: string): string {
  return createHash("sha256").update(text).digest("base64url").slice(0, 22);
}

function weigh(item: object, itemBytes: number): Weighed {
  const held = weighed.get(item);
  if (held) return held;
  const bytes = jsonBytes(item);
  const result = bytes <= itemBytes ? { item, bytes } : cutItem(item, bytes, itemBytes);
  weighed.set(item, result);
  return result;
}

/**
 * Shortens every long text and list inside, harder each time, until the item fits. The hash of the whole makes a change in the
 * part that was cut off visible to the page.
 */
function cutItem(item: object, fullBytes: number, itemBytes: number): Weighed {
  const mark = { cut: true, fullBytes, fullHash: digest(JSON.stringify(item)) };
  for (const [share, entries] of [[6, 100], [24, 20], [120, 5]] as const) {
    const cut = { ...(shorten(item, Math.floor(itemBytes / share), entries) as object), ...mark };
    const bytes = jsonBytes(cut);
    if (bytes <= itemBytes) return { item: cut, bytes };
  }
  // Only something deeply nested gets here: its own short fields still say what it is.
  const scalars = Object.entries(item).filter(([, value]) => typeof value !== "object").slice(0, 40).map(([key, value]) => [key, shorten(value, 100, 0)]);
  const cut = { ...Object.fromEntries(scalars), ...mark };
  return { item: cut, bytes: jsonBytes(cut) };
}

function shorten(value: unknown, chars: number, entries: number): unknown {
  if (typeof value === "string") return shortText(value, chars);
  if (Array.isArray(value)) return value.slice(0, entries).map((entry) => shorten(entry, chars, entries));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, shorten(entry, chars, entries)]));
}

/** At most `chars` UTF-16 units, never half of a surrogate pair. */
export function shortText(text: string, chars: number): string {
  if (text.length <= chars) return text;
  const cut = text.slice(0, chars - 1);
  return `${/[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut}…`;
}
