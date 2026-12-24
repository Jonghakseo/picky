/**
 * Where every row of a viewer sits, and how a document taller than a browser can lay out scrolls.
 * Rows never hold positions themselves: a segment keeps the offsets of its rows, so a change in one file moves the others
 * without visiting their rows.
 */
import type { ReviewRow, RowSegment } from "../model/rows";

export interface RowPlace {
  readonly segment: number;
  readonly index: number;
}

export class RowGeometry {
  /** First row and top of each segment, and one past the last. */
  private readonly firstRow: number[] = [0];
  private readonly top: number[] = [0];
  private readonly offsets: Float64Array[] = [];

  /**
   * `heightOf` answers for one row; `cache` keeps a segment's offsets while its version stays the same:
   * everything outside the segment its heights depend on, such as metrics, width and wrapping.
   */
  constructor(readonly segments: readonly RowSegment[], heightOf: (segment: RowSegment, row: ReviewRow) => number, versionOf: (segment: RowSegment) => string, cache: WeakMap<RowSegment, { version: string; offsets: Float64Array }>) {
    for (const segment of segments) {
      const version = versionOf(segment);
      let known = cache.get(segment);
      if (known?.version !== version) {
        const offsets = new Float64Array(segment.rows.length + 1);
        segment.rows.forEach((row, index) => {
          offsets[index + 1] = offsets[index]! + heightOf(segment, row);
        });
        cache.set(segment, (known = { version, offsets }));
      }
      this.offsets.push(known.offsets);
      this.firstRow.push(this.firstRow.at(-1)! + segment.rows.length);
      this.top.push(this.top.at(-1)! + known.offsets[segment.rows.length]!);
    }
  }

  get count(): number {
    return this.firstRow.at(-1)!;
  }

  get height(): number {
    return this.top.at(-1)!;
  }

  segmentTop(segment: number): number {
    return this.top[segment]!;
  }

  firstRowOf(segment: number): number {
    return this.firstRow[segment]!;
  }

  place(row: number): RowPlace {
    const segment = lastAtMost(this.firstRow, row, this.segments.length);
    return { segment, index: row - this.firstRow[segment]! };
  }

  row(row: number): ReviewRow {
    const { segment, index } = this.place(row);
    return this.segments[segment]!.rows[index]!;
  }

  topOf(row: number): number {
    const { segment, index } = this.place(row);
    return this.top[segment]! + this.offsets[segment]![index]!;
  }

  heightOf(row: number): number {
    const { segment, index } = this.place(row);
    return this.offsets[segment]![index + 1]! - this.offsets[segment]![index]!;
  }

  /** The row at a distance from the top, held within the document. -1 without rows. */
  rowAt(y: number): number {
    if (this.count === 0) return -1;
    const segment = lastAtMost(this.top, y, this.segments.length);
    const offsets = this.offsets[segment]!;
    return this.firstRow[segment]! + lastAtMost(offsets, y - this.top[segment]!, offsets.length - 1);
  }
}

/** The last index below `end` whose value is at most `value`; 0 when none is. */
function lastAtMost(sorted: ArrayLike<number>, value: number, end: number): number {
  let [low, high] = [0, end - 1];
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (sorted[middle]! <= value) low = middle;
    else high = middle - 1;
  }
  return Math.max(low, 0);
}

/** Chromium lays out boxes up to about 33 million pixels; every engine manages this. */
export const MAX_SCROLL_HEIGHT = 12_000_000;

/**
 * Maps the scroll container's position to the document's. They are the same until the document is taller than
 * `MAX_SCROLL_HEIGHT`. Then the container is as tall as allowed and holds a window of the document: small moves scroll
 * pixel for pixel, a jump (the scrollbar) goes to the same share of the document, and near an edge the window moves on.
 */
export class ScrollSpace {
  /** Document position minus container position. */
  offset = 0;

  constructor(readonly documentHeight: number, readonly viewport: number, private readonly limit = MAX_SCROLL_HEIGHT) {}

  get height(): number {
    return Math.min(this.documentHeight, this.limit);
  }

  get maximum(): number {
    return Math.max(0, this.documentHeight - this.viewport);
  }

  private get containerMaximum(): number {
    return Math.max(0, this.height - this.viewport);
  }

  /** Puts the document at `top` and answers where the container has to scroll. */
  moveTo(top: number): number {
    const target = Math.min(Math.max(0, top), this.maximum);
    this.offset = target - this.containerFor(target);
    return target - this.offset;
  }

  /** The same share of the way down, but never so near an edge of the container that a scroll would stop before the document does. */
  private containerFor(top: number): number {
    const room = this.containerMaximum / 4;
    const left = this.maximum - top;
    if (this.maximum === this.containerMaximum || top <= room) return top;
    if (left <= room) return this.containerMaximum - left;
    return Math.min(Math.max(Math.round((top / this.maximum) * this.containerMaximum), room), this.containerMaximum - room);
  }

  /**
   * The container scrolled from `previous` to `position`. `rebase` is where it has to be put so it can go on scrolling; the
   * document does not move by it.
   */
  scrolled(position: number, previous: number): { top: number; rebase?: number } {
    if (this.maximum === this.containerMaximum) return { top: position };
    if (Math.abs(position - previous) > this.viewport) {
      const top = Math.round((position / this.containerMaximum) * this.maximum);
      this.offset = top - position;
      return { top };
    }
    const top = Math.min(Math.max(0, position + this.offset), this.maximum);
    const margin = this.viewport * 4;
    const isNearEdge = (position < margin && top > position) || (position > this.containerMaximum - margin && this.maximum - top > this.containerMaximum - position);
    if (!isNearEdge) return { top };
    const rebase = this.moveTo(top);
    return rebase === position ? { top } : { top, rebase };
  }
}
