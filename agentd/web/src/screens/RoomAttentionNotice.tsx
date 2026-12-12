/**
 * "<Pickle> is waiting for your answer" at the top of an open room, for a few seconds (app/room-attention.ts decides when).
 * The live region stays on screen while a room is open, so a screen reader hears a notice that appears in it.
 */
import { effect } from "@preact/signals";
import { useEffect, useRef, useState } from "preact/hooks";
import type { JSX } from "preact";

import { t } from "../app/i18n";
import { navigate } from "../app/navigation";
import { ATTENTION_NOTICE_MS, RoomAttentionWatcher } from "../app/room-attention";
import type { AppStore } from "../app/store";

interface Notice {
  roomId: string;
  title: string;
  /** Tells two notices for the same room apart, so the timer starts again. */
  serial: number;
}

/**
 * Watches the room list for the whole session (a room that starts waiting while the list is on screen counts as seen) and
 * shows the notice only inside a room on the phone layout.
 */
export function RoomAttentionNotice({ store, openRoomId, wide }: { store: AppStore; openRoomId: string | undefined; wide: boolean }): JSX.Element | null {
  const [notice, setNotice] = useState<Notice | null>(null);
  const context = useRef({ openRoomId, wide });
  context.current = { openRoomId, wide };

  useEffect(() => {
    const watcher = new RoomAttentionWatcher();
    let serial = 0;
    return effect(() => {
      const rooms = store.rooms.value;
      // A saved copy is not news: the next live list starts over.
      if (!store.roomsLoaded.value || store.savedCopyAt.value !== undefined) {
        watcher.forget();
        return;
      }
      const room = watcher.observe(rooms, {
        openRoomId: context.current.openRoomId,
        wide: context.current.wide,
        muted: store.mutedRooms.peek(),
        nowMs: Date.now(),
      });
      if (room) setNotice({ roomId: room.id, title: room.title, serial: (serial += 1) });
    });
  }, [store]);

  // Leaving the room, or opening the one the notice is about, ends it.
  useEffect(() => setNotice(null), [openRoomId, wide]);

  const serial = notice?.serial;
  useEffect(() => {
    if (serial === undefined) return;
    const timer = window.setTimeout(() => setNotice(null), ATTENTION_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [serial]);

  if (wide || openRoomId === undefined) return null;
  return (
    <div class="attention-live" role="status" aria-live="polite">
      {/* Checked again on screen: right after a reconnect the muted list arrives after the room list. */}
      {notice && !store.mutedRooms.value.has(notice.roomId) ? (
        <div class="attention-notice">
          <span class="attention-notice-text">{t("remote.room.attention.waiting", notice.title)}</span>
          <button
            class="attention-notice-open"
            type="button"
            onClick={() => {
              setNotice(null);
              navigate({ name: "room", roomId: notice.roomId });
            }}
          >
            {t("remote.room.attention.open")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
