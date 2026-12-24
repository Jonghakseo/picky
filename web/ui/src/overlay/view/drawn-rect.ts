import type { RefObject } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import type { Rect } from "../geometry/rect";
import { grow, union } from "../geometry/rect";

/**
 * Tells the shell which part of a transparent window is drawn, so the rest lets clicks through. `[data-hit]` elements count, in the
 * window's CSS pixels, with `margin` around them; undefined when there are none.
 */
export function useDrawnRect(root: RefObject<HTMLElement | null>, margin: number, onDrawnRect: ((rect: Rect | undefined) => void) | undefined): void {
  const last = useRef("");
  useLayoutEffect(() => {
    const node = root.current;
    if (!node || !onDrawnRect) return;
    const report = (): void => {
      const boxes = [...node.querySelectorAll("[data-hit]")].map((element) => element.getBoundingClientRect()).filter(({ width }) => width > 0).map(({ x, y, width, height }) => ({ x, y, width, height }));
      const drawn = union(boxes);
      const rect = drawn && grow(drawn, margin);
      const key = JSON.stringify(rect);
      if (key === last.current) return;
      last.current = key;
      onDrawnRect(rect);
    };
    report();
    const observer = new ResizeObserver(report);
    for (const element of node.querySelectorAll("[data-hit]")) observer.observe(element);
    return () => observer.disconnect();
  });
}
