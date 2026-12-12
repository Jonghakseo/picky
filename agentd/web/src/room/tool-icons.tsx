/**
 * Icons only the tool history sheet draws (Picky/HUD/ToolHistory/): a call's status in its row, and the card's icon in
 * the detail header. Apart from `icons.tsx` so they load with the sheet, not with the first page.
 */
import type { JSX } from "preact";

import { svgProps, type IconProps } from "./icons";

export function XmarkCircle({ size = 11, class: className }: IconProps): JSX.Element {
  return (
    <svg {...svgProps("xmark.circle", size, className)} viewBox="0 0 12 12">
      <circle cx="6" cy="6" r="5" fill="none" stroke="currentColor" stroke-width={1.1} />
      <path d="M4.2 4.2 7.8 7.8M7.8 4.2 4.2 7.8" fill="none" stroke="currentColor" stroke-width={1.2} stroke-linecap="round" />
    </svg>
  );
}

export function EllipsisCircle({ size = 11, class: className }: IconProps): JSX.Element {
  return (
    <svg {...svgProps("ellipsis.circle", size, className)} viewBox="0 0 12 12">
      <circle cx="6" cy="6" r="5" fill="none" stroke="currentColor" stroke-width={1.1} />
      <circle cx="3.6" cy="6" r="0.75" fill="currentColor" />
      <circle cx="6" cy="6" r="0.75" fill="currentColor" />
      <circle cx="8.4" cy="6" r="0.75" fill="currentColor" />
    </svg>
  );
}

export function DocText({ size = 13, class: className }: IconProps): JSX.Element {
  return (
    <svg {...svgProps("doc.text", size, className)} viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width={1.3} stroke-linecap="round" stroke-linejoin="round">
      <path d="M4 1.8h5l3 3v9.4H4z" />
      <path d="M9 1.8v3h3M6 8h4M6 10.5h4" />
    </svg>
  );
}

export function Pencil({ size = 13, class: className }: IconProps): JSX.Element {
  return (
    <svg {...svgProps("pencil", size, className)} viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width={1.3} stroke-linecap="round" stroke-linejoin="round">
      <path d="M10.8 2.6 13.4 5.2 6 12.6 2.8 13.2 3.4 10z" />
      <path d="M9.4 4 12 6.6" />
    </svg>
  );
}

export function MagnifyingGlass({ size = 13, class: className }: IconProps): JSX.Element {
  return (
    <svg {...svgProps("magnifyingglass", size, className)} viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width={1.4} stroke-linecap="round">
      <circle cx="7" cy="7" r="4.3" />
      <path d="m10.2 10.2 3.4 3.4" />
    </svg>
  );
}

export function Globe({ size = 13, class: className }: IconProps): JSX.Element {
  return (
    <svg {...svgProps("globe", size, className)} viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width={1.2}>
      <circle cx="8" cy="8" r="6" />
      <ellipse cx="8" cy="8" rx="2.6" ry="6" />
      <path d="M2.2 6h11.6M2.2 10h11.6" />
    </svg>
  );
}

export function Wrench({ size = 13, class: className }: IconProps): JSX.Element {
  return (
    <svg {...svgProps("wrench.and.screwdriver", size, className)} viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width={1.3} stroke-linecap="round" stroke-linejoin="round">
      <path d="M10.6 2.2a3 3 0 0 0-3.4 4L2.6 10.8a1.2 1.2 0 0 0 1.7 1.7L8.9 8a3 3 0 0 0 4-3.4l-1.8 1.8-1.7-.4-.4-1.7z" />
    </svg>
  );
}
