/**
 * The images of the Mac's asset catalog: Picky's mascot, the Pickle states, and other companies' logos. Tinted ones take
 * the text color; the rest keep their own.
 */
import type { JSX } from "preact";

import type { GlyphBoxProps } from "./Glyph";
import { MARKS } from "./marks.generated";

export type MarkDrawing = { viewBox: string; body: string } | { src: string };
export type MarkName = keyof typeof MARKS;

export interface MarkProps extends GlyphBoxProps {
  name: MarkName;
}

/** `size` is the height; a mark wider than tall, such as the Hub's wordmark, keeps its proportions. */
export function Mark({ name, size = 16, class: className, label }: MarkProps): JSX.Element {
  const mark: MarkDrawing = MARKS[name];
  if ("src" in mark) return <img src={mark.src} height={size} alt={label ?? ""} draggable={false} class={className} />;
  const [, , width, height] = mark.viewBox.split(" ").map(Number);
  return (
    <svg
      width={(size * width) / height}
      height={size}
      viewBox={mark.viewBox}
      fill="currentColor"
      focusable="false"
      class={className}
      {...(label ? { role: "img" as const, "aria-label": label } : { "aria-hidden": "true" as const })}
      // Our own files, built in by web/ui/tools/icon/build-icons.mjs.
      dangerouslySetInnerHTML={{ __html: mark.body }}
    />
  );
}
