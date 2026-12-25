/**
 * Where the windows of reports and tool histories open (Picky/HUD/Artifacts/PickyReportViewer.swift, `targetFrame` and
 * `PickyReportWindowPlacement`; ToolHistory/PickyToolHistoryViewer.swift, `targetFrame`). It imports nothing: the shell's own process uses
 * it too. The y axis grows downward.
 */
export interface Rect { x: number; y: number; width: number; height: number }

export const REPORT_WINDOW = { width: 860, height: 680, minimumWidth: 620, minimumHeight: 420 } as const;
export const HISTORY_WINDOW = { width: 900, height: 720, minimumWidth: 620, minimumHeight: 420 } as const;

/** First position: the top right of the work area, 24 points in. */
export function firstWindowFrame(size: { width: number; height: number }, workArea: Rect): Rect {
  const [width, height] = [Math.min(size.width, workArea.width - 48), Math.min(size.height, workArea.height - 48)];
  return { x: workArea.x + workArea.width - width - 24, y: workArea.y + 24, width, height };
}

/** Where a Pickle's report window was in this run, else the saved frame moved right and down until its corner is not on another report window's. */
export function reportWindowFrame(saved: Rect, remembered: Rect | undefined, open: readonly Rect[]): Rect {
  if (remembered) return remembered;
  let frame = saved;
  for (let tries = 0; tries < open.length && open.some((other) => Math.abs(other.x - frame.x) <= 4 && Math.abs(other.y - frame.y) <= 4); tries += 1) frame = { ...frame, x: frame.x + 28, y: frame.y + 28 };
  return frame;
}
