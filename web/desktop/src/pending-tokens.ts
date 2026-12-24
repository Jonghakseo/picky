/**
 * Sizes the desktop pages draw with that `web/ui/src/styles/tokens.css` does not carry yet. Each value names its Swift source,
 * so the generated tokens can replace this file one entry at a time. CSS reads them as the variables `hudVariables` returns.
 */

export type DockSizePreset = "small" | "medium" | "large";
export type DockSide = "left" | "right" | "top" | "bottom";
export type DockOrientation = "vertical" | "horizontal";

export const DOCK_SIZE_PRESETS: readonly DockSizePreset[] = ["small", "medium", "large"];

export function orientationOf(side: DockSide): DockOrientation {
  return side === "left" || side === "right" ? "vertical" : "horizontal";
}

/** `PickyHUDExpansion` and `PickyHUDDockLayout` in Picky/HUD/PickyHUDLayoutPolicy.swift. */
export const HUD = {
  /** `detailWidth`, `PickyConversationCardHeightPolicy.defaultHeight` and `minimumHeight`, `PickyHUDCardSize.widthRange`. */
  cardWidth: 446,
  cardHeight: 640,
  cardMinHeight: 320,
  cardMinWidth: 360,
  cardBreathingRoom: 24,
  /** `panelGap`: between the rail and the card. */
  panelGap: 10,
  /** `dockEdgeMargin` and `screenMargin`. */
  dockEdgeMargin: 4,
  screenMargin: 8,
  /** `dockShadowHorizontalPadding`, `dockShadowTopPadding`, `dockShadowBottomPadding`: the Mac panel's transparent bleed. */
  shadowSide: 11,
  shadowTop: 13,
  shadowBottom: 19,
  /** `horizontalDockRailMaxLength`. */
  horizontalRailMaxLength: 720,
  /** The screen height neither the rail nor the card may use (`computeAvailableDockRailLength` in PickyHUDOverlayManager.swift). */
  verticalReserve: 160,
  /** `PickySettings.defaultDockTopAnchorPercent`. */
  defaultAnchorPercent: 22,
} as const;

/** What does not change with the preset (`PickyHUDDockMetrics` in PickyHUDLayoutPolicy.swift, `PickyHUDDockGroupRunningBadgeLayout`). */
export const DOCK = {
  utilityButtonSide: 24,
  utilitySpacing: 2,
  chromeSpacing: 6,
  handleInset: 16,
  collapseInset: 16,
  collapseHitDepth: 14,
  collapseNotchWidth: 28,
  notchDepth: 11,
  horizontalNotchMinLength: 23,
  minimizedSide: 32,
  outerCornerRadius: 14,
  separatorThickness: 0.5,
  rowSpacing: 3,
  rowCornerRadius: 8,
  rowActionSide: 18,
  groupCardOuterGap: 2,
  groupCardInnerBottom: 2,
  horizontalHandleWidth: 20,
  horizontalSeparatorWidth: 9,
  scrollFadeLength: 24,
  resizeTabDepth: 8,
  resizeTabLength: 32,
} as const;

/** Seconds and milliseconds of the dock's motion: PickyHUDDockExpansion.swift, PickyHUDDockRailView.swift, PickyHUDDockInteractionPolicy.swift. */
export const DOCK_TIMING = {
  expandDelayMs: 200,
  collapseDelayMs: 300,
  archiveRevealMs: 1_000,
  resizeTabGraceMs: 350,
  pullOutDwellMs: 500,
  autoScrollStepMs: 140,
} as const;

export interface DockMetrics {
  preset: DockSizePreset;
  /** Rows and headers grow with the font scale and never shrink below 1. */
  fontScale: number;
  listWidth: number;
  iconColumnWidth: number;
  rowHeight: number;
  rowGlyphSide: number;
  rowHorizontalPadding: number;
  attentionDotSide: number;
  groupHeaderHeight: number;
  groupSwatchSide: number;
  groupMemberIndent: number;
  /** How far a collapsed folder's running badge sits outside its corner. */
  groupRunningBadgeOutset: number;
  /** S: the name keeps the whole label lane. */
  dense: boolean;
  /** L: a second line with the status and the time. */
  showsDetailLine: boolean;
  titleFontSize: number;
  horizontalCellSide: number;
  horizontalPreviewHeight: number;
  horizontalGroupAddSlotWidth: number;
}

const PRESETS = {
  small: { listWidth: 112, iconColumnWidth: 28, row: 27, chip: 27, glyph: 15, padding: 5, dot: 5, swatch: 8, indent: 4, outset: 2 },
  medium: { listWidth: 168, iconColumnWidth: 36, row: 28, chip: 27, glyph: 15, padding: 6, dot: 6, swatch: 9, indent: 6, outset: 4 },
  large: { listWidth: 200, iconColumnWidth: 36, row: 38, chip: 38, glyph: 16, padding: 6, dot: 6, swatch: 9, indent: 6, outset: 4 },
} as const;

/** `PickyHUDDockMetrics`. */
export function dockMetrics(preset: DockSizePreset, fontScale = 1): DockMetrics {
  const size = PRESETS[preset];
  const grow = (base: number): number => Math.ceil(base * Math.max(1, fontScale));
  return {
    preset,
    fontScale,
    listWidth: size.listWidth,
    iconColumnWidth: size.iconColumnWidth,
    rowHeight: grow(size.row),
    rowGlyphSide: size.glyph,
    rowHorizontalPadding: size.padding,
    attentionDotSide: size.dot,
    groupHeaderHeight: grow(26),
    groupSwatchSide: size.swatch,
    groupMemberIndent: size.indent,
    groupRunningBadgeOutset: size.outset,
    dense: preset === "small",
    showsDetailLine: preset === "large",
    titleFontSize: preset === "small" ? 12 : 13,
    horizontalCellSide: Math.max(36, grow(size.chip) + 9),
    horizontalPreviewHeight: grow(30),
    horizontalGroupAddSlotWidth: grow(22),
  };
}

/** The CSS side of the table above. */
export function hudVariables(metrics: DockMetrics): Record<string, string> {
  const px = (value: number): string => `${value}px`;
  return {
    "--hud-font-scale": String(metrics.fontScale),
    "--dock-list-width": px(metrics.listWidth),
    "--dock-icon-lane": px(metrics.iconColumnWidth),
    "--dock-row-height": px(metrics.rowHeight),
    "--dock-row-padding": px(metrics.rowHorizontalPadding),
    "--dock-glyph-side": px(metrics.rowGlyphSide),
    "--dock-attention-dot": px(metrics.attentionDotSide),
    "--dock-header-height": px(metrics.groupHeaderHeight),
    "--dock-swatch-side": px(metrics.groupSwatchSide),
    "--dock-member-indent": px(metrics.groupMemberIndent),
    "--dock-running-outset": px(metrics.groupRunningBadgeOutset),
    "--dock-title-size": px(metrics.titleFontSize),
    "--dock-cell": px(metrics.horizontalCellSide),
    "--dock-preview-height": px(metrics.horizontalPreviewHeight),
    "--dock-add-slot": px(metrics.horizontalGroupAddSlotWidth),
  };
}
