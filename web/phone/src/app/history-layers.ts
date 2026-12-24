/**
 * Sheets, menus and palettes as history entries, so the phone's back button or gesture closes the sheet on top instead
 * of leaving the room (Android's system back, iOS Safari's back swipe).
 *
 * Opening a layer pushes one entry with the same URL, marked `pickyLayer: <level>`. The browser's back pops it and the
 * layer's `onBack` closes the sheet. A sheet closed any other way (its ✕, a tap outside, Esc, an action) steps history
 * back by the entries it left, so a later back press is not spent on an entry with nothing in it. A sheet over a sheet
 * (a call opened in the tool list) is a layer of its own and closes one step at a time.
 *
 * History moves asynchronously: `history.go()` returns before its `popstate`, and a `pushState` made in between would be
 * the entry that `go()` then leaves. So every change waits until the steps this module started have arrived
 * (`whenSettled`), and the `popstate` of those steps is consumed here, never read as the person going back.
 *
 * A reload keeps the entry's state but no sheet is open, so `start` steps back over the marked entries left on top.
 * Only the one-column layout uses layers (`web/ui/src/use-dialog.ts`); the wide layout's back is the route's alone.
 */

export interface HistoryEnv {
  history(): Pick<History, "state" | "pushState" | "go">;
  /** The current URL; layer entries share their screen's. */
  href(): string;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
  queueMicrotask(run: () => void): void;
}

export interface LayerHandle {
  /** The sheet closed by itself: its entry goes too. Safe to call more than once and after a back press closed it. */
  close(): void;
}

interface Layer {
  onBack: () => void;
  /** Its entry is in history (`entries`). */
  pushed: boolean;
  /** Closed by the sheet; its entry leaves once nothing above it is open. */
  closed: boolean;
  /** Its entry left history without this layer's doing (back, navigation): closing it does nothing more. */
  detached: boolean;
  href: string;
}

/** A step that never reports (`go()` past the first entry) must not hold history changes forever. */
export const SETTLE_TIMEOUT_MS = 1_000;

export function layerLevel(state: unknown): number {
  const level = typeof state === "object" && state !== null ? (state as { pickyLayer?: unknown }).pickyLayer : undefined;
  return typeof level === "number" && Number.isInteger(level) && level > 0 ? level : 0;
}

export class HistoryLayers {
  /** Layers whose entry is in history, bottom to top. */
  private readonly entries: Layer[] = [];
  private expectedPops = 0;
  private readonly waiting: Array<() => void> = [];
  private settleTimer: unknown;
  private trimQueued = false;

  constructor(private readonly env: HistoryEnv) {}

  /** A page opened on a marked entry (a reload with a sheet open, or forward into one): step back to the screen's own. */
  start(): void {
    const level = layerLevel(this.env.history().state);
    if (level > 0) this.traverse(-level);
  }

  /** Runs `change` once the steps already started have arrived. */
  whenSettled(change: () => void): void {
    if (this.expectedPops === 0) change();
    else this.waiting.push(change);
  }

  /** Steps history by `delta` and consumes the `popstate` it brings. Call inside `whenSettled`. */
  traverse(delta: number): void {
    if (delta === 0) return;
    this.expectedPops += 1;
    if (this.settleTimer !== undefined) this.env.clearTimeout(this.settleTimer);
    this.settleTimer = this.env.setTimeout(() => this.settle(true), SETTLE_TIMEOUT_MS);
    this.env.history().go(delta);
  }

  open(onBack: () => void): LayerHandle {
    const layer: Layer = { onBack, pushed: false, closed: false, detached: false, href: "" };
    // After a microtask: a sheet that closed in the same tap (a menu item opening the next sheet) leaves first.
    this.env.queueMicrotask(() => this.whenSettled(() => {
      if (layer.closed || layer.detached) return;
      const history = this.env.history();
      layer.href = this.env.href();
      const base = typeof history.state === "object" && history.state !== null ? history.state : {};
      history.pushState({ ...base, pickyLayer: this.entries.length + 1 }, "", layer.href);
      layer.pushed = true;
      this.entries.push(layer);
    }));
    return {
      close: () => {
        if (layer.closed || layer.detached) return;
        layer.closed = true;
        if (layer.pushed) this.queueTrim();
      },
    };
  }

  /** How many layer entries are in history now (open sheets with an entry). */
  get depth(): number {
    return this.entries.length;
  }

  /**
   * Before the app moves to another screen: the layer entries of this screen go first, so the new screen's entry is
   * pushed on the screen's own and a later back press lands there, not on an empty sheet entry. The open layers keep no
   * entry (their sheets unmount with the screen).
   */
  leave(): void {
    const count = this.detachAll();
    if (count > 0) this.whenSettled(() => this.traverse(-count));
  }

  /**
   * Before the app steps history itself past the open layers (`backToList`, `goBack`): their entries go with that step,
   * so a sheet closing in the same tap must not step again, and the step's `popstate` is the screen's to read. With
   * `close`, the sheets still open are told to close, as a back press would.
   */
  detachAll(close = false): number {
    const gone = this.entries.splice(0);
    for (const layer of gone) layer.detached = true;
    if (close) for (const layer of gone.reverse()) if (!layer.closed) layer.onBack();
    return gone.length;
  }

  /**
   * Every `popstate` comes here first. True when it was a step this module made (the caller ignores it); otherwise the
   * layers above the entry the person went back to are closed (their `onBack`), and an entry marked for a sheet that is
   * not open is stepped over.
   */
  handlePopState(): boolean {
    if (this.expectedPops > 0) {
      this.expectedPops -= 1;
      if (this.expectedPops === 0) this.settle(false);
      return true;
    }
    const level = layerLevel(this.env.history().state);
    const href = this.env.href();
    const gone: Layer[] = [];
    while (this.entries.length > 0) {
      const top = this.entries[this.entries.length - 1]!;
      if (this.entries.length <= level && top.href === href) break;
      this.entries.pop();
      top.detached = true;
      gone.push(top);
    }
    for (const layer of gone) if (!layer.closed) layer.onBack();
    if (level > this.entries.length) this.traverse(this.entries.length - level);
    return false;
  }

  private queueTrim(): void {
    if (this.trimQueued) return;
    this.trimQueued = true;
    // Sheets that unmount together (a sheet and the page open inside it) leave in one step.
    this.env.queueMicrotask(() => {
      this.trimQueued = false;
      this.whenSettled(() => {
        let count = 0;
        while (this.entries.length > 0 && this.entries[this.entries.length - 1]!.closed) {
          this.entries.pop();
          count += 1;
        }
        // The screen moved on meanwhile (the entry on top is not this screen's): its entries are below, left as they are.
        if (count > 0 && layerLevel(this.env.history().state) >= count) this.traverse(-count);
      });
    });
  }

  private settle(timedOut: boolean): void {
    if (timedOut) this.expectedPops = 0;
    if (this.settleTimer !== undefined) this.env.clearTimeout(this.settleTimer);
    this.settleTimer = undefined;
    while (this.expectedPops === 0 && this.waiting.length > 0) this.waiting.shift()!();
  }
}
