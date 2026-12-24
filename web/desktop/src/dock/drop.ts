/**
 * Where a dragged row or group lands, and how the move is said to the Host: ports of `PickyDockDropResolver`
 * (Picky/HUD/Dock/PickyDockGrouping.swift), `PickyHUDDockRenderPolicy` and `PickyHUDDockDragGeometry`
 * (PickyHUDDockRailPolicy.swift), `PickyHUDDockGroupDropCandidateBuilder` and `PickyDockMoveAnchors`. All of it works on
 * geometry captured when the drag began, so the preview that follows never moves the target under the pointer.
 */
import type { CommandArgs } from "../../../client-core/src/page/protocol";
import { hudTokens, orientationOf, type DockMetrics, type DockOrientation, type DockSide } from "../tokens";
import { containerOf, entryId, groupWithId, sameContainer, type DockContainer, type DockEntry, type DockLayout, type DockProjection, type Point } from "./layout";

export type DockPlacement = CommandArgs<"dock.moveGroup">["placement"];
/** Without a group: the top level. */
export interface SessionDestination {
  groupId?: string;
  placement: DockPlacement;
}

/** The part of the rail's long axis an entry covers, in rail coordinates. */
export interface AxisExtent {
  lower: number;
  upper: number;
}

/** What was measured at pickup. */
export interface DragReference {
  projection: DockProjection;
  /** Row centers along the axis, by session id. */
  centers: ReadonlyMap<string, number>;
  /** Top-level entries, by `entryId`: a group spans its header and members. */
  extents: ReadonlyMap<string, AxisExtent>;
  /** Group headers, by group id. */
  headers: ReadonlyMap<string, AxisExtent>;
}

/* Anchors ------------------------------------------------------------------------------------------------------------------ */

/** Before the entry now at `index`, or the end past the last one. */
function placementAt(index: number, remaining: readonly string[]): DockPlacement {
  const anchorId = remaining[Math.max(0, index)];
  return anchorId === undefined ? { kind: "end" } : { kind: "before", anchorId };
}

const anchorKey = (entry: DockEntry): string => (entry.kind === "session" ? entry.id : entry.group.id);

/** The final index `destination` names, as a neighbour: the Host may have changed the layout since. */
export function sessionDestination(layout: DockLayout, sessionId: string, destination: DockContainer): SessionDestination | undefined {
  if (destination.kind === "topLevel") return { placement: placementAt(destination.index, layout.entries.map(anchorKey).filter((key) => key !== sessionId)) };
  const group = groupWithId(layout, destination.id);
  return group && { groupId: group.id, placement: placementAt(destination.memberIndex, group.memberIds.filter((id) => id !== sessionId)) };
}

export function groupPlacement(layout: DockLayout, groupId: string, topLevelIndex: number): DockPlacement | undefined {
  return groupWithId(layout, groupId) && placementAt(topLevelIndex, layout.entries.map(anchorKey).filter((key) => key !== groupId));
}

function placed<T>(item: T, into: readonly T[], placement: DockPlacement, key: (value: T) => string): T[] {
  const next = [...into];
  const at = placement.kind === "end" ? -1 : into.findIndex((value) => key(value) === placement.anchorId);
  if (at < 0) next.push(item);
  else next.splice(placement.kind === "after" ? at + 1 : at, 0, item);
  return next;
}

/** The Host's own anchored move, for what is drawn until its answer arrives. */
export function placeSession(layout: DockLayout, sessionId: string, destination: SessionDestination): DockLayout {
  const { groupId, placement } = destination;
  if (groupId !== undefined && !groupWithId(layout, groupId)) return layout;
  const without = layout.entries.flatMap((entry): DockEntry[] => {
    if (entry.kind === "session") return entry.id === sessionId ? [] : [entry];
    return [entry.group.memberIds.includes(sessionId) ? { kind: "group", group: { ...entry.group, memberIds: entry.group.memberIds.filter((id) => id !== sessionId) } } : entry];
  });
  if (groupId === undefined) return { entries: placed<DockEntry>({ kind: "session", id: sessionId }, without, placement, anchorKey) };
  return {
    entries: without.map((entry) => (entry.kind === "group" && entry.group.id === groupId
      ? { kind: "group", group: { ...entry.group, memberIds: placed(sessionId, entry.group.memberIds, placement, (id) => id) } }
      : entry)),
  };
}

export function placeGroup(layout: DockLayout, groupId: string, placement: DockPlacement): DockLayout {
  const entry = layout.entries.find((candidate) => candidate.kind === "group" && candidate.group.id === groupId);
  if (!entry) return layout;
  return { entries: placed(entry, layout.entries.filter((candidate) => candidate !== entry), placement, anchorKey) };
}

