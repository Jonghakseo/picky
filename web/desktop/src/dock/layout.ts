/**
 * What the rail draws and how long it is: ports of `PickyDockProjector` (Picky/HUD/Dock/PickyDockGrouping.swift),
 * `PickyHUDDockRailLayoutPolicy` (PickyHUDDockRailPolicy.swift) and `PickyHUDDockOverflowPolicy`. The rail's CSS adds up to
 * the same numbers; `tools/dock-geometry` checks the two against each other in a browser.
 */
import type { DockEntry, DockGroup } from "../../../client-core/src/page/protocol";
import { DOCK, HUD, orientationOf, type DockMetrics, type DockOrientation, type DockSide } from "../tokens";

export type { DockEntry, DockGroup };
export interface DockLayout {
  entries: DockEntry[];
}

/** Where a row is, or would land: an index among the top-level entries, or among a group's stored members. */
export type DockContainer = { kind: "topLevel"; index: number } | { kind: "group"; id: string; memberIndex: number };

/** One rendered row in list order. A group header has no container of its own. */
export type DockSlot = { kind: "session"; id: string; container: DockContainer } | { kind: "group"; id: string };

export interface DockProjection {
  items: DockEntry[];
  slots: DockSlot[];
}

export function groupWithId(layout: DockLayout, id: string): DockGroup | undefined {
  for (const entry of layout.entries) if (entry.kind === "group" && entry.group.id === id) return entry.group;
  return undefined;
}

export function containerOf(layout: DockLayout, sessionId: string): DockContainer | undefined {
  for (const [index, entry] of layout.entries.entries()) {
    if (entry.kind === "session") {
      if (entry.id === sessionId) return { kind: "topLevel", index };
      continue;
    }
    const memberIndex = entry.group.memberIds.indexOf(sessionId);
    if (memberIndex >= 0) return { kind: "group", id: entry.group.id, memberIndex };
  }
  return undefined;
}

export function sameContainer(a: DockContainer | undefined, b: DockContainer | undefined): boolean {
  if (!a || !b) return a === b;
  if (a.kind === "topLevel") return b.kind === "topLevel" && a.index === b.index;
  return b.kind === "group" && a.id === b.id && a.memberIndex === b.memberIndex;
}

/** A collapsed group contributes its header only; Pickles the layout does not name go to the end. */
export function projectDock(layout: DockLayout, visibleIds: readonly string[]): DockProjection {
  const visible = new Set(visibleIds);
  const seen = new Set<string>();
  const items: DockEntry[] = [];
  const slots: DockSlot[] = [];
  for (const [index, entry] of layout.entries.entries()) {
    if (entry.kind === "session") {
      if (!visible.has(entry.id)) continue;
      items.push(entry);
      slots.push({ kind: "session", id: entry.id, container: { kind: "topLevel", index } });
      seen.add(entry.id);
      continue;
    }
    const { group } = entry;
    items.push(entry);
    slots.push({ kind: "group", id: group.id });
    for (const [memberIndex, id] of group.memberIds.entries()) {
      if (!visible.has(id)) continue;
      seen.add(id);
      if (!group.isCollapsed) slots.push({ kind: "session", id, container: { kind: "group", id: group.id, memberIndex } });
    }
  }
  for (const id of visibleIds) {
    if (seen.has(id)) continue;
    items.push({ kind: "session", id });
    slots.push({ kind: "session", id, container: { kind: "topLevel", index: layout.entries.length } });
  }
  return { items, slots };
}

/** Rows for Pickles that are not there yet: at the end of their open group, else at the end of the dock. */
export function withPlaceholders(layout: DockLayout, placeholders: ReadonlyArray<{ id: string; groupId?: string }>): DockLayout {
  if (placeholders.length === 0) return layout;
  return {
    entries: layout.entries.map((entry) => {
      if (entry.kind !== "group" || entry.group.isCollapsed) return entry;
      const own = placeholders.filter(({ groupId }) => groupId === entry.group.id).map(({ id }) => id);
      return own.length === 0 ? entry : { ...entry, group: { ...entry.group, memberIds: [...entry.group.memberIds, ...own] } };
    }),
  };
}

