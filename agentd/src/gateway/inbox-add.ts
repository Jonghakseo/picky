/**
 * Quick capture from the phone (docs/remote-pwa-implementation.md 2.7, `inbox.add`): an item for Picky's inbox, sent to the
 * Host's own mailbox (`addInboxItem`, `host/session-relay-inbox.ts`) with no model turn. The gateway checks the limits the
 * Host would refuse anyway, so the phone hears why in its own words, turns the phone's upload ids into the files it saved
 * (never a path from the phone), and names the source as the phone: `sourceKind: "remote"` with the device's name.
 *
 * The Host copies the files into the mailbox (`Host/inbox-attachments/<item>/`), so the item keeps them after the upload
 * folder's 7-day sweep.
 */
import { REMOTE_INBOX_LIMITS } from "../remote/constants.js";
import type { RemoteCommand, RemoteInboxAdded } from "../remote/protocol.js";
import { DaemonCommandError, type DaemonLink } from "./daemon-link.js";

export type InboxAddCommand = Extract<RemoteCommand, { type: "inbox.add" }>;

/** Copying up to 10 files of 20 MB into the mailbox can take longer than the link's 10 s default. */
export const INBOX_ADD_TIMEOUT_MS = 30_000;

/** Why the gateway refused an item before it reached the Mac; the phone words each one. */
export type InboxAddRefusal = "inboxTitleRequired" | "inboxTitleTooLong" | "inboxTimePassed" | "inboxTimeTooFar" | "inboxTooManyFiles";

export class InboxAddRefused extends Error {
  constructor(readonly reason: InboxAddRefusal, message: string) {
    super(message);
  }
}

/** The title as the Host keeps it: one line, whitespace folded, trimmed (`normalizeInboxTitle`). */
export function foldedInboxTitle(title: string): string {
  return title.replace(/\s+/g, " ").trim();
}

/** What the gateway sends the Host for a valid item; throws `InboxAddRefused` for one the Host would refuse anyway. */
export function checkInboxAdd(command: InboxAddCommand, now: number): { title: string; body?: string; deliverAt?: string } {
  const title = foldedInboxTitle(command.title);
  if (!title) throw new InboxAddRefused("inboxTitleRequired", "An inbox item needs a title.");
  if ([...title].length > REMOTE_INBOX_LIMITS.titleChars) {
    throw new InboxAddRefused("inboxTitleTooLong", `The title is longer than ${REMOTE_INBOX_LIMITS.titleChars} characters.`);
  }
  if ((command.uploadIds?.length ?? 0) > REMOTE_INBOX_LIMITS.attachments) {
    throw new InboxAddRefused("inboxTooManyFiles", `An item can carry at most ${REMOTE_INBOX_LIMITS.attachments} files.`);
  }
  let deliverAt: string | undefined;
  if (command.deliverAt !== undefined) {
    const at = Date.parse(command.deliverAt);
    if (!(at > now)) throw new InboxAddRefused("inboxTimePassed", "The reminder time has already passed.");
    if (at - now > REMOTE_INBOX_LIMITS.scheduleMaxMs) throw new InboxAddRefused("inboxTimeTooFar", "A reminder can be at most 90 days ahead.");
    deliverAt = new Date(at).toISOString();
  }
  const body = command.body?.trim() || undefined;
  return { title, ...(body !== undefined ? { body } : {}), ...(deliverAt !== undefined ? { deliverAt } : {}) };
}

/** The Host refused the item (`InboxErrorCode`): the code goes to the phone as the reason, never the Host's message. */
export class InboxAddFailed extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

/**
 * Sends one item to the Host and resolves with its id. `onSent` gets the pending id before the Host answers: the Host announces
 * an item that arrives now (`inboxItemArrived`) before it answers the command, and the push for that arrival waits for it.
 */
export async function postInboxItem(
  host: DaemonLink,
  item: { title: string; body?: string; deliverAt?: string; attachments: readonly string[]; deviceName: string | undefined; requestKey?: string },
  onSent?: (itemId: Promise<string | undefined>) => void,
): Promise<RemoteInboxAdded> {
  let commandId = "";
  const answered = host.request(
    (id) => {
      commandId = id;
      return {
        type: "addInboxItem",
        title: item.title,
        ...(item.body !== undefined ? { body: item.body } : {}),
        ...(item.deliverAt !== undefined ? { deliverAt: item.deliverAt } : {}),
        ...(item.attachments.length > 0 ? { attachments: [...item.attachments] } : {}),
        ...(item.requestKey !== undefined ? { requestKey: item.requestKey } : {}),
        sourceKind: "remote",
        ...(deviceLabel(item.deviceName) ? { sourceLabel: deviceLabel(item.deviceName) } : {}),
      };
    },
    (event) => event.type === "inboxCommandResult" && event.commandId === commandId,
    INBOX_ADD_TIMEOUT_MS,
  );
  const itemId = answered.then((event) => event.repeated ? undefined : itemIdOf(event.item), () => undefined);
  onSent?.(itemId);
  const event = await answered.catch((error: unknown) => {
    if (error instanceof DaemonCommandError && error.code?.startsWith("inbox")) throw new InboxAddFailed(error.code, error.message);
    throw error;
  });
  const id = itemIdOf(event.item);
  if (!id) throw new Error("The inbox did not say which item it made.");
  const deliverAt = (event.item as { deliverAt?: unknown } | undefined)?.deliverAt;
  return { itemId: id, ...(item.deliverAt !== undefined && typeof deliverAt === "string" ? { deliverAt } : {}) };
}

/** The Host's `sourceLabel` is 1 to 80 characters; a device name is at most 60, but an older record may hold anything. */
function deviceLabel(name: string | undefined): string | undefined {
  const label = name?.replace(/\s+/g, " ").trim();
  return label ? [...label].slice(0, 80).join("") : undefined;
}

function itemIdOf(item: unknown): string | undefined {
  const id = (item as { id?: unknown } | undefined)?.id;
  return typeof id === "string" && id ? id : undefined;
}

/** How many of a device's own items are remembered until their arrival is seen. Each is read once, so few are ever held. */
const OWN_POSTS_KEPT = 50;

/**
 * Items a phone put in to arrive at once: their arrival (a `remote` item; other sources are never looked up here) is not
 * pushed back to that phone (it just saw "added"), while the
 * other devices and the messengers are told as for any item. An item with a time is not tracked: when its time comes, every
 * device is told, the one that put it in included.
 */
export class OwnInboxPosts {
  private readonly inFlight = new Set<Promise<void>>();
  private readonly posters = new Map<string, string>();

  /** A post from `deviceId` is on its way; `itemId` resolves with the item's id, or undefined when it failed. */
  track(deviceId: string, itemId: Promise<string | undefined>): void {
    const settled: Promise<void> = itemId
      .then((id) => {
        if (id) this.remember(id, deviceId);
      })
      .finally(() => this.inFlight.delete(settled));
    this.inFlight.add(settled);
  }

  /**
   * The device that put this item in, once the posts on their way have settled: the Host announces the arrival before it
   * answers the post. Forgotten once read, since an item arrives once.
   */
  async posterOf(itemId: string): Promise<string | undefined> {
    if (this.inFlight.size > 0) await Promise.all([...this.inFlight]);
    const deviceId = this.posters.get(itemId);
    this.posters.delete(itemId);
    return deviceId;
  }

  private remember(itemId: string, deviceId: string): void {
    this.posters.set(itemId, deviceId);
    while (this.posters.size > OWN_POSTS_KEPT) {
      const oldest = this.posters.keys().next().value;
      if (oldest === undefined) break;
      this.posters.delete(oldest);
    }
  }
}