/** What the rail draws while a row is held over `destination`. A collapsed group has no slot to show, so the gap stays put. */
export function sessionPreview(layout: DockLayout, sessionId: string, destination: DockContainer): DockLayout {
  if (sameContainer(containerOf(layout, sessionId), destination)) return layout;
  if (destination.kind === "group" && groupWithId(layout, destination.id)?.isCollapsed !== false) return layout;
  const anchored = sessionDestination(layout, sessionId, destination);
  return anchored ? placeSession(layout, sessionId, anchored) : layout;
}

export function groupPreview(layout: DockLayout, groupId: string, topLevelIndex: number): DockLayout {
  const placement = groupPlacement(layout, groupId, topLevelIndex);
  return placement ? placeGroup(layout, groupId, placement) : layout;
}

/* Drop resolution ---------------------------------------------------------------------------------------------------------- */

interface GroupCandidate {
  groupId: string;
  memberIndex: number;
  center: number;
  halfExtent: number;
  /** End of the whole block, so an expanded last group is left only past its members. */
  trailingEdge: number;
}

interface SlotCandidate {
  container: DockContainer;
  center: number;
}

function groupCandidates(reference: DragReference, layout: DockLayout, visible: ReadonlySet<string>): GroupCandidate[] {
  return reference.projection.slots.flatMap((slot): GroupCandidate[] => {
    if (slot.kind !== "group") return [];
    const group = groupWithId(layout, slot.id);
    const header = reference.headers.get(slot.id);
    if (!group || !header) return [];
    const firstVisible = group.memberIds.findIndex((id) => visible.has(id));
    const center = (header.lower + header.upper) / 2;
    return [{
      groupId: slot.id,
      memberIndex: firstVisible < 0 ? group.memberIds.length : firstVisible,
      center,
      halfExtent: (header.upper - header.lower) / 2,
      trailingEdge: Math.max(header.upper, reference.extents.get(`group:${slot.id}`)?.upper ?? -Infinity),
    }];
  });
}

/** The gap between two neighbours, one of them a group, takes a drop between them. */
function boundaryCandidates(reference: DragReference, layout: DockLayout, sessionId: string): SlotCandidate[] {
  const container = containerOf(layout, sessionId);
  const sourceIndex = container?.kind === "topLevel" ? container.index : undefined;
  const { items } = reference.projection;
  return items.slice(1).flatMap((right, index): SlotCandidate[] => {
    const left = items[index]!;
    if (left.kind !== "group" && right.kind !== "group") return [];
    const [before, after] = [reference.extents.get(entryId(left)), reference.extents.get(entryId(right))];
    const rightIndex = layoutIndexOf(layout, entryId(right));
    if (!before || !after || rightIndex < 0) return [];
    return [{ container: { kind: "topLevel", index: rightIndex - (sourceIndex !== undefined && sourceIndex < rightIndex ? 1 : 0) }, center: (before.upper + after.lower) / 2 }];
  });
}

function layoutIndexOf(layout: DockLayout, id: string): number {
  return layout.entries.findIndex((entry) => entryId(entry) === id);
}

export interface DropInput {
  sessionId: string;
  /** The pointer along the axis, in the coordinates of `reference`. */
  cursor: number;
  layout: DockLayout;
  reference: DragReference;
  /** Pickles that are not archived. The layout may name others, which are not drawn and take no part in its edges. */
  activeIds: ReadonlySet<string>;
  /** Row pitch, or the cell's side when horizontal. */
  slotPitch: number;
}

