/**
 * The normal windows: the Hub, and one per document (a review, a report, a tool history). Each is made when it is first asked for and
 * remembers where it was. A closed Hub is only hidden, so its pages stay as they were.
 *
 * Reports and tool histories open at the top right the first time, and the reports of two Pickles never lie exactly on each other
 * (Picky/HUD/Artifacts/PickyReportViewer.swift). A report's own first row is its title bar, with Windows' buttons at its end.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Screen } from "electron";
import type { ShellWindow } from "../../../web/client-core/src/page/protocol";
import type { HubOpening, HubWindowState } from "../../../web/desktop/src/page/shell";
import { colorRef } from "../../../web/desktop/src/page/window-colors";
import { firstWindowFrame, HISTORY_WINDOW, REPORT_WINDOW, reportWindowFrame } from "../../../web/ui/src/hud-panels/model/window-frame";
import { centered, displaysOf, restoredFrame, type Rect, type Size } from "./geometry";
import type { Log } from "./log";
import type { PageMessages } from "./page-messages";
import type { PageAddress, PageWindow, PageWindowOptions } from "./page-windows";
import { asArgument } from "./preload/channels";
import type { StateFile } from "./state-file";

type DocumentWindow = Exclude<ShellWindow, { kind: "hub" } | { kind: "quickInput" }>;
type AppWindowKind = "hub" | DocumentWindow["kind"];

const minimumOf = ({ minimumWidth, minimumHeight }: typeof REPORT_WINDOW | typeof HISTORY_WINDOW): Size => ({ width: minimumWidth, height: minimumHeight });

/** The sizes of the Mac's windows (PickyHubTheme.Layout, PickyReviewWindowPresenter, PickyReportViewer, PickyToolHistoryViewer). */
const LOOK: Record<AppWindowKind, { document: string; size: Size; minimum: Size; isAtCorner?: boolean }> = {
  hub: { document: "hub.html", size: { width: 1020, height: 760 }, minimum: { width: 760, height: 560 } },
  review: { document: "review.html", size: { width: 1200, height: 800 }, minimum: { width: 760, height: 480 } },
  report: { document: "report.html", size: REPORT_WINDOW, minimum: minimumOf(REPORT_WINDOW), isAtCorner: true },
  toolHistory: { document: "tool-history.html", size: HISTORY_WINDOW, minimum: minimumOf(HISTORY_WINDOW), isAtCorner: true },
};
const FRAME_SETTLE_MS = 400;
/** `PickyReportChromeMetrics.minimumTitleBarHeight`: the row of the page that Windows' buttons stand in. */
const TITLE_ROW = 38;

type Frame = Rect & { isMaximized?: boolean };

/** Windows' buttons over a page whose first row is the title bar: nothing behind them, so that the group's stripe runs to the edge. */
function captionButtons(background: string): { color: string; symbolColor: string; height: number } {
  const [red, green, blue] = [1, 3, 5].map((at) => parseInt(background.slice(at, at + 2), 16)) as [number, number, number];
  return { color: "#00000000", symbolColor: red * 0.299 + green * 0.587 + blue * 0.114 < 128 ? "#FFFFFF" : "#000000", height: TITLE_ROW };
}

interface OpenWindow {
  kind: AppWindowKind;
  page: PageWindow;
  /** Its first load has its address. One that still waits for client-core gets the new one by itself. */
  isLoaded: boolean;
  isListening: boolean;
  waiting: HubOpening[];
}

export interface AppWindowsOptions {
  preload: string;
  pages: string;
  version: string;
  screen: Screen;
  state: StateFile;
  messages: Pick<PageMessages, "add">;
  /** Makes a window with its page, which gets no permission of the browser's. */
  newPage(options: PageWindowOptions): PageWindow;
  /** Of a window of this kind, behind its page and in its title bar. */
  background(kind: string): string;
  /** Absent where Windows does not color title bars. */
  colorTitleBar?(window: number, color: number): void;
  issue(): Promise<PageAddress>;
  quit(choice: string): void;
  log: Log;
}

export class AppWindows {
  private readonly open = new Map<string, OpenWindow>();
  /** Where each Pickle's report window was in this run. */
  private readonly reportFrames = new Map<string, Frame>();
  private isQuitting = false;

  constructor(private readonly options: AppWindowsOptions) {
    for (const event of ["display-added", "display-removed", "display-metrics-changed"] as const) options.screen.on(event as "display-added", () => this.tellState());
  }

  async showHub(opening?: HubOpening): Promise<void> {
    await this.show("hub", "hub", opening);
  }

  /** Its taskbar button flashes and stays lit until the user comes to it. A closed Hub has none, as a Mac's Dock icon goes with it. */
  requestAttention(isWanted: boolean): void {
    const window = this.open.get("hub")?.page.window;
    if (window && !window.isDestroyed() && window.isVisible() && !(isWanted && window.isFocused())) window.flashFrame(isWanted);
  }

  /** The one the user works in now. */
  focused(): Electron.BrowserWindow | undefined {
    return [...this.open.values()].map(({ page }) => page.window).find((window) => window.isFocused());
  }

