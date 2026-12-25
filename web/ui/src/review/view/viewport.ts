/**
 * The scrolling heart of both viewers: draws only the rows in view, keeps the line being read where it is while rows around
 * it change, and scrolls code sideways without touching anything else.
 * Ports the controllers of PickyReviewDiffTable.swift and PickyReviewFileTable.swift and PickyReviewCodeScroll.swift.
 *
 * It draws with the DOM directly. A frame may replace every row on screen, and a component tree per row costs more than the
 * browser's own layout; the few cells with controls are Preact (./cells.tsx).
 */
import type { DiffHunk, DiffLine, LineSide } from "../model/types";
import { anchorCovers } from "../model/types";
import { revealOffset, type FindMatch, type FindResult } from "../model/find";
import { changedWords, linePartners, type TextRange } from "../model/inline-diff";
import { diffLineKey, fileLineKey, selectionInRow, type LineKey } from "../model/selection";
import type { ChangeMarks } from "../model/change-marks";
import type { ReviewRow, ReviewSnapshot, RowSegment } from "../model/rows";
import { wrapLine, type CodeMeasure, type WrappedLine } from "../model/wrap";
import { languageForPath } from "../syntax/languages";
import type { LineSpans, SyntaxSource } from "../syntax/spans";
import { fileLineLabel, lineLabel } from "../copy";
import { drawCode } from "./code-line";
import { RowGeometry, ScrollSpace } from "./geometry";
import { caretX } from "./measure";
import { cardFrame, commentChrome, cssVariables, TRAILING_INSET, type ReviewMetrics } from "./metrics";
import { SelectionController } from "./selection-controller";

/** A line of code a row shows on a side. */
export interface ShownLine {
  readonly key: LineKey;
  readonly text: string;
  readonly path: string;
  readonly hunk?: number;
  /** In a diff. */
  readonly line?: DiffLine;
}

/** The cells drawn by components. `render` fills `element`; the same element is handed back for another row of its type. */
export interface CellRenderer {
  render(element: HTMLElement, row: ReviewRow, segment: RowSegment, snapshot: ReviewSnapshot): void;
  /** Gives up what `render` put there. */
  clear(element: HTMLElement): void;
  /** The height a comment's text takes in a card this wide. */
  measureComment(text: string, width: number): number;
}

export interface ViewportEvents {
  /** The file at the top changed. */
  onCurrentPath?(path: string): void;
  /** The first visible line of the open file. */
  onTopLine?(line: number): void;
  onPosition?(position: { top: number; codeX: number }): void;
  /** Lines were picked for a comment. */
  onPick(lines: readonly ShownLine[], side: LineSide | undefined): void;
  onCancelDraft(): void;
  /** The text selected within one line, offered to find. */
  onSelectionSeed?(text: string | undefined): void;
  /** A match is in a folded file: open it, and the match is shown once its rows exist. */
  onUnfold?(path: string): void;
}

export interface ViewportInput {
  readonly snapshot: ReviewSnapshot;
  readonly metrics: ReviewMetrics;
  readonly find: FindResult;
  readonly marks?: ChangeMarks;
  /** Another word for "redraw everything": the language of the page. */
  readonly locale: string;
}

type RowType = ReviewRow["type"];

interface RowView {
  readonly type: RowType;
  readonly element: HTMLElement;
  row: number;
  section?: HTMLElement;
  /** The cells of a line: the code column, or the left and right halves. */
  readonly cells: LineCell[];
  /** Drawn without its colors, which `colorRows` adds. */
  isPlain: boolean;
  codeX: number;
}

interface LineCell {
  readonly root: HTMLElement;
  readonly numbers: HTMLElement[];
  readonly marker: HTMLElement;
  readonly code: HTMLElement;
  readonly side?: LineSide;
}

/** What was at the top before rows changed, and where it sat. */
interface ReadingAnchor {
  readonly path: string;
  readonly type: RowType;
  readonly hunk?: number;
  /** The line the row shows, or the first line under a hunk row. */
  readonly line?: { readonly isOld: boolean; readonly number: number };
  /** Below the sticky header, whose height follows the font. */
  readonly offset: number;
}

const MINUS = "\u2212";
/** Moving more than this share of the view between two frames, code is drawn without colors: nobody reads it, and it costs half. */
const RUSH = 0.15;
/** Colors wait until the rush has been over this long: a line that is about to leave again does not need them. */
const REST_MS = 60;
/** How many lines get their colors per frame once they are ready or the scroll slows down. */
const COLORED_PER_FRAME = 14;
/** How far outside the view rows are drawn, so a fast scroll meets drawn rows. */
const OVERSCAN = 280;
/** Sections longer than this are cut to the part near the view: no box may be as tall as a very large file. */
const SECTION_LIMIT = 2_000_000;

function element(name: string, className: string): HTMLElement {
  const node = document.createElement(name);
  node.className = className;
  return node;
}

/** Changes the words in place: replacing the text node costs style and layout for the element around it. */
function setText(node: HTMLElement, text: string): void {
  const child = node.firstChild;
  if (child === null) node.append(text);
  else if (child === node.lastChild && child.nodeType === 3) {
    if ((child as Text).data !== text) (child as Text).data = text;
  } else node.textContent = text;
}

function setAttribute(node: HTMLElement, name: string, value: string | undefined): void {
  if (value === undefined) node.removeAttribute(name);
  else if (node.getAttribute(name) !== value) node.setAttribute(name, value);
}

