/** Tells client-core while the pointer is over the notice for new mail: its row, its cell, or the name beside a horizontal dock (`PickyHUDDockMailHoverPart`). */
import { useEffect } from "preact/hooks";
import type { PageSource } from "../page/source";

const PARTS = "[data-notice=mail], .dock-notice-cell[data-target=mail], .dock-name-notice.is-button:not(.is-meeting)";

/** The page marks what is under the pointer (`page/hover.ts`), also in a window that never becomes active. */
export function useArrivalHover(source: PageSource, display: string, isShown: boolean): void {
  useEffect(() => {
    if (!isShown) return;
    let isOver = false;
    const read = (): void => {
      const next = [...document.querySelectorAll(PARTS)].some((part) => part.hasAttribute("data-hover"));
      if (next === isOver) return;
      isOver = next;
      void source.command("arrival.hover", { display, isOver });
    };
    const observer = new MutationObserver(read);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-hover"] });
    read();
    return () => {
      observer.disconnect();
      if (isOver) void source.command("arrival.hover", { display, isOver: false });
    };
  }, [isShown, display]);
}
