/** `HubPopover`, kept inside the window when it opens above its control: the shared one runs over the right edge there. */
import type { ComponentChildren, JSX, RefObject } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { px } from "../../components/environment";
import { HubPopover } from "../../components/popover";

const EDGE = 8;

export function PlacedPopover({ children, ...popover }: { anchor: RefObject<HTMLElement | null>; label: string; onClose: () => void; children: ComponentChildren }): JSX.Element {
  const content = useRef<HTMLDivElement>(null);
  // After the popover placed itself: its effect runs before its parent's.
  useLayoutEffect(() => {
    const node = content.current!.parentElement!;
    const { left, width } = node.getBoundingClientRect();
    node.style.left = px(Math.max(EDGE, Math.min(left, innerWidth - width - EDGE)));
  }, []);
  return <HubPopover {...popover}><div ref={content}>{children}</div></HubPopover>;
}
