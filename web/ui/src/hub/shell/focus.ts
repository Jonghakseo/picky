/**
 * Two marks on the page that CSS cannot make by itself.
 *
 * `data-keyboard` on the Hub's root: the user moves the focus with Tab or an arrow key, so rings show. Any press of the mouse ends
 * it (`PickyHubKeyboardFocusVisibility`). Text fields show their ring either way.
 *
 * `data-hover` on what is under the pointer: the desktop pages' word for `:hover` (web/desktop/src/page/hover.ts). The Hub is an
 * ordinary window that gets its own pointer events, so it marks itself.
 */
const FOCUS_KEYS = new Set(["Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);

export function markInput(root: HTMLElement): () => void {
  let marked: Element[] = [];
  const hover = (target: EventTarget | null): void => {
    const next: Element[] = [];
    for (let node = target instanceof Element ? target : null; node && node !== root; node = node.parentElement) next.push(node);
    for (const element of marked) if (!next.includes(element)) element.removeAttribute("data-hover");
    for (const element of next) element.setAttribute("data-hover", "");
    marked = next;
  };
  const onOver = (event: PointerEvent): void => { if (event.pointerType !== "touch") hover(event.target); };
  const onLeave = (): void => hover(null);
  const onKey = (event: KeyboardEvent): void => { if (FOCUS_KEYS.has(event.key)) root.dataset.keyboard = ""; };
  const onPress = (): void => { delete root.dataset.keyboard; };
  root.addEventListener("pointerover", onOver);
  root.addEventListener("pointerleave", onLeave);
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("pointerdown", onPress, true);
  return () => {
    hover(null);
    root.removeEventListener("pointerover", onOver);
    root.removeEventListener("pointerleave", onLeave);
    document.removeEventListener("keydown", onKey, true);
    document.removeEventListener("pointerdown", onPress, true);
  };
}
