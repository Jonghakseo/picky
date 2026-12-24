import type { Cut, Newest } from "../page/protocol";
import { jsonBytes, MAX_ITEM_BYTES } from "./budget";

interface Weighed {
  item: object;
  bytes: number;
}

/** Items are immutable, so each is weighed and cut once. The cut copy keeps its identity too, which keeps patches small. */
const weighed = new WeakMap<object, Weighed>();

/** The newest items (the end of the list) that fit the share. */
export function newest<T extends object>(items: readonly T[], share: { bytes: number; count: number }, end = items.length): Newest<T> {
  const taken: Array<Cut<T>> = [];
  let bytes = 0;
  let index = end;
  while (index > 0 && taken.length < share.count) {
    const next = weigh(items[index - 1]!);
    if (bytes + next.bytes > share.bytes) break;
    bytes += next.bytes;
    taken.push(next.item as Cut<T>);
    index -= 1;
  }
  return { items: taken.reverse(), older: index };
}

export function cutToFit<T extends object>(item: T): Cut<T> {
  return weigh(item).item as Cut<T>;
}

function weigh(item: object): Weighed {
  const held = weighed.get(item);
  if (held) return held;
  const bytes = jsonBytes(item);
  const result = bytes <= MAX_ITEM_BYTES ? { item, bytes } : cutItem(item);
  weighed.set(item, result);
  return result;
}

/** Shortens every long text and list inside, harder each time, until the item fits. */
function cutItem(item: object): Weighed {
  for (const [chars, entries] of [[2_000, 100], [500, 20], [100, 5]] as const) {
    const cut = { ...(shorten(item, chars, entries) as object), cut: true };
    const bytes = jsonBytes(cut);
    if (bytes <= MAX_ITEM_BYTES) return { item: cut, bytes };
  }
  // Only something deeply nested gets here: its own short fields still say what it is.
  const scalars = Object.entries(item).filter(([, value]) => typeof value !== "object").slice(0, 40).map(([key, value]) => [key, shorten(value, 100, 0)]);
  const cut = { ...Object.fromEntries(scalars), cut: true };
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
