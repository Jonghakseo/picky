/**
 * What a page asks the window it runs in: the HUD page first, the Hub page (`HubShell`) below.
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
  openExternal(url: string): void;
}

export class BrowserShell implements HudShell {
  readonly display = "browser";
  readonly workArea;
  hitShapes: HitShapes = { revision: 0, rects: [] };

  constructor(private readonly page: Window) {
    const measure = (): Size => ({ width: page.innerWidth, height: page.innerHeight });
    this.workArea = signal(measure());
    page.addEventListener("resize", () => { this.workArea.value = measure(); });
  }

  onPointer(listener: (point: Point | undefined) => void): () => void {
    let last: Point | undefined;
    const move = (event: PointerEvent): void => listener((last = { x: event.clientX, y: event.clientY }));
    const leave = (): void => listener((last = undefined));
    // Rows can move away under a pointer that rests.
    const scrolled = (): void => listener(last);
    const { document } = this.page;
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

  setHitShapes(shapes: HitShapes): void {
    if (shapes.revision > this.hitShapes.revision) this.hitShapes = shapes;
  }

  openExternal(url: string): void {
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
}

/** A browser tab: shown as long as the tab is, opened by the part of its address after `#` (`#picky://hub/vault`). */
export class BrowserHubShell implements HubShell {
  readonly isVisible;
  readonly displays = signal([{ id: "browser", name: "Browser" }]);
  readonly display = signal("browser");

  constructor(private readonly page: Window) {
    const { document } = page;
    this.isVisible = signal(!document.hidden);
    document.addEventListener("visibilitychange", () => { this.isVisible.value = !document.hidden; });
  }

  onOpen(listener: (opening: HubOpening) => void): () => void {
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
    this.page.close();
  }

  openExternal(url: string): void {
    this.page.open(url, "_blank", "noopener,noreferrer");
  }
}