export class ReviewViewport {
  /** Scrolls up and down, and takes the keyboard. */
  readonly scroller = element("div", "rv-scroller");
  readonly content = element("div", "rv-content");
  /** Holds the comment editor. It is never recycled, so typing, focus and an input method survive any scroll. */
  readonly draftSlot = element("div", "rv-draft-slot");
  readonly selection: SelectionController;

  input: ViewportInput;
  geometry: RowGeometry;
  private space = new ScrollSpace(0, 0);
  /** Distance of the view's top from the document's top. */
  top = 0;
  private containerTop = 0;
  width = 0;
  height = 0;
  /** How far the code is scrolled sideways, shared by every line. */
  codeX = 0;
  private codeWidth = 0;

  private readonly views = new Map<number, RowView>();
  private readonly pool = new Map<RowType, RowView[]>();
  private readonly sections = new Map<number, HTMLElement>();
  private readonly offsets = new WeakMap<RowSegment, { version: string; offsets: Float64Array }>();
  private readonly previewHeights = new Map<string, number>();
  private readonly commentHeights = new Map<string, number>();
  private wraps = new Map<string, WrappedLine>();
  private readonly words = new WeakMap<DiffHunk, { partners: Map<number, number>; changed: Map<number, readonly TextRange[]> }>();
  private readonly comments = new Map<string, ReviewSnapshot["comments"][number]>();
  private currentPath?: string;
  /** Where the document was when the file at its top was last looked up. */
  private reportedTop?: number;
  private topLine?: number;
  private pendingMatch?: FindMatch;
  private orderTimer?: ReturnType<typeof setTimeout>;
  private isRushing = false;
  private rushedAt = 0;
  private colorFrame = 0;
  private readonly releases: (() => void)[] = [];
  readonly codeScrollListeners = new Set<(byUser: boolean) => void>();

  constructor(
    readonly host: HTMLElement,
    input: ViewportInput,
    readonly events: ViewportEvents,
    private readonly cells: CellRenderer,
    readonly measure: (metrics: ReviewMetrics) => CodeMeasure,
    private readonly syntax?: SyntaxSource,
  ) {
    this.input = input;
    this.geometry = this.layOut();
    this.scroller.tabIndex = 0;
    this.scroller.setAttribute("role", "list");
    this.content.append(this.draftSlot);
    this.scroller.append(this.content);
    host.append(this.scroller);
    this.selection = new SelectionController(this);
    this.scroller.addEventListener("scroll", this.scrolled, { passive: true });
    const observer = new ResizeObserver(() => this.resized());
    observer.observe(this.scroller);
    this.releases.push(() => observer.disconnect());
    if (syntax) this.releases.push(syntax.onReady((ready) => this.colorsArrived(ready)));
    this.resized();
    this.applyInput();
  }

  destroy(): void {
    clearTimeout(this.orderTimer);
    cancelAnimationFrame(this.colorFrame);
    this.selection.destroy();
    for (const release of this.releases) release();
    for (const view of [...this.views.values(), ...[...this.pool.values()].flat()]) if (view.cells.length === 0) this.cells.clear(view.element);
    this.scroller.remove();
  }

  get code(): CodeMeasure {
    return this.measure(this.input.metrics);
  }

  get isSplit(): boolean {
    return this.input.snapshot.mode === "changes" && this.input.snapshot.layout === "split";
  }

  /** What a sticky file header covers. The Files viewer has none. */
  get topInset(): number {
    return this.input.snapshot.mode === "changes" ? this.input.metrics.header : 0;
  }

  // Input

  /** Replaces what is drawn. The line being read stays where it is, unless this is another list. */
  update(input: ViewportInput, keepsPlace: boolean): void {
    const previous = this.input;
    const anchor = keepsPlace ? this.captureAnchor() : undefined;
    const isSameText = keepsPlace && previous.snapshot.layout === input.snapshot.layout && previous.snapshot.lines === input.snapshot.lines
      && previous.snapshot.files.length === input.snapshot.files.length && previous.snapshot.files.every((file, index) => file === input.snapshot.files[index]);
    this.input = input;
    if (previous.metrics !== input.metrics) {
      this.commentHeights.clear();
      this.previewHeights.clear();
    }
    this.geometry = this.layOut();
    this.selection.rowsChanged(isSameText);
    this.applyInput();
    this.moveDocument(anchor ? this.restoredTop(anchor) : keepsPlace ? this.top : 0);
    if (!keepsPlace) this.setCodeX(0);
    // The same rows measured again, as when the fonts arrive: nobody went anywhere, so the current file stays.
    const isSameRows = keepsPlace && previous.snapshot === input.snapshot && previous.metrics === input.metrics && previous.locale === input.locale;
    if (isSameRows) this.reportedTop = this.top;
    this.redraw(isSameRows);
    this.showPendingMatch();
  }

  /** Find's marks changed, and nothing else. */
  updateFind(find: FindResult): void {
    this.input = { ...this.input, find };
    this.redrawLines();
  }

  private applyInput(): void {
    const { snapshot, metrics } = this.input;
    this.comments.clear();
    for (const comment of snapshot.comments) this.comments.set(comment.id, comment);
    for (const [name, value] of Object.entries(cssVariables(metrics))) this.host.style.setProperty(name, value);
    this.host.dataset.layout = snapshot.mode === "files" ? "file" : snapshot.layout;
    this.host.toggleAttribute("data-wraps", snapshot.wrapsLines);
    this.updateCodeExtent();
  }

  // Geometry

