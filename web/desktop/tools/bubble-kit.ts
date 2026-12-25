/** What the checks of the conversation's bubbles share: bubbles-check.ts, bubbles-text-check.ts, bubbles-system-check.ts. */
import type { ThemeDocument } from "../../ui/src/desktop/theme";
import { SYMBOLS } from "../../ui/src/icon/symbols.generated";
import { has, text } from "./card-kit";
import { near, type Page } from "./checks";

export interface Box { x: number; y: number; width: number; height: number; right: number; bottom: number }
const MEASURE = "((node) => { const { x, y, width, height, right, bottom } = node.getBoundingClientRect(); return { x, y, width, height, right, bottom }; })";
/** `node`: the source of an expression for one element. */
export const boxOf = (page: Page, node: string): Promise<Box> => page.evaluate(`${MEASURE}(${node})`);
export const boxes = (page: Page, selector: string): Promise<Box[]> => page.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].map(${MEASURE})`);
export const styleOf = (page: Page, node: string, ...names: string[]): Promise<string[]> => page.evaluate(`(() => { const style = getComputedStyle(${node}); return ${JSON.stringify(names)}.map((name) => style.getPropertyValue(name)); })()`);
/** The color CSS makes of an expression now, in the words `getComputedStyle` uses. */
export const colorOf = (page: Page, css: string): Promise<string> => page.evaluate(`(() => { const probe = document.querySelector(".hud").appendChild(document.createElement("i")); probe.style.color = ${JSON.stringify(css)}; const { color } = getComputedStyle(probe); probe.remove(); return color; })()`);
export const token = (page: Page, name: string): Promise<string> => colorOf(page, `var(--ds-color-${name})`);
export const one = (selector: string, index = 0): string => `document.querySelectorAll(${JSON.stringify(selector)})[${index}]`;
export const card = (page: Page, width: number, height = 2_600): Promise<void> => page.evaluate(`__picky.store.update({ cardSize: { width: ${width}, height: ${height} } })`);
export const scale = async (page: Page, factor: number): Promise<void> => {
  await page.evaluate(`__picky.store.update({ fontScale: ${factor} })`);
  await page.until("the text has its size", `getComputedStyle(document.documentElement).getPropertyValue("--hud-font-scale").trim() === "${factor}"`);
};
/** As the `settings` topic brings it. */
export const wear = async (page: Page, theme: ThemeDocument): Promise<void> => {
  const values = { appearance: "light", fontScales: { app: 1, markdownReport: 1, terminal: 1 }, reportViewerOutlinePresented: false, uiTheme: { schemaVersion: 1, images: {}, ...theme }, hudDockSizePreset: "m" };
  await page.evaluate(`__picky.source.set("settings", ${JSON.stringify({ core: null, app: { revision: 1, file: "saved", values, secrets: {} }, values, themeImages: {} })})`);
};
/** The color on the screen, 0 to 255 each: what is drawn, not what a style says. */
export async function pixel(page: Page, { x, y }: { x: number; y: number }): Promise<number[]> {
  const { data } = await page.send("Page.captureScreenshot", { format: "png", clip: { x, y, width: 1, height: 1, scale: 1 } }) as { data: string };
  return page.evaluate(`(async () => { const image = new Image(); image.src = "data:image/png;base64,${data}"; await image.decode(); const context = document.createElement("canvas").getContext("2d"); context.drawImage(image, 0, 0); return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3); })()`);
}
/** Runs with the wording of Windows, as the shell's web view brings it (standalone/platform.ts). Every page opened in `run` has it. */
export async function onWindows(page: Page, run: () => Promise<void>): Promise<void> {
  const own = await page.evaluate("navigator.userAgent") as string;
  await page.send("Emulation.setUserAgentOverride", { userAgent: own.replace(/\([^)]*\)/, "(Windows NT 10.0; Win64; x64)") });
  try { await run(); } finally { await page.send("Emulation.setUserAgentOverride", { userAgent: own }); }
}
/** Whether an element is drawn with a symbol of the shared icon set. */
export const draws = (page: Page, node: string, symbol: keyof typeof SYMBOLS): Promise<boolean> => {
  const paths = [...JSON.stringify(SYMBOLS[symbol]).matchAll(/"([Mm][\d.][^"]*)"/g)].map(([, path]) => path!);
  return page.evaluate(`(() => { const drawn = [...${node}.querySelectorAll("path")].map((path) => path.getAttribute("d")); return drawn.length > 0 && drawn.every((path) => ${JSON.stringify(paths)}.includes(path)); })()`);
};
/** The items of the menu of the right button on the middle of an element's upper edge. */
export async function menuOn(page: Page, node: string): Promise<string[]> {
  await page.evaluate(`(() => { const node = ${node}; const { x, y } = node.getBoundingClientRect(); node.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x + 3, clientY: y + 3 })); })()`);
  await page.until("the menu", has(".hud-menu-item"));
  return text(page, ".hud-menu-item");
}
export async function noMenuOn(page: Page, node: string): Promise<boolean> {
  await page.evaluate(`${node}.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 300, clientY: 300 }))`);
  await page.evaluate("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
  return page.evaluate("document.querySelector('.hud-menu') === null");
}
/** The keyboard goes back to the composer, and what is selected after that stays. */
const GONE = "document.querySelector('.hud-menu') === null && document.activeElement !== document.body";
export const choose = async (page: Page, name: string): Promise<void> => {
  await page.evaluate(`[...document.querySelectorAll(".hud-menu-item")].find((node) => node.innerText.trim() === ${JSON.stringify(name)}).click()`);
  await page.until("the menu closed", GONE);
};
export const closeMenu = async (page: Page): Promise<void> => {
  await page.key("Escape", { keyCode: 27 });
  await page.until("the menu closed", GONE);
};
export const copied = (page: Page): Promise<string | undefined> => page.evaluate("__picky.source.sent.filter(({ name }) => name === 'shell.writeClipboard').at(-1)?.args.text");
/** Rounded to a tenth: what a browser lays out in 64ths of a pixel. */
export const tenths = (values: number[]): number[] => values.map((value) => Math.round(value * 10) / 10);
export const nearAll = (actual: number[], expected: number[], slack: number, what: string): void => {
  if (actual.length !== expected.length) throw new Error(`${what}: ${actual}, expected ${expected}`);
  actual.forEach((value, index) => near(value, expected[index]!, slack, `${what} (${actual})`));
};
/** How the height of `box` runs while `press` opens it: the duration and the curve, and whether both ends are heights of its own. */
export const unfolding = (page: Page, press: string, box: string): Promise<{ duration: number; easing: string; grows: boolean } | null> => page.evaluate(`(async () => {
  const box = ${box};
  const before = box.offsetHeight;
  ${press}.click();
  await new Promise((resolve) => requestAnimationFrame(() => resolve()));
  const running = box.getAnimations().find((animation) => animation.effect.getKeyframes().some((frame) => frame.height));
  if (!running) return null;
  const [from, to] = running.effect.getKeyframes().map((frame) => parseFloat(frame.height));
  const { duration, easing } = { ...running.effect.getTiming(), easing: running.effect.getKeyframes()[0].easing === "linear" ? running.effect.getTiming().easing : running.effect.getKeyframes()[0].easing };
  running.finish();
  return { duration, easing, grows: from === before && to === box.offsetHeight && to !== from };
})()`);