/** Members of an expanded group that are drawn, in stored order. */
export function visibleMemberIds(projection: DockProjection, groupId: string): string[] {
  return projection.slots.flatMap((slot) => (slot.kind === "session" && slot.container.kind === "group" && slot.container.id === groupId ? [slot.id] : []));
}

/** Rows the number shortcuts count, in order: members of a collapsed group take no number. */
export function shortcutSessionIds(projection: DockProjection): string[] {
  return projection.slots.flatMap((slot) => (slot.kind === "session" ? [slot.id] : []));
}

/** Dock order with the members of folded groups (`PickyDockProjector.cycleSessionIDs`). */
export function cycleOrder(layout: DockLayout, activeIds: readonly string[]): string[] {
  const open = { entries: layout.entries.map((entry) => (entry.kind === "group" ? { ...entry, group: { ...entry.group, isCollapsed: false } } : entry)) };
  return [...new Set(shortcutSessionIds(projectDock(open, activeIds)))];
}

/** The entry that stands for a Pickle: its own row, or the header of the collapsed group that hides it. */
export function scrollTargetId(projection: DockProjection, sessionId: string): string | undefined {
  if (projection.slots.some((slot) => slot.kind === "session" && slot.id === sessionId)) return `session:${sessionId}`;
  for (const item of projection.items) if (item.kind === "group" && item.group.memberIds.includes(sessionId)) return `group:${item.group.id}`;
  return undefined;
}

export function entryId(entry: DockEntry): string {
  return entry.kind === "session" ? `session:${entry.id}` : `group:${entry.group.id}`;
}

/** A group folds per display; the Host's flag is only the default (`hudDockGroupCollapseByDisplayID`). */
export function withCollapse(entries: readonly DockEntry[], overrides: Readonly<Record<string, boolean>>): DockLayout {
  return {
    entries: entries.map((entry) => {
      const collapsed = entry.kind === "group" ? overrides[entry.group.id] : undefined;
      return entry.kind === "group" && collapsed !== undefined && collapsed !== entry.group.isCollapsed ? { ...entry, group: { ...entry.group, isCollapsed: collapsed } } : entry;
    }),
  };
}

export interface DockNotices {
  alarm: boolean;
  mail: boolean;
  /** `tall`: the row shows its second line at S and M too. */
  meeting?: boolean | "tall";
}
export const NO_NOTICES: DockNotices = { alarm: false, mail: false };

/** The list alone: rows, headers, placeholders and their gaps. */
export function listLength(projection: DockProjection, orientation: DockOrientation, metrics: DockMetrics): number {
  const vertical = orientation === "vertical";
  const row = vertical ? metrics.rowHeight : metrics.horizontalCellSide;
  if (projection.items.length === 0) return row;
  const header = vertical ? metrics.groupHeaderHeight : metrics.horizontalCellSide;
  const spacing = vertical ? DOCK.rowSpacing : 0;
  const last = projection.items.length - 1;
  let length = last * spacing;
  for (const [index, item] of projection.items.entries()) {
    if (item.kind === "session") {
      length += row;
      continue;
    }
    length += header;
    if (item.group.isCollapsed) {
      if (vertical && index > 0) length += DOCK.groupCardOuterGap;
      continue;
    }
    const members = visibleMemberIds(projection, item.group.id).length;
    length += Math.max(1, members) * (row + spacing);
    if (vertical) length += DOCK.groupCardInnerBottom;
    else if (members > 0) length += metrics.horizontalGroupAddSlotWidth;
    if (index > 0) length += DOCK.groupCardOuterGap;
    if (index < last) length += DOCK.groupCardOuterGap;
  }
  return length;
}

