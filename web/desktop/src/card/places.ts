/**
 * Where the reader was in a conversation when its card closed, for as long as the page lives. The room itself opens at the end,
 * or at the first unread message; a card that is opened again with nothing new goes back to where it was.
 */
const END_SLACK = 28;
/** Text can still change height after the first frame: the markdown renderer arrives, images are measured. */
const SETTLE_MS = 600;

export class ReadingPlaces {
  private readonly held = new Map<string, { top: number; end: string }>();

  /** Follows the card in `card` until the returned function is called, and first puts it where it was. */
  keep(sessionId: string, card: HTMLElement): () => void {
    const scroll = card.querySelector<HTMLElement>(".room-scroll");
    if (!scroll) return () => {};
    const end = (): string => scroll.textContent?.slice(-200) ?? "";
    const place = this.held.get(sessionId);
    this.held.delete(sessionId);
    const stop = place ? this.restore(scroll, place, end) : () => {};
    let last = { top: scroll.scrollTop, atEnd: true };
    const follow = (): void => { last = { top: scroll.scrollTop, atEnd: scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <= END_SLACK }; };
    follow();
    scroll.addEventListener("scroll", follow, { passive: true });
    return () => {
      stop();
      scroll.removeEventListener("scroll", follow);
      if (last.atEnd) this.held.delete(sessionId);
      else this.held.set(sessionId, { top: last.top, end: end() });
    };
  }

  private restore(scroll: HTMLElement, place: { top: number; end: string }, end: () => string): () => void {
    let frame = 0;
    const until = performance.now() + SETTLE_MS;
    const stop = (): void => {
      cancelAnimationFrame(frame);
      scroll.removeEventListener("wheel", moved);
      scroll.removeEventListener("pointerdown", moved);
    };
    const moved = (event: Event): void => { if (event.isTrusted) stop(); };
    const put = (): void => {
      // Something was written meanwhile: the room's own opening place is the right one.
      if (end() === place.end) {
        // The room leaves its position alone once the reader moved.
        scroll.dispatchEvent(new Event("wheel"));
        scroll.scrollTop = place.top;
      }
      if (performance.now() < until) frame = requestAnimationFrame(put);
      else stop();
    };
    scroll.addEventListener("wheel", moved, { passive: true });
    scroll.addEventListener("pointerdown", moved, { passive: true });
    put();
    return stop;
  }
}
