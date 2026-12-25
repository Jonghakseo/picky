/**
 * The generated design constants (web/ui/src/desktop/tokens/hud.ts) under the names the pages compute with. CSS reads the same
 * values from desktop-tokens.css; the dock's size is `data-dock-size` on the page's root.
 */
import { dockShape, dockSizeTokens, hudTokens } from "@ui/desktop/tokens/hud";
import { PENDING } from "./pending-tokens";

export { dockShape, hudTokens };

export type DockSizePreset = "small" | "medium" | "large";
export type DockSide = "left" | "right" | "top" | "bottom";
export type DockOrientation = "vertical" | "horizontal";

export const DOCK_SIZE_PRESETS: readonly DockSizePreset[] = ["small", "medium", "large"];
const SIZE_KEYS = { small: "s", medium: "m", large: "l" } as const;
const TWO_LINES = { s: 37, m: 38, l: 38 } as const;

export function orientationOf(side: DockSide): DockOrientation {
  return side === "left" || side === "right" ? "vertical" : "horizontal";
}

const { dockLayout, expansion, cardSize, conversationCardHeight, settings } = hudTokens;

export const HUD = {
  cardWidth: cardSize.defaultWidth,
  cardMinWidth: cardSize.widthRange.minimum,
  cardHeight: conversationCardHeight.defaultHeight,
  cardMinHeight: conversationCardHeight.minimumHeight,
  cardBreathingRoom: expansion.cardBreathingRoom,
  resizeStep: dockLayout.resizeStep,
  panelGap: dockLayout.panelGap,
  dockEdgeMargin: dockLayout.dockEdgeMargin,
  screenMargin: dockLayout.screenMargin,
  shadowSide: expansion.dockShadowHorizontalPadding,
  shadowTop: expansion.dockShadowTopPadding,
  shadowBottom: expansion.dockShadowBottomPadding,
  horizontalRailMaxLength: dockLayout.horizontalDockRailMaxLength,
  verticalReserve: PENDING.verticalReserve,
  defaultAnchorPercent: settings.defaultDockTopAnchorPercent,
  anchorRange: settings.dockTopAnchorPercentRange,
} as const;

/** What does not change with the dock's size. */
export const DOCK = dockSizeTokens.m;

export const DOCK_TIMING = {
  expandDelayMs: PENDING.expandDelayMs,
  collapseDelayMs: PENDING.collapseDelayMs,
  archiveRevealMs: hudTokens.dockHoverDisclosure.archiveRevealDelay,
  resizeTabGraceMs: hudTokens.dockRail.resizeTabGrace,
  pullOutDwellMs: hudTokens.dock.pullOutDwell,
  autoScrollStepMs: hudTokens.dockAutoScroll.stepInterval,
} as const;

export interface DockMetrics {
  preset: DockSizePreset;
  /** Rows and headers grow with the font scale and never shrink below 1. */
  fontScale: number;
  listWidth: number;
  iconColumnWidth: number;
  rowHeight: number;
  /** Of a notice that shows its second line where rows have one (`twoLineRowHeightBase`). */
  twoLineRowHeight: number;
  rowGlyphSide: number;
  groupHeaderHeight: number;
  groupMemberIndent: number;
  /** How far a collapsed folder's running badge sits outside its corner. */
  groupRunningBadgeOutset: number;
  /** S: the name keeps the whole label lane. */
  dense: boolean;
  /** L: a second line with the status and the time. */
  showsDetailLine: boolean;
  horizontalCellSide: number;
  horizontalPreviewHeight: number;
  horizontalGroupAddSlotWidth: number;
}

export function dockMetrics(preset: DockSizePreset, fontScale = 1): DockMetrics {
  const size = dockSizeTokens[SIZE_KEYS[preset]];
  return {
    preset,
    fontScale,
    listWidth: size.listWidth,
    iconColumnWidth: size.iconColumnWidth,
    rowHeight: size.rowHeight(fontScale),
    twoLineRowHeight: size.showsRowDetailLine ? size.rowHeight(fontScale) : Math.max(size.rowHeight(fontScale), Math.ceil(TWO_LINES[SIZE_KEYS[preset]] * Math.max(1, fontScale))),
    rowGlyphSide: size.rowGlyphSide,
    groupHeaderHeight: size.groupHeaderHeight(fontScale),
    groupMemberIndent: size.groupMemberIndent,
    groupRunningBadgeOutset: size.groupRunningBadgeOutset,
    dense: size.usesDenseRows,
    showsDetailLine: size.showsRowDetailLine,
    horizontalCellSide: size.horizontalCompactCellSide(fontScale),
    horizontalPreviewHeight: size.horizontalPreviewHeight(fontScale),
    horizontalGroupAddSlotWidth: size.horizontalGroupAddSlotWidth(fontScale),
  };
}

/** The `data-dock-size` that gives CSS the same metrics. */
export function dockSizeKey(preset: DockSizePreset): "s" | "m" | "l" {
  return SIZE_KEYS[preset];
}