/** The container the dragged Pickle would land in now, or undefined without any candidate. */
export function resolveDrop({ sessionId, cursor, layout, reference, activeIds: visible, slotPitch }: DropInput): DockContainer | undefined {
  const slots = reference.projection.slots.flatMap((slot): SlotCandidate[] => {
    const center = slot.kind === "session" ? reference.centers.get(slot.id) : undefined;
    return slot.kind === "session" && center !== undefined ? [{ container: slot.container, center }] : [];
  });
  const groups = groupCandidates(reference, layout, visible);
  let target = nearest([...slots, ...boundaryCandidates(reference, layout, sessionId)], cursor)?.container;
  // The header is an explicit target: inside it, grouping wins over any gap nearby.
  const inside = nearest(groups.filter((group) => Math.abs(group.center - cursor) <= group.halfExtent), cursor);
  if (inside) target = { kind: "group", id: inside.groupId, memberIndex: inside.memberIndex };

  const shown = layout.entries.filter((entry) => entry.kind === "group" || visible.has(entry.id));
  const [first, last] = [shown[0], shown.at(-1)];
  target = groupEdgeInsertion(sessionId, cursor, slots, layout, first, last, slotPitch * 0.4) ?? target;

  const centers = slots.map(({ center }) => center);
  const firstGroup = first?.kind === "group" ? groups.find((group) => group.groupId === first.group.id) : undefined;
  const lastGroup = last?.kind === "group" ? groups.find((group) => group.groupId === last.group.id) : undefined;
  const margin = slotPitch * 0.6;
  if (firstGroup ? cursor < firstGroup.center - firstGroup.halfExtent : centers.length > 0 && cursor < Math.min(...centers) - margin && canEscape(first, sessionId)) {
    target = { kind: "topLevel", index: 0 };
  }
  if (lastGroup ? cursor > lastGroup.trailingEdge : centers.length > 0 && cursor > Math.max(...centers) + margin && canEscape(last, sessionId)) {
    target = { kind: "topLevel", index: layout.entries.length };
  }
  return target;
}

function nearest<T extends { center: number }>(candidates: readonly T[], cursor: number): T | undefined {
  let best: T | undefined;
  for (const candidate of candidates) if (!best || Math.abs(candidate.center - cursor) < Math.abs(best.center - cursor)) best = candidate;
  return best;
}

/** An expanded group's first and last rows take an insertion at its start and end. */
function groupEdgeInsertion(sessionId: string, cursor: number, slots: readonly SlotCandidate[], layout: DockLayout, first: DockEntry | undefined, last: DockEntry | undefined, margin: number): DockContainer | undefined {
  let best: { container: DockContainer; distance: number } | undefined;
  const consider = (container: DockContainer, distance: number): void => {
    if (!best || distance < best.distance) best = { container, distance };
  };
  for (const entry of layout.entries) {
    if (entry.kind !== "group") continue;
    const { id, memberIds } = entry.group;
    const members = slots.flatMap(({ container, center }) => (container.kind === "group" && container.id === id ? [{ index: container.memberIndex, center }] : [])).sort((a, b) => a.center - b.center);
    const [top, bottom] = [members[0], members.at(-1)];
    if (!top || !bottom) continue;
    const isMember = memberIds.includes(sessionId);
    if (cursor < top.center && (cursor >= top.center - margin || (entry === first && !isMember))) consider({ kind: "group", id, memberIndex: 0 }, top.center - cursor);
    if (cursor > bottom.center && (cursor <= bottom.center + margin || (entry === last && !isMember))) consider({ kind: "group", id, memberIndex: bottom.index + 1 }, cursor - bottom.center);
  }
  return best?.container;
}

/** Past an edge row, or out of the edge group the Pickle is being taken from. */
function canEscape(entry: DockEntry | undefined, sessionId: string): boolean {
  return entry?.kind !== "group" || entry.group.memberIds.includes(sessionId);
}

/** The top-level index a dragged group would take: that of the entry whose center is nearest. */
export function resolveGroupDrop(cursor: number, layout: DockLayout, reference: DragReference): number | undefined {
  const candidates = reference.projection.items.flatMap((item) => {
    const extent = reference.extents.get(entryId(item));
    return extent ? [{ id: entryId(item), center: (extent.lower + extent.upper) / 2 }] : [];
  });
  const found = nearest(candidates, cursor);
  const index = found ? layoutIndexOf(layout, found.id) : -1;
  return index < 0 ? undefined : index;
}

/** The captured geometry describes these entries only; another client's change ends the drag. */
export function structureChanged(reference: DragReference, current: DockProjection): boolean {
  return reference.projection.items.map(entryId).join("\n") !== current.items.map(entryId).join("\n");
}

/* Pointer geometry --------------------------------------------------------------------------------------------------------- */

export function axisOf(point: Point, orientation: DockOrientation): number {
  return orientation === "vertical" ? point.y : point.x;
}

/** How far the pointer went away from the dock's edge, toward the screen's interior. */
export function pullOutDistance(delta: Point, side: DockSide): number {
  switch (side) {
    case "left": return delta.x;
    case "right": return -delta.x;
    case "top": return delta.y;
    case "bottom": return -delta.y;
  }
}

/** Half the rail and 40 more: the row must clearly leave the dock. */
export function pullOutThreshold(side: DockSide, metrics: DockMetrics): number {
  return (orientationOf(side) === "vertical" ? metrics.listWidth : metrics.horizontalCellSide) / 2 + hudTokens.dock.pullOutMargin;
}
