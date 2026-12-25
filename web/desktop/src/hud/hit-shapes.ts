/**
 * Tells the shell which parts of the page may take the mouse: the boxes marked `data-chrome` (its value is the corner radius),
 * whenever they change. Everything else belongs to the app underneath. The dock marks its visible shell, not the width it
 * reserves, so the list follows the expansion. Menus and questions of the shared panels carry no mark; their classes stand for it.
 */
import type { HudShell } from "../page/shell";

const CHROME = "[data-chrome], .pn-menu, dialog[open]";
/** Of the shared panels' menus and questions (`--ds-radius-control`). */
const PANEL_RADIUS = 8;

export function reportHitShapes(root: HTMLElement, shell: HudShell): () => void {
  let revision = 0;
  let last = "";
  let frame = 0;
  const report = (): void => {
    frame = 0;
    const rects = [...root.querySelectorAll<HTMLElement>(CHROME)].flatMap((node) => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return width > 0 && height > 0 ? [{ x, y, width, height, radius: node.dataset.chrome === undefined ? PANEL_RADIUS : Number(node.dataset.chrome) }] : [];
    });
    const key = JSON.stringify(rects);
    if (key === last) return;
    last = key;
    shell.setHitShapes({ revision: (revision += 1), rects });
    sizes.disconnect();
    for (const node of root.querySelectorAll(CHROME)) sizes.observe(node);
  };
  const schedule = (): void => { frame ||= requestAnimationFrame(report); };
  const sizes = new ResizeObserver(schedule);
  const tree = new MutationObserver(schedule);
  tree.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class", "data-chrome", "open"] });
  schedule();
  return () => {
    cancelAnimationFrame(frame);
    sizes.disconnect();
    tree.disconnect();
  };
}
