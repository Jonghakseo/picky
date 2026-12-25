/** Rows that become columns, and text that gives up its middle, when there is too little room (SwiftUI's `ViewThatFits` and `truncationMode(.middle)`). */
import type { ComponentChildren, JSX, RefObject } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { classes } from "./environment";

/**
 * Marks a row that is too narrow for its content with `data-wrapped`: all of it one way or the other, never half of each as wrapping
 * would do. CSS lays the row out for either case; unmarked it must neither wrap nor shrink, or nothing ever overflows.
 */
export function useWrapMark<Box extends HTMLElement>(): RefObject<Box | null> {
  const box = useRef<Box>(null);
  // At every drawing, since what is in the row changes with the state.
  useLayoutEffect(() => {
    const node = box.current;
    // The caller may have nothing to show for now.
    if (!node) return;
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

export function HubFitRow({ class: className, children }: { class?: string; children: ComponentChildren }): JSX.Element {
  return <div ref={useWrapMark<HTMLDivElement>()} class={classes("hb-fit", className)}>{children}</div>;
}

const PATH_END = 22;

/** A path, a command or an error: both of its ends say the most. The tooltip has all of it unless `tip` says something else. */
export function HubMiddleCut({ text, lines = 1, tip = text, class: className }: { text: string; /** More than one is measured, because CSS cuts only at the end. */ lines?: number; tip?: string; class?: string }): JSX.Element {
  if (lines > 1) return <LinesCut text={text} lines={lines} class={className} />;
  const at = Math.max(0, text.length - PATH_END);
  return <code class={classes("hb-middle hb-selectable", className)} title={tip}><span>{text.slice(0, at)}</span><span>{text.slice(at)}</span></code>;
}

function LinesCut({ text, lines, class: className }: { text: string; lines: number; class?: string | undefined }): JSX.Element {
  const box = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const node = box.current!;
    const letters = [...text];
    const show = (kept: number): boolean => {
      node.textContent = kept >= letters.length ? text : `${letters.slice(0, Math.ceil(kept / 2)).join("")}\u2026${letters.slice(letters.length - Math.floor(kept / 2)).join("")}`;
      return node.scrollHeight <= node.clientHeight + 1;
    };
    const cut = (): void => {
      if (show(letters.length)) return;
      let [fits, tooMany] = [0, letters.length];
      while (tooMany - fits > 1) {
        const middle = Math.floor((fits + tooMany) / 2);
        if (show(middle)) fits = middle;
        else tooMany = middle;
      }
      show(fits);
    };
    cut();
    const observer = new ResizeObserver(cut);
    observer.observe(node);
    return () => observer.disconnect();
  }, [text, lines]);
  return <p ref={box} class={classes("hb-middle-lines hb-selectable", className)} title={text} style={{ "--lines": lines }} />;
}
