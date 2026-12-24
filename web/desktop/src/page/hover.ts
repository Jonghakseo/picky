/**
 * Hover without `:hover`. The shell's window is click-through and inactive most of the time, so the browser's own hover state
 * cannot be trusted; the pointer feed decides instead. The element under the pointer and its ancestors carry `data-hover` (what
 * `:hover` would match; build.mjs rewrites the shared styles to it), and components hear `hudenter` and `hudleave`.
 */
import { useEffect, useState } from "preact/hooks";
import type { RefObject } from "preact";
import type { Point } from "../dock/layout";
import type { HudShell } from "./shell";

export function startHover(shell: Pick<HudShell, "onPointer">, root: Document): () => void {
  let marked: Element[] = [];
  const mark = (next: Element[]): void => {
    const [before, now] = [new Set(marked), new Set(next)];
    const left = marked.filter((element) => !now.has(element));
    const entered = next.filter((element) => !before.has(element));
    marked = next;
    for (const element of left) element.removeAttribute("data-hover");
    for (const element of entered) element.setAttribute("data-hover", "");
    for (const element of left) element.dispatchEvent(new Event("hudleave"));
    for (const element of entered) element.dispatchEvent(new Event("hudenter"));
  };
  let point: Point | undefined;
  let frame = 0;
  const update = (): void => {
    frame = 0;
    const chain: Element[] = [];
    for (let element = point ? root.elementFromPoint(point.x, point.y) : null; element; element = element.parentElement) chain.push(element);
    mark(chain);
  };
  const stop = shell.onPointer((next) => {
    point = next;
    // The layout a move or a scroll leads to is settled by the next frame, and a frame shows one state only.
    frame ||= requestAnimationFrame(update);
  });
  // A row can also change place under a resting pointer without any event.
  const observer = new MutationObserver(() => { if (point) frame ||= requestAnimationFrame(update); });
  observer.observe(root.body, { childList: true, subtree: true });
  return () => {
    stop();
    observer.disconnect();
    cancelAnimationFrame(frame);
    mark([]);
  };
}

/** Whether the pointer is over `ref`'s element, for behavior; looks belong to `[data-hover]` in CSS. */
export function useHover(ref: RefObject<HTMLElement | null>, onChange?: (hovered: boolean) => void): boolean {
  const [hovered, setHovered] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const enter = (): void => { setHovered(true); onChange?.(true); };
    const leave = (): void => { setHovered(false); onChange?.(false); };
    if (node.hasAttribute("data-hover")) enter();
    node.addEventListener("hudenter", enter);
    node.addEventListener("hudleave", leave);
    return () => {
      node.removeEventListener("hudenter", enter);
      node.removeEventListener("hudleave", leave);
    };
  }, [onChange]);
  return hovered;
}
