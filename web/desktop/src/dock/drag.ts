/**
 * One press on the rail, from pointer down to its end: a click on release, or a drag once it moved more than 10 points
 * (`PickyHUDDockReorderPolicy.dragThreshold`). The rail captures the pointer, so the drag goes on when the preview recreates
 * the row, and outside the window. Nothing is sent before release.
 */
import type { RefObject } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { DOCK, DOCK_TIMING, hudTokens, orientationOf } from "../tokens";
import { axisOf, groupPlacement, groupPreview, placeSession, pullOutDistance, pullOutThreshold, resolveDrop, resolveGroupDrop, sessionDestination, sessionPreview, structureChanged, type AxisExtent, type DragReference } from "./drop";
import { autoScrollDirection, autoScrollTarget } from "./interaction";
import { containerOf, listLength, projectDock, sameContainer, type DockContainer, type DockLayout, type DockProjection, type Point } from "./layout";
import type { DockActions, DockModel } from "./model";
import { scrollAxisTo } from "./motion";

const DRAG_THRESHOLD = hudTokens.dockReorder.dragThreshold;
const AUTO_SCROLL_MS = hudTokens.motion.dockAutoScroll.duration;

export type Drag =
  | { kind: "session"; id: string; reference: DragReference; start: Point; center: Point; scroll: number; target: DockContainer | undefined; armed: boolean }
  | { kind: "group"; id: string; reference: DragReference; start: Point; center: Point; scroll: number; index: number; armed: boolean };

interface Press {
  pointerId: number;
  at: Point;
  row?: string;
  group?: string;
}

/** The layout to draw while `drag` is held. */
export function draggedLayout(layout: DockLayout, drag: Drag | undefined): DockLayout {
  if (!drag) return layout;
  if (drag.kind === "group") return groupPreview(layout, drag.id, drag.index);
  return drag.target ? sessionPreview(layout, drag.id, drag.target) : layout;
}

export interface DockDrag {
  drag: Drag | undefined;
  /** Moves the floating row; the rail draws it once. */
  floating: RefObject<HTMLDivElement | null>;
  onPointerDown(event: PointerEvent): void;
  onPointerMove(event: PointerEvent): void;
  onPointerUp(event: PointerEvent): void;
  cancel(): void;
}