  private layOut(): RowGeometry {
    const { snapshot, metrics, locale } = this.input;
    if (snapshot.wrapsLines) this.wraps = new Map();
    const base = `${metrics.fontScale}|${snapshot.wrapsLines}|${snapshot.layout}|${locale}`;
    const geometry = new RowGeometry(
      snapshot.segments,
      (segment, row) => this.heightFor(segment, row),
      (segment) => (snapshot.wrapsLines || segment.hasCards ? `${base}|${this.width}|${this.previewHeights.get(segment.path) ?? ""}` : base),
      this.offsets,
    );
    return geometry;
  }

  private heightFor(segment: RowSegment, row: ReviewRow): number {
    const { metrics, snapshot } = this.input;
    switch (row.type) {
      case "fileHeader": return metrics.header;
      case "notice": case "truncated": return metrics.notice;
      case "hunk": case "hiddenBelow": return metrics.hunk;
      case "gap": return metrics.gap;
      case "draft": return metrics.draft;
      case "preview": return this.previewHeights.get(segment.path) ?? metrics.hunk + 160;
      case "comment": {
        const comment = snapshot.comments.find((item) => item.id === row.id);
        return comment ? this.commentHeight(comment.text, comment.anchor.side) : 0;
      }
      case "line": return snapshot.wrapsLines ? metrics.line * this.wrap(snapshot.files[segment.file]!.hunks[row.hunk]!.lines[row.line]!.text)!.pieces.length : metrics.line;
      case "fileLine": return snapshot.wrapsLines ? metrics.line * this.wrap(snapshot.lines[row.line - 1]!)!.pieces.length : metrics.line;
      case "split": {
        if (!snapshot.wrapsLines) return metrics.line;
        const { lines } = snapshot.files[segment.file]!.hunks[row.hunk]!;
        const count = (index: number | undefined): number => (index === undefined ? 1 : this.wrap(lines[index]!.text)!.pieces.length);
        return metrics.line * Math.max(count(row.left), count(row.right));
      }
    }
  }

  private commentHeight(text: string, side: LineSide): number {
    const { width } = this.cardFrame(side);
    const key = `${width}|${text}`;
    let height = this.commentHeights.get(key);
    if (height === undefined) this.commentHeights.set(key, (height = Math.ceil(this.cells.measureComment(text, width)) + commentChrome(this.input.metrics)));
    return height;
  }

  /** One code area: the code column, or the code of the narrower, left half. */
  get codeAreaWidth(): number {
    const { metrics, snapshot } = this.input;
    if (snapshot.mode === "files") return Math.max(0, this.width - metrics.fileText);
    return Math.max(0, this.isSplit ? Math.floor(this.width / 2) - metrics.splitText : this.width - metrics.unifiedText);
  }

  /** Where a line breaks, or undefined while long lines scroll sideways. */
  wrap(text: string): WrappedLine | undefined {
    if (!this.input.snapshot.wrapsLines) return undefined;
    let known = this.wraps.get(text);
    if (!known) this.wraps.set(text, (known = wrapLine(text, Math.max(this.code.characterWidth * 8, this.codeAreaWidth - TRAILING_INSET), this.code)));
    return known;
  }

  private resized(): void {
    const { clientWidth, clientHeight } = this.scroller;
    if (clientWidth === this.width && clientHeight === this.height) return;
    const isNewWidth = clientWidth !== this.width;
    const anchor = isNewWidth ? this.captureAnchor() : undefined;
    this.width = clientWidth;
    this.height = clientHeight;
    this.host.style.setProperty("--rv-half", `${Math.floor(clientWidth / 2)}px`);
    if (isNewWidth) this.geometry = this.layOut();
    this.updateCodeExtent();
    this.moveDocument(anchor ? this.restoredTop(anchor) : this.top);
    this.redraw(true);
  }

  /** A preview drew itself taller or shorter than expected. */
  setPreviewHeight(path: string, height: number): void {
    const next = Math.ceil(height);
    if (next <= 0 || Math.abs((this.previewHeights.get(path) ?? 0) - next) < 1) return;
    const anchor = this.captureAnchor();
    this.previewHeights.set(path, next);
    this.geometry = this.layOut();
    this.moveDocument(anchor ? this.restoredTop(anchor) : this.top);
    this.redraw(true);
  }

  // Scrolling up and down

  private readonly scrolled = (): void => {
    const position = this.scroller.scrollTop;
    if (position === this.containerTop) return;
    const { top, rebase } = this.space.scrolled(position, this.containerTop);
    this.isRushing = Math.abs(top - this.top) > this.height * RUSH;
    this.containerTop = rebase ?? position;
    this.top = top;
    if (rebase !== undefined) {
      this.scroller.scrollTop = rebase;
      this.containerTop = this.scroller.scrollTop;
    }
    this.draw();
    this.reportPosition();
    if (!this.isRushing) return;
    this.isRushing = false;
    this.rushedAt = performance.now();
    this.colorSoon();
  };

  /** Puts the document at `top` now, without animation. */
  private moveDocument(top: number): void {
    this.space = new ScrollSpace(this.geometry.height, this.height);
    this.content.style.height = `${this.space.height}px`;
    const container = this.space.moveTo(top);
    if (Math.abs(this.scroller.scrollTop - container) >= 0.5) this.scroller.scrollTop = container;
    this.containerTop = this.scroller.scrollTop;
    this.top = this.containerTop + this.space.offset;
  }

  scrollTo(top: number): void {
    if (Math.abs(top - this.top) < 0.5) return;
    this.moveDocument(top);
    this.draw();
    this.reportPosition();
  }

