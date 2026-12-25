/**
 * Where a part of the shared room is inside the card. The room has no places for what only the desktop card shows, so those parts lie
 * over it, in room that card.css keeps free for them.
 */
import type { RefObject } from "preact";
import { useLayoutEffect, useState } from "preact/hooks";

export interface RoomBox { top: number; bottom: number; height: number; /** From the part's top to the card's bottom edge. */ below: number }

export function useRoomBox(card: RefObject<HTMLElement | null>, selector: string, keys: readonly unknown[] = []): RoomBox | undefined {
  const [box, setBox] = useState<RoomBox | undefined>(undefined);
  useLayoutEffect(() => {
    const part = card.current?.querySelector<HTMLElement>(selector);
    const clip = card.current?.querySelector<HTMLElement>(".hud-card-clip");
    if (!part || !clip) return setBox(undefined);
    const measure = (): void => {
      const [own, outer] = [part.getBoundingClientRect(), clip.getBoundingClientRect()];
      const next = { top: own.top - outer.top, bottom: own.bottom - outer.top, height: own.height, below: outer.bottom - own.top };
      setBox((held) => (held && Object.keys(next).every((key) => held[key as keyof RoomBox] === next[key as keyof RoomBox]) ? held : next));
    };
    measure();
    // A part moves without changing its size when something above or below it does.
    const observer = new ResizeObserver(measure);
    observer.observe(part);
    for (const sibling of part.parentElement?.children ?? []) observer.observe(sibling);
    for (const outer of clip.querySelectorAll(".room-header, .room-scroll, .room-foot")) observer.observe(outer);
    return () => observer.disconnect();
  }, [selector, ...keys]);
  return box;
}
