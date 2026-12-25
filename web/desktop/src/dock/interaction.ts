/**
 * The dock's small rules, free of the DOM: ports of `PickyHUDDockExpansionState`, `PickyHUDDockPreviewTargetPolicy`
 * (Picky/HUD/Dock/PickyHUDDockExpansion.swift), `PickyHUDDockInteractionPolicy`, `PickyHUDDockResizePolicy`,
 * `PickyHUDDockAutoScrollPolicy` and `PickyHUDDockScrollFadePolicy` (PickyHUDDockListChrome.swift).
 */
import type { DockRow, SessionStatus } from "../../../client-core/src/page/protocol";
import { DOCK_SIZE_PRESETS, DOCK_TIMING, hudTokens, type DockSide, type DockSizePreset } from "../tokens";
import type { AxisExtent } from "./drop";
import type { Point } from "./layout";

/* Expansion ---------------------------------------------------------------------------------------------------------------- */

/** One deadline per rail, in ms. Coming back cancels a pending collapse; a hold opens at once, without the dwell. */
export class ExpansionState {
  isExpanded = false;
  deadline: number | undefined;
  private pending = false;

  update(pointerInside: boolean, heldOpen: boolean, now: number): void {
    if (heldOpen) {
      this.isExpanded = true;
      this.deadline = undefined;
    } else if (pointerInside === this.isExpanded) {
      this.deadline = undefined;
    } else if (this.deadline === undefined || this.pending !== pointerInside) {
      this.pending = pointerInside;
      this.deadline = now + (pointerInside ? DOCK_TIMING.expandDelayMs : DOCK_TIMING.collapseDelayMs);
    }
  }

  advance(now: number): void {
    if (this.deadline === undefined || now < this.deadline) return;
    this.isExpanded = this.pending;
    this.deadline = undefined;
  }
}

/** What the horizontal rail's name row shows. */
export type PreviewTarget = { kind: "session" | "group" | "groupAdd"; id: string } | { kind: "newPickle" | "archive" | "alarm" | "mail" | "meeting" };

/** With the pointer away: the alarm, the mail notice, the open Pickle. Over the dock: the cell last pointed at. */
export function previewTarget(input: { hovered: boolean; alarm: boolean; mail: boolean; openId: string | undefined; last: PreviewTarget | undefined }): PreviewTarget {
  const notice: PreviewTarget | undefined = input.alarm ? { kind: "alarm" } : input.mail ? { kind: "mail" } : undefined;
  const open: PreviewTarget | undefined = input.openId === undefined ? undefined : { kind: "session", id: input.openId };
  if (!input.hovered && (notice ?? open)) return (notice ?? open)!;
  return input.last ?? notice ?? open ?? { kind: "newPickle" };
}

/* Which card is open ------------------------------------------------------------------------------------------------------- */

export function openAfterClick(current: string | undefined, clicked: string): string | undefined {
  return current === clicked ? undefined : clicked;
}

/** Shortcut numbers cover the first nine visible rows. A number without a row changes nothing. */
export function openAfterNumber(current: string | undefined, visibleIds: readonly string[], number: number): string | undefined {
  const target = number >= 1 && number <= 9 ? visibleIds[number - 1] : undefined;
  return target === undefined ? current : openAfterClick(current, target);
}

export function openAfterCycle(current: string | undefined, orderedIds: readonly string[], direction: 1 | -1): string | undefined {
  if (orderedIds.length === 0) return current;
  const at = current === undefined ? -1 : orderedIds.indexOf(current);
  const base = at >= 0 ? at : direction > 0 ? -1 : 0;
  return orderedIds[(base + direction + orderedIds.length) % orderedIds.length];
}

/* Row menu ----------------------------------------------------------------------------------------------------------------- */

export function canCompact(status: SessionStatus): boolean {
  return status === "completed" || status === "blocked" || status === "failed" || status === "cancelled";
}

export function canStop(status: SessionStatus): boolean {
  return status !== "completed" && status !== "failed" && status !== "cancelled";
}

/** The Pickle's name, else its folder, else nothing for the caller to word. */
export function rowTitle(row: Pick<DockRow, "title" | "cwd">): string {
  return row.title.trim() || (row.cwd ?? "").split(/[/\\]/).filter(Boolean).at(-1) || "";
}

/* Resize tab --------------------------------------------------------------------------------------------------------------- */

const RESIZE_STEP = hudTokens.dockResize.stepDistance;

/** 40 points of travel toward the interior buy one size; going back out of a size needs half a step more. Y grows downward. */
export function presetAfterDrag(start: DockSizePreset, current: DockSizePreset, delta: Point, side: DockSide): DockSizePreset {
  const growth = { right: -delta.x, left: delta.x, bottom: -delta.y, top: delta.y }[side];
  if (!Number.isFinite(growth)) return current;
  const [from, now] = [DOCK_SIZE_PRESETS.indexOf(start), DOCK_SIZE_PRESETS.indexOf(current)];
  const index = Math.min(DOCK_SIZE_PRESETS.length - 1, Math.max(0, from + Math.trunc(growth / RESIZE_STEP)));
  const stepsBack = Math.abs(index - now) === 1 && Math.abs(index - from) < Math.abs(now - from);
  if (stepsBack && Math.abs(growth - (now - from) * RESIZE_STEP) < RESIZE_STEP / 2) return current;
  return DOCK_SIZE_PRESETS[index]!;
}

/* Scrolling ---------------------------------------------------------------------------------------------------------------- */

/** Which ends of the list hide rows. */
export function scrollFades(offset: number, contentLength: number, viewportLength: number): { leading: boolean; trailing: boolean } {
  if (contentLength <= viewportLength + 0.5) return { leading: false, trailing: false };
  return { leading: offset > 0.5, trailing: offset < contentLength - viewportLength - 0.5 };
}

/** -1 toward the start, 1 toward the end, 0 while the pointer is away from an end that hides rows. */
export function autoScrollDirection(cursor: number, viewport: AxisExtent, offset: number, contentLength: number): -1 | 0 | 1 {
  const fades = scrollFades(offset, contentLength, viewport.upper - viewport.lower);
  if (cursor < viewport.lower + hudTokens.dockAutoScroll.edgeZone && fades.leading) return -1;
  if (cursor > viewport.upper - hudTokens.dockAutoScroll.edgeZone && fades.trailing) return 1;
  return 0;
}

/** The first row whose center is past the end being scrolled toward. */
export function autoScrollTarget(direction: -1 | 1, viewport: AxisExtent, centers: ReadonlyMap<string, number>): string | undefined {
  let best: { id: string; center: number } | undefined;
  for (const [id, center] of centers) {
    const past = direction > 0 ? center > viewport.upper + 0.5 : center < viewport.lower - 0.5;
    if (past && (!best || (center - best.center) * direction < 0)) best = { id, center };
  }
  return best?.id;
}
