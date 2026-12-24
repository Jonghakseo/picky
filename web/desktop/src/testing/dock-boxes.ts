/**
 * Where every part of the rail belongs, added up from the metrics alone: rows, headers, gaps and chrome one after the other, as
 * `PickyHUDDockRailLayoutPolicy.listLength` counts them. The browser check compares it with what CSS made of the same dock.
 */
import type { DockMetrics, DockSide } from "../tokens";
import { DOCK, orientationOf } from "../tokens";
import { railCrossSize, visibleMemberIds, type DockNotices, type DockProjection, type Rect } from "../dock/layout";

/** Boxes by selector, in rail coordinates, for a rail that does not scroll. `length` is the rail's own. */
export function expectedDockBoxes(projection: DockProjection, side: DockSide, metrics: DockMetrics, notices: DockNotices): { boxes: Map<string, Rect>; length: number } {
  const vertical = orientationOf(side) === "vertical";
  const cross = railCrossSize(side, metrics);
  const boxes = new Map<string, Rect>();
  const cell = metrics.horizontalCellSide;
  const row = vertical ? metrics.rowHeight : cell;
  const header = vertical ? metrics.groupHeaderHeight : cell;
  let at: number = vertical ? DOCK.handleInset : DOCK.horizontalCompactHandleWidth;
  /** Members are indented on their label side, and every row's icon lane stays at the screen edge. */
  const put = (selector: string, length: number, indent = 0): void => {
    boxes.set(selector, vertical
      ? { x: side === "right" ? indent : 0, y: at, width: cross - indent, height: length }
      : { x: at, y: side === "bottom" ? metrics.horizontalPreviewHeight : 0, width: length, height: cell });
    if (vertical && selector.startsWith("[data-row=")) boxes.set(`${selector} .dock-lane-icon`, { x: side === "right" ? cross - metrics.iconColumnWidth : 0, y: -1, width: metrics.iconColumnWidth, height: -1 });
    at += length;
  };
  const rule = (): void => { at += vertical ? 2 * DOCK.chromeSpacing + DOCK.chromeSeparatorThickness : DOCK.horizontalCompactSeparatorWidth; };
  for (const [name, target] of [["alarm", '[data-notice="alarm"], [data-target="alarm"]'], ["mail", '[data-notice="mail"], [data-target="mail"]']] as const) {
    if (!notices[name]) continue;
    put(target, row);
    rule();
  }
  const last = projection.items.length - 1;
  for (const [index, item] of projection.items.entries()) {
    if (vertical && index > 0) at += DOCK.rowSpacing;
    if (item.kind === "session") {
      put(`[data-row="${item.id}"]`, row);
      continue;
    }
    const { group } = item;
    if (index > 0 && (vertical || !group.isCollapsed)) at += DOCK.groupCardOuterGap;
    put(`[data-group="${group.id}"]`, header);
    if (group.isCollapsed) continue;
    const members = visibleMemberIds(projection, group.id);
    for (const id of members.length > 0 ? members : [undefined]) {
      if (vertical) at += DOCK.rowSpacing;
      put(id === undefined ? `[data-empty-group="${group.id}"]` : `[data-row="${id}"]`, row, vertical && id !== undefined ? metrics.groupMemberIndent : 0);
    }
    if (vertical) at += DOCK.groupCardInnerBottom;
    else if (members.length > 0) put(`[data-add-slot="${group.id}"]`, metrics.horizontalGroupAddSlotWidth);
    if (index < last) at += DOCK.groupCardOuterGap;
  }
  const utility = vertical ? DOCK.utilityButtonSide : cell;
  if (projection.items.length === 0) put('.dock-list [data-target="newPickle"]', row);
  rule();
  if (projection.items.length > 0) {
    put('.dock-utilities [data-target="newPickle"]', utility);
    if (vertical) at += DOCK.utilitySpacing;
  }
  put('[data-target="archive"]', utility);
  return { boxes, length: at + (vertical ? DOCK.collapseInset : DOCK.collapseHitDepth) };
}
