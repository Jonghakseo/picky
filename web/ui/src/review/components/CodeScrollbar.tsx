/**
 * The scroller for the code under a viewer (`PickyReviewCodeViewport` in PickyReviewCodeScroll.swift): hidden at first, shown by
 * any scroll or the pointer, gone 1.2 seconds later.
 */
import type { JSX, RefObject } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import type { ReviewViewport } from "../view/viewport";

const FADE_AFTER_MS = 1_200;
/** A click on the track moves by this share of what is visible. */
const PAGE = 0.9;

export function CodeScrollbar({ viewport }: { viewport: RefObject<ReviewViewport | undefined> }): JSX.Element {
  const track = useRef<HTMLDivElement>(null);
  const knob = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const [bar, thumb] = [track.current!, knob.current!];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stop: (() => void) | undefined;
    const show = (): void => {
      bar.setAttribute("data-shown", "");
      clearTimeout(timer);
      timer = setTimeout(() => bar.removeAttribute("data-shown"), FADE_AFTER_MS);
    };
    // The viewport is made by the parent's effect, which runs after this one.
    const attach = requestAnimationFrame(() => {
      const view = viewport.current;
      if (!view) return;
      const place = (byUser: boolean): void => {
        const total = view.codeAreaWidth + view.codeMaximum;
        bar.hidden = view.codeMaximum <= 0;
        thumb.style.width = `${(view.codeAreaWidth / total) * 100}%`;
        thumb.style.left = `${(view.codeX / total) * 100}%`;
        if (byUser) show();
      };
      const pressed = (event: PointerEvent): void => {
        event.preventDefault();
        const box = bar.getBoundingClientRect();
        const perPixel = (view.codeAreaWidth + view.codeMaximum) / box.width;
        if (event.target !== thumb) {
          view.setCodeX(view.codeX + (event.clientX < thumb.getBoundingClientRect().left ? -PAGE : PAGE) * view.codeAreaWidth, true);
          return;
        }
        const [from, startX] = [view.codeX, event.clientX];
        bar.setPointerCapture(event.pointerId);
        const move = (next: PointerEvent): void => view.setCodeX(from + (next.clientX - startX) * perPixel, true);
        bar.addEventListener("pointermove", move);
        bar.addEventListener("lostpointercapture", () => bar.removeEventListener("pointermove", move), { once: true });
      };
      view.codeScrollListeners.add(place);
      view.scroller.addEventListener("scroll", show, { passive: true });
      bar.addEventListener("pointerdown", pressed);
      place(false);
      stop = () => {
        view.codeScrollListeners.delete(place);
        view.scroller.removeEventListener("scroll", show);
        bar.removeEventListener("pointerdown", pressed);
      };
    });
    return () => {
      cancelAnimationFrame(attach);
      clearTimeout(timer);
      stop?.();
    };
  }, []);

  return <div class="rv-code-scrollbar" ref={track} hidden aria-hidden="true"><div ref={knob} /></div>;
}
