/**
 * The mailbox as the page shows it (`PickyInboxStore`). The Host keeps the items and runs their rules: this holds its newest
 * list, the item that is open, and the one that is about to be deleted, and says which commands to send.
 */
import type { InboxItem, InboxItemState, InboxItemSummary, InboxUsage } from "@src/domain/inbox";

export const INBOX_TABS = ["scheduled", "remaining", "done"] as const;
/** "Remaining" holds the new items and the ones that were opened. */
export type InboxTab = (typeof INBOX_TABS)[number];
export const tabOf = (state: InboxItemState): InboxTab => (state === "scheduled" || state === "done" ? state : "remaining");

/** How long a deleted item can still be brought back (`undoWindow`). */
export const UNDO_MS = 5_000;

export interface Mailbox {
  /** In the Host's order: scheduled ones by arrival, then the newest first. */
  items: readonly InboxItemSummary[];
  usage?: InboxUsage;
  /** The list has arrived on this connection, so an empty one is really empty. */
  hasSnapshot: boolean;
  /** Bodies and attachments of what was opened. */
  loaded: Readonly<Record<string, InboxItem>>;
  selectedId?: string;
  /** Hidden, and deleted on the Host when the time to undo has passed. */
  removing?: InboxItemSummary;
  /** The Host refused something the user asked for; until its next list. */
  changeFailed: boolean;
  revision: number;
  /** Marked as opened, and still new in the Host's list. */
  opened: ReadonlySet<string>;
  /** Bodies on their way, by item. */
  asked: ReadonlySet<string>;
}
export const EMPTY_MAILBOX: Mailbox = { items: [], hasSnapshot: false, loaded: {}, changeFailed: false, revision: -1, opened: new Set(), asked: new Set() };

/** Host commands (`agentd/src/host/inbox-protocol.ts`): markInboxItemOpened, getInboxItem, setInboxItemDone, rescheduleInboxItem, removeInboxItem. */
export type MailboxCommand =
  | { type: "open" | "read" | "receiveNow" | "remove"; id: string }
  | { type: "setDone"; id: string; done: boolean }
  | { type: "reschedule"; id: string; at: number };

export type MailboxEvent =
  /** The connection began or ended: nothing the Host said before is still true. */
  | { type: "reset" }
  | { type: "snapshot"; revision: number; items: readonly InboxItemSummary[]; usage: InboxUsage }
  | { type: "loaded"; item: InboxItem }
  /** An `open` or a `read` did not succeed. Nobody has to know: the item was probably deleted elsewhere. */
  | { type: "quietlyFailed"; command: "open" | "read"; id: string }
  | { type: "changeFailed" }
  | { type: "select"; id?: string }
  | { type: "setDone"; id: string; done: boolean }
  | { type: "reschedule"; id: string; at: number }
  | { type: "receiveNow"; id: string }
  | { type: "delete"; id: string }
  | { type: "undo" }
  /** `UNDO_MS` have passed since the deletion. */
  | { type: "undoEnded" };

type Step = [Mailbox, MailboxCommand[]];

export const visibleItems = ({ items, removing }: Mailbox): InboxItemSummary[] => items.filter(({ id }) => id !== removing?.id);
export const itemsIn = (mailbox: Mailbox, tab: InboxTab): InboxItemSummary[] => visibleItems(mailbox).filter(({ state }) => tabOf(state) === tab);
export const itemOf = (mailbox: Mailbox, id: string | undefined): InboxItemSummary | undefined => visibleItems(mailbox).find((item) => item.id === id);
/** What the sidebar counts. */
export const newCount = (mailbox: Mailbox): number => visibleItems(mailbox).filter(({ state }) => state === "new").length;

/** Four fifths of the items or of the attachments' bytes. */
const NEAR_LIMIT = 0.8;
export const isNearLimit = (usage: InboxUsage | undefined): boolean => usage !== undefined && (usage.items >= usage.maxItems * NEAR_LIMIT || usage.attachmentBytes >= usage.maxAttachmentBytes * NEAR_LIMIT);

const without = <Value>(set: ReadonlySet<Value>, value: Value): ReadonlySet<Value> => new Set([...set].filter((other) => other !== value));

