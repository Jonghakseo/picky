/** A stand-in for the parts of Electron that make windows, which every test gets for `electron` (agentd/vitest.config.ts). `made` has every window, newest last; what one was asked for is what a user would see. */
import { EventEmitter } from "node:events";
import type { BrowserWindowConstructorOptions, Screen } from "electron";
import type { Rect } from "../geometry";

export const made: BrowserWindow[] = [];

export class BrowserWindow extends EventEmitter {
  readonly overlays: unknown[] = [];
  /** What it was told about being seen, in order. */
  readonly seen: Array<"show" | "showInactive" | "hide" | "destroy"> = [];
  readonly loaded: string[] = [];
  readonly webContents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler: () => {}, send: () => {}, focus: () => {}, loadURL: async (url: string) => { this.loaded.push(url); },
    session: { setPermissionRequestHandler: () => {}, setPermissionCheckHandler: () => {}, webRequest: { onBeforeRequest: () => {} } },
  });
  private bounds: Rect;
  private isGone = false;
  private isBig = false;

  constructor(readonly options: BrowserWindowConstructorOptions) {
    super();
    this.bounds = { x: options.x!, y: options.y!, width: options.width!, height: options.height! };
    made.push(this);
  }
  getNormalBounds(): Rect { return this.bounds; }
  getBounds(): Rect { return this.bounds; }
  setBounds(bounds: Rect): void { this.bounds = bounds; }
  /** The user moves it, or drags an edge. */
  drag(bounds: Partial<Rect>): void {
    this.bounds = { ...this.bounds, ...bounds };
    this.emit("move");
    this.emit("resize");
  }
  maximize(): void {
    this.isBig = true;
    this.emit("maximize");
  }
  isMaximized(): boolean { return this.isBig; }
  isMinimized(): boolean { return false; }
  isVisible(): boolean { return true; }
  isFocused(): boolean { return false; }
  isDestroyed(): boolean { return this.isGone; }
  show(): void { this.seen.push("show"); }
  showInactive(): void { this.seen.push("showInactive"); }
  hide(): void { this.seen.push("hide"); }
  focus(): void {}
  setFocusable(): void {}
  setSkipTaskbar(): void {}
  setAlwaysOnTop(): void {}
  setIgnoreMouseEvents(): void {}
  setBackgroundColor(): void {}
  setTitleBarOverlay(overlay: unknown): void { this.overlays.push(overlay); }
  getNativeWindowHandle(): Buffer { return Buffer.alloc(8); }
  close(): void {
    this.emit("close", { preventDefault: () => {} });
    this.destroy();
  }
  destroy(): void {
    this.isGone = true;
    this.seen.push("destroy");
    this.emit("closed");
  }
}

export const ipcMain = new EventEmitter();
export const session = {};
export const shell = {};

/** The displays, as far as a test says something about them. */
export function screenOf(parts: object): Screen {
  const screen: object = Object.assign(new EventEmitter(), parts);
  return screen as Screen;
}
