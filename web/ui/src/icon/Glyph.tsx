/**
 * Draws one icon it is handed. A page that shows a few icons imports them by name and ships only those:
 *
 *   import { trash } from "@ui/icon/glyphs.generated";
 *   <Glyph glyph={trash} size={16} />
 *
 * `Icon` draws any icon from its SF Symbol name, and brings all of them.
 */
import type { JSX } from "preact";

/** Path data per pixel grid. Fluent redraws an icon for each size, so the nearest grid is sharper than a scaled one. */
export type GlyphGrids = Partial<Record<12 | 16 | 20 | 24, string[]>>;

export interface GlyphDrawing {
  regular?: GlyphGrids;
  filled?: GlyphGrids;
}

export interface GlyphBoxProps {
  /** Side of the square the icon is drawn in, in CSS pixels. */
  size?: number;
  class?: string;
  /** What a screen reader says. Without it the icon is decoration and is hidden from it. */
  label?: string;
}

export interface GlyphProps<Drawing extends GlyphDrawing> extends GlyphBoxProps {
  glyph: Drawing;
  /** The drawing's own style unless given. For line icons (arrows, checkmark, xmark) `filled` is the heavy stroke. */
  variant?: keyof Drawing & ("regular" | "filled");
}

/** The grid nearest to a size; between two, the larger, because shrinking loses less than enlarging. */
export function nearestGrid(grids: GlyphGrids, size: number): number {
  const available = Object.keys(grids).map(Number);
  return available.reduce((best, grid) => (Math.abs(grid - size) <= Math.abs(best - size) ? grid : best));
}

export function Glyph<Drawing extends GlyphDrawing>({ glyph, variant, size = 16, class: className, label }: GlyphProps<Drawing>): JSX.Element | null {
  const grids = variant ? glyph[variant] : (glyph.regular ?? glyph.filled);
  if (!grids) return null;
  const grid = nearestGrid(grids, size);
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${grid} ${grid}`}
      fill="currentColor"
      focusable="false"
      class={className}
      {...(label ? { role: "img" as const, "aria-label": label } : { "aria-hidden": "true" as const })}
    >
      {grids[grid as keyof GlyphGrids]?.map((data) => <path key={data} d={data} />)}
    </svg>
  );
}
