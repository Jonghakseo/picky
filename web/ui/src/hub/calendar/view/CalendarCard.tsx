/** The calendar itself: toolbar, view, and the details beside it or in a popover (`PickyHubCronCalendarView`). */
import type { JSX } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { t } from "../../../i18n";
import { HubGlyphButton } from "../../components/buttons";
import { HubDisclosureRow } from "../../components/cards";
import { px, useHub } from "../../components/environment";
import { HubPopover, type PopoverPoint } from "../../components/popover";
import { HubInlineStatus } from "../../components/states";
import { movedAnchor, shownDays, spanOf, startOfDay, type CalendarMode, type Span } from "../model/days";
import { itemsByDay, itemsOf, makeItems, showsConnectSentence, type CalendarItem } from "../model/items";
import { jobTitle } from "../model/jobs";
import { layoutJobs } from "../model/lane";
import { openingHour } from "../model/timeline";
import type { CalendarActions, CalendarData, CronJob, Instructions } from "../model/types";
import { CalendarContext, type CalendarScene } from "./context";
import { Agenda, DayList } from "./DayLists";
import { DayView } from "./DayView";
import { ItemDetail } from "./ItemDetail";
import { JobDetail, type JobRecovery } from "./JobDetail";
import { JobsLane } from "./JobsLane";
import { MonthGrid } from "./MonthGrid";
import { canStep, currentRun, reconciled, runOfJob, selectedItem, selectItem, selectRuns, stepped, type Selection, type Shown } from "./selection";
import { Toolbar } from "./Toolbar";
import { useWidth } from "./use-width";
import { WeekGrid, type GridFocus } from "./WeekGrid";

/** The same for the same thing chosen twice. */
const keyOf = (selection: Selection | undefined): string => JSON.stringify(selection, (_, value: unknown) => (value instanceof Set ? [...value] : value));

/** Widths at a font scale of 1 (`usesPanel`, `mainContent`). */
const PANEL_WIDTH = 760;
const GRID_WIDTH = 660;

export interface CalendarCardProps {
  data: CalendarData;
  jobs: readonly CronJob[];
  now: number;
  isActive: boolean;
  actions: CalendarActions;
  recovery: JobRecovery;
  onPeriod: (period: Span) => void;
  onConnect: () => void;
  onRetry: () => void;
  onOpenBriefing: (inboxItemId: string) => void;
  onExclude: (item: CalendarItem, seriesRef: string, title: string) => void;
}

/** Reads a run's instructions, and again when its job changes. An answer for another run is dropped. */
function useInstructions(selection: Selection | undefined, jobs: readonly CronJob[], read: CalendarActions["readInstructions"]): Instructions {
  const [loaded, setLoaded] = useState<{ id: string; instructions: Instructions }>();
  const run = selection?.kind === "run" ? selection.run : undefined;
  useEffect(() => {
    if (!run) return;
    let isCurrent = true;
    void read(run.job.id, run.kind === "actual" ? run.at : undefined).catch((): Instructions => ({ kind: "unreadable" })).then((instructions) => { if (isCurrent) setLoaded({ id: run.id, instructions }); });
    return () => { isCurrent = false; };
  }, [run?.id, jobs]);
  return run && loaded?.id === run.id ? loaded.instructions : { kind: "loading" };
}

