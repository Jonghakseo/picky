/** `withAnimation(.easeInOut(duration: 0.2))` around a `scrollTo` (PickyReportViewer.swift). A browser's own smooth scroll takes as long as it likes. */
const GLIDE_MS = 200;

/** Scrolls until `top` is at the edge, or as near as the text allows. Returns how to stop; a reader who scrolls meanwhile stops it too. */
export function glide(scroller: HTMLElement, top: number): () => void {
  const from = scroller.scrollTop;
  const to = Math.max(0, Math.min(top, scroller.scrollHeight - scroller.clientHeight));
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    scroller.scrollTop = to;
    return () => {};
  }
  let [began, last] = [undefined as number | undefined, from];
  let frame = 0;
  const step = (now: number): void => {
    if (Math.abs(scroller.scrollTop - last) > 1) return;
    const part = Math.min(1, (now - (began ??= now)) / GLIDE_MS);
    scroller.scrollTop = from + (to - from) * (part < 0.5 ? 2 * part * part : 1 - 2 * (1 - part) ** 2);
    last = scroller.scrollTop;
    if (part < 1) frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
  return () => cancelAnimationFrame(frame);
}
