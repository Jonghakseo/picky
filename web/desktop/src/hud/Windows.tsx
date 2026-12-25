/**
 * The report and tool history windows (Picky/HUD/Artifacts/PickyReportWindowComponents.swift, ToolHistory/PickyToolHistoryViewer.swift)
 * where no shell gives them windows of their own (../report, ../tool-history). Drawn inside the page: they float over the dock's area,
 * move by their title row, resize at their edges, and open where one of their
 * kind was last. One window per Pickle and kind; opening again brings it forward.
 */
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { PickySessionMessage } from "@src/protocol";
import { NoRoomToast } from "@ui/hud-panels/components/Notices";
import type { PanelActions } from "@ui/hud-panels/components/parts";
import { ReportWindow, type ReportPreferences } from "@ui/hud-panels/components/ReportViewer";
import { ToolHistoryWindow } from "@ui/hud-panels/components/ToolHistoryWindow";
import { TOAST_MS } from "@ui/hud-panels/model/notices";
import type { PathPlace } from "@ui/hud-panels/model/paths";
import { closeTab, firstWindowFrame, HISTORY_WINDOW, openTab, REPORT_WINDOW, reportWindowFrame, type ReportDocument, type ReportTabs } from "@ui/hud-panels/model/report";
import { ToolDetails } from "@ui/hud-panels/model/tool-detail";
import { Icon } from "@ui/icon/Icon";
import { t } from "@ui/i18n";
import type { ToolHistoryRange } from "@ui/room/policy/tool-history-scope";
import { cardFiles, type CardFiles } from "../card/files";
import { sessionFeed } from "../card/session-feed";
import { currentReport } from "../card/SidePanelHost";
import { allTools, detailLoader, olderTools } from "../card/tools";
import type { Rect, Size } from "../dock/layout";
import type { PageSource } from "../page/source";
import type { DisplayStore } from "./display-state";

export type PanelWindow =
  | { kind: "report"; sessionId: string; tabs: ReportTabs; frame: Rect; /** Why the window opened and not the panel. */ noRoom: boolean }
  | { kind: "toolHistory"; sessionId: string; range: ToolHistoryRange; frame: Rect };

const same = (a: Pick<PanelWindow, "kind" | "sessionId">, b: Pick<PanelWindow, "kind" | "sessionId">): boolean => a.kind === b.kind && a.sessionId === b.sessionId;

/** A saved frame from a larger screen comes back into this one. */
export function insideArea(frame: Rect, area: Size): Rect {
  const [width, height] = [Math.min(frame.width, area.width), Math.min(frame.height, area.height)];
  return { x: Math.max(0, Math.min(frame.x, area.width - width)), y: Math.max(0, Math.min(frame.y, area.height - height)), width, height };
}

export interface PanelWindows {
  /** The last one is in front. */
  list: readonly PanelWindow[];
  openReport(document: ReportDocument, noRoom?: boolean): void;
  openHistory(sessionId: string, range: ToolHistoryRange): void;
  change(window: PanelWindow): void;
  toFront(window: PanelWindow): void;
  close(window: PanelWindow): void;
}

export function usePanelWindows(display: DisplayStore, area: Size): PanelWindows {
  const [list, setList] = useState<readonly PanelWindow[]>([]);
  /** Where each was in this run. */
  const frames = useRef(new Map<string, Rect>());
  const bounds = { x: 0, y: 0, ...area };
  const frameFor = (kind: PanelWindow["kind"], sessionId: string, held: readonly PanelWindow[]): Rect => {
    const size = kind === "report" ? REPORT_WINDOW : HISTORY_WINDOW;
    const saved = display.state.peek().windows?.[kind] ?? firstWindowFrame(size, bounds);
    const known = frames.current.get(`${kind}:${sessionId}`);
    // Only reports step aside for one another.
    return insideArea(kind === "report" ? reportWindowFrame(saved, known, held.filter((window) => window.kind === kind).map(({ frame }) => frame)) : (known ?? saved), area);
  };
  const put = (window: PanelWindow) => (held: readonly PanelWindow[]): PanelWindow[] => [...held.filter((other) => !same(other, window)), window];
  return {
    list,
    openReport: (document, noRoom = false) => setList((held) => {
      const { sessionId } = document;
      const known = held.find((window) => same(window, { kind: "report", sessionId })) as Extract<PanelWindow, { kind: "report" }> | undefined;
      return put({ kind: "report", sessionId, tabs: openTab(known?.tabs ?? { tabs: [] }, document), frame: known?.frame ?? frameFor("report", sessionId, held), noRoom })(held);
    }),
    openHistory: (sessionId, range) => setList((held) => {
      const known = held.find((window) => same(window, { kind: "toolHistory", sessionId }));
      return put({ kind: "toolHistory", sessionId, range, frame: known?.frame ?? frameFor("toolHistory", sessionId, held) })(held);
    }),
    change: (window) => {
      frames.current.set(`${window.kind}:${window.sessionId}`, window.frame);
      setList((held) => held.map((other) => (same(other, window) ? window : other)));
    },
    toFront: (window) => setList((held) => (held.at(-1) && same(held.at(-1)!, window) ? held : put(held.find((other) => same(other, window)) ?? window)(held))),
    close: (window) => setList((held) => held.filter((other) => !same(other, window))),
  };
}

