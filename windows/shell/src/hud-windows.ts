/**
 * The HUD: on every display one transparent window over the work area, above normal windows, never activated by a click, without a place in
 * the taskbar. It keeps its size; the page draws the dock and the cards inside. Its page reports the shapes that take the mouse.
 *
 * It covers the work area and not the whole display: the page places the dock in it, the taskbar stays free where the user has one, and a
 * window as large as the display could be taken for a full-screen app. An activated taskbar comes above it, so nothing may lie there.
 */
import { homedir } from "node:os";
import type { BrowserWindow, Screen } from "electron";
import type { HitShapes } from "../../../web/desktop/src/page/shell";
import { displayChange, pagePoint, type DisplayInfo, type Point } from "./geometry";
import { KeyboardLease, type LeasingWindow } from "./keyboard-lease";
import type { Log } from "./log";
import { PageWindow, refusePermissionsOf, type PageAddress, type PageMessages } from "./page-windows";
import type { Foreground, PointerEvents, PointerHook } from "./pointer";
import { asArgument } from "./preload/channels";

/** One frame at 60 Hz: the page looks once per frame. */
const POINTER_MS = 16;

interface HudWindow {
  display: DisplayInfo;
  page: PageWindow;
  lease: LeasingWindow;
  shapes: HitShapes;
  /** The work area's corner on the desktop, in physical pixels. */
  origin: Point;
  shown: { card: string | null; isMinimized: boolean };
  isVisible: boolean;
  /** The page has something open to type in. */
  wantsKeyboard: boolean;
  /** A dialog of the system is open above it. */
  isAsking: boolean;
}

export interface HudWindowsOptions {
  preload: string;
  screen: Screen;
  messages: PageMessages;
  foreground: Foreground;
  startPointer(events: PointerEvents): PointerHook;
  /** Which cards the user can see, and whether any dock is in sight. */
  onShown(shown: { cards: Array<{ sessionId: string; display: string }>; isDockShown: boolean }): void;
  /** The user signs out, or Windows shuts down. */
  onSessionEnd(): void;
  log: Log;
}

export function handleOf(window: BrowserWindow): number {
  return window.getNativeWindowHandle().readInt32LE(0);
}

export function displaysOf(screen: Screen): DisplayInfo[] {
  return screen.getAllDisplays().map(({ id, label, bounds, workArea, scaleFactor }) => ({ id: String(id), name: label, bounds, workArea, scaleFactor }));
}

export class HudWindows {
  private readonly windows = new Map<string, HudWindow>();
  private readonly pointer: PointerHook;
  private readonly keyboard: KeyboardLease;
  private displays: DisplayInfo[] = [];
  private issue?: () => Promise<PageAddress>;
  private isDockVisible: (display: string) => boolean = () => true;
  private pointerAt?: Parameters<PointerEvents["onPointer"]>[0];
  private pointerTimer?: NodeJS.Timeout;
  private pointerWindow?: HudWindow;

  constructor(private readonly options: HudWindowsOptions) {
    this.keyboard = new KeyboardLease(options.foreground);
    this.pointer = options.startPointer({
      onPointer: (at) => {
        this.pointerAt = at;
        this.pointerTimer ??= setTimeout(() => {
          this.pointerTimer = undefined;
          this.tellPointer();
        }, POINTER_MS);
      },
    });
    for (const event of ["display-added", "display-removed", "display-metrics-changed"] as const) options.screen.on(event as "display-added", () => this.followDisplays());
  }

  /** client-core serves its pages, at a new address after each start. */
  async open(issue: () => Promise<PageAddress>): Promise<void> {
    this.issue = issue;
    this.followDisplays(false);
    await Promise.all([...this.windows.values()].map((window) => this.load(window)));
  }

  setDockVisibility(isVisible: (display: string) => boolean): void {
    this.isDockVisible = isVisible;
    for (const window of this.windows.values()) this.applyVisibility(window);
    this.report();
  }

  cards(): Array<{ sessionId: string; display: string }> {
    return [...this.windows.values()].flatMap(({ shown: { card }, isVisible, display }) => (card !== null && isVisible ? [{ sessionId: card, display: display.id }] : []));
  }

  /**
   * Runs `ask` with the window of one display in front, so that a dialog it opens belongs to it: it lies above the dock and has the
   * keyboard, which then goes back where it was.
   */
  async withWindow<Answer>(displayId: string, ask: (window: BrowserWindow) => Promise<Answer>): Promise<Answer | undefined> {
    const hud = this.windows.get(displayId) ?? [...this.windows.values()][0];
    if (!hud) return undefined;
    this.keyboard.take(hud.lease);
    hud.isAsking = true;
    try {
      return await ask(hud.page.window);
    } finally {
      hud.isAsking = false;
      if (!hud.wantsKeyboard) this.keyboard.release(hud.lease);
    }
  }

  /** The GPU process died: what the windows showed is gone until each draws again. */
  redraw(): void {
    for (const { page, isVisible } of this.windows.values()) {
      if (!isVisible) continue;
      nudge(page.window);
      page.contents.invalidate();
    }
  }

  close(): void {
    clearTimeout(this.pointerTimer);
    this.pointer.stop();
    for (const { page } of this.windows.values()) page.window.destroy();
    this.windows.clear();
  }