  /** Just enough to show a stretch of the document under the sticky header. */
  reveal(top: number, height: number): void {
    if (top < this.top + this.topInset) this.scrollTo(top - this.topInset);
    else if (top + height > this.top + this.height) this.scrollTo(Math.min(top - this.topInset, top + height - this.height));
  }

  /** A file's header goes to the top; a line leaves the header and two lines above it. */
  scrollToFile(path: string, line?: number): boolean {
    const { segments, files } = this.input.snapshot;
    const segment = segments.findIndex((item) => item.path === path);
    if (segment < 0) return false;
    const first = this.geometry.firstRowOf(segment);
    const { hunks } = files[segments[segment]!.file]!;
    const index = line === undefined ? -1 : segments[segment]!.rows.findIndex((row) => {
      const at = row.type === "line" ? row.line : row.type === "split" ? row.right : undefined;
      if (at === undefined) return false;
      const shown = hunks[(row as { hunk: number }).hunk]!.lines[at]!;
      return shown.kind !== "deletion" && shown.newNumber >= line;
    });
    this.scrollTo(index < 0 ? this.geometry.topOf(first) : this.geometry.topOf(first + index) - this.input.metrics.header - this.input.metrics.line * 2);
    this.setCodeX(0);
    // The one that was asked for, also when it is too close to the end to reach the top.
    if (path !== this.currentPath) this.events.onCurrentPath?.((this.currentPath = path));
    return true;
  }

  /** Files viewer: a line of the open file, or its last one, with `context` lines above. */
  scrollToLine(line: number, context = 3): void {
    const [segment] = this.input.snapshot.segments;
    if (!segment) return;
    const row = this.rowOfKey(fileLineKey(Math.min(Math.max(1, line), this.input.snapshot.lines.length)));
    if (row !== undefined) this.scrollTo(this.geometry.topOf(row) - this.input.metrics.line * context);
    this.setCodeX(0);
  }

  /** With the same rows at the same place the current file stays the one that was asked for. */
  private reportPosition(isSameRows = false): void {
    const { snapshot } = this.input;
    this.events.onPosition?.({ top: this.top, codeX: this.codeX });
    if (isSameRows && snapshot.mode === "changes" && this.top === this.reportedTop) return;
    this.reportedTop = this.top;
    const row = this.geometry.rowAt(this.top + this.topInset + 1);
    if (row < 0) return;
    if (snapshot.mode === "changes") {
      const { path } = snapshot.segments[this.geometry.place(row).segment]!;
      if (path !== this.currentPath) this.events.onCurrentPath?.((this.currentPath = path));
      return;
    }
    for (let at = row; at < this.geometry.count; at += 1) {
      const shown = this.geometry.row(at);
      if (shown.type !== "fileLine") continue;
      if (shown.line !== this.topLine) this.events.onTopLine?.((this.topLine = shown.line));
      return;
    }
  }

  // The line being read

  private anchorLine(segment: RowSegment, row: ReviewRow): ReadingAnchor["line"] {
    if (row.type === "fileLine") return { isOld: false, number: row.line };
    const hunks = this.input.snapshot.files[segment.file]?.hunks;
    const at = row.type === "line" ? row.line : row.type === "split" ? (row.right ?? row.left) : row.type === "hunk" ? 0 : undefined;
    const line = at === undefined ? undefined : hunks?.[(row as { hunk: number }).hunk]?.lines[at];
    return line && { isOld: line.kind === "deletion", number: line.kind === "deletion" ? line.oldNumber : line.newNumber };
  }

  /** The first row under the sticky header that keeps its identity across a rebuild. Comments and the editor are passed over. */
  private captureAnchor(): ReadingAnchor | undefined {
    for (let row = Math.max(0, this.geometry.rowAt(this.top + this.topInset + 1)); row < this.geometry.count; row += 1) {
      const shown = this.geometry.row(row);
      if (shown.type === "comment" || shown.type === "draft") continue;
      const segment = this.input.snapshot.segments.length === 0 ? undefined : this.geometry.segments[this.geometry.place(row).segment]!;
      if (!segment) return undefined;
      const line = this.anchorLine(segment, shown);
      return { path: segment.path, type: shown.type, ...(shown.type === "hunk" ? { hunk: shown.hunk } : {}), ...(line ? { line } : {}), offset: this.geometry.topOf(row) - this.top - this.topInset };
    }
    return undefined;
  }

  /** Where the document has to be so the anchor sits where it was. A line that went away gives the top to its file's header. */
  private restoredTop(anchor: ReadingAnchor): number {
    const index = this.geometry.segments.findIndex((segment) => segment.path === anchor.path);
    if (index < 0) return this.top;
    const segment = this.geometry.segments[index]!;
    const first = this.geometry.firstRowOf(index);
    const isSameLine = (row: ReviewRow): boolean => {
      const line = this.anchorLine(segment, row);
      return line !== undefined && line.number === anchor.line?.number && line.isOld === anchor.line.isOld;
    };
    let row = segment.rows.findIndex((item) => item.type === anchor.type && (anchor.line ? isSameLine(item) : true));
    // A hunk row that went away with its gap: the line under it is what was being read.
    if (row < 0 && anchor.line) row = segment.rows.findIndex((item) => item.type !== "hunk" && isSameLine(item));
    return row < 0 ? this.geometry.topOf(first) : this.geometry.topOf(first + row) - anchor.offset - this.topInset;
  }

  // Scrolling sideways

