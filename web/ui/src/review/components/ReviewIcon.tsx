/** The window's icons. The Mac draws its arrows, chevrons and checks semibold; Fluent's filled cut of a line icon is that weight. */
import type { JSX } from "preact";
import { Icon, type IconProps, type SymbolName } from "../../icon/Icon";

type HeavyName = Extract<IconProps, { variant: "regular" | "filled" }>["name"];

const HEAVY = [
  "chevron.up", "chevron.down", "chevron.right", "chevron.up.chevron.down", "checkmark", "arrow.clockwise", "arrow.turn.down.left", "arrow.triangle.branch", "arrow.up",
  "arrow.up.and.down", "arrow.up.to.line", "arrow.up.to.line.compact", "arrow.down.to.line.compact", "arrow.down.right.and.arrow.up.left", "arrow.up.left.and.arrow.down.right", "text.alignleft",
] as const satisfies readonly HeavyName[];
const isHeavy = (name: SymbolName): name is (typeof HEAVY)[number] => (HEAVY as readonly string[]).includes(name);

export function ReviewIcon({ name, ...box }: { name: SymbolName; size?: number; class?: string; label?: string }): JSX.Element {
  return isHeavy(name) ? <Icon name={name} variant="filled" {...box} /> : <Icon name={name} {...box} />;
}
