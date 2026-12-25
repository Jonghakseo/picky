/**
 * Takes this phone's notifications away once what they tell has been seen.
 *
 * Android has no Badging API: the mark on the app icon is there while any of the app's notifications is, so one the
 * user never pressed kept the mark after its Pickle was read. A notification goes when
 * - the screen its press opens is on screen here, or
 * - its Pickle was unread when it was sent and is read (or archived) now, on the Mac or another device included.
 * One about a Pickle that never was unread (blocked, or its completion mark turned off) only goes the first way.
 *
 * Both are judged from a room list known to be current after the notification was shown (`AppStore.roomsLiveAt`): a page
 * back from the background still holds the list from before the news. While the app is closed nothing runs, so a
 * notification read on the Mac meanwhile goes when the app opens next.
 */
import { computed, effect } from "@preact/signals";
import type { RemoteRoom } from "../../../src/remote/protocol";
import type { LayoutState } from "./layout";
import type { Route } from "./router";
import type { AppStore } from "./store";
import type { ShownNotificationData } from "./shown-notification-data";

interface ShownNotification {
  readonly data: unknown;
  close(): void;
}

export interface NotificationSource {
  getNotifications(): Promise<readonly ShownNotification[]>;
}

/** What the user can see: the room list, and the open room. */
export interface OnScreen {
  list: boolean;
  roomId?: string;
}

/** The wide layout keeps the list beside every screen but pairing and the Home Screen guide, and may keep the room beside a file (screens/App.tsx). */
export function onScreen(route: Route, layout: LayoutState): OnScreen {
  const roomId = route.name === "room" || (route.name === "preview" && layout.previewBesideRoom) ? route.roomId : undefined;
  return { list: route.name === "rooms" || (layout.wide && route.name !== "pair" && route.name !== "install"), ...(roomId !== undefined ? { roomId } : {}) };
}

export interface SeenFacts {
  readRooms: ReadonlySet<string>;
  roomsLiveAt: number | undefined;
  /** Undefined while the app is in the background. */
  onScreen: OnScreen | undefined;
}

export function isSeen(data: ShownNotificationData, facts: SeenFacts): boolean {
  if (facts.roomsLiveAt === undefined || facts.roomsLiveAt < (data.shownAt ?? 0)) return false;
  if (data.open === "rooms") return facts.onScreen?.list === true;
  if (facts.onScreen?.roomId === data.roomId) return true;
  return data.unread === true && facts.readRooms.has(data.roomId);
}

/** Closes the notifications `done` picks. Never throws: a browser that cannot list them keeps them. */
export async function closeNotifications(
  source: () => Promise<NotificationSource | undefined>,
  done: (data: ShownNotificationData) => boolean,
): Promise<void> {
  try {
    const shown = (await (await source())?.getNotifications()) ?? [];
    for (const notification of shown) {
      const data = notification.data as ShownNotificationData | null | undefined;
      if (typeof data?.roomId === "string" && done(data)) notification.close();
    }
  } catch {
    // No service worker or no notifications here; nothing to take away.
  }
}

export async function pageNotifications(): Promise<NotificationSource | undefined> {
  return await globalThis.navigator?.serviceWorker?.getRegistration();
}

type SeenStore = Pick<AppStore, "rooms" | "roomsLiveAt" | "pairing">;

function readRoomIds(rooms: readonly Pick<RemoteRoom, "id" | "unread">[]): string[] {
  return rooms.filter((room) => !room.unread).map((room) => room.id);
}

/** Keeps the shown notifications in step with what was seen until the returned function is called. */
export function startNotificationCleanup(
  store: SeenStore,
  screen: { route: () => Route; layout: () => LayoutState; isVisible: () => boolean },
  source: () => Promise<NotificationSource | undefined> = pageNotifications,
): () => void {
  // The list changes several times a second while a Pickle works; only who was read matters, and listing the
  // notifications asks the browser each time.
  const readKey = computed(() => readRoomIds(store.rooms.value).join("\n"));
  return effect(() => {
    // Read here so that each of them runs this again; what is judged is read once the notifications are listed.
    const revoked = store.pairing.value === "revoked";
    screen.route();
    void readKey.value;
    if (store.roomsLiveAt.value === undefined && !revoked) return;
    void closeNotifications(source, (data) =>
      // A phone no longer paired can open none of them.
      store.pairing.peek() === "revoked" ||
      isSeen(data, {
        readRooms: new Set(readRoomIds(store.rooms.peek())),
        roomsLiveAt: store.roomsLiveAt.peek(),
        onScreen: screen.isVisible() ? onScreen(screen.route(), screen.layout()) : undefined,
      }));
  });
}