  private updateCodeExtent(): void {
    const { snapshot } = this.input;
    let widest = 0;
    for (const segment of snapshot.segments) widest = Math.max(widest, segment.widest);
    // Wrapped lines never run past the code area.
    this.codeWidth = snapshot.wrapsLines || widest === 0 ? 0 : (widest + 4) * this.code.characterWidth + TRAILING_INSET;
    this.setCodeX(this.codeX, false, true);
  }

  get codeMaximum(): number {
    return Math.ceil(Math.max(0, this.codeWidth - this.codeAreaWidth));
  }

  /** Moves every line's code, in whole pixels so text stays sharp. Nothing is drawn again. */
  setCodeX(value: number, byUser = false, always = false): void {
    const next = Math.min(Math.max(0, Math.round(value)), this.codeMaximum);
    if (next === this.codeX && !always) return;
    this.codeX = next;
    for (const view of this.views.values()) this.shiftCode(view);
    for (const listener of this.codeScrollListeners) listener(byUser);
    if (!always) this.events.onPosition?.({ top: this.top, codeX: next });
  }

  /**
   * Moves a row's code and cuts it at its gutter. Set on each line, not as a variable above them: that would make the browser
   * look at every element of the view again.
   */
  private shiftCode(view: RowView): void {
    if (view.codeX === this.codeX) return;
    view.codeX = this.codeX;
    for (const { code } of view.cells) {
      code.style.transform = this.codeX === 0 ? "" : `translateX(${-this.codeX}px)`;
      code.style.clipPath = this.codeX === 0 ? "" : `inset(0 ${-this.codeX}px 0 ${this.codeX}px)`;
    }
  }

  // Lines

  /** The code a row shows on a side; undefined for other rows and for an empty half. */
  lineAt(row: number, side: LineSide | undefined): ShownLine | undefined {
    if (row < 0 || row >= this.geometry.count) return undefined;
    const { segment: at, index } = this.geometry.place(row);
    const segment = this.geometry.segments[at]!;
    const shown = segment.rows[index]!;
    if (shown.type === "fileLine") return { key: fileLineKey(shown.line), text: this.input.snapshot.lines[shown.line - 1]!, path: segment.path };
    if (shown.type === "line" && side === undefined) return this.diffLine(segment, shown.hunk, shown.line, undefined);
    if (shown.type !== "split" || side === undefined) return undefined;
    const line = side === "old" ? shown.left : shown.right;
    return line === undefined ? undefined : this.diffLine(segment, shown.hunk, line, side);
  }

  private diffLine(segment: RowSegment, hunk: number, index: number, side: LineSide | undefined): ShownLine {
    const line = this.input.snapshot.files[segment.file]!.hunks[hunk]!.lines[index]!;
    return { key: diffLineKey(segment.file, hunk, index, side), text: line.text, path: segment.path, hunk, line };
  }

  /** The row that shows a line now. */
  rowOfKey(key: LineKey): number | undefined {
    const parts = key.split(":");
    const isFileLine = parts[0] === "line";
    const segment = isFileLine ? 0 : this.geometry.segments.findIndex((item) => item.file === Number(parts[0]));
    const rows = this.geometry.segments[segment]?.rows;
    if (!rows) return undefined;
    const [hunk, line] = [Number(parts[1]), Number(parts[2])];
    const side = parts[3];
    const index = rows.findIndex((row) => {
      if (row.type === "fileLine") return row.line === hunk;
      if (row.type === "line") return side === undefined && row.hunk === hunk && row.line === line;
      return row.type === "split" && row.hunk === hunk && (side === "old" ? row.left : side === "new" ? row.right : undefined) === line;
    });
    return index < 0 ? undefined : this.geometry.firstRowOf(segment) + index;
  }

  /** Shows find's current match: opens its file, centers its line when it is out of view, and scrolls the code to it. */
  showMatch(match: FindMatch): void {
    this.pendingMatch = match;
    this.showPendingMatch();
  }

  private showPendingMatch(): void {
    const match = this.pendingMatch;
    if (!match) return;
    const row = this.rowOfKey(match.key);
    this.pendingMatch = undefined;
    if (row === undefined) {
      const { mode, files, collapsedPaths } = this.input.snapshot;
      const path = mode === "changes" ? files[match.file]?.path : undefined;
      if (path === undefined || !collapsedPaths.has(path)) return;
      this.pendingMatch = match;
      this.events.onUnfold?.(path);
      return;
    }
    const [top, height] = [this.geometry.topOf(row), this.geometry.heightOf(row)];
    if (top < this.top + this.topInset || top + height > this.top + this.height) this.scrollTo(top + height / 2 - this.height / 2);
    const side = match.key.endsWith(":old") ? "old" : match.key.endsWith(":new") ? "new" : undefined;
    const text = this.lineAt(row, side)?.text;
    if (text === undefined || this.codeMaximum === 0) return;
    const { code } = this;
    const view = { current: this.codeX, codeWidth: this.codeAreaWidth - TRAILING_INSET, maximum: this.codeMaximum, characterWidth: code.characterWidth };
    this.setCodeX(revealOffset(view, { start: caretX(text, match.range[0], code), end: caretX(text, match.range[1], code) }));
  }

  // Drawing

  /** Draws every row again: something other than the scroll position changed. */
  private redraw(isSameRows = false): void {
    for (const view of this.views.values()) this.retire(view);
    this.views.clear();
    this.draw();
    this.placeDraft();
    this.reportPosition(isSameRows);
  }

  private retire(view: RowView): void {
    view.row = -1;
    const pooled = this.pool.get(view.type);
    if (pooled) pooled.push(view);
    else this.pool.set(view.type, [view]);
  }

