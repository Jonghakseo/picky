/**
 * The arrow of a popover: a triangle between its edge and what it belongs to (`NSPopover`). It is a node of its own beside the popover,
 * because a popover that scrolls cuts off what stands out of it. Its look is `[data-popover-arrow]` in popover-arrow.css.
 */

export const ARROW = { width: 20, height: 9 } as const;
/** How far from a corner of the popover its middle stays. */
const CORNER = 20;

export type ArrowSide = "top" | "bottom" | "left" | "right";
type Box = Pick<DOMRect, "left" | "top" | "right" | "bottom">;

/** The side of `popover` it stands on, and its middle there; undefined where the popover lies over what it belongs to. */
export function arrowPlace(anchor: Box, popover: Box): { side: ArrowSide; at: number } | undefined {
  const side: ArrowSide | undefined = popover.top >= anchor.bottom ? "top" : popover.bottom <= anchor.top ? "bottom" : popover.left >= anchor.right ? "left" : popover.right <= anchor.left ? "right" : undefined;
  if (!side) return undefined;
  const isUpright = side === "top" || side === "bottom";
  const [from, to, middle] = isUpright ? [popover.left, popover.right, (anchor.left + anchor.right) / 2] : [popover.top, popover.bottom, (anchor.top + anchor.bottom) / 2];
  const room = Math.min(CORNER, (to - from) / 2);
  return { side, at: Math.min(Math.max(middle, from + room), to - room) };
}

/** Puts the arrow's node where it belongs. It lies one pixel over the popover's own line. */
export function placeArrow(arrow: HTMLElement, anchor: Box, popover: Box): void {
  const place = arrowPlace(anchor, popover);
  arrow.hidden = place === undefined;
  if (!place) return;
  const { side, at } = place;
  const isUpright = side === "top" || side === "bottom";
  const edge = { top: popover.top - ARROW.height + 1, bottom: popover.bottom - 1, left: popover.left - ARROW.height + 1, right: popover.right - 1 }[side];
  arrow.dataset.side = side;
  arrow.style.left = `${isUpright ? at - ARROW.width / 2 : edge}px`;
  arrow.style.top = `${isUpright ? edge : at - ARROW.width / 2}px`;
}