  /** `loads`: whether a new display's window is loaded here, or by the caller. */
  private followDisplays(loads = true): void {
    if (!this.issue) return;
    const now = displaysOf(this.options.screen);
    const { added, removed, changed } = displayChange(this.displays, now);
    this.displays = now;
    if (added.length + removed.length + changed.length > 0) this.options.log("displays", { now });
    for (const id of removed) {
      const gone = this.windows.get(id);
      this.windows.delete(id);
      if (gone) void this.options.messages.flush([gone.page]).then(() => { if (!gone.page.window.isDestroyed()) gone.page.window.destroy(); });
    }
    for (const display of changed) {
      const window = this.windows.get(display.id);
      if (!window) continue;
      window.display = display;
      this.place(window);
    }
    for (const display of added) {
      const window = this.create(display);
      this.windows.set(display.id, window);
      if (loads) void this.load(window);
    }
    // Another display can move this one's place on the desktop without changing it.
    for (const window of this.windows.values()) window.origin = this.originOf(window.display);
    this.writeShapes();
    this.report();
  }

  private create(display: DisplayInfo): HudWindow {
    const { options } = this;
    const page = new PageWindow({
      name: `hud-${display.id}`,
      preload: options.preload,
      arguments: [asArgument("display", display.id), asArgument("home", homedir())],
      window: {
        ...display.workArea, show: false, frame: false, transparent: true, backgroundColor: "#00000000", hasShadow: false, resizable: false, movable: false, minimizable: false, maximizable: false,
        fullscreenable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, title: "Picky", roundedCorners: false, thickFrame: false,
      },
    }, options.log);
    refusePermissionsOf(page);
    const { window } = page;
    // Below this level the taskbar's own flyouts and other topmost windows cover it.
    window.setAlwaysOnTop(true, "pop-up-menu");
    // The mouse hook turns this off over a shape. It also makes the window a layered one, which that needs.
    window.setIgnoreMouseEvents(true);
    const lease: LeasingWindow = {
      handle: handleOf(window),
      setActivatable: (isOn) => {
        if (window.isDestroyed()) return;
        window.setFocusable(isOn);
        // Electron gives an activatable window a place in the taskbar.
        window.setSkipTaskbar(true);
      },
      focus: () => {
        window.focus();
        window.webContents.focus();
      },
    };
    const hud: HudWindow = { display, page, lease, shapes: { revision: 0, rects: [] }, origin: this.originOf(display), shown: { card: null, isMinimized: false }, isVisible: false, wantsKeyboard: false, isAsking: false };
    window.on("session-end", () => options.onSessionEnd());
    window.on("blur", () => { if (!hud.isAsking) this.keyboard.blurred(lease); });
    options.messages.add(page, `hud-${display.id}`, {
      "hud:shapes": (shapes) => {
        hud.shapes = shapes;
        this.writeShapes();
      },
      "hud:shown": (shown) => {
        hud.shown = shown;
        this.report();
      },
      "hud:keyboard": (wanted) => {
        hud.wantsKeyboard = wanted;
        if (hud.isAsking) return;
        if (wanted && hud.isVisible) this.keyboard.take(lease);
        else this.keyboard.release(lease);
      },
    });
    page.contents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
      if (!isMainFrame || isSameDocument) return;
      // The next document counts its reports from the beginning and has nothing open yet.
      hud.shapes = { revision: 0, rects: [] };
      hud.shown = { card: null, isMinimized: false };
      hud.wantsKeyboard = false;
      this.keyboard.release(lease);
      this.writeShapes();
    });
    page.contents.on("did-finish-load", () => this.applyVisibility(hud));
    this.place(hud);
    return hud;
  }

  private async load(window: HudWindow): Promise<void> {
    if (this.issue) await window.page.load(await this.issue());
  }

  /** After its creation: a window is cut to the work area then, and a display of another scale rounds its size. */
  private place(hud: HudWindow): void {
    hud.page.window.setBounds(hud.display.workArea);
    hud.origin = this.originOf(hud.display);
  }

  private originOf({ workArea }: DisplayInfo): Point {
    return this.options.screen.dipToScreenPoint({ x: workArea.x, y: workArea.y });
  }

  private applyVisibility(hud: HudWindow): void {
    const isVisible = this.isDockVisible(hud.display.id);
    if (isVisible === hud.isVisible) return;
    hud.isVisible = isVisible;
    const { window } = hud.page;
    if (isVisible) {
      window.showInactive();
      nudge(window);
    } else {
      this.keyboard.release(hud.lease);
      window.hide();
    }
    this.writeShapes();
    this.report();
  }

  private writeShapes(): void {
    this.pointer.setWindows([...this.windows.values()].filter(({ isVisible }) => isVisible).map(({ lease, shapes, origin, display }) => ({
      handle: lease.handle, origin, scale: display.scaleFactor, shapes: shapes.rects,
    })));
  }

  private tellPointer(): void {
    const at = this.pointerAt;
    const target = at && [...this.windows.values()].find(({ lease }) => lease.handle === at.handle);
    if (this.pointerWindow && this.pointerWindow !== target) this.pointerWindow.page.send("hud:pointer", null);
    this.pointerWindow = target;
    if (at && target) target.page.send("hud:pointer", pagePoint(at, target.origin, target.display.scaleFactor));
  }

  private report(): void {
    this.options.onShown({ cards: this.cards(), isDockShown: [...this.windows.values()].some(({ isVisible, shown }) => isVisible && !shown.isMinimized) });
  }
}

/** A window that was hidden is drawn again but gets no clicks until its size changes: Chromium leaves its inner window hidden. */
function nudge(window: BrowserWindow): void {
  const bounds = window.getBounds();
  window.setBounds({ ...bounds, height: bounds.height - 1 });
  window.setBounds(bounds);
}
