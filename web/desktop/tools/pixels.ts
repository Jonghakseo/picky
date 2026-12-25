/** What is on the screen, and what happens before the next paint: for any page of the desktop. */
import { near, type Page } from "./checks";

const THEMES = ["dark", "light"] as const;
/** No transition runs; what never ends does not count. */
const STILL = "document.getAnimations().every((animation) => animation.playState === 'finished' || animation.effect.getTiming().iterations === Infinity)";

/** All colors of an area of whole pixels, row after row. */
async function colors(page: Page, clip: { x: number; y: number; width: number; height: number }): Promise<number[][]> {
  const { data } = await page.send("Page.captureScreenshot", { format: "png", clip: { ...clip, scale: 1 } }) as { data: string };
  return page.evaluate(`(async () => { const image = new Image(); image.src = "data:image/png;base64,${data}"; await image.decode(); const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height }); const context = canvas.getContext("2d"); context.drawImage(image, 0, 0); const { data } = context.getImageData(0, 0, image.width, image.height); return Array.from({ length: data.length / 4 }, (_, index) => [...data.slice(index * 4, index * 4 + 3)]); })()`);
}

/** Whether an element gets 0.06 lighter under the pointer in both themes, read from the screen where it is painted
 * strongest: `hoverAffordance`. What has no fill of its own, or a faint one, shows it in its letters and signs;
 * `hasFill`: its left end has one, which has to change as well. `from`: where the pointer waits, for what is there only while it is near. */
export async function lightens(page: Page, node: string, { hasFill = false, from = { x: 5, y: 5 } } = {}): Promise<void> {
  for (const theme of THEMES) {
    await page.evaluate(`(() => { document.documentElement.dataset.theme = "${theme}"; })()`);
    await page.move(from);
    await page.until("at rest", `${node} && !${node}.matches("[data-hover]") && ${STILL}`);
    const { x, y, width, height } = await page.evaluate(`(() => { const { x, y, width, height } = ${node}.getBoundingClientRect(); return { x, y, width, height }; })()`) as { x: number; y: number; width: number; height: number };
    const clip = { x: Math.floor(x), y: Math.floor(y), width: Math.ceil(width) + 1, height: Math.ceil(height) + 1 };
    const [plain] = await colors(page, { x: Math.floor(x) - 1, y: Math.floor(y + height / 2), width: 1, height: 1 });
    const before = await colors(page, clip);
    const distance = (color: number[]): number => color.reduce((sum, channel, index) => sum + Math.abs(channel - plain![index]!), 0);
    const strongest = before.reduce((best, color, index) => (distance(color) > distance(before[best]!) ? index : best), 0);
    await page.move({ x: x + width / 2, y: y + height / 2 });
    await page.until("under the pointer", `${node}.matches("[data-hover]") && ${STILL}`);
    const after = await colors(page, clip);
    for (const spot of [strongest, ...(hasFill ? [Math.floor(clip.height / 2) * clip.width + 5] : [])]) {
      after[spot]!.forEach((channel, index) => near(channel, Math.min(255, before[spot]![index]! + 0.06 * 255), 1.5, `${node} in ${theme}: ${before[spot]} to ${after[spot]}`));
    }
  }
}

/** Dispatches in the same turn in which `selector` appears, before the next paint. `act` gets the element. */
export const uponArrival = (page: Page, selector: string, act: string): Promise<void> => page.evaluate(`(() => { const observer = new MutationObserver(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node) return; observer.disconnect(); (${act})(node); }); observer.observe(document.body, { childList: true, subtree: true }); })()`);
