/** Content beside the control that opened it (`pickyInstantPopover`). It closes on Esc, a click elsewhere, and a second press. */
import type { ComponentChildren, JSX, RefObject } from "preact";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { focusableIn } from "../../use-dialog";

const EDGE = 8;

export function HubPopover({ anchor, label, onClose, children }: { anchor: RefObject<HTMLElement | null>; label: string; onClose: () => void; children: ComponentChildren }): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const [node, from] = [box.current!, anchor.current!];
    node.showPopover();
    const place = from.getBoundingClientRect();
    const { width, height } = node.getBoundingClientRect();
    const right = place.right + EDGE;
    node.style.left = `${right + width + EDGE <= innerWidth ? right : Math.max(EDGE, place.left)}px`;
    const top = right + width + EDGE <= innerWidth ? place.top + (place.height - height) / 2 : place.top - height - EDGE;
    node.style.top = `${Math.max(EDGE, Math.min(top, innerHeight - height - EDGE))}px`;
    (focusableIn(node)[0] ?? node).focus();
    return () => { if (node.contains(document.activeElement) || document.activeElement === document.body) from.focus(); };
  }, []);
  useEffect(() => {
    const outside = (event: Event): void => {
      const target = event.target as Node;
      if (!box.current?.contains(target) && !anchor.current?.contains(target)) onClose();
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, []);
  return (
    <div ref={box} popover="manual" class="hb-popover" role="dialog" aria-label={label} tabIndex={-1} onKeyDown={(event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }}>{children}</div>
  );
}
