/** Motion the dock runs itself: springs for the neighbours of a dragged row, and scrolling with the Mac's durations. */
import { hudTokens } from "../tokens";

export function reducesMotion(): boolean {
  return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

const { easing, duration } = hudTokens.motion.dockReorder;

/** Moves `element` from where it was to where the layout has put it. */
export function slideFrom(element: Element, dx: number, dy: number): void {
  if ((dx === 0 && dy === 0) || reducesMotion()) return;
  element.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { easing, duration });
}

const running = new WeakMap<Element, number>();

/** Scrolls along one axis, easing out. A new target replaces the one under way. */
export function scrollAxisTo(node: HTMLElement, vertical: boolean, target: number, durationMs: number): void {
  const read = (): number => (vertical ? node.scrollTop : node.scrollLeft);
  const write = (value: number): void => { if (vertical) node.scrollTop = value; else node.scrollLeft = value; };
  cancelAnimationFrame(running.get(node) ?? 0);
  const limit = vertical ? node.scrollHeight - node.clientHeight : node.scrollWidth - node.clientWidth;
  const end = Math.min(Math.max(0, target), Math.max(0, limit));
  if (reducesMotion()) return write(end);
  const start = read();
  const began = performance.now();
  const step = (now: number): void => {
    const progress = Math.min(1, Math.max(0, (now - began) / durationMs));
    write(start + (end - start) * (1 - (1 - progress) ** 3));
    if (progress < 1) running.set(node, requestAnimationFrame(step));
  };
  running.set(node, requestAnimationFrame(step));
}
