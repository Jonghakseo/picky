/**
 * Where the rail and the card sit in the work area: the numbers of `PickyHUDOverlayManager` (`computeAvailable*`,
 * `targetFrame`) and `PickyHUDDockLayout`, with Y growing downward. The Mac sizes a panel around dock and card and rounds that
 * panel to whole points; the page is the whole work area, so what remains is where the visible shapes land.
 */
import { minimizedButtonOrigin, type Point, type Rect, type Size } from "../dock/layout";
import { HUD, hudTokens, orientationOf, type DockSide } from "../tokens";

export interface DockPosition {
  side: DockSide;
  /** Top of a vertical rail, in percent of the work area's height. */
  anchorPercent: number;
}

export const DEFAULT_POSITION: DockPosition = { side: "right", anchorPercent: HUD.defaultAnchorPercent };

/** One rail width stays above the bottom edge; 1% to 98% in any case (`maxDockTopAnchorPercent`). */
export function clampedAnchor(percent: number, height: number, keepVisible: number): number {
  const { minimum, maximum } = HUD.anchorRange;
  const highest = height > 0 ? 100 * (1 - keepVisible / height) : maximum;
  return Math.min(Math.max(percent, minimum), Math.min(Math.max(highest, minimum), maximum));
}

/** `dockTopAnchoredPointAlignedPanelTopY`: a whole point, whatever the card's height. */
export function verticalRailTop(area: Size, position: DockPosition): number {
  return area.height - Math.floor(area.height * (1 - position.anchorPercent / 100) + HUD.shadowTop) + HUD.shadowTop;
}

/** The long axis the rail may use; its list scrolls beyond that. */
export function availableRailLength(area: Size, position: DockPosition): number {
  if (orientationOf(position.side) === "horizontal") return Math.min(HUD.horizontalRailMaxLength, Math.max(0, area.width - 2 * (HUD.screenMargin + HUD.shadowSide)));
  const below = area.height - verticalRailTop(area, position) - HUD.dockEdgeMargin;
  return Math.max(0, Math.min(Math.floor(area.height - HUD.verticalReserve) - HUD.shadowTop - HUD.shadowBottom, below));
}

/** The box the rail reserves: its full cross size, `dockEdgeMargin` from the screen edge. */
export function railFrame(area: Size, position: DockPosition, rail: Size): Rect {
  const { side } = position;
  if (orientationOf(side) === "vertical") {
    return { x: side === "right" ? area.width - HUD.dockEdgeMargin - rail.width : HUD.dockEdgeMargin, y: verticalRailTop(area, position), ...rail };
  }
  return { x: Math.round((area.width - rail.width) / 2), y: side === "bottom" ? area.height - HUD.dockEdgeMargin - rail.height : HUD.dockEdgeMargin, ...rail };
}

export function cardMaxHeight(area: Size, position: DockPosition, railCross: number): number {
  const cap = Math.floor(area.height - HUD.verticalReserve);
  const shadow = HUD.shadowTop + HUD.shadowBottom;
  const available = orientationOf(position.side) === "horizontal"
    ? cap - railCross - HUD.panelGap - shadow
    : Math.min(cap - shadow, area.height - verticalRailTop(area, position) - HUD.dockEdgeMargin);
  return Math.max(HUD.cardMinHeight, available - HUD.cardBreathingRoom);
}

/** Beside the rail toward the screen's interior, tops aligned; above or below a horizontal rail, centered on it. */
export function cardFrame(area: Size, position: DockPosition, rail: Rect, stored?: Size): Rect {
  const railCross = orientationOf(position.side) === "vertical" ? rail.width : rail.height;
  const reserve = 2 * (HUD.screenMargin + HUD.shadowSide) + (orientationOf(position.side) === "vertical" ? railCross + HUD.panelGap : 0);
  const width = Math.min(Math.max(stored?.width ?? HUD.cardWidth, HUD.cardMinWidth), Math.max(HUD.cardMinWidth, area.width - reserve));
  const height = Math.min(Math.max(stored?.height ?? HUD.cardHeight, HUD.cardMinHeight), cardMaxHeight(area, position, railCross));
  switch (position.side) {
    case "right": return { x: rail.x - HUD.panelGap - width, y: rail.y, width, height };
    case "left": return { x: rail.x + rail.width + HUD.panelGap, y: rail.y, width, height };
    case "bottom": return { x: rail.x + (rail.width - width) / 2, y: rail.y - HUD.panelGap - height, width, height };
    case "top": return { x: rail.x + (rail.width - width) / 2, y: rail.y + rail.height + HUD.panelGap, width, height };
  }
}

/** Dragging the handle: the rail crosses to the other side past 40% and 60% of the work area, and keeps its side between them. */
export function sideAt(center: number, extent: number, current: DockSide): DockSide {
  const at = extent > 0 ? center / extent : 0.5;
  const [low, high]: [DockSide, DockSide] = orientationOf(current) === "vertical" ? ["left", "right"] : ["top", "bottom"];
  return at < hudTokens.dockLayout.dockSideSnapLeftThreshold ? low : at > hudTokens.dockLayout.dockSideSnapRightThreshold ? high : current;
}

/** Double-clicking the handle: vertical goes to the top or bottom edge, whichever its anchor is nearer to; horizontal to the right. */
export function toggledSide(position: DockPosition): DockSide {
  if (orientationOf(position.side) === "horizontal") return "right";
  return position.anchorPercent < 50 ? "top" : "bottom";
}

export function offsetBy(rect: Point, by: Point): Point {
  return { x: rect.x + by.x, y: rect.y + by.y };
}

export { minimizedButtonOrigin };
