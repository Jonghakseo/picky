/** PickyTests/PickyReportSidePanelTests.swift, `reopenedPickleWindowReturnsToItsFrameAndNewWindowsDoNotStack`. The shell's use of it: windows/shell/src/report-windows.test.ts. */
import { expect, it } from "vitest";
import { firstWindowFrame, HISTORY_WINDOW, REPORT_WINDOW, reportWindowFrame } from "./window-frame";

it("a first window stands 24 points in from the top right, and is smaller where the screen is", () => {
  expect(firstWindowFrame(REPORT_WINDOW, { x: 0, y: 0, width: 1440, height: 860 })).toEqual({ x: 556, y: 24, width: 860, height: 680 });
  expect(firstWindowFrame(HISTORY_WINDOW, { x: 100, y: 30, width: 1440, height: 860 })).toEqual({ x: 616, y: 54, width: 900, height: 720 });
  expect(firstWindowFrame(REPORT_WINDOW, { x: 0, y: 0, width: 800, height: 600 })).toEqual({ x: 24, y: 24, width: 752, height: 552 });
});

it("a report window returns to its own place, else moves by 28 until its corner is more than 4 points from every other", () => {
  const saved = { x: 556, y: 24, width: 860, height: 680 };
  const next = { ...saved, x: 584, y: 52 };
  expect(reportWindowFrame(saved, undefined, [{ ...saved, x: saved.x + 4, y: saved.y - 4 }])).toEqual(next);
  expect(reportWindowFrame(saved, undefined, [{ ...saved, x: saved.x + 5 }])).toEqual(saved);
  expect(reportWindowFrame(saved, undefined, [saved, next])).toEqual({ ...saved, x: 612, y: 80 });
  expect(reportWindowFrame(saved, next, [next])).toEqual(next);
});