  /** Draws the rows that came into view and hands the ones that left to them. */
  private draw(): void {
    const { geometry } = this;
    const first = geometry.rowAt(this.top - OVERSCAN);
    const last = first < 0 ? -1 : geometry.rowAt(this.top + this.height + OVERSCAN);
    // The header of the file that reaches into the view from above sticks to its top, however far up it belongs.
    const stuck = first < 0 || this.topInset === 0 ? -1 : geometry.firstRowOf(geometry.place(first).segment);
    for (const [row, view] of this.views) {
      if ((row >= first && row <= last) || row === stuck) continue;
      this.views.delete(row);
      this.retire(view);
    }
    this.placeSections(first < 0 ? 0 : geometry.place(first).segment, first < 0 ? -1 : geometry.place(last).segment);
    if (stuck >= 0 && stuck < first && !this.views.has(stuck)) this.drawRow(stuck);
    for (let row = Math.max(first, 0); row <= last; row += 1) {
      const view = this.views.get(row) ?? this.drawRow(row);
      if (view && geometry.height > SECTION_LIMIT) this.placeRow(view, row);
    }
    for (const views of this.pool.values()) {
      for (const view of views) {
        view.element.remove();
        view.section = undefined;
      }
    }
    if (this.space.height !== geometry.height) this.placeDraft();
    clearTimeout(this.orderTimer);
    this.orderTimer = setTimeout(this.orderRows, 200);
  }

  /** Screen readers read in document order, which recycling mixes up. Put right once scrolling rests. */
  private readonly orderRows = (): void => {
    const rows = [...this.views.keys()].sort((a, b) => a - b);
    let previous: HTMLElement | undefined;
    for (const row of rows) {
      const view = this.views.get(row)!;
      if (view.section !== previous?.parentElement) previous = undefined;
      const place: ChildNode | null = previous ? previous.nextSibling : view.section!.firstChild;
      if (place !== view.element) view.section!.insertBefore(view.element, place);
      previous = view.element;
    }
    for (const [segment, section] of [...this.sections].sort(([a], [b]) => a - b)) if (segment >= 0) this.content.append(section);
    // The editor holds the caret: it is never moved.
  };

  /** One box per file in view. A file header sticks to the top of its box, so the next file pushes it out by itself. */
  private placeSections(first: number, last: number): void {
    const spare: HTMLElement[] = [];
    for (const [segment, section] of this.sections) {
      if (segment >= first && segment <= last) continue;
      this.sections.delete(segment);
      spare.push(section);
    }
    for (let segment = first; segment <= last; segment += 1) {
      let section = this.sections.get(segment);
      if (!section) {
        section = spare.pop() ?? this.content.insertBefore(element("div", "rv-section"), this.draftSlot);
        this.sections.set(segment, section);
      }
      const [start, end] = this.sectionBounds(segment);
      section.style.top = `${start - this.space.offset}px`;
      section.style.height = `${end - start}px`;
    }
    for (const section of spare) {
      // Its rows were retired with it and are taken by others as they are drawn.
      for (const view of [...this.pool.values()].flat()) if (view.section === section) view.section = undefined;
      section.remove();
    }
  }

  private sectionBounds(segment: number): [number, number] {
    const [start, end] = [this.geometry.segmentTop(segment), this.geometry.segmentTop(segment + 1)];
    if (end - start <= SECTION_LIMIT) return [start, end];
    const step = SECTION_LIMIT / 4;
    const near = Math.floor(this.top / step) * step;
    return [Math.max(start, near - step), Math.min(end, near + step * 2)];
  }

  private placeRow(view: RowView, row: number): void {
    if (view.type === "fileHeader") return;
    const { segment } = this.geometry.place(row);
    view.element.style.top = `${this.geometry.topOf(row) - this.sectionBounds(segment)[0]}px`;
  }

  private placeDraft(): void {
    const { draft, mode } = this.input.snapshot;
    const row = draft?.origin === mode ? this.draftRow() : undefined;
    this.draftSlot.hidden = row === undefined;
    if (row === undefined) return;
    const top = this.geometry.topOf(row) - this.space.offset;
    this.draftSlot.style.top = `${Math.min(Math.max(top, -10_000), this.space.height + 10_000)}px`;
    this.draftSlot.style.height = `${this.geometry.heightOf(row)}px`;
    this.placeCard(this.draftSlot, draft!.anchor.side);
  }

  /** Under the code of the side a comment belongs to. */
  private placeCard(row: HTMLElement, side: LineSide): void {
    const { x, width } = this.cardFrame(side);
    row.style.paddingLeft = `${x}px`;
    row.style.setProperty("--rv-card", `${width}px`);
  }

  private cardFrame(side: LineSide): { x: number; width: number } {
    const { snapshot, metrics } = this.input;
    return cardFrame({ layout: snapshot.mode === "files" ? "file" : snapshot.layout, side, width: this.width }, metrics);
  }

  /**
   * Gives the keyboard to the editor. `inPlace`: it was just opened on lines being read, so nothing moves even when it opened
   * below the view. `whole`: the reader is sent back to it, so it comes into view (`PickyReviewEditorReveal`).
   */
  focusDraft(how: "inPlace" | "whole"): void {
    const row = this.draftRow();
    if (row === undefined) return;
    const top = this.geometry.topOf(row);
    if (how === "whole" || top < this.top + this.topInset) this.reveal(top, this.geometry.heightOf(row));
    this.draftSlot.querySelector("textarea")?.focus({ preventScroll: true });
  }

