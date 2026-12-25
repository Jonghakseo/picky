/**
 * The pointer and the keyboard in the viewers. The gutter is the comment button: a click or a drag over lines asks for a
 * comment. The code is text: a drag selects characters on the side it began on. Ports `PickyReviewLineTableView`
 * (PickyReviewTableKit.swift).
 */
import { anchorAt, coveredRows, extendSelection, granularity, isEmptySelection, remapSelection, selectedText, type Granularity, type SelectionAnchor, type TextSelection } from "../model/selection";
import type { LineSide } from "../model/types";
import { offsetAtPoint } from "./measure";
import type { ReviewViewport, ShownLine } from "./viewport";

/** Whole lines picked for a comment: a run of rows on one side, within the file it began in. */
interface Pick {
  readonly from: number;
  readonly to: number;
  readonly side: LineSide | undefined;
  readonly path: string;
}

/** A pause this long ends a sideways or an up-and-down gesture. */
const GESTURE_GAP_MS = 160;

export class SelectionController {
  text?: TextSelection;
  private anchor?: SelectionAnchor;
  private pick?: Pick;
  private drag?: { stop(): void };
  private gesture?: { axis: "x" | "y"; at: number };

  constructor(private readonly view: ReviewViewport) {
    const { scroller } = view;
    scroller.addEventListener("pointerdown", this.pressed);
    scroller.addEventListener("mousedown", this.keepFocus);
    scroller.addEventListener("keydown", this.typed);
    scroller.addEventListener("copy", this.copied);
    scroller.addEventListener("wheel", this.wheeled, { passive: false });
  }

  destroy(): void {
    this.drag?.stop();
  }

  isPicked(row: number, side: LineSide | undefined): boolean {
    const { pick } = this;
    if (!pick || side !== pick.side || row < Math.min(pick.from, pick.to) || row > Math.max(pick.from, pick.to)) return false;
    return this.view.lineAt(row, side)?.path === pick.path;
  }

  /** Rows were rebuilt. Selected text follows its lines; another text or a line that is gone ends it. */
  rowsChanged(isSameText: boolean): void {
    this.pick = undefined;
    this.drag?.stop();
    const rowOf = (key: string): number | undefined => this.view.rowOfKey(key);
    this.text = isSameText && this.text ? remapSelection(this.text, rowOf) : undefined;
    if (!this.text) this.anchor = undefined;
    else if (this.anchor) {
      const [start, end] = [rowOf(this.anchor.start.key), rowOf(this.anchor.end.key)];
      this.anchor = start === undefined || end === undefined ? undefined : { start: { ...this.anchor.start, row: start }, end: { ...this.anchor.end, row: end } };
    }
    this.reportSeed();
  }

  private setText(next: TextSelection | undefined): void {
    const same = (a: TextSelection | undefined, b: TextSelection | undefined): boolean =>
      a === b || (a !== undefined && b !== undefined && a.side === b.side && a.start.row === b.start.row && a.start.offset === b.start.offset && a.end.row === b.end.row && a.end.offset === b.end.offset);
    if (same(next, this.text)) return;
    const previous = this.text;
    this.text = next;
    const touched = [previous, next].filter((item) => item !== undefined);
    this.view.redrawLines(({ row }) => touched.some((item) => row >= item.start.row && row <= item.end.row));
    this.reportSeed();
  }

  clearText(): void {
    this.anchor = undefined;
    this.setText(undefined);
  }

  private setPick(next: Pick | undefined): void {
    const previous = this.pick;
    if (!previous && !next) return;
    this.pick = next;
    this.view.redrawLines(({ row }) => [previous, next].some((item) => item && row >= Math.min(item.from, item.to) && row <= Math.max(item.from, item.to)));
  }

  private reportSeed(): void {
    const { text } = this;
    this.view.events.onSelectionSeed?.(text && text.start.row === text.end.row && !isEmptySelection(text) ? this.copyText() : undefined);
  }

