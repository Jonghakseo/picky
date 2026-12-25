/**
 * Rows of a long list, of which only those near the visible part are drawn. Heights differ (titles wrap), so each row is measured
 * once it has been drawn, and until then counts as `estimate` points high.
 */
import type { ComponentChildren, JSX } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { px } from "./environment";

/** Drawn beyond the visible part, so that a fast scroll and the Tab key find rows there. */
const MARGIN = 400;

export interface HubVirtualRowsProps {
  keys: readonly string[];
  estimate: number;
  /** The nearest of these around the rows is what scrolls: the page, or a table with a height of its own. */
  scroller?: string;
  children: (index: number) => ComponentChildren;
}

export function HubVirtualRows({ keys, estimate, scroller = ".hb-page", children }: HubVirtualRowsProps): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  const heights = useRef(new Map<string, number>());
  const [[first, end], setRange] = useState<readonly [number, number]>([0, 20]);
  const height = (from: number, to: number): number => keys.slice(from, to).reduce((sum, key) => sum + (heights.current.get(key) ?? estimate), 0);
  const place = useRef(() => {});
  place.current = () => {
    const view = box.current?.closest(scroller)?.getBoundingClientRect();
    if (!view || view.height === 0) return;
    const top = box.current!.getBoundingClientRect().top;
    const [from, to] = [view.top - MARGIN - top, view.bottom + MARGIN - top];
    let [y, next, last] = [0, 0, 0];
    keys.forEach((key, index) => {
      const bottom = y + (heights.current.get(key) ?? estimate);
      if (bottom < from) next = index + 1;
      if (y < to) last = index + 1;
      y = bottom;
    });
    next = Math.min(next, Math.max(0, keys.length - 1));
    if (next !== first || last !== end) setRange([next, last]);
  };
  useLayoutEffect(() => {
    for (const row of box.current!.querySelectorAll<HTMLElement>(":scope > [data-key]")) heights.current.set(row.dataset.key!, row.getBoundingClientRect().height);
    place.current();
  });
  useLayoutEffect(() => {
    const parent = box.current!.closest(scroller)!;
    const again = (): void => place.current();
    const observer = new ResizeObserver(again);
    observer.observe(parent);
    parent.addEventListener("scroll", again, { passive: true });
    return () => {
      observer.disconnect();
      parent.removeEventListener("scroll", again);
    };
  }, []);
  const [from, to] = [Math.min(first, keys.length), Math.min(end, keys.length)];
  return (
    <div ref={box} role="presentation" style={{ paddingTop: px(height(0, from)), paddingBottom: px(height(to, keys.length)) }}>
      {keys.slice(from, to).map((key, index) => <div key={key} data-key={key} role="presentation">{children(from + index)}</div>)}
    </div>
  );
}
