/**
 * The normal windows: the Hub, and one per document (a review, a report, a tool history). Each is made when it is first asked for and
 * remembers where it was. A closed Hub is only hidden, so its pages stay as they were.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Screen } from "electron";
import type { ShellWindow } from "../../../web/client-core/src/page/protocol";
import type { HubOpening, HubWindowState } from "../../../web/desktop/src/page/shell";
import { colorRef } from "../../../web/desktop/src/page/window-colors";
import { centered, displaysOf, restoredFrame, type Size } from "./geometry";
import type { Log } from "./log";
import type { PageAddress, PageMessages, PageWindow, PageWindowOptions } from "./page-windows";
import { asArgument } from "./preload/channels";
import type { StateFile } from "./state-file";

type DocumentWindow = Exclude<ShellWindow, { kind: "hub" } | { kind: "quickInput" }>;
type AppWindowKind = "hub" | DocumentWindow["kind"];

/** The sizes of the Mac's windows (PickyHubTheme.Layout, PickyReviewWindowPresenter, PickyToolHistoryViewer). */
const LOOK: Record<AppWindowKind, { document: string; size: Size; minimum: Size }> = {
  hub: { document: "hub.html", size: { width: 1020, height: 760 }, minimum: { width: 760, height: 560 } },
  review: { document: "review.html", size: { width: 1200, height: 800 }, minimum: { width: 760, height: 480 } },
  report: { document: "report.html", size: { width: 820, height: 900 }, minimum: { width: 480, height: 400 } },
  toolHistory: { document: "tool-history.html", size: { width: 900, height: 640 }, minimum: { width: 620, height: 420 } },
};
const FRAME_SETTLE_MS = 400;
/** How long a quit waits for a page to store what was typed last. */
const LEAVE_MS = 1_000;

interface OpenWindow {
  kind: AppWindowKind;
  page: PageWindow;
  /** Its first load has its address. One that still waits for client-core gets the new one by itself. */
  isLoaded: boolean;
  isListening: boolean;
  waiting: HubOpening[];
  /** Its page answered `page:leave`. */
  left?: () => void;
}

export interface AppWindowsOptions {
  preload: string;
  pages: string;
  version: string;
  screen: Screen;
  state: Pick<StateFile, "frame" | "setFrame">;
  messages: Pick<PageMessages, "add">;
  /** Makes a window for a page that gets no permission. */
  createPage(options: PageWindowOptions): PageWindow;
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
  private isQuitting = false;

  constructor(private readonly options: AppWindowsOptions) {
    for (const event of ["display-added", "display-removed", "display-metrics-changed"] as const) options.screen.on(event as "display-added", () => this.tellState());
  }

  async showHub(opening?: HubOpening): Promise<void> {
    await this.show("hub", "hub", opening);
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
  }

  /** Picky ends. The windows are out of sight at once; words typed right before are stored before their page goes, which `destroy` tells nothing. */
  async close(): Promise<void> {
    this.isQuitting = true;
    const entries = [...this.open.values()];
    for (const { page } of entries) if (!page.window.isDestroyed()) page.window.hide();
    await Promise.all(entries.filter(({ kind, isLoaded }) => kind !== "hub" && isLoaded).map((entry) => this.leave(entry)));
    for (const { page } of this.open.values()) page.window.destroy();
  }

  private leave(entry: OpenWindow): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, LEAVE_MS);
      entry.left = () => {
        clearTimeout(timer);
        resolve();
      };
      entry.page.send("page:leave", null);
    });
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
    const { size, minimum } = LOOK[kind];
    const saved = options.state.frame(kind);
    const near = options.screen.getDisplayNearestPoint(options.screen.getCursorScreenPoint()).workArea;
    const frame = restoredFrame(saved, minimum, displaysOf(options.screen).map(({ workArea }) => workArea)) ?? centered(size, near);
    const page = options.createPage({
      name: key.replace(/[^\w-]/g, "_"),
      document,
      preload: options.preload,
      arguments: [asArgument("version", options.version), asArgument("state", JSON.stringify(this.stateOf()))],
      window: { ...frame, minWidth: minimum.width, minHeight: minimum.height, show: false, autoHideMenuBar: true, title: "Picky", backgroundColor: options.background(kind) },
    });
    this.paint(page.window, kind);
    const { window } = page;
    if (saved?.isMaximized) window.maximize();
    const entry: OpenWindow = { kind, page, isLoaded: false, isListening: false, waiting: [] };
    this.open.set(key, entry);
    options.messages.add(page, kind, {
      "hub:close": () => window.close(),
      "hub:quit": (choice) => options.quit(choice),
      "page:left": () => entry.left?.(),
      "hub:listening": () => {
        entry.isListening = true;
        for (const opening of entry.waiting.splice(0)) page.send("hub:open", opening);
      },
    });
    let settling: NodeJS.Timeout | undefined;
    const moved = (): void => {
      this.tellState();
      clearTimeout(settling);
      settling = setTimeout(() => {
        if (!window.isDestroyed() && !window.isMinimized()) options.state.setFrame(kind, { ...window.getNormalBounds(), isMaximized: window.isMaximized() });
      }, FRAME_SETTLE_MS);
    };
    for (const event of ["move", "resize", "maximize", "unmaximize"] as const) window.on(event as "move", moved);
    for (const event of ["show", "hide", "minimize", "restore"] as const) window.on(event as "show", () => this.tellState());
    window.on("close", (event) => {
      if (kind !== "hub" || this.isQuitting) return;
      event.preventDefault();
      window.hide();
    });
    window.once("closed", () => {
      clearTimeout(settling);
      this.open.delete(key);
      entry.left?.();
    });
    return entry;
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