  /** The selected text, or the picked lines: always the original lines, also where a row draws them cut. */
  copyText(): string | undefined {
    if (this.text && !isEmptySelection(this.text)) return selectedText(this.text, (row, side) => this.view.lineAt(row, side)?.text);
    const lines = this.pickedLines();
    return lines.length === 0 ? undefined : lines.map((line) => line.text).join("\n");
  }

  private pickedLines(): ShownLine[] {
    return this.pick ? this.linesIn(Math.min(this.pick.from, this.pick.to), Math.max(this.pick.from, this.pick.to), this.pick.side, this.pick.path) : [];
  }

  private linesIn(first: number, last: number, side: LineSide | undefined, path?: string): ShownLine[] {
    const lines: ShownLine[] = [];
    for (let row = first; row <= last; row += 1) {
      const line = this.view.lineAt(row, side);
      if (line && (path === undefined || line.path === path)) lines.push(line);
    }
    return lines;
  }

  /** All of the code on one side, not every row. */
  selectAll(): void {
    const { view } = this;
    const side = this.text?.side ?? this.pick?.side ?? (view.isSplit ? "new" : undefined);
    let [first, last] = [0, view.geometry.count - 1];
    while (first <= last && !view.lineAt(first, side)) first += 1;
    while (last > first && !view.lineAt(last, side)) last -= 1;
    const [start, end] = [view.lineAt(first, side), view.lineAt(last, side)];
    if (!start || !end) return;
    this.setPick(undefined);
    const from = { row: first, key: start.key, offset: 0 };
    this.anchor = { start: from, end: from };
    this.setText({ ...(side === undefined ? {} : { side }), start: from, end: { row: last, key: end.key, offset: end.text.length } });
  }

  // Pointer

  /** Controls in the rows never take the keyboard from the viewer: the row under them may be recycled. */
  private readonly keepFocus = (event: MouseEvent): void => {
    const target = event.target as Element;
    // A preview's text is ordinary text, and the editor is a text box.
    if (this.view.draftSlot.contains(target) || target.closest(".rv-preview-body")) return;
    event.preventDefault();
    this.view.scroller.focus({ preventScroll: true });
  };

  private rowUnder(event: { clientY: number }): number {
    const box = this.view.scroller.getBoundingClientRect();
    const y = Math.min(Math.max(event.clientY - box.top, 0), this.view.height - 1);
    return this.view.geometry.rowAt(this.view.top + y);
  }

  private sideUnder(event: { clientX: number }): LineSide | undefined {
    if (!this.view.isSplit) return undefined;
    const { left } = this.view.scroller.getBoundingClientRect();
    return event.clientX - left < Math.floor(this.view.width / 2) ? "old" : "new";
  }

  /** Where a side's code area starts and ends, in client coordinates. */
  private codeArea(side: LineSide | undefined): { left: number; right: number } {
    const { left } = this.view.scroller.getBoundingClientRect();
    const { metrics, snapshot } = this.view.input;
    const middle = Math.floor(this.view.width / 2);
    if (snapshot.mode === "files") return { left: left + metrics.fileText, right: left + this.view.width };
    if (side === undefined) return { left: left + metrics.unifiedText, right: left + this.view.width };
    return side === "old" ? { left: left + metrics.splitText, right: left + middle } : { left: left + middle + metrics.splitText, right: left + this.view.width };
  }