export function useDockDrag(rail: RefObject<HTMLElement | null>, list: RefObject<HTMLElement | null>, model: DockModel, actions: DockActions, projection: DockProjection): DockDrag {
  const [drag, setDrag] = useState<Drag | undefined>(undefined);
  const latest = useRef({ model, actions, projection, drag });
  latest.current = { model, actions, projection, drag };
  const press = useRef<Press | undefined>(undefined);
  const pointer = useRef<Point>({ x: 0, y: 0 });
  const floating = useRef<HTMLDivElement>(null);
  const dwell = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scroller = useRef<{ direction: -1 | 1; timer: ReturnType<typeof setInterval> } | undefined>(undefined);

  const vertical = orientationOf(model.side) === "vertical";
  const orientation = orientationOf(model.side);
  const scrollOffset = (): number => (list.current ? (vertical ? list.current.scrollTop : list.current.scrollLeft) : 0);
  const change = (next: Drag | undefined): void => { latest.current.drag = next; setDrag(next); };

  const measure = (): { reference: DragReference; centers: Map<string, Point> } | undefined => {
    const root = rail.current;
    if (!root) return undefined;
    const origin = root.getBoundingClientRect();
    const extent = (box: DOMRect): AxisExtent => (vertical ? { lower: box.top - origin.top, upper: box.bottom - origin.top } : { lower: box.left - origin.left, upper: box.right - origin.left });
    const centers = new Map<string, Point>();
    const collect = (selector: string, key: "row" | "group" | "entry"): Map<string, AxisExtent> => new Map([...root.querySelectorAll<HTMLElement>(selector)].map((node) => {
      const box = node.getBoundingClientRect();
      if (key !== "group") centers.set(node.dataset[key]!, { x: (box.left + box.right) / 2 - origin.left, y: (box.top + box.bottom) / 2 - origin.top });
      return [node.dataset[key]!, extent(box)];
    }));
    const rows = collect("[data-row]", "row");
    const reference = {
      projection: latest.current.projection,
      centers: new Map([...rows].map(([id, { lower, upper }]) => [id, (lower + upper) / 2])),
      extents: collect("[data-entry]", "entry"),
      headers: collect("[data-group]", "group"),
    };
    return { reference, centers };
  };

  const stopScrolling = (): void => {
    clearInterval(scroller.current?.timer);
    scroller.current = undefined;
  };
  const stopDwell = (): void => {
    clearTimeout(dwell.current);
    dwell.current = undefined;
  };
  const finish = (): void => {
    stopScrolling();
    stopDwell();
    press.current = undefined;
    if (latest.current.drag) change(undefined);
  };

  const begin = (held: Press): void => {
    const measured = measure();
    const { layout } = latest.current.model;
    if (!measured) return;
    const base = { reference: measured.reference, start: held.at, scroll: scrollOffset(), armed: false };
    if (held.row !== undefined) {
      const center = measured.centers.get(held.row);
      if (center) change({ kind: "session", id: held.row, center, target: containerOf(layout, held.row), ...base });
    } else if (held.group !== undefined) {
      const center = measured.centers.get(`group:${held.group}`);
      const index = layout.entries.findIndex((entry) => entry.kind === "group" && entry.group.id === held.group);
      if (center && index >= 0) change({ kind: "group", id: held.group, center, index, ...base });
    }
  };

  /** Keeps a dragged group under the pointer wherever the preview has put its block. */
  const placeMoving = (): void => {
    const { drag: now } = latest.current;
    if (!now) return;
    const delta = { x: pointer.current.x - now.start.x, y: pointer.current.y - now.start.y };
    if (now.kind === "session") {
      if (floating.current) floating.current.style.transform = `translate(${delta.x}px, ${delta.y}px)`;
      return;
    }
    const block = rail.current?.querySelector<HTMLElement>(`[data-entry="${CSS.escape(`group:${now.id}`)}"]`);
    const origin = rail.current?.getBoundingClientRect();
    if (!block || !origin) return;
    block.style.transform = "none";
    const box = block.getBoundingClientRect();
    const home = { x: (box.left + box.right) / 2 - origin.left, y: (box.top + box.bottom) / 2 - origin.top };
    const offset = vertical ? { x: delta.x, y: now.center.y + delta.y - home.y } : { x: now.center.x + delta.x - home.x, y: delta.y };
    block.style.transform = `translate(${offset.x}px, ${offset.y}px)`;
  };

  const updateScrolling = (cursor: number | undefined): void => {
    const node = list.current;
    const root = rail.current;
    let direction: -1 | 0 | 1 = 0;
    if (cursor !== undefined && node && root) {
      const [origin, box] = [root.getBoundingClientRect(), node.getBoundingClientRect()];
      const viewport = vertical ? { lower: box.top - origin.top, upper: box.bottom - origin.top } : { lower: box.left - origin.left, upper: box.right - origin.left };
      direction = autoScrollDirection(cursor, viewport, scrollOffset(), listLength(latest.current.projection, orientation, latest.current.model.metrics));
    }
    if (direction === (scroller.current?.direction ?? 0)) return;
    stopScrolling();
    if (direction === 0) return;
    const step = (): void => {
      const measured = measure();
      const [origin, box] = [rail.current?.getBoundingClientRect(), list.current?.getBoundingClientRect()];
      if (!measured || !origin || !box || !list.current) return;
      const viewport = vertical ? { lower: box.top - origin.top, upper: box.bottom - origin.top } : { lower: box.left - origin.left, upper: box.right - origin.left };
      const extents = new Map<string, AxisExtent>([...measured.reference.headers].map(([id, extent]) => [`group:${id}`, extent]));
      for (const node of rail.current!.querySelectorAll<HTMLElement>("[data-row]")) {
        const row = node.getBoundingClientRect();
        extents.set(`session:${node.dataset.row}`, vertical ? { lower: row.top - origin.top, upper: row.bottom - origin.top } : { lower: row.left - origin.left, upper: row.right - origin.left });
      }
      const target = autoScrollTarget(direction as -1 | 1, viewport, new Map([...extents].map(([id, { lower, upper }]) => [id, (lower + upper) / 2])));
      const extent = target === undefined ? undefined : extents.get(target);
      if (!extent) return;
      scrollAxisTo(list.current, vertical, scrollOffset() + (direction > 0 ? extent.upper - viewport.upper : extent.lower - viewport.lower), AUTO_SCROLL_MS);
    };
    step();
    scroller.current = { direction, timer: setInterval(step, DOCK_TIMING.autoScrollStepMs) };
  };

  const follow = (): void => {
    const { drag: now, model: { layout, side, metrics, rows } } = latest.current;
    if (!now) return;
    placeMoving();
    const delta = { x: pointer.current.x - now.start.x, y: pointer.current.y - now.start.y };
    if (pullOutDistance(delta, side) > pullOutThreshold(side, metrics)) {
      updateScrolling(undefined);
      if (now.kind === "group") {
        if (!now.armed) change({ ...now, armed: true });
        return;
      }
      const home = containerOf(layout, now.id);
      if (!sameContainer(now.target, home)) change({ ...now, target: home });
      if (!now.armed) dwell.current ??= setTimeout(() => {
        dwell.current = undefined;
        const held = latest.current.drag;
        if (held?.kind === "session") change({ ...held, armed: true });
      }, DOCK_TIMING.pullOutDwellMs);
      return;
    }
    stopDwell();
    const railCursor = axisOf(now.center, orientation) + axisOf(delta, orientation);
    updateScrolling(railCursor);
    // The same pointer is further along the frozen list once it scrolled.
    const cursor = railCursor + scrollOffset() - now.scroll;
    if (now.kind === "group") {
      const index = resolveGroupDrop(cursor, layout, now.reference) ?? now.index;
      if (index !== now.index || now.armed) change({ ...now, index, armed: false });
      return;
    }
    const slotPitch = vertical ? metrics.rowHeight + DOCK.rowSpacing : metrics.horizontalCellSide;
    const target = resolveDrop({ sessionId: now.id, cursor, layout, reference: now.reference, activeIds: new Set(Object.keys(rows)), slotPitch }) ?? now.target;
    if (!sameContainer(target, now.target) || now.armed) change({ ...now, target, armed: false });
  };

  const commit = (held: Drag): void => {
    const { actions: act, model: { layout } } = latest.current;
    if (held.kind === "group") {
      if (held.armed) return act.removeGroup(held.id);
      const placement = groupPlacement(layout, held.id, held.index);
      const moved = layout.entries.findIndex((entry) => entry.kind === "group" && entry.group.id === held.id) !== held.index;
      if (moved && placement) act.moveGroup(held.id, placement);
      return;
    }
    if (held.armed) return act.archive(held.id);
    const destination = held.target && sessionDestination(layout, held.id, held.target);
    if (!destination || sameContainer(held.target, containerOf(layout, held.id))) return;
    // Dropped where it was, said another way: the Host would change nothing.
    if (JSON.stringify(placeSession(layout, held.id, destination)) !== JSON.stringify(layout)) act.moveSession(held.id, destination);
  };

  useEffect(() => {
    // The captured geometry describes the entries it was taken from.
    if (drag && structureChanged(drag.reference, projectDock(model.layout, Object.keys(model.rows)))) finish();
  });
  useLayoutEffect(placeMoving, [drag]);
  useEffect(() => {
    const node = list.current;
    const scrolled = (): void => { if (latest.current.drag) follow(); };
    node?.addEventListener("scroll", scrolled, { passive: true });
    return () => node?.removeEventListener("scroll", scrolled);
  });
  useEffect(() => () => { stopScrolling(); stopDwell(); }, []);

  return {
    drag,
    floating,
    cancel: finish,
    onPointerDown: (event) => {
      const target = event.target as Element;
      if (event.button !== 0 || press.current || target.closest("[data-control]")) return;
      const node = target.closest<HTMLElement>("[data-row], [data-group]");
      if (!node) return;
      const { row, group } = node.dataset;
      press.current = { pointerId: event.pointerId, at: { x: event.clientX, y: event.clientY }, ...(row === undefined ? {} : { row }), ...(group === undefined ? {} : { group }) };
      rail.current?.setPointerCapture(event.pointerId);
    },
    onPointerMove: (event) => {
      const held = press.current;
      if (!held || event.pointerId !== held.pointerId) return;
      pointer.current = { x: event.clientX, y: event.clientY };
      if (latest.current.drag) return follow();
      if (!latest.current.model.canEdit || Math.hypot(event.clientX - held.at.x, event.clientY - held.at.y) <= DRAG_THRESHOLD) return;
      begin(held);
      follow();
    },
    onPointerUp: (event) => {
      const held = press.current;
      if (!held || event.pointerId !== held.pointerId) return;
      const { drag: dragged, model: { layout }, actions: act } = latest.current;
      const moved = Math.hypot(event.clientX - held.at.x, event.clientY - held.at.y) > DRAG_THRESHOLD;
      finish();
      if (event.type === "pointercancel") return;
      if (dragged) return commit(dragged);
      if (moved) return;
      if (held.row !== undefined) return act.toggleCard(held.row);
      const entry = layout.entries.find((candidate) => candidate.kind === "group" && candidate.group.id === held.group);
      if (entry?.kind === "group") act.setCollapsed(entry.group.id, !entry.group.isCollapsed);
    },
  };
}
