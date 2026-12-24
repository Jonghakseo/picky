/** What every part of the calendar's card reads. */
import { createContext } from "preact";
import { useContext } from "preact/hooks";
import type { CalendarItem } from "../model/items";
import type { LaneCell, LaneRow } from "../model/lane";
import type { Occurrence } from "../model/projection";
import type { CronJob } from "../model/types";

export interface CalendarScene {
  now: number;
  selectedItemId?: string;
  openItem(item: CalendarItem): void;
  openDay(day: number): void;
  /** The runs of a cell, or its job when it has none of its own. */
  openCell(row: LaneRow, day: number, cell: LaneCell): void;
  openRuns(day: number, runs: readonly Occurrence[]): void;
  openRun(run: Occurrence): void;
  openJob(job: CronJob): void;
}
export const CalendarContext = createContext<CalendarScene>(undefined as unknown as CalendarScene);
export const useCalendar = (): CalendarScene => useContext(CalendarContext);