/** Asks for the body of the open item, unless it is here or on its way. */
function readSelected(mailbox: Mailbox): Step {
  const item = itemOf(mailbox, mailbox.selectedId);
  if (!item || mailbox.asked.has(item.id) || mailbox.loaded[item.id]?.updatedAt === item.updatedAt) return [mailbox, []];
  return [{ ...mailbox, asked: new Set([...mailbox.asked, item.id]) }, [{ type: "read", id: item.id }]];
}

function select(mailbox: Mailbox, id: string | undefined): Step {
  const { selectedId: _, ...rest } = mailbox;
  const item = itemOf(mailbox, id);
  const isFirstLook = item?.state === "new" && !mailbox.opened.has(item.id);
  const [next, commands] = readSelected({ ...rest, ...(id === undefined ? {} : { selectedId: id }), ...(isFirstLook ? { opened: new Set([...mailbox.opened, item.id]) } : {}) });
  return [next, [...(isFirstLook ? [{ type: "open" as const, id: item.id }] : []), ...commands]];
}

/** The open item leaves its tab: the one under it opens, or the one above the last, as in a mail app. */
function moveOff(mailbox: Mailbox, id: string, change: (mailbox: Mailbox) => Mailbox): Step {
  const item = itemOf(mailbox, id);
  if (!item || mailbox.selectedId !== id) return [change(mailbox), []];
  const list = itemsIn(mailbox, tabOf(item.state));
  const at = list.findIndex((other) => other.id === id);
  return select(change(mailbox), (list[at + 1] ?? list[at - 1])?.id);
}

function changed(mailbox: Mailbox, tab: InboxTab, command: MailboxCommand): Step {
  const item = itemOf(mailbox, command.id);
  const [next, commands] = item && tabOf(item.state) !== tab ? moveOff(mailbox, command.id, (same) => same) : [mailbox, []];
  return [next, [...commands, command]];
}

/** The Host is told, and until its next list the item stays away. */
function removed(mailbox: Mailbox): Step {
  const { removing, ...rest } = mailbox;
  return removing ? [{ ...rest, items: rest.items.filter(({ id }) => id !== removing.id) }, [{ type: "remove", id: removing.id }]] : [mailbox, []];
}

function snapshot(mailbox: Mailbox, { revision, items, usage }: Extract<MailboxEvent, { type: "snapshot" }>): Step {
  if (revision < mailbox.revision) return [mailbox, []];
  const known = new Map(items.map((item) => [item.id, item]));
  const { removing, ...rest } = mailbox;
  return readSelected({
    ...rest, items, usage, revision, hasSnapshot: true, changeFailed: false,
    loaded: Object.fromEntries(Object.entries(mailbox.loaded).filter(([id]) => known.has(id))),
    // Once the Host no longer shows it new, its next arrival has to be opened again.
    opened: new Set([...mailbox.opened].filter((id) => known.get(id)?.state === "new")),
    ...(removing && known.has(removing.id) ? { removing } : {}),
  });
}

export function stepMailbox(mailbox: Mailbox, event: MailboxEvent): Step {
  switch (event.type) {
    case "reset": return [{ ...EMPTY_MAILBOX, ...(mailbox.selectedId === undefined ? {} : { selectedId: mailbox.selectedId }) }, []];
    case "snapshot": return snapshot(mailbox, event);
    case "loaded": return [{ ...mailbox, loaded: { ...mailbox.loaded, [event.item.id]: event.item }, asked: without(mailbox.asked, event.item.id) }, []];
    case "quietlyFailed": return [event.command === "open" ? { ...mailbox, opened: without(mailbox.opened, event.id) } : { ...mailbox, asked: without(mailbox.asked, event.id) }, []];
    case "changeFailed": return [{ ...mailbox, changeFailed: true }, []];
    case "select": return select(mailbox, event.id);
    case "setDone": return changed(mailbox, event.done ? "done" : "remaining", event);
    case "reschedule": return changed(mailbox, "scheduled", event);
    case "receiveNow": return changed(mailbox, "remaining", event);
    case "delete": {
      const item = itemOf(mailbox, event.id);
      if (!item) return [mailbox, []];
      // One deletion waits at a time: a second one sends the first.
      const [settled, commands] = removed(mailbox);
      const [next, more] = moveOff(settled, item.id, (same) => ({ ...same, removing: item }));
      return [next, [...commands, ...more]];
    }
    case "undo": {
      const { removing: _, ...rest } = mailbox;
      return [rest, []];
    }
    case "undoEnded": return removed(mailbox);
  }
}