  /** Rejects for a document whose page this build does not have. */
  async showDocument(request: DocumentWindow): Promise<void> {
    const { kind, ...about } = request;
    const { document } = LOOK[kind];
    if (!existsSync(join(this.options.pages, document))) throw new Error(`This Picky has no ${kind} window yet.`);
    const query = new URLSearchParams(Object.entries(about).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    await this.show(kind, `${kind}:${request.sessionId}`, undefined, `${document}?${query.toString()}`);
  }

  /** client-core started again and serves its pages somewhere else. */
  async reload(): Promise<void> {
    await Promise.all([...this.open.values()].filter(({ isLoaded }) => isLoaded).map(async (entry) => {
      entry.isListening = false;
      await entry.page.load(await this.options.issue());
    }));
  }

  /** The appearance or the theme changed. */
  repaint(): void {
    for (const { page, kind } of this.open.values()) if (!page.window.isDestroyed()) this.paint(page.window, kind);
  }

  private paint(window: Electron.BrowserWindow, kind: AppWindowKind): void {
    const color = this.options.background(kind);
    window.setBackgroundColor(color);
    this.options.colorTitleBar?.(window.getNativeWindowHandle().readInt32LE(0), colorRef(color));
    if (kind === "report") window.setTitleBarOverlay(captionButtons(color));
  }

  close(): void {
    this.isQuitting = true;
    for (const { page } of this.open.values()) page.window.destroy();
  }

  private async show(kind: AppWindowKind, key: string, opening?: HubOpening, document = LOOK[kind].document): Promise<void> {
    const held = this.open.get(key);
    const entry = held ?? this.create(kind, key, document);
    if (opening) {
      if (entry.isListening) entry.page.send("hub:open", opening);
      else entry.waiting.push(opening);
    }
    if (!held) {
      const address = await this.options.issue();
      entry.isLoaded = true;
      await entry.page.load(address);
    }
    const { window } = entry.page;
    if (window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }

  private create(kind: AppWindowKind, key: string, document: string): OpenWindow {
    const { options } = this;
    const { minimum } = LOOK[kind];
    const { isMaximized, ...frame } = this.frameFor(kind, key);
    const page = options.newPage({
      name: key.replace(/[^\w-]/g, "_"),
      document,
      preload: options.preload,
      arguments: [asArgument("version", options.version), asArgument("state", JSON.stringify(this.stateOf()))],
      window: { ...frame, minWidth: minimum.width, minHeight: minimum.height, show: false, autoHideMenuBar: true, title: "Picky", backgroundColor: options.background(kind), ...(kind === "report" ? { titleBarStyle: "hidden", titleBarOverlay: captionButtons(options.background(kind)) } : {}) },
    });
    this.paint(page.window, kind);
    const { window } = page;
    if (isMaximized) window.maximize();
    const entry: OpenWindow = { kind, page, isLoaded: false, isListening: false, waiting: [] };
    this.open.set(key, entry);
    options.messages.add(page, kind, {
      "hub:close": () => window.close(),
      "hub:quit": (choice) => options.quit(choice),
      "hub:listening": () => {
        entry.isListening = true;
        for (const opening of entry.waiting.splice(0)) page.send("hub:open", opening);
      },
    });
    let settling: NodeJS.Timeout | undefined;
    const frameNow = (): Frame => ({ ...window.getNormalBounds(), isMaximized: window.isMaximized() });
    const keep = (): void => {
      clearTimeout(settling);
      settling = undefined;
      if (!window.isDestroyed() && !window.isMinimized()) options.state.setFrame(kind, frameNow());
    };
    if (kind === "report") this.reportFrames.set(key, { ...frame, isMaximized: isMaximized === true });
    const moved = (): void => {
      this.tellState();
      if (kind === "report" && !window.isMinimized()) this.reportFrames.set(key, frameNow());
      clearTimeout(settling);
      settling = setTimeout(keep, FRAME_SETTLE_MS);
    };
    for (const event of ["move", "resize", "maximize", "unmaximize"] as const) window.on(event as "move", moved);
    for (const event of ["show", "hide", "minimize", "restore"] as const) window.on(event as "show", () => this.tellState());
    window.on("close", (event) => {
      // Moved and closed at once: the next window still opens there.
      if (settling !== undefined) keep();
      if (kind !== "hub" || this.isQuitting) return;
      event.preventDefault();
      window.hide();
    });
    window.once("closed", () => {
      clearTimeout(settling);
      this.open.delete(key);
    });
    return entry;
  }

  /** The saved frame, brought back where it can be reached, else the first one. Only reports step aside for one another, and return to their own place. */
  private frameFor(kind: AppWindowKind, key: string): Frame {
    const { screen, state } = this.options;
    const { size, minimum, isAtCorner } = LOOK[kind];
    const areas = displaysOf(screen).map(({ workArea }) => workArea);
    const saved = state.frame(kind);
    const near = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const first = restoredFrame(saved, minimum, areas) ?? (isAtCorner ? firstWindowFrame(size, near) : centered(size, near));
    if (kind !== "report") return { ...first, isMaximized: saved?.isMaximized === true };
    const known = this.reportFrames.get(key);
    const others = [...this.open.values()].filter((entry) => entry.kind === kind && !entry.page.window.isDestroyed()).map(({ page }) => page.window.getNormalBounds());
    return { ...(restoredFrame(reportWindowFrame(first, restoredFrame(known, minimum, areas), others), minimum, areas) ?? first), isMaximized: (known ?? saved)?.isMaximized === true };
  }

  private stateOf(window?: Electron.BrowserWindow): HubWindowState {
    const { screen } = this.options;
    return {
      isVisible: window !== undefined && window.isVisible() && !window.isMinimized(),
      displays: displaysOf(screen).map(({ id, name }) => ({ id, name })),
      ...(window ? { display: String(screen.getDisplayMatching(window.getBounds()).id) } : {}),
    };
  }

  private tellState(): void {
    for (const { page } of this.open.values()) if (!page.window.isDestroyed()) page.send("hub:state", this.stateOf(page.window));
  }
}