/** Handle, notices, separator, utilities and the minimize notch. An empty dock moves its `+` into the list. */
export function fixedChromeLength(side: DockSide, metrics: DockMetrics, hasAddUtility: boolean, notices: DockNotices = NO_NOTICES): number {
  const count = (notices.alarm ? 1 : 0) + (notices.mail ? 1 : 0) + (notices.meeting ? 1 : 0);
  if (orientationOf(side) === "horizontal") {
    const cell = metrics.horizontalCellSide;
    return DOCK.horizontalCompactHandleWidth + DOCK.horizontalCompactSeparatorWidth + cell * (hasAddUtility ? 2 : 1) + DOCK.collapseHitDepth + count * (cell + DOCK.horizontalCompactSeparatorWidth);
  }
  const utilities = hasAddUtility ? DOCK.utilityButtonSide * 2 + DOCK.utilitySpacing : DOCK.utilityButtonSide;
  const gap = DOCK.chromeSpacing * 2 + DOCK.chromeSeparatorThickness;
  return DOCK.handleInset + DOCK.collapseInset + utilities + gap + count * (metrics.rowHeight + gap) + (notices.meeting === "tall" ? metrics.twoLineRowHeight - metrics.rowHeight : 0);
}

/** The rail's width when vertical; its icon row and name row together when horizontal. Reserved whether or not it is expanded. */
export function railCrossSize(side: DockSide, metrics: DockMetrics): number {
  return orientationOf(side) === "vertical" ? metrics.listWidth : metrics.horizontalCellSide + metrics.horizontalPreviewHeight;
}

export interface RailLayout {
  railLength: number;
  /** What is left for the list; it scrolls when it needs more. */
  viewportLength: number;
  needsScroll: boolean;
}

export function overflowLayout(contentLength: number, availableLength: number, fixedLength: number): RailLayout {
  const content = Math.max(0, contentLength);
  const available = Math.max(0, availableLength);
  const railLength = Math.min(content, available);
  return { railLength, viewportLength: railLength - Math.min(Math.max(0, fixedLength), railLength), needsScroll: content > available };
}

export function railLayout(projection: DockProjection, side: DockSide, metrics: DockMetrics, availableLength: number, notices: DockNotices = NO_NOTICES, minimumListLength = 0): RailLayout {
  const fixed = fixedChromeLength(side, metrics, projection.items.length > 0, notices);
  return overflowLayout(fixed + Math.max(minimumListLength, listLength(projection, orientationOf(side), metrics)), availableLength, fixed);
}

/** `horizontalNotchLength`: a notch on a horizontal end fits the straight part of that edge. */
export function horizontalNotchLength(thickness: number, preferred: number = DOCK.collapseNotchWidth): number {
  const corner = Math.min(DOCK.outerCornerRadius, Math.max(0, (thickness - DOCK.horizontalNotchMinLength) / 2));
  return Math.min(preferred, Math.max(0, thickness - 2 * corner));
}

/** `notchShoulder(notchLength:)`. */
export function notchShoulder(length: number): number {
  return length >= 28 ? 8 : Math.max(3, Math.round(length * 0.22));
}

export interface Size {
  width: number;
  height: number;
}
export interface Point {
  x: number;
  y: number;
}
export interface Rect extends Point, Size {}

export function railSize(side: DockSide, metrics: DockMetrics, length: number): Size {
  const cross = railCrossSize(side, metrics);
  return orientationOf(side) === "vertical" ? { width: cross, height: length } : { width: length, height: cross };
}

/** `PickyHUDPlacement.minimizedButtonOrigin`: the restore button sits where the handle was. */
export function minimizedButtonOrigin(side: DockSide, metrics: DockMetrics, rail: Size): Point {
  const half = DOCK.minimizedSide / 2;
  if (orientationOf(side) === "vertical") {
    const center = side === "left" ? metrics.iconColumnWidth / 2 : rail.width - metrics.iconColumnWidth / 2;
    return { x: Math.min(Math.max(center - half, 0), Math.max(0, rail.width - half * 2)), y: DOCK.handleInset / 2 - half };
  }
  const cell = metrics.horizontalCellSide / 2;
  return { x: DOCK.horizontalCompactHandleWidth / 2 - half, y: (side === "top" ? cell : rail.height - cell) - half };
}

export { HUD };