  /** Typing brings the text box into view, just enough. */
  revealDraftInput(): void {
    const row = this.draftRow();
    const input = this.draftSlot.querySelector("textarea");
    if (row === undefined || !input) return;
    const inset = input.getBoundingClientRect().top - this.draftSlot.getBoundingClientRect().top;
    this.reveal(this.geometry.topOf(row) + inset, input.offsetHeight + 1);
  }

  draftRow(): number | undefined {
    const { draft } = this.input.snapshot;
    const segment = this.geometry.segments.findIndex((item) => item.path === draft?.anchor.path);
    const index = segment < 0 ? -1 : this.geometry.segments[segment]!.rows.findIndex((row) => row.type === "draft");
    return index < 0 ? undefined : this.geometry.firstRowOf(segment) + index;
  }

  private drawRow(row: number): RowView | undefined {
    const { segment: at, index } = this.geometry.place(row);
    const segment = this.geometry.segments[at]!;
    const shown = segment.rows[index]!;
    // The editor has its own place, and a gap is what no row covers.
    if (shown.type === "draft" || shown.type === "gap") return undefined;
    const section = this.sections.get(at)!;
    const pooled = this.pool.get(shown.type);
    // One already in this box moves without leaving the document.
    const reused = pooled && (pooled.at(-1)?.section === section || pooled.length === 0 ? pooled.pop() : pooled.splice(Math.max(0, pooled.findIndex((view) => view.section === section)), 1)[0]);
    const view = reused ?? this.makeRow(shown.type);
    view.row = row;
    this.views.set(row, view);
    if (view.section !== section) {
      if (shown.type === "fileHeader") section.prepend(view.element);
      else section.append(view.element);
      view.section = section;
    }
    this.placeRow(view, row);
    if (view.cells.length > 0) {
      const height = `${this.geometry.heightOf(row)}px`;
      if (view.element.style.height !== height) view.element.style.height = height;
      this.shiftCode(view);
      this.drawLineRow(view, shown, segment);
    } else {
      if (shown.type !== "preview") view.element.style.height = `${this.geometry.heightOf(row)}px`;
      if (shown.type === "comment") this.placeCard(view.element, this.comments.get(shown.id)?.anchor.side ?? "new");
      this.cells.render(view.element, shown, segment, this.input.snapshot);
    }
    return view;
  }

  private makeRow(type: RowType): RowView {
    const row = element("div", `rv-row rv-${type}`);
    row.setAttribute("role", "listitem");
    const cells = type === "split" ? [this.makeCell(row, "old", 1), this.makeCell(row, "new", 1)] : type === "line" ? [this.makeCell(row, undefined, 2)] : type === "fileLine" ? [this.makeCell(row, undefined, 1)] : [];
    return { type, element: row, row: -1, cells, isPlain: false, codeX: 0 };
  }

  private makeCell(row: HTMLElement, side: LineSide | undefined, numberCount: number): LineCell {
    const root = side === undefined ? row : row.appendChild(element("div", `rv-half rv-${side}`));
    const numbers = Array.from({ length: numberCount }, () => root.appendChild(element("span", "rv-number")));
    const marker = root.appendChild(element("span", "rv-marker"));
    const code = root.appendChild(element("div", "rv-text"));
    return { root, numbers, marker, code, ...(side === undefined ? {} : { side }) };
  }

  private drawLineRow(view: RowView, row: ReviewRow, segment: RowSegment): void {
    const { snapshot, marks } = this.input;
    view.isPlain = this.isRushing;
    if (row.type === "fileLine") {
      const cell = view.cells[0]!;
      const [mark, removed] = [marks?.marks.get(row.line), marks?.removedBefore.get(row.line) ?? 0];
      setText(cell.numbers[0]!, String(row.line));
      setAttribute(cell.root, "data-mark", mark);
      setAttribute(cell.root, "data-removed", removed > 0 ? "" : undefined);
      setAttribute(view.element, "aria-label", fileLineLabel(row.line, snapshot.lines[row.line - 1]!, mark, removed));
    } else if (row.type === "line") {
      const line = snapshot.files[segment.file]!.hunks[row.hunk]!.lines[row.line]!;
      const cell = view.cells[0]!;
      setText(cell.numbers[0]!, line.oldNumber > 0 ? String(line.oldNumber) : "");
      setText(cell.numbers[1]!, line.newNumber > 0 ? String(line.newNumber) : "");
      this.drawMarker(cell, line);
    } else if (row.type === "split") {
      const { lines } = snapshot.files[segment.file]!.hunks[row.hunk]!;
      for (const cell of view.cells) {
        const line = cell.side === "old" ? (row.left === undefined ? undefined : lines[row.left]) : row.right === undefined ? undefined : lines[row.right];
        setText(cell.numbers[0]!, line ? String(cell.side === "old" ? line.oldNumber : line.newNumber) : "");
        this.drawMarker(cell, line);
      }
    }
    this.drawCells(view);
  }

  /** The code of a row, and what a screen reader says for it: a row only rushing by gets neither colors nor words of its own. */
  private drawCells(view: RowView): void {
    for (const cell of view.cells) this.drawCell(view, cell);
    if (view.isPlain || view.cells[0]!.side === undefined && this.geometry.row(view.row).type === "fileLine") return;
    const labels = view.cells.map((cell) => this.lineAt(view.row, cell.side)?.line).map((line, index) => line && lineLabel(line, view.cells[index]!.side));
    setAttribute(view.element, "aria-label", labels.filter((label) => label !== undefined).join("; "));
  }