export interface PanelWindowProps {
  source: PageSource;
  window: PanelWindow;
  windows: PanelWindows;
  display: DisplayStore;
  area: Size;
  pickle: { title: string; groupName?: string; color: string };
  place: PathPlace;
  locale: string;
  actions(files: CardFiles): PanelActions;
  onOpenPath(files: CardFiles, path: string): void;
  onRevealReport(document: ReportDocument): void;
  /** The same for every report, in a window or beside the card. */
  preferences: ReportPreferences;
  onPreferences(next: ReportPreferences): void;
  openPickle(sessionId: string): void;
}

/** Follows its Pickle by itself: it stays when the card closes. */
export function PanelWindowView(props: PanelWindowProps): JSX.Element {
  const { source, window: own, windows, display, area, pickle, place, locale } = props;
  const { sessionId } = own;
  const { feed, older, files } = useMemo(() => ({ feed: sessionFeed(source, sessionId), older: olderTools(source, sessionId), files: cardFiles(source, sessionId) }), []);
  useEffect(() => () => { feed.dispose(); files.dispose(); }, []);
  const state = feed.state.value;
  const session = state?.availability === "ready" ? state.session : undefined;
  const newest = session?.tools ?? null;
  const earlier = older.items.value;
  const tools = useMemo(() => allTools(earlier, newest), [earlier, newest]);
  const sessionFile = session?.meta.piSessionFilePath;
  const details = useMemo(() => new ToolDetails(detailLoader(source, sessionId), sessionFile), []);
  useEffect(() => () => details.close(), []);
  useEffect(() => { if (session) details.update(tools, sessionFile); }, [tools, sessionFile]);
  const isHistory = own.kind === "toolHistory";
  // The switch to the whole conversation is the window's own, so all of it is read.
  const isThere = newest !== null;
  useEffect(() => { if (isHistory && isThere) void older.reach({}, newest); }, [isHistory, isThere]);

  const messages = (session?.messages?.items ?? []) as readonly PickySessionMessage[];
  const close = (): void => windows.close(own);
  const actions = useMemo(() => props.actions(files), []);
  const noRoom = own.kind === "report" && own.noRoom;
  useEffect(() => {
    if (!noRoom) return;
    const timer = setTimeout(() => windows.change({ ...(own as Extract<PanelWindow, { kind: "report" }>), noRoom: false }), TOAST_MS);
    return () => clearTimeout(timer);
  }, [noRoom]);
  const { minimumWidth, minimumHeight } = isHistory ? HISTORY_WINDOW : REPORT_WINDOW;
  return (
    <FloatingWindow
      kind={own.kind} label={isHistory ? t("hud.toolHistory.windowTitle", pickle.title) : t("hud.report.windowTitle", pickle.title)} frame={own.frame} area={area} minimum={{ width: minimumWidth, height: minimumHeight }} isFront={windows.list.at(-1) === own}
      onFront={() => windows.toFront(own)} onClose={close}
      onFrame={(frame, ended) => { windows.change({ ...own, frame }); if (ended) display.update({ windows: { ...display.state.peek().windows, [own.kind]: frame } }); }}
    >
      {own.kind === "toolHistory" ? <ToolHistoryWindow title={pickle.title} tools={tools} range={own.range} details={details} place={place} actions={actions} onRefresh={() => { older.forget(); void older.reach({}, newest); details.close(); }} onClose={close} /> : (
        <>
          <ReportWindow
            pickle={pickle} tabs={own.tabs.tabs.map((document) => currentReport(document, messages, locale))} selectedId={own.tabs.selected} preferences={props.preferences} onPreferences={props.onPreferences} actions={actions}
            onSelectTab={(selected) => windows.change({ ...own, tabs: { ...own.tabs, selected } })}
            onCloseTab={(id) => { const tabs = closeTab(own.tabs, id); if (tabs) windows.change({ ...own, tabs }); else close(); }}
            onOpenPickle={() => props.openPickle(sessionId)} onRevealFile={() => { const shown = own.tabs.tabs.find(({ id }) => id === own.tabs.selected); if (shown) props.onRevealReport(shown); }} onOpenPath={(path) => props.onOpenPath(files, path)} onClose={close}
          />
          {own.noRoom ? <div class="hud-window-toast"><NoRoomToast onDismiss={() => windows.change({ ...own, noRoom: false })} /></div> : null}
        </>
      )}
    </FloatingWindow>
  );
}

