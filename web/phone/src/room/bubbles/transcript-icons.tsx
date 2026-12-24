/**
 * Glyphs for the transcript rows that `room/icons.tsx` does not have, traced from the SF
 * Symbols the HUD uses (`data-sf-symbol` records which one) in the same 16-unit box.
 */
import type { JSX, SVGAttributes } from "preact";

interface IconProps {
  size?: number;
  class?: string;
}

function svgProps(symbol: string, size: number, className: string | undefined): SVGAttributes<SVGSVGElement> {
  return {
    width: size,
    height: size,
    "aria-hidden": "true",
    focusable: "false",
    ...({ "data-sf-symbol": symbol } as Record<string, string>),
    class: className,
  };
}

/** `arrow.triangle.pull`: a pull request. */
export function PullRequest({ size = 11, class: className }: IconProps): JSX.Element {
  return (
    <svg {...svgProps("arrow.triangle.pull", size, className)} viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width={1.4}>
      <circle cx="4" cy="3.5" r="1.6" />
      <circle cx="4" cy="12.5" r="1.6" />
      <circle cx="12" cy="12.5" r="1.6" />
      <path d="M4 5.1v5.8M12 10.9V6.2c0-1.2-.8-2-2-2H8.4M9.9 2.6 8.2 4.2l1.7 1.6" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  );
}

/** `bolt.fill`: a skill. */
export function Bolt({ size = 11, class: className }: IconProps): JSX.Element {
  return (
    <svg {...svgProps("bolt.fill", size, className)} viewBox="0 0 16 16" fill="currentColor">
      <path d="M9.2 1.2 3.4 9h3.6l-.8 5.8L12.6 7H9l.2-5.8Z" />
    </svg>
  );
}

/** `slash.circle`: a slash command. */
export function SlashCircle({ size = 11, class: className }: IconProps): JSX.Element {
  return (
    <svg {...svgProps("slash.circle", size, className)} viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width={1.3}>
      <circle cx="8" cy="8" r="6.2" />
      <path d="M9.6 4.6 6.4 11.4" stroke-linecap="round" />
    </svg>
  );
}

/** `exclamationmark.circle`: a command that failed. */
export function ExclamationCircle({ size = 11, class: className }: IconProps): JSX.Element {
  return (
    <svg {...svgProps("exclamationmark.circle", size, className)} viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width={1.3}>
      <circle cx="8" cy="8" r="6.2" />
      <path d="M8 4.8v3.8M8 11.1h.01" stroke-linecap="round" />
    </svg>
  );
}

/** `gearshape`: a settings page. */
export function Gearshape({ size = 11, class: className }: IconProps): JSX.Element {
  return (
    <svg {...svgProps("gearshape", size, className)} viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width={1.3}>
      <circle cx="8" cy="8" r="2.2" />
      <path
        d="M8 1.8v1.7M8 12.5v1.7M1.8 8h1.7M12.5 8h1.7M3.6 3.6l1.2 1.2M11.2 11.2l1.2 1.2M12.4 3.6l-1.2 1.2M4.8 11.2l-1.2 1.2"
        stroke-linecap="round"
      />
    </svg>
  );
}