  private readonly pressed = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    const target = event.target as Element;
    if (this.view.draftSlot.contains(target) || target.closest("button, input, a, [data-card]")) return;
    const [row, side] = [this.rowUnder(event), this.sideUnder(event)];
    const line = target.closest(".rv-line, .rv-split, .rv-fileLine") ? this.view.lineAt(row, side) : undefined;
    if (!line) {
      this.clearText();
      return;
    }
    if (event.clientX >= this.codeArea(side).left) this.selectText(event, row, line, side);
    else this.pickLines(event, row, line, side);
  };

  /** Follows the pointer until it is released, scrolling when it leaves the view. */
  private follow(event: PointerEvent, moved: (at: { clientX: number; clientY: number }) => void, done: (() => void) | undefined): void {
    const { scroller } = this.view;
    this.drag?.stop();
    let at = { clientX: event.clientX, clientY: event.clientY };
    let frame = 0;
    const step = (): void => {
      frame = 0;
      const box = scroller.getBoundingClientRect();
      const beyond = at.clientY < box.top + this.view.topInset ? at.clientY - box.top - this.view.topInset : Math.max(0, at.clientY - box.top - this.view.height);
      if (beyond !== 0) this.view.scrollTo(this.view.top + Math.max(-60, Math.min(60, beyond)));
      moved(at);
      if (beyond !== 0) frame = requestAnimationFrame(step);
    };
    const move = (next: PointerEvent): void => {
      at = { clientX: next.clientX, clientY: next.clientY };
      if (frame === 0) frame = requestAnimationFrame(step);
    };
    const stop = (): void => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener("pointermove", move);
      scroller.removeEventListener("pointerup", release);
      scroller.removeEventListener("pointercancel", stop);
      scroller.removeAttribute("data-dragging");
      this.drag = undefined;
    };
    const release = (next: PointerEvent): void => {
      const isPending = frame !== 0;
      at = { clientX: next.clientX, clientY: next.clientY };
      stop();
      if (isPending) moved(at);
      done?.();
    };
    this.drag = { stop };
    scroller.setPointerCapture(event.pointerId);
    scroller.setAttribute("data-dragging", "");
    scroller.addEventListener("pointermove", move);
    scroller.addEventListener("pointerup", release);
    scroller.addEventListener("pointercancel", stop);
  }

  private pickLines(event: PointerEvent, row: number, line: ShownLine, side: LineSide | undefined): void {
    this.clearText();
    const pick = { from: row, to: row, side, path: line.path };
    this.setPick(pick);
    this.follow(event, (at) => {
      const next = this.rowUnder(at);
      if (this.view.lineAt(next, side)?.path === line.path) this.setPick({ ...pick, to: next });
    }, () => {
      const lines = this.pickedLines();
      this.setPick(undefined);
      if (lines.length > 0) this.view.events.onPick(lines, side);
    });
  }

  private hit(at: { clientX: number; clientY: number }, row: number, line: ShownLine, side: LineSide | undefined): { row: number; key: string; offset: number } {
    const { view } = this;
    const top = view.scroller.getBoundingClientRect().top + view.geometry.topOf(row) - view.top;
    const point = { x: Math.max(at.clientX, this.codeArea(side).left) - this.codeArea(side).left + view.codeX, y: at.clientY - top };
    return { row, key: line.key, offset: offsetAtPoint(line.text, point, view.input.metrics.line, view.wrap(line.text), view.code) };
  }

  private selectText(event: PointerEvent, row: number, line: ShownLine, side: LineSide | undefined): void {
    this.setPick(undefined);
    const by: Granularity = granularity(this.clicks(event));
    const start = this.hit(event, row, line, side);
    const extends_ = event.shiftKey && by === "character" && this.anchor && this.text?.side === side;
    const anchor = extends_ ? this.anchor! : anchorAt(start, line.text, by);
    this.anchor = anchor;
    this.setText(extendSelection(anchor, start, line.text, by, side));
    const area = this.codeArea(side);
    this.follow(event, (at) => {
      if (at.clientX > area.right) this.view.setCodeX(this.view.codeX + at.clientX - area.right, true);
      else if (at.clientX < area.left) this.view.setCodeX(this.view.codeX - (area.left - at.clientX), true);
      // Headers, comments and empty halves are passed over.
      const next = this.rowUnder(at);
      const shown = this.view.lineAt(next, side);
      if (shown) this.setText(extendSelection(anchor, this.hit(at, next, shown, side), shown.text, by, side));
    }, () => {
      // Code has no caret: a plain click only clears the selection.
      if (this.text && isEmptySelection(this.text)) this.clearText();
    });
  }

  private last = { at: 0, x: 0, y: 0, count: 0 };

  /** Pointer events carry no click count. */
  private clicks(event: PointerEvent): number {
    const { last } = this;
    const isRepeat = event.timeStamp - last.at < 500 && Math.abs(event.clientX - last.x) < 5 && Math.abs(event.clientY - last.y) < 5;
    this.last = { at: event.timeStamp, x: event.clientX, y: event.clientY, count: isRepeat ? last.count + 1 : 1 };
    return this.last.count;
  }

  /** A gesture keeps the axis it began with, through its momentum. A wheel with steps is judged step by step. */
  private readonly wheeled = (event: WheelEvent): void => {
    if (event.ctrlKey) return;
    const isWheel = event.deltaMode !== 0 || (Math.abs(event.deltaX || event.deltaY) >= 100 && Number.isInteger(event.deltaX || event.deltaY));
    const axis = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? "x" : "y";
    const isSameGesture = !isWheel && this.gesture !== undefined && event.timeStamp - this.gesture.at < GESTURE_GAP_MS;
    this.gesture = { axis: isSameGesture ? this.gesture!.axis : axis, at: event.timeStamp };
    if (this.gesture.axis !== "x") return;
    event.preventDefault();
    const steps = event.deltaMode === 0 ? event.deltaX / 100 : event.deltaX;
    this.view.setCodeX(this.view.codeX + (isWheel ? steps * this.view.code.characterWidth * 3 : event.deltaX), true);
  };

  // Keyboard

  private readonly copied = (event: ClipboardEvent): void => {
    if (this.view.draftSlot.contains(event.target as Node)) return;
    const text = this.copyText();
    if (text === undefined) return;
    event.clipboardData?.setData("text/plain", text);
    event.preventDefault();
  };

  private readonly typed = (event: KeyboardEvent): void => {
    if (event.target !== this.view.scroller) return;
    const isCommand = event.ctrlKey || event.metaKey;
    if (event.key === "Escape") {
      if (this.text) this.clearText();
      else if (this.pick) this.setPick(undefined);
      else this.view.events.onCancelDraft();
    } else if (isCommand && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "a") this.selectAll();
    else if (isCommand || event.altKey) return;
    else if (event.key === "Enter" || (!event.shiftKey && event.key.toLowerCase() === "c")) {
      if (!this.commentOnSelection()) return;
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") this.movePick(event.key === "ArrowDown" ? 1 : -1, event.shiftKey);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  private commentOnSelection(): boolean {
    const { text } = this;
    const side = text ? text.side : this.pick?.side;
    const lines = text && !isEmptySelection(text) ? this.linesIn(...coveredRows(text), text.side) : this.pickedLines();
    if (lines.length === 0) return false;
    this.clearText();
    this.setPick(undefined);
    this.view.events.onPick(lines, side);
    return true;
  }

  /** Picks the next line from the keyboard; Shift stretches the pick. */
  private movePick(delta: 1 | -1, extending: boolean): void {
    const { view } = this;
    const side = this.pick?.side ?? this.text?.side ?? (view.isSplit ? "new" : undefined);
    const visible = view.geometry.rowAt(view.top + view.topInset + 1);
    let row = this.pick ? this.pick.to + delta : this.text ? (delta > 0 ? this.text.end.row : this.text.start.row) : visible;
    while (row >= 0 && row < view.geometry.count && !view.lineAt(row, side)) row += delta;
    const line = view.lineAt(row, side);
    if (!line) return;
    this.clearText();
    const stretches = extending && this.pick?.path === line.path;
    this.setPick({ from: stretches ? this.pick!.from : row, to: row, side, path: line.path });
    view.reveal(view.geometry.topOf(row), view.geometry.heightOf(row));
  }
}
