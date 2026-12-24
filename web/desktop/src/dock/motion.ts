/** Motion the dock runs itself: springs for the neighbours of a dragged row, and scrolling with the Mac's durations. */
export function reducesMotion(): boolean {
  return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

/** SwiftUI's `.spring(response:dampingFraction:)` as a CSS easing over the time it needs to settle. */
export function springEasing(response: number, damping: number): { easing: string; duration: number } {
  const omega = (2 * Math.PI) / response;
  const damped = omega * Math.sqrt(1 - damping * damping);
  const seconds = Math.log(1_000) / (damping * omega);
  const points = Array.from({ length: 31 }, (_, index) => {
    const time = (index / 30) * seconds;
    const rest = Math.exp(-damping * omega * time) * (Math.cos(damped * time) + ((damping * omega) / damped) * Math.sin(damped * time));
    return (index === 30 ? 1 : 1 - rest).toFixed(4);
  });
  return { easing: `linear(${points.join(", ")})`, duration: seconds * 1_000 };
}

const SLOT_SHIFT = springEasing(0.38, 0.78);

/** Moves `element` from where it was to where the layout has put it. */
export function slideFrom(element: Element, dx: number, dy: number): void {
  if ((dx === 0 && dy === 0) || reducesMotion()) return;
  element.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], SLOT_SHIFT);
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
