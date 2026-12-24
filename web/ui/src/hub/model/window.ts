/**
 * Where the Hub's window opens (`PickyHubWindowController`, `PickyHubPresentationDisplayPolicy`). The shell measures and moves; these
 * rules decide. Rectangles are in the display's own points, origin at the top left.
 */
import { hubTokens } from "../../desktop/tokens/hub";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Display {
  id: string;
  bounds: Rect;
}

export const HUB_WINDOW = { minimum: hubTokens.layout.minimumWindowSize, initial: hubTokens.layout.defaultWindowSize };

export function centeredFrame(workArea: Rect, size: { width: number; height: number } = HUB_WINDOW.initial): Rect {
  const width = Math.min(size.width, workArea.width);
  const height = Math.min(size.height, workArea.height);
  return { x: workArea.x + (workArea.width - width) / 2, y: workArea.y + (workArea.height - height) / 2, width, height };
}

const covers = (window: Rect, display: Rect): boolean =>
  Math.abs(window.x - display.x) <= 1 && Math.abs(window.y - display.y) <= 1 && Math.abs(window.width - display.width) <= 1 && Math.abs(window.height - display.height) <= 1;

/** Displays that another app covers completely. A maximized window leaves the taskbar and does not count. */
export const fullScreenDisplays = (displays: readonly Display[], otherWindows: readonly Rect[]): ReadonlySet<string> =>
  new Set(displays.filter(({ bounds }) => otherWindows.some((window) => covers(window, bounds))).map(({ id }) => id));

/** The display the Hub opens on: the one it was called from, unless another app is full screen there and a normal one is left. */
export function presentationDisplay({ requested, current, displays, otherWindows }: { requested?: string; current?: string; displays: readonly Display[]; otherWindows: readonly Rect[] }): string | undefined {
  if (requested === undefined) return undefined;
  const covered = fullScreenDisplays(displays, otherWindows);
  if (!covered.has(requested)) return requested;
  const normal = displays.map(({ id }) => id).filter((id) => !covered.has(id));
  return current !== undefined && normal.includes(current) ? current : (normal[0] ?? requested);
}

/** An open or minimized Hub stays where it is; only a closed one, or one left behind another app's full screen, moves. */
export const relocates = (window: { isVisible: boolean; isMinimized: boolean; isOnActiveSpace: boolean }, requested: string | undefined, destination: string | undefined): boolean =>
  !(window.isVisible || window.isMinimized) || (destination !== requested && !window.isOnActiveSpace);
