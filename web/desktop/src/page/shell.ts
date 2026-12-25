/**
 * What a page asks the window it runs in: the HUD page first, the Hub page (`HubShell`) below. The two `Browser` classes answer in a
 * tab, and in a window of Picky's own (windows/shell), which hands its page a bridge, they pass the question on.
 *
 * A desktop shell answers the HUD with the display's work area, a pointer feed that also
 * runs while the window is click-through and inactive, and takes the shapes that may receive the mouse
 * (docs/multi-platform-plan.md, stage 4). A browser tab answers with its own viewport and DOM events.
 */
import { signal, type ReadonlySignal } from "@preact/signals";
import type { QuitChoice } from "@ui/hub/model/quit";
import type { ShellWindow } from "../../../client-core/src/page/protocol";
import type { Point, Rect, Size } from "../dock/layout";

export interface HitShapes {
  /** Grows with every report, so a late one is recognized. */
  revision: number;
  rects: Array<Rect & { radius: number }>;
}

export interface HudShell {
  /** Names this window's display; per-display choices are kept under it. */
  readonly display: string;
  readonly workArea: ReadonlySignal<Size>;
  /** Calls `listener` with the pointer in page coordinates, or undefined once it left. Returns how to stop. */
  onPointer(listener: (point: Point | undefined) => void): () => void;
  setHitShapes(shapes: HitShapes): void;
  /** The user's home folder, for `~` in paths. Unknown in a browser. */
  readonly home?: string | undefined;
  openExternal(url: string): void;
}

/**
 * `window.pickyHud`, from the preload script of a window that covers one display's work area. Plain values and functions: they cross
 * from the script's world into the page's.
 */
export interface HudBridge {
  readonly display: string;
  readonly home: string;
  onPointer(listener: (point: Point | undefined) => void): () => void;
  setHitShapes(shapes: HitShapes): void;
  /** The card that is open, and whether the dock is minimized: a Pickle that finishes in sight needs no notice. */
  setShown(shown: { card: string | null; isMinimized: boolean }): void;
  /** The window never takes the keyboard by itself. With something open to type in or to close with a key, it borrows it. */
  setKeyboard(wanted: boolean): void;
  openExternal(url: string): void;
  /** `Flush`. Absent in a shell from before it. */
  onFlush?(flush: () => Promise<void>): void;
}

/** `window.pickyHub`. */
export interface HubBridge {
  readonly version: string;
  readonly state: HubWindowState;
  onState(listener: (state: HubWindowState) => void): void;
  onOpen(listener: (opening: HubOpening) => void): () => void;
  close(): void;
  openExternal(url: string): void;
  pathOf(file: File): string | undefined;
  quit(choice: QuitChoice): void;
  /** The user's home folder, for `~` in the paths a window shows. */
  readonly home?: string;
  onFlush?(flush: () => Promise<void>): void;
}

export interface HubWindowState {
  isVisible: boolean;
  displays: Array<{ id: string; name: string }>;
  display?: string;
}

declare global {
  interface Window {
    pickyHud?: HudBridge;
    pickyHub?: HubBridge;
  }
}

/**
 * A shell destroys its windows when Picky quits, which no page hears of. It asks first, and the page does what it does when it is left:
 * whoever keeps words back listens for `pagehide`. The answer comes when client-core has them.
 */
export function flushWhenAsked(page: Window, settled: () => Promise<void>): void {
  (page.pickyHud ?? page.pickyHub)?.onFlush?.(async () => {
    page.dispatchEvent(new Event("pagehide"));
    await settled();
  });
}

/** What takes the keyboard on the HUD: a card, a menu, a popover, a question. The dock alone leaves it to the app in front. */
const TAKES_KEYBOARD = "[data-card], [role=menu], [role=dialog], [role=alertdialog], dialog[open]";

/** Tells the window what of the page it has to act on. */
function report({ document, MutationObserver }: Window & typeof globalThis, bridge: HudBridge): void {
  let [shown, wanted] = ["", false];
  const read = (): void => {
    const next = { card: document.querySelector<HTMLElement>("[data-card]")?.dataset.card ?? null, isMinimized: document.querySelector(".dock-minimized") !== null };
    if (JSON.stringify(next) !== shown) bridge.setShown(next);
    shown = JSON.stringify(next);
    const wants = document.querySelector(TAKES_KEYBOARD) !== null;
    if (wants !== wanted) bridge.setKeyboard(wants);
    wanted = wants;
  };
  new MutationObserver(read).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-card", "role", "open"] });
  // Another app has it meanwhile, and the user comes back.
  document.addEventListener("pointerdown", () => { if (wanted) bridge.setKeyboard(true); }, { capture: true, passive: true });
}

/** The pointer over a window that gets its events itself. */
export function domPointer(document: Document, listener: (point: Point | undefined) => void): () => void {
  let last: Point | undefined;
  const move = (event: PointerEvent): void => listener((last = { x: event.clientX, y: event.clientY }));
  const leave = (): void => listener((last = undefined));
  // Rows can move away under a pointer that rests.
  const scrolled = (): void => listener(last);
  document.addEventListener("pointermove", move, { capture: true, passive: true });
  document.addEventListener("pointerdown", move, { capture: true, passive: true });
  document.addEventListener("scroll", scrolled, { capture: true, passive: true });
  document.documentElement.addEventListener("pointerleave", leave);
  return () => {
    document.removeEventListener("pointermove", move, { capture: true });
    document.removeEventListener("pointerdown", move, { capture: true });
    document.removeEventListener("scroll", scrolled, { capture: true });
    document.documentElement.removeEventListener("pointerleave", leave);
  };
}