  /** Colors the lines that were drawn without, a few per frame from the top of the view down. */
  private colorSoon(): void {
    if (this.colorFrame !== 0) return;
    this.colorFrame = requestAnimationFrame(() => {
      this.colorFrame = 0;
      if (performance.now() - this.rushedAt < REST_MS) return this.colorSoon();
      const start = this.geometry.rowAt(this.top);
      const plain = [...this.views.values()].filter((view) => view.isPlain).sort((a, b) => Number(a.row < start) - Number(b.row < start) || a.row - b.row);
      for (const view of plain.slice(0, COLORED_PER_FRAME)) {
        view.isPlain = false;
        this.drawCells(view);
      }
      if (plain.length > COLORED_PER_FRAME) this.colorSoon();
    });
  }

  private drawMarker(cell: LineCell, line: DiffLine | undefined): void {
    setAttribute(cell.root, "data-kind", line?.kind ?? "empty");
    setText(cell.marker, line?.kind === "addition" ? "+" : line?.kind === "deletion" ? MINUS : "");
  }

  /** The code of one cell with everything drawn around its text, and whether its line is picked or under the open editor. */
  private drawCell(view: RowView, cell: LineCell): void {
    const { row } = view;
    const line = this.lineAt(row, cell.side);
    setAttribute(cell.root, "data-picked", line && (this.selection.isPicked(row, cell.side) || this.isUnderDraft(line, cell.side, row)) ? "" : undefined);
    if (!line) {
      setText(cell.code, "");
      return;
    }
    const { find } = this.input;
    const matches = find.byLine.get(line.key);
    const current = matches && find.currentIndex !== undefined ? find.matches[find.currentIndex] : undefined;
    const selected = this.selection.text;
    const selection = selected && selected.side === cell.side ? selectionInRow(selected, row, line.text.length) : undefined;
    const wrap = this.wrap(line.text);
    const [spans, changed] = view.isPlain ? [undefined, undefined] : [this.spansOf(row, line), this.changedIn(line)];
    drawCode(cell.code, {
      text: line.text,
      ...(spans ? { spans } : {}),
      ...(changed ? { changed } : {}),
      ...(matches ? { matches } : {}),
      ...(current?.key === line.key ? { currentMatch: current.range } : {}),
      ...(selection ? { selection } : {}),
      ...(wrap ? { wrap } : {}),
    });
  }

  private isUnderDraft(line: ShownLine, side: LineSide | undefined, row: number): boolean {
    const { draft, numbering, mode } = this.input.snapshot;
    if (!draft || draft.anchor.path !== line.path) return false;
    const covers = (on: LineSide, number: number): boolean => anchorCovers(draft.anchor, line.path, on, number, numbering);
    if (mode === "files") return covers("new", (this.geometry.row(row) as { line: number }).line);
    const { kind, oldNumber, newNumber } = line.line!;
    return (side !== "new" && kind !== "addition" && covers("old", oldNumber)) || (side !== "old" && kind !== "deletion" && covers("new", newNumber));
  }

  private hunkOf(line: ShownLine): DiffHunk | undefined {
    if (line.hunk === undefined) return undefined;
    return this.input.snapshot.files[Number(line.key.slice(0, line.key.indexOf(":")))]!.hunks[line.hunk];
  }

  private spansOf(row: number, line: ShownLine): LineSpans | undefined {
    const language = this.syntax && languageForPath(line.path);
    if (!language) return undefined;
    const hunk = this.hunkOf(line);
    if (!hunk) return this.syntax!.fileSpans(this.input.snapshot.lines, language)?.get((this.geometry.row(row) as { line: number }).line - 1);
    return this.syntax!.hunkSpans(hunk, language)?.get(Number(line.key.split(":")[2]));
  }

  /** The words that differ from the line beside it. */
  private changedIn(line: ShownLine): readonly TextRange[] | undefined {
    const hunk = line.line && line.line.kind !== "context" ? this.hunkOf(line) : undefined;
    if (!hunk) return undefined;
    let known = this.words.get(hunk);
    if (!known) this.words.set(hunk, (known = { partners: linePartners(hunk), changed: new Map() }));
    const index = Number(line.key.split(":")[2]);
    const partner = known.partners.get(index);
    if (partner === undefined) return undefined;
    if (!known.changed.has(index)) {
      const [old, fresh] = line.line!.kind === "deletion" ? [index, partner] : [partner, index];
      const words = changedWords(hunk.lines[old]!.text, hunk.lines[fresh]!.text);
      known.changed.set(old, words?.old ?? []);
      known.changed.set(fresh, words?.new ?? []);
    }
    return known.changed.get(index);
  }

  /** Repaints the code on screen: a selection, find marks, or a pick changed. */
  redrawLines(only?: (view: { row: number }) => boolean): void {
    for (const view of this.views.values()) {
      if (view.cells.length === 0 || (only && !only(view))) continue;
      for (const cell of view.cells) this.drawCell(view, cell);
    }
  }

  private colorsArrived(content: string | readonly string[]): void {
    for (const view of this.views.values()) {
      if (view.cells.length === 0) continue;
      const line = this.lineAt(view.row, undefined) ?? this.lineAt(view.row, "old") ?? this.lineAt(view.row, "new");
      view.isPlain ||= typeof content === "string" ? line !== undefined && this.hunkOf(line)?.contentId === content : content === this.input.snapshot.lines;
    }
    this.colorSoon();
  }
}