/* The frame ------------------------------------------------------------------------------------------------------------------- */

const EDGES = ["n", "e", "s", "w", "ne", "se", "sw", "nw"] as const;
type Edge = (typeof EDGES)[number];

/** The frame an edge or corner was dragged to: never smaller than `minimum`, the opposite edge where it was. */
export function resizedFrame(from: Rect, edge: Edge, delta: { x: number; y: number }, minimum: Size, area: Size): Rect {
  const next = { ...from };
  if (edge.includes("e")) next.width = Math.max(minimum.width, Math.min(from.width + delta.x, area.width - from.x));
  if (edge.includes("s")) next.height = Math.max(minimum.height, Math.min(from.height + delta.y, area.height - from.y));
  if (edge.includes("w")) { next.width = Math.max(minimum.width, Math.min(from.width - delta.x, from.x + from.width)); next.x = from.x + from.width - next.width; }
  if (edge.includes("n")) { next.height = Math.max(minimum.height, Math.min(from.height - delta.y, from.y + from.height)); next.y = from.y + from.height - next.height; }
  return next;
}

interface FloatingWindowProps { kind: string; label: string; frame: Rect; area: Size; minimum: Size; isFront: boolean; onFrame: (frame: Rect, ended: boolean) => void; onFront: () => void; onClose: () => void; children: ComponentChildren }

function FloatingWindow({ kind, label, frame, area, minimum, isFront, onFrame, onFront, onClose, children }: FloatingWindowProps): JSX.Element {
  const node = useRef<HTMLElement>(null);
  const drag = useRef<{ x: number; y: number; frame: Rect; edge?: Edge } | undefined>(undefined);
  useEffect(() => { if (isFront && !node.current?.contains(document.activeElement)) (node.current?.querySelector<HTMLElement>("[tabindex]") ?? node.current)?.focus({ preventScroll: true }); }, [isFront]);
  const begin = (event: PointerEvent, edge?: Edge): void => {
    if (event.button !== 0) return;
    drag.current = { x: event.screenX, y: event.screenY, frame, ...(edge ? { edge } : {}) };
    node.current!.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent, ended: boolean): void => {
    const from = drag.current;
    if (!from) return;
    const delta = { x: event.screenX - from.x, y: event.screenY - from.y };
    if (ended) drag.current = undefined;
    if (delta.x === 0 && delta.y === 0) return;
    onFrame(from.edge ? resizedFrame(from.frame, from.edge, delta, minimum, area) : insideArea({ ...from.frame, x: from.frame.x + delta.x, y: from.frame.y + delta.y }, area), ended);
  };
  return (
    <section
      ref={node} class="hud-window" data-window={kind} data-chrome={10} role="dialog" aria-label={label} tabIndex={-1}
      style={{ left: `${frame.x}px`, top: `${frame.y}px`, width: `${frame.width}px`, height: `${frame.height}px` }}
      onPointerDownCapture={onFront}
      onPointerDown={(event) => { const target = event.target as Element; if (target.closest("[data-window-drag]") && !target.closest("button, input, a, [role=tab]")) begin(event); }}
      onPointerMove={(event) => move(event, false)} onPointerUp={(event) => move(event, true)} onPointerCancel={(event) => move(event, true)}
      onKeyDown={(event) => {
        // The keys of a window are its own: Esc and Return do nothing to the card behind it.
        // Also where the Korean input source names the key by its letter.
        const isW = event.code === "KeyW" || event.key.toLowerCase() === "w";
        if (event.ctrlKey && !event.shiftKey && !event.altKey && isW && !event.defaultPrevented) { event.preventDefault(); onClose(); }
        if (event.key === "Escape" || event.key === "Enter" || (event.ctrlKey && (isW || event.key.toLowerCase() === "k"))) event.stopPropagation();
      }}
    >
      {children}
      <button type="button" class="hud-window-close" title={t("common.close")} aria-label={t("common.close")} onClick={onClose}><Icon name="xmark" size={11} /></button>
      {EDGES.map((edge) => <span key={edge} class={`hud-window-edge is-${edge}`} onPointerDown={(event) => { event.stopPropagation(); begin(event, edge); }} />)}
    </section>
  );
}