export class BrowserShell implements HudShell {
  readonly display;
  readonly home;
  readonly workArea;
  hitShapes: HitShapes = { revision: 0, rects: [] };
  private readonly bridge;

  constructor(private readonly page: Window) {
    this.bridge = page.pickyHud;
    this.display = this.bridge?.display ?? "browser";
    this.home = this.bridge?.home;
    if (this.bridge) {
      report(page as Window & typeof globalThis, this.bridge);
      // main.tsx marks a tab, which has no desktop behind it, once this returned.
      queueMicrotask(() => page.document.documentElement.classList.remove("is-browser"));
    }
    const measure = (): Size => ({ width: page.innerWidth, height: page.innerHeight });
    this.workArea = signal(measure());
    page.addEventListener("resize", () => { this.workArea.value = measure(); });
  }

  onPointer(listener: (point: Point | undefined) => void): () => void {
    if (!this.bridge) return domPointer(this.page.document, listener);
    let last: Point | undefined;
    const stop = this.bridge.onPointer((point) => listener((last = point)));
    // Its feed says where the pointer is, not that the rows moved away under one that rests: a key scrolls, and a wheel goes on.
    const scrolled = (): void => listener(last);
    this.page.document.addEventListener("scroll", scrolled, { capture: true, passive: true });
    return () => {
      stop();
      this.page.document.removeEventListener("scroll", scrolled, { capture: true });
    };
  }

  setHitShapes(shapes: HitShapes): void {
    if (shapes.revision <= this.hitShapes.revision) return;
    this.hitShapes = shapes;
    this.bridge?.setHitShapes(shapes);
  }

  openExternal(url: string): void {
    if (this.bridge) return this.bridge.openExternal(url);
    this.page.open(url, "_blank", "noopener,noreferrer");
  }
}

/** What the Hub is asked to show: a window request of client-core, or a `picky://` address. */
export type HubOpening = Extract<ShellWindow, { kind: "hub" }> | { url: string };

export interface HubShell {
  /** False while the window is hidden or minimized. A closed Hub is only hidden: its pages stay as they were. */
  readonly isVisible: ReadonlySignal<boolean>;
  /** Displays that can have a dock, by the names the settings use for them. */
  readonly displays: ReadonlySignal<ReadonlyArray<{ id: string; name: string }>>;
  /** The display the Hub is on. */
  readonly display: ReadonlySignal<string | undefined>;
  /** "Picky 1.0 (1)". */
  readonly version?: string;
  /** Calls `listener` for every request to show something, those made before it listened first. Returns how to stop. */
  onOpen(listener: (opening: HubOpening) => void): () => void;
  /** Hides the window. */
  close(): void;
  /** Always http or https. */
  openExternal(url: string): void;
  /** The full path of a file that was dropped on the page. Absent in a browser, which does not say. */
  pathOf?(file: File): string | undefined;
  /** Absent where the page cannot end Picky. */
  quit?(choice: QuitChoice): void;
  readonly home?: string | undefined;
}

/** A browser tab: shown as long as the tab is, opened by the part of its address after `#` (`#picky://hub/vault`). */
export class BrowserHubShell implements HubShell {
  readonly isVisible;
  readonly displays = signal([{ id: "browser", name: "Browser" }]);
  readonly display = signal<string | undefined>("browser");
  readonly version?: string;
  readonly home?: string | undefined;
  readonly pathOf?: (file: File) => string | undefined;
  readonly quit?: (choice: QuitChoice) => void;
  private readonly bridge;

  constructor(private readonly page: Window) {
    const { document, pickyHub: bridge } = page;
    this.bridge = bridge;
    this.isVisible = signal(!document.hidden);
    if (bridge) {
      this.version = bridge.version;
      this.home = bridge.home;
      this.pathOf = (file) => bridge.pathOf(file);
      this.quit = (choice) => bridge.quit(choice);
      const follow = ({ isVisible, displays, display }: HubWindowState): void => {
        this.isVisible.value = isVisible;
        this.displays.value = displays;
        this.display.value = display;
      };
      follow(bridge.state);
      bridge.onState(follow);
      return;
    }
    document.addEventListener("visibilitychange", () => { this.isVisible.value = !document.hidden; });
  }

  onOpen(listener: (opening: HubOpening) => void): () => void {
    if (this.bridge) return this.bridge.onOpen(listener);
    const read = (): void => {
      const url = this.page.location.hash.slice(1);
      if (url === "") return;
      // Taken once: the same link works again, and a reload does not follow it.
      this.page.history.replaceState(null, "", this.page.location.pathname + this.page.location.search);
      listener({ url });
    };
    this.page.addEventListener("hashchange", read);
    read();
    return () => this.page.removeEventListener("hashchange", read);
  }

  /** Works for a tab that a script opened; any other stays. */
  close(): void {
    if (this.bridge) return this.bridge.close();
    this.page.close();
  }

  openExternal(url: string): void {
    if (this.bridge) return this.bridge.openExternal(url);
    this.page.open(url, "_blank", "noopener,noreferrer");
  }
}
