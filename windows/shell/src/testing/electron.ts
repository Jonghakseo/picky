/**
 * A stand-in for the parts of Electron that make windows, which every test gets for `electron` (agentd/vitest.config.ts). `made` has every
 * window, newest last; what one was asked for is what a user would see. Each part is held to Electron's own types: a call Electron changes or
 * takes away is a type error here.
 */
import { EventEmitter } from "node:events";
import type { BrowserWindow as ElectronWindow, BrowserWindowConstructorOptions, Display, Rectangle, Screen, Session, TitleBarOverlayOptions, WebContents, WebRequest } from "electron";

export const made: BrowserWindow[] = [];

type WindowParts = Pick<ElectronWindow,
  "getNormalBounds" | "getBounds" | "setBounds" | "maximize" | "isMaximized" | "isMinimized" | "isVisible" | "isFocused" | "isDestroyed" | "show" | "showInactive" | "hide" | "focus" | "setFocusable"
  | "setSkipTaskbar" | "setAlwaysOnTop" | "setIgnoreMouseEvents" | "setBackgroundColor" | "setTitleBarOverlay" | "getNativeWindowHandle" | "close" | "destroy">;

export class BrowserWindow extends EventEmitter implements WindowParts {
  readonly overlays: TitleBarOverlayOptions[] = [];
  /** What it was told about being seen, in order. */
  readonly seen: Array<"show" | "showInactive" | "hide" | "destroy"> = [];
  readonly loaded: string[] = [];
  readonly webContents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler: () => {}, send: () => {}, focus: () => {}, loadURL: async (url: string) => { this.loaded.push(url); },
    session: { setPermissionRequestHandler: () => {}, setPermissionCheckHandler: () => {}, webRequest: { onBeforeRequest: () => {} } satisfies Pick<WebRequest, "onBeforeRequest"> } satisfies Pick<Session, "setPermissionRequestHandler" | "setPermissionCheckHandler"> & { webRequest: object },
  } satisfies Pick<WebContents, "setWindowOpenHandler" | "send" | "focus" | "loadURL"> & { session: object });
  private bounds: Rectangle;
  private isGone = false;
  private isBig = false;
  private isShown: boolean;

  constructor(readonly options: BrowserWindowConstructorOptions) {
    super();
    this.bounds = { x: options.x!, y: options.y!, width: options.width!, height: options.height! };
    this.isShown = options.show !== false;
    made.push(this);
  }
  /** The user moves it, or drags an edge. */
  drag(bounds: Partial<Rectangle>): void {
    this.bounds = { ...this.bounds, ...bounds };
    this.emit("move");
    this.emit("resize");
  }
  getNormalBounds(): Rectangle { return this.bounds; }
  getBounds(): Rectangle { return this.bounds; }
  setBounds(bounds: Partial<Rectangle>): void { this.bounds = { ...this.bounds, ...bounds }; }
  maximize(): void {
    this.isBig = true;
    this.emit("maximize");
  }
  isMaximized(): boolean { return this.isBig; }
  isMinimized(): boolean { return false; }
  isVisible(): boolean { return this.isShown; }
  isFocused(): boolean { return false; }
  isDestroyed(): boolean { return this.isGone; }
  show(): void { this.appear("show"); }
  showInactive(): void { this.appear("showInactive"); }
  hide(): void {
    this.seen.push("hide");
    this.isShown = false;
    this.emit("hide");
  }
  focus(): void {}
  setFocusable(): void {}
  setSkipTaskbar(): void {}
  setAlwaysOnTop(): void {}
  setIgnoreMouseEvents(): void {}
  setBackgroundColor(): void {}
  setTitleBarOverlay(overlay: TitleBarOverlayOptions): void { this.overlays.push(overlay); }
  getNativeWindowHandle(): Buffer { return Buffer.alloc(8); }
  /** As Electron: whoever listens may keep the window. */
  close(): void {
    let isKept = false;
    this.emit("close", { preventDefault: () => { isKept = true; } });
    if (!isKept) this.destroy();
  }
  /** Asks nobody. */
  destroy(): void {
    if (this.isGone) return;
    this.isGone = true;
    this.isShown = false;
    this.seen.push("destroy");
    this.emit("closed");
  }
  private appear(how: "show" | "showInactive"): void {
    this.seen.push(how);
    this.isShown = true;
    this.emit("show");
  }
}

export const ipcMain = new EventEmitter();
export const session = {};
export const shell = {};

type Shown = Pick<Display, "id" | "label" | "bounds" | "workArea" | "scaleFactor">;
/** What the shell asks of the displays, each answer with the parts of a display it reads. */
type ScreenParts = { [Name in "getAllDisplays" | "getDisplayNearestPoint" | "getDisplayMatching"]: (...asked: Parameters<Screen[Name]>) => Name extends "getAllDisplays" ? Shown[] : Shown } & Pick<Screen, "getCursorScreenPoint" | "dipToScreenPoint">;

/** One display with this work area; the pointer is on it. */
export function screenOf(workArea: Rectangle): Screen {
  const display: Shown = { id: 1, label: "One", bounds: workArea, workArea, scaleFactor: 1 };
  const parts: ScreenParts = { getAllDisplays: () => [display], getDisplayNearestPoint: () => display, getDisplayMatching: () => display, getCursorScreenPoint: () => ({ x: workArea.x + 5, y: workArea.y + 5 }), dipToScreenPoint: (point) => point };
  const screen: object = Object.assign(new EventEmitter(), parts);
  return screen as Screen;
}