/** Up, Down and Esc for the panel, from anywhere in the window. The focus stays where it is; typing and dialogs keep their keys. */
function usePanelKeys(isOn: boolean, step: (by: 1 | -1) => boolean, close: () => void): void {
  const { modals } = useHub();
  const latest = useRef({ step, close });
  latest.current = { step, close };
  useEffect(() => {
    if (!isOn) return;
    const onKey = (event: KeyboardEvent): void => {
      const isTyping = event.target instanceof HTMLElement && event.target.closest("input, textarea, [contenteditable]") !== null;
      if (event.defaultPrevented || isTyping || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || modals.presentation.peek()) return;
      const isHandled = event.key === "Escape" ? (latest.current.close(), true) : event.key === "ArrowUp" ? latest.current.step(-1) : event.key === "ArrowDown" && latest.current.step(1);
      if (isHandled) event.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isOn]);
}

/** Where the week opens. Events that arrive later move an empty grid once. */
function useGridFocus(items: readonly CalendarItem[], period: Span, now: number): [GridFocus, () => void] {
  const [focus, setFocus] = useState<GridFocus>(() => ({ hour: openingHour(items, now), request: 0 }));
  const isWaiting = useRef(items.length === 0);
  const refocus = (): void => setFocus(({ request }) => ({ hour: openingHour(items, now), request: request + 1 }));
  const shown = useRef(period.start);
  useEffect(() => {
    const isNewPeriod = shown.current !== period.start;
    if (isNewPeriod) shown.current = period.start;
    if (isNewPeriod || (isWaiting.current && items.length > 0)) refocus();
    if (isNewPeriod || items.length > 0) isWaiting.current = items.length === 0;
  }, [period.start, items]);
  return [focus, refocus];
}

export function CalendarCard({ data, jobs, now, isActive, actions, recovery, onPeriod, onConnect, onRetry, onOpenBriefing, onExclude }: CalendarCardProps): JSX.Element {
  const { fontScale } = useHub();
  const [mode, setMode] = useState<CalendarMode>("week");
  const [anchor, setAnchor] = useState(now);
  const [selected, setSelection] = useState<Selection>();
  /** The user's choice for the jobs lane, until the period changes. */
  const [laneChoice, setLaneChoice] = useState<boolean>();
  const [showsInactive, setShowsInactive] = useState(false);
  const [box, width] = useWidth<HTMLDivElement>();
  const opener = useRef<HTMLElement | null>(null);
  /** Where the pointer opened the popover: among many small items its arrow says which. The keyboard has no such spot. */
  const spot = useRef<PopoverPoint | undefined>(undefined);
  /** What the press that is under way closed. Its click would open it again. */
  const pressedAway = useRef<string | undefined>(undefined);

  const days = useMemo(() => shownDays(mode, anchor), [mode, startOfDay(anchor)]);
  const period = useMemo(() => spanOf(days), [days]);
  const items = useMemo(() => makeItems(data.meetings, data.events, period), [data.meetings, data.events, period]);
  const layout = useMemo(() => layoutJobs(jobs, mode, days, period, now), [jobs, mode, days, period, now]);
  const byDay = useMemo(() => itemsByDay(items, days), [items, days]);
  const [focus, refocus] = useGridFocus(items, period, now);
  useEffect(() => {
    setLaneChoice(undefined);
    onPeriod(period);
  }, [period.start, period.end]);

  const shown: Shown = { items, runs: layout.occurrences, jobs };
  const selection = reconciled(selected, shown);
  const item = selectedItem(selection, items);
  const run = selection?.kind === "run" ? currentRun(selection.run, layout.occurrences, jobs) : undefined;
  const instructions = useInstructions(selection, jobs, actions.readInstructions);
  const usesPanel = width >= PANEL_WIDTH * fontScale;
  const close = (): void => setSelection(undefined);
  const closePopover = (): void => {
    // As the Mac asks for the current event: only a press outside is followed by a click.
    if (window.event?.type === "pointerdown") {
      pressedAway.current = keyOf(selection);
      addEventListener("click", () => setTimeout(() => { pressedAway.current = undefined; }), { capture: true, once: true });
    }
    close();
  };
  const select = (next: Selection): void => {
    // A popover stays where it was opened while the user goes deeper into it.
    const from = document.activeElement;
    const event = window.event;
    if (from instanceof HTMLElement && !from.closest(".hb-popover")) {
      opener.current = from;
      spot.current = event instanceof MouseEvent && event.detail > 0 ? { x: event.clientX, y: event.clientY } : undefined;
    }
    if (!usesPanel && pressedAway.current !== undefined && pressedAway.current === keyOf(next)) return;
    setSelection(next);
  };
  usePanelKeys(isActive && usesPanel && selection !== undefined, (by) => {
    const next = stepped(selection, shown, by);
    if (next) setSelection(next);
    return next !== undefined;
  }, close);

  const scene: CalendarScene = {
    now, ...(item ? { selectedItemId: item.id } : {}),
    openItem: (next) => select(selectItem(next)),
    openDay: (day) => select({ kind: "day", day }),
    openRun: (next) => select({ kind: "run", run: next }),
    openRuns: (day, runs) => select(selectRuns(day, runs)),
    openJob: (job) => select({ kind: "run", run: runOfJob(job, layout.occurrences, now) }),
    openCell: (row, day, cell) => (cell.runs.length === 0 && row.job ? scene.openJob(row.job) : scene.openRuns(day, cell.runs)),
  };
  // Every action on a job leaves the details first: a question or the conversation takes their place.
  const leaving = (action: (job: CronJob) => void) => (job: CronJob): void => { close(); action(job); };
  const jobRecovery: JobRecovery = { states: recovery.states, ask: leaving(recovery.ask), createFolder: leaving(recovery.createFolder), remove: leaving(recovery.remove) };

  const lane = layout.lane;
  const isLaneExpanded = laneChoice ?? (lane?.failureCount ?? 0) > 0;
  const details = (): JSX.Element | null => {
    if (item) return <ItemDetail item={item} items={items} now={now} data={data} actions={actions} onOpenBriefing={onOpenBriefing} onExclude={onExclude} />;
    if (run) return <JobDetail run={run} instructions={instructions} recovery={jobRecovery} onCopy={actions.copy} />;
    if (selection?.kind !== "day") return null;
    const { day, runIds } = selection;
    return <DayList day={day} items={runIds ? [] : itemsOf(byDay.get(day))} runs={(layout.runsByDay.get(day) ?? []).filter(({ id }) => runIds?.has(id) ?? true)} />;
  };
  const view = (): JSX.Element => {
    if (width > 0 && width < GRID_WIDTH * fontScale) return <Agenda days={days} byDay={byDay} layout={layout} />;
    if (mode === "month") return <MonthGrid days={days} anchor={anchor} byDay={byDay} layout={layout} jobs={jobs} isWide={usesPanel} />;
    if (mode === "day") return <DayView day={days[0]!} items={byDay.get(days[0]!)} rows={lane?.rows ?? []} />;
    return <><WeekGrid days={days} items={items} byDay={byDay} focus={focus} />{lane && lane.rows.length > 0 && <JobsLane lane={lane} days={days} isExpanded={isLaneExpanded} onToggle={() => setLaneChoice(!isLaneExpanded)} />}</>;
  };
  const inactive = jobs.filter((job) => !job.isEnabled && job.status !== "completed");
  const popoverKey = item ? "item" : run ? run.job.id : "day";
  return (
    <CalendarContext.Provider value={scene}>
      <div ref={box} class="hb-card hc-card">
        <Toolbar mode={mode} anchor={anchor} days={days} google={data.google} items={items} now={now} onMode={setMode} onMove={(by) => setAnchor(movedAnchor(mode, anchor, by))} onToday={() => { setAnchor(now); refocus(); }} onOpen={scene.openItem} onConnect={onConnect} onRetry={onRetry} />
        {showsConnectSentence(data.google, items.length > 0, layout.occurrences.length > 0) && <p class="hc-connect-hint">{t("hub.calendar.google.connectHint")}</p>}
        <div class="hc-main">
          <div class="hc-view">{view()}</div>
          {usesPanel && selection && (
            <aside class="hc-panel" id="calendar-detail-panel">
              <div class="hc-panel-close"><HubGlyphButton icon="xmark" size={12} label={t("common.close")} onPress={close} /></div>
              <div class="hc-panel-scroll" key={popoverKey}>{details()}</div>
              <footer aria-hidden="true">{canStep(selection, shown) && <><kbd>{"\u2191"}</kbd><kbd>{"\u2193"}</kbd>{t("hub.calendar.panel.navigate")}</>}<span /><kbd>esc</kbd>{t("common.close")}</footer>
            </aside>
          )}
        </div>
      </div>
      {width > 0 && !usesPanel && selection && opener.current?.isConnected && <HubPopover key={popoverKey} anchor={spot.current ?? opener} label={item?.title || (run ? jobTitle(run.job) : t("hub.nav.calendar"))} onClose={closePopover}><div class="hc-popover" data-kind={item ? "item" : run ? "run" : "day"} style={{ maxHeight: px(innerHeight - 32) }}>{details()}</div></HubPopover>}
      {jobs.some((job) => job.isHistoryTruncated) && <HubInlineStatus tone="warning" message={t("hub.calendar.historyTruncated")} />}
      {layout.isTruncated && mode !== "month" && <HubInlineStatus tone="warning" message={t("hub.calendar.truncated")} />}
      {layout.unsupported.size > 0 && <HubInlineStatus tone="warning" message={t("hub.calendar.unsupportedRules")} />}
      {inactive.length > 0 && <div class="hc-inactive"><HubDisclosureRow title={t("hub.calendar.otherJobs")} isJoined isExpanded={showsInactive} onToggle={setShowsInactive}>{inactive.map((job) => <div key={job.id}><span>{jobTitle(job)}</span><span>{t("extensions.cron.jobs.status.disabled")}</span></div>)}</HubDisclosureRow></div>}
    </CalendarContext.Provider>
  );
}
