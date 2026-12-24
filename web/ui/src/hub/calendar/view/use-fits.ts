/** Marks a row that is too narrow for its content with `data-wrapped` (SwiftUI's `ViewThatFits` with a row and a column). */
import type { RefObject } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";

/** CSS lays the row out for either case; unmarked it must neither wrap nor shrink, or nothing ever overflows. */
export function useWrapMark<Box extends HTMLElement>(): RefObject<Box | null> {
  const box = useRef<Box>(null);
  useLayoutEffect(() => {
    const node = box.current!;
    const mark = (): void => {
      node.removeAttribute("data-wrapped");
      node.toggleAttribute("data-wrapped", node.scrollWidth > node.clientWidth + 1);
    };
    mark();
    const observer = new ResizeObserver(mark);
    observer.observe(node);
    for (const child of node.children) observer.observe(child);
    return () => observer.disconnect();
  });
  return box;
}
