import type { CSSProperties } from "preact";

const PLAIN_NUMBERS: ReadonlySet<string> = new Set(["opacity", "fontWeight", "WebkitLineClamp"]);

/** Inline styles with lengths as numbers: Preact sets a number as it is, and CSS drops a length without a unit. */
export function css(style: CSSProperties): CSSProperties {
  return Object.fromEntries(Object.entries(style).map(([name, value]) => [name, typeof value === "number" && !PLAIN_NUMBERS.has(name) && !name.startsWith("--") ? `${value}px` : value]));
}
