/// <reference lib="webworker" />
/**
 * Service worker: offline shell, push notifications, notification clicks.
 *
 * `/api/*` is never cached: a stale session would be worse than no session.
 * The shell is precached so the app opens from the Home Screen even when the
 * Mac is unreachable, and shows its own "can't reach your Mac" state. What the
 * app shows then is its own saved copy (app/offline-copy.ts), labeled with the
 * time it was received, which a cached response could not be.
 */
import { answerNavigation, isFreshNavigation } from "./sw-navigate";
import type { ShownNotificationData } from "./app/shown-notification-data";
import { isShareTargetPost, keepSharePost, pruneShares, shareScreenUrl } from "./share-target";

declare const self: ServiceWorkerGlobalScope;

const CACHE = `picky-shell-${__SW_VERSION__}`;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(__PRECACHE__)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((key) => key.startsWith("picky-shell-") && key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
      .then(() => pruneShares(caches, Date.now()).catch(() => undefined)),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  // Another app shared something (manifest `share_target`): kept on this device, never sent to the gateway.
  if (isShareTargetPost(request.method, request.url, self.location.origin)) {
    event.respondWith(receiveShare(request));
    return;
  }
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;

  // A navigation opens the cached shell at once; a reload into a new build and a first visit ask the network
  // first, with the cached shell when offline, answered with a server error, or silent for a few seconds (sw-navigate.ts).
  if (request.mode === "navigate") {
    event.respondWith(answerNavigation(() => fetch(request), () => caches.match("/"), { fresh: isFreshNavigation(request.url) }));
    return;
  }

  // Everything else is precached with the shell (web/build.mjs), so it never waits on the network
  // while the shell is cached; only a newer build's file not cached yet is fetched.
  event.respondWith(
    caches.match(request).then((cached) => cached ?? fetch(request)),
  );
});

/** Keeps what was shared and opens the share screen, which asks which room's composer gets it (and first, whether to keep it). */
async function receiveShare(request: Request): Promise<Response> {
  // Another page may have submitted a form here: kept all the same, marked, and the share screen asks first (plan decision 20).
  const id = await keepSharePost(caches, request, self.location.origin, crypto.randomUUID(), Date.now());
  return Response.redirect(new URL(shareScreenUrl(id), self.location.origin).href, 303);
}

interface PushPayload {
  title: string;
  body: string;
  roomId: string;
  kind: string;
  badge: number;
  /** An inbox item or an alarm has its own tag, so it does not replace the room's notification. */
  tag?: string;
  /** `rooms`: a press opens the room list (an alarm), not `roomId`. */
  open?: "rooms";
  /** The Pickle was unread when this was sent, so reading it anywhere takes the notification away. */
  unread?: true;
}

self.addEventListener("push", (event) => {
  const payload = readPayload(event.data);
  if (!payload) return;
  event.waitUntil(
    (async () => {
      await self.registration.showNotification(payload.title, {
        body: payload.body,
        // One notification per room: a new one replaces the room's previous.
        tag: payload.tag ?? payload.roomId,
        renotify: true,
        data: {
          roomId: payload.roomId,
          ...(payload.open ? { open: payload.open } : {}),
          ...(payload.unread ? { unread: payload.unread } : {}),
          shownAt: Date.now(),
        } satisfies ShownNotificationData,
        icon: "/icons/icon-192.png",
        // Android draws the badge from its alpha channel: a white glyph on transparency.
        badge: "/icons/badge-96.png",
      } as NotificationOptions);
      await setBadge(payload.badge);
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data as Partial<ShownNotificationData> | undefined;
  if (data?.open === "rooms") {
    event.waitUntil(openApp({ type: "open-rooms" }, "/"));
    return;
  }
  const roomId = data?.roomId;
  if (!roomId) return;
  event.waitUntil(openApp({ type: "open-room", roomId }, `/room/${encodeURIComponent(roomId)}`));
});

/** Tells an open app where to go, or opens the app there. */
async function openApp(message: { type: "open-room"; roomId: string } | { type: "open-rooms" }, path: string): Promise<void> {
  const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const existing = clients[0];
  if (existing) {
    existing.postMessage(message);
    await existing.focus();
    return;
  }
  await self.clients.openWindow(path);
}

function readPayload(data: PushMessageData | null): PushPayload | undefined {
  if (!data) return undefined;
  try {
    const parsed = data.json() as Partial<PushPayload>;
    if (typeof parsed.title !== "string" || typeof parsed.roomId !== "string") return undefined;
    return {
      title: parsed.title,
      body: typeof parsed.body === "string" ? parsed.body : "",
      roomId: parsed.roomId,
      kind: typeof parsed.kind === "string" ? parsed.kind : "reply",
      badge: typeof parsed.badge === "number" ? parsed.badge : 0,
      ...(typeof parsed.tag === "string" && parsed.tag ? { tag: parsed.tag } : {}),
      ...(parsed.open === "rooms" ? { open: "rooms" as const } : {}),
      ...(parsed.unread === true ? { unread: true as const } : {}),
    };
  } catch {
    return undefined;
  }
}

async function setBadge(count: number): Promise<void> {
  // Badging lives on WorkerNavigator here, and the lib types do not declare it yet.
  const navigatorWithBadge = self.navigator as WorkerNavigator & {
    setAppBadge?(count?: number): Promise<void>;
    clearAppBadge?(): Promise<void>;
  };
  try {
    if (count > 0) await navigatorWithBadge.setAppBadge?.(count);
    else await navigatorWithBadge.clearAppBadge?.();
  } catch {
    // Badging is unavailable outside an installed app; nothing to recover.
  }
}
