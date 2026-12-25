/** The color value a theme stores, and the contrast math its checks use (`PickyThemeColor.swift`). */

/** sRGB with alpha, each from 0 to 1. */
export interface Rgba {
  red: number;
  green: number;
  blue: number;
  alpha: number;
}

/** `#RRGGBB` or `#RRGGBBAA` with blanks around it. Anything else, such as a color name or a three-digit form, is undefined. */
export function parseColor(text: string): Rgba | undefined {
  const match = /^[\t\p{Zs}]*#([0-9a-f]{6})([0-9a-f]{2})?[\t\p{Zs}]*$/iu.exec(text);
  if (!match) return undefined;
  const rgb = parseInt(match[1]!, 16);
  return { red: ((rgb >> 16) & 0xff) / 255, green: ((rgb >> 8) & 0xff) / 255, blue: (rgb & 0xff) / 255, alpha: match[2] ? parseInt(match[2], 16) / 255 : 1 };
}

/** `#RRGGBB`, or `#RRGGBBAA` when the color is not opaque. */
export function hexOf({ red, green, blue, alpha }: Rgba): string {
  const digits = [red, green, blue, alpha].map((value) => Math.round(Math.min(Math.max(value, 0), 1) * 255).toString(16).padStart(2, "0").toUpperCase());
  return `#${(digits[3] === "FF" ? digits.slice(0, 3) : digits).join("")}`;
}

export const sameColor = (a: Rgba, b: Rgba): boolean => a.red === b.red && a.green === b.green && a.blue === b.blue && a.alpha === b.alpha;

/** What `top` looks like laid over `under`. */
export function composited(top: Rgba, under: Rgba): Rgba {
  const alpha = top.alpha + under.alpha * (1 - top.alpha);
  if (alpha <= 0) return { red: 0, green: 0, blue: 0, alpha: 0 };
  const mix = (above: number, below: number): number => (above * top.alpha + below * under.alpha * (1 - top.alpha)) / alpha;
  return { red: mix(top.red, under.red), green: mix(top.green, under.green), blue: mix(top.blue, under.blue), alpha };
}

/** WCAG relative luminance, without alpha. */
function luminance({ red, green, blue }: Rgba): number {
  const linear = (channel: number): number => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
}

/** WCAG contrast of two opaque colors, from 1 (the same) to 21 (black on white). */
export function contrastRatio(first: Rgba, second: Rgba): number {
  const [a, b] = [luminance(first), luminance(second)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** Euclidean, 0 to 255 per channel. */
export function colorDistance(a: Rgba, b: Rgba): number {
  const [red, green, blue] = [a.red - b.red, a.green - b.green, a.blue - b.blue];
  return Math.sqrt(red * red + green * green + blue * blue) * 255;
}
