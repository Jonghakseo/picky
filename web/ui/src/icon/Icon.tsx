/**
 * An icon by its SF Symbol name, the name Swift code, themes and session data use (web/ui/icon/README.md). It loads
 * every icon; a page with a size budget uses `Glyph`.
 */
import type { JSX } from "preact";

import { Glyph, type GlyphBoxProps, type GlyphDrawing } from "./Glyph";
import { SYMBOLS } from "./symbols.generated";

export type SymbolName = keyof typeof SYMBOLS;

/** The symbols drawn both regular and filled. */
type TwoStyleSymbol = { [Name in SymbolName]: (typeof SYMBOLS)[Name] extends { regular: unknown; filled: unknown } ? Name : never }[SymbolName];

export type IconProps = GlyphBoxProps & ({ name: SymbolName; variant?: undefined } | { name: TwoStyleSymbol; variant: "regular" | "filled" });

/** Whether a name that arrives as data, such as a theme's `symbol`, can be drawn. */
export function isSymbolName(name: string): name is SymbolName {
  return Object.hasOwn(SYMBOLS, name);
}

export function Icon({ name, ...rest }: IconProps): JSX.Element {
  const glyph: GlyphDrawing = SYMBOLS[name];
  return <Glyph glyph={glyph} {...rest} />;
}
