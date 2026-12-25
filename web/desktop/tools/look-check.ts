#!/usr/bin/env tsx
/** Theme, appearance, text size and the shared look of the HUD and the Hub on recorded states: `pnpm --dir web/desktop exec tsx tools/look-check.ts [name part ...]`. */
import { themePalette, type ThemeDocument } from "../../ui/src/desktop/theme";
import { themableTokens } from "../../ui/src/desktop/theme-tokens";
import { serveRecordings } from "./browser.mjs";
import { near, ok, runChecks, same, type Page } from "./checks";
import { lightens } from "./pixels";
import { hubDriver } from "./hub-check-kit";

const site = await serveRecordings();
const CTRL = 2;
/** A picture in its own colors, and one more so that two slots differ. */
const [CAT, DOG] = ["red", "lime"].map((color) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="${color}"/></svg>`)}`) as [string, string];

async function open(page: Page, { recording = "conversation", card = "one", theme = "dark" }: { recording?: string; card?: string; theme?: string } = {}): Promise<void> {
  await page.size(1280, 800);
  await page.open(`${site.origin}/?lang=en&theme=${theme}&recording=${recording}`);
  await page.move({ x: 5, y: 5 });
  if (card === "") return;
  await page.click(`[data-row="${card}"]`);
  await page.until("the conversation is there", `document.querySelector('[data-card="${card}"] .msgs')`);
}

interface Settings { appearance?: "light" | "dark"; app?: number; report?: number; theme?: ThemeDocument | null; images?: Record<string, string> }
/** The `settings` topic as client-core sends it. */
async function settings(page: Page, { appearance = "dark", app = 1, report = 1, theme = null, images = {} }: Settings = {}): Promise<void> {
  const values = { appearance, fontScales: { app, markdownReport: report, terminal: 1 }, reportViewerOutlinePresented: false, uiTheme: theme && { schemaVersion: 1, colors: {}, images: {}, ...theme }, hudDockSizePreset: "m" };
  const state = { core: null, app: { revision: 1, file: "saved", values, secrets: {} }, values, themeImages: images };
  await page.evaluate(`(globalThis.__picky ?? globalThis.__hub).source.set("settings", ${JSON.stringify(state)})`);
}
/** Any CSS color as the browser paints it on nothing: red, green, blue, alpha. */
const painted = (page: Page, css: string): Promise<number[]> => page.evaluate(`(() => { const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true }); canvas.fillStyle = ${JSON.stringify(css)}; canvas.fillRect(0, 0, 1, 1); return [...canvas.getImageData(0, 0, 1, 1).data]; })()`);
const styleOf = (page: Page, selector: string, property: string, pseudo?: string): Promise<string> => page.evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})${pseudo ? `, "${pseudo}"` : ""}).getPropertyValue("${property}")`);
const token = (page: Page, name: string): Promise<string> => page.evaluate(`(() => { const probe = document.body.appendChild(document.createElement("i")); probe.style.color = "var(${name})"; const { color } = getComputedStyle(probe); probe.remove(); return color; })()`);
async function sameColor(page: Page, css: string, expected: string, what: string): Promise<void> {
  const [actual, wanted] = [await painted(page, css), await painted(page, expected)];
  ok(actual.every((channel, index) => Math.abs(channel - wanted[index]!) <= 1), `${what}: ${css}, expected ${expected}`);
}
const hsl = (page: Page, name: string): Promise<string> => page.evaluate(`getComputedStyle(document.documentElement).getPropertyValue(${JSON.stringify(name)}).trim()`);

const PAPER: ThemeDocument = {
  name: "Paper",
  colors: {
    surface1: { light: "#FDF6E3", dark: "#1F1B16" }, "composer.background": "#40301F", "status.running": "#FF8800", "status.completed": "#00C2A8", "bubble.user.background": "#5B3A1E", "groupAccent.teal": "#123456",
    "hub.canvas": { light: "#FBF3DF", dark: "#14110D" }, "hub.brand": "#AA5500",
  },
};

await runChecks("look", [
  ["a theme repaints the open HUD where it is: the scroll and what is being typed stay", async (page) => {
    // parity: P26-002, P20-170, P20-162, P22-004
    await open(page);
    await settings(page);
    await page.until("the composer has the keyboard", "document.activeElement?.matches('.composer-editor')");
    await page.type("half a thought");
    await page.evaluate("(() => { document.querySelector('.room-scroll').scrollTop = 40; globalThis.__same = [document.querySelector('.hud-card'), document.querySelector('.composer-editor')]; })()");
    const place = "[document.querySelector('.room-scroll').scrollTop, document.querySelector('.composer-editor').value ?? document.querySelector('.composer-editor').textContent, __same[0] === document.querySelector('.hud-card'), __same[1] === document.activeElement]";
    const before = await page.evaluate(place);
    await settings(page, { theme: PAPER });
    const palette = themePalette(PAPER, "dark");
    for (const [key, { variable }] of Object.entries(themableTokens)) await sameColor(page, await token(page, variable), palette[key]!, key);
    await sameColor(page, await styleOf(page, ".hud-card", "background-color"), palette["surface1"]!, "the card");
    await sameColor(page, await token(page, "--ds-group-teal"), "#123456", "a group's accent");
    same(await page.evaluate(place), before);
    await settings(page);
    await sameColor(page, await token(page, "--ds-color-surface1"), "#171918", "back to Picky's own");
    same(await page.evaluate("[...document.documentElement.style].filter((name) => name !== '--hud-font-scale')"), []);
  }],
  ["the same look again, with another setting changed, touches nothing", async (page) => {
    // parity: P26-003
    await open(page, { card: "" });
    await settings(page, { theme: PAPER });
    await page.evaluate("(() => { globalThis.__writes = 0; new MutationObserver((records) => { __writes += records.length; }).observe(document.documentElement, { attributes: true }); })()");
    await settings(page, { theme: { ...PAPER }, report: 1.2 });
    await page.evaluate("new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 50)))");
    same(await page.evaluate("__writes"), 0);
    await settings(page, { theme: { ...PAPER, colors: { accent: "#B45309" } } });
    await page.until("another theme is drawn", "__writes > 0");
  }],
  ["one color says a Pickle's state in the dock, on its card and in the header, also under a theme", async (page) => {
    // parity: P20-161
    await open(page);
    for (const theme of [null, PAPER]) {
      await settings(page, { theme });
      const wanted = themePalette(theme, "dark");
      for (const [status, key] of [["running", "status.running"], ["waiting_for_input", "status.waiting"], ["blocked", "status.blocked"], ["completed", "status.completed"], ["failed", "status.failed"]] as const) {
        const probe = `(() => { const svg = document.querySelector(".dock-glyph").cloneNode(false); svg.setAttribute("class", "dock-glyph status-${status}"); document.querySelector(".dock-glyph").parentElement.append(svg); const { color } = getComputedStyle(svg); svg.remove(); return color; })()`;
        await sameColor(page, await page.evaluate(probe), wanted[key]!, `${status} in the dock`);
      }
      await sameColor(page, await styleOf(page, ".pi-badge .pi-glyph", "color"), wanted["status.completed"]!, "completed in the header");
    }
  }],
  ["the theme's images take the place of the Pickle and the mascot, tinted or in their own colors", async (page) => {
    // parity: P26-013, P26-031, P26-032
    await open(page);
    const images = { pickle: { file: "/s/cat.png", rendering: "original" as const }, "pickle.blocked": { file: "/s/dog.png", rendering: "template" as const }, "cursor.normal": { file: "/s/dog.png", rendering: "template" as const } };
    await settings(page, { theme: { images }, images: { pickle: CAT, "pickle.blocked": DOG, "cursor.normal": DOG } });
    const face = (row: string): Promise<[string | null, string, string]> => page.evaluate(`(() => { const node = document.querySelector('[data-row="${row}"] [data-theme-image]'); const style = node && getComputedStyle(node.firstElementChild); return [node?.dataset.themeImage ?? null, style?.backgroundImage.slice(0, 9) ?? "", style?.maskImage.slice(0, 9) ?? ""]; })()`);
    same(await face("one"), ["pickle", 'url("data', "none"]);
    same(await face("three"), ["pickle.blocked", "none", 'url("data']);
    ok((await styleOf(page, ".pi-badge .pi-glyph", "background-image")).includes("data:"), "the header shows it");
    same(await page.evaluate("getComputedStyle(document.querySelector('.pi-badge .pi-glyph > *')).display"), "none");
    // Seen, not only styled: the middle of the header's glyph is the picture's red.
    const box = (await page.box(".pi-badge .pi-glyph"))!;
    const { data } = await page.send("Page.captureScreenshot", { format: "png", clip: { x: box.x + box.width / 2, y: box.y + box.height / 2, width: 1, height: 1, scale: 1 } }) as { data: string };
    const pixel: number[] = await page.evaluate(`new Promise((resolve) => { const image = new Image(); image.onload = () => { const canvas = document.createElement("canvas").getContext("2d"); canvas.drawImage(image, 0, 0); resolve([...canvas.getImageData(0, 0, 1, 1).data]); }; image.src = "data:image/png;base64,${data}"; })`);
    ok(pixel[0]! > 200 && pixel[1]! < 60 && pixel[2]! < 60, `the header's glyph is ${pixel.join(", ")}`);
    // A file that cannot be drawn has no address: Picky's own face, not a hole.
    await settings(page, { theme: { images } });
    same(await page.evaluate("[document.querySelectorAll('[data-theme-image]').length, getComputedStyle(document.querySelector('.pi-badge .pi-glyph > *')).display !== 'none', document.querySelector('[data-row=\"one\"] path[data-face]') !== null]"), [0, true, true]);
  }],
  ["the Hub shows the theme's colors, wordmark and symbol, and keeps its page", async (page) => {
    // parity: P26-013, P26-002
    const hub = hubDriver(page, site.origin);
    await hub.open();
    await hub.set("connection", { status: "connected", sessions: "complete", everLoaded: true, host: { lifetime: "app" } });
    await settings(page, { theme: PAPER });
    await sameColor(page, await styleOf(page, ".hb", "background-color"), "#14110D", "the canvas");
    await settings(page, { theme: { ...PAPER, images: { "logo.hub": { file: "/s/cat.png", rendering: "template" }, "logo.hubSymbol": { symbol: "trash" } } }, images: { "logo.hub": CAT } });
    ok((await styleOf(page, ".hb-logo-mask", "mask-image")).includes("data:"), "the wordmark");
    await sameColor(page, await styleOf(page, ".hb-logo-mask", "background-color"), "#AA5500", "tinted with the brand color");
    await settings(page, { theme: null });
    ok(await page.evaluate("document.querySelector('.hb-logo-mask') === null && document.querySelector('.hb-logo img') !== null"), "Picky's own wordmark is back");
  }],
  ["light or dark is Picky's own choice, whatever the system says", async (page) => {
    // parity: P19-057, P19-059, P20-062
    const canvas = { hud: "--ds-color-surface1", hub: "--picky-hub-color-canvas" };
    for (const system of ["light", "dark"]) {
      await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: system }] });
      for (const [kind, name] of Object.entries(canvas)) {
        if (kind === "hud") await open(page, { card: "" });
        else await hubDriver(page, site.origin).open();
        for (const [appearance, color] of [["light", "#FFFFFF"], ["dark", kind === "hud" ? "#171918" : "#151719"]] as const) {
          await settings(page, { appearance });
          await sameColor(page, await token(page, name), color, `${kind}, ${appearance} on a ${system} system`);
          same(await styleOf(page, "html", "color-scheme"), appearance);
        }
        same(await page.evaluate("(globalThis.__picky ?? globalThis.__hub).source.sent.filter(({ name }) => name === 'settings.change').length"), 0);
      }
    }
    await page.send("Emulation.setEmulatedMedia", { features: [] });
  }],
  ["the text size of the settings scales every text, also what an answer is written in", async (page) => {
    // parity: P19-052, P19-056
    await open(page);
    await page.until("every text is drawn", "['.hdr-title', '.msgs .md p', '.msgs code', '.dock-title', '.composer-editor'].every((selector) => document.querySelector(selector) !== null)");
    const sizes = (): Promise<number[]> => page.evaluate("['.hdr-title', '.msgs .md p', '.msgs code', '.dock-title', '.composer-editor'].map((selector) => parseFloat(getComputedStyle(document.querySelector(selector)).fontSize))");
    const looks = (): Promise<string[]> => page.evaluate("['.hdr-title', '.msgs .md p', '.msgs code'].map((selector) => { const { fontWeight, fontFamily } = getComputedStyle(document.querySelector(selector)); return fontWeight + ' ' + fontFamily; })");
    await settings(page);
    const [normal, plain] = [await sizes(), await looks()];
    await settings(page, { app: 1.3 });
    for (const [index, size] of (await sizes()).entries()) near(size, normal[index]! * 1.3, 0.02, `text ${index}`);
    same(await looks(), plain);
    await settings(page, { app: 9 });
    near((await sizes())[0]!, normal[0]! * 1.3, 0.02, "the nearest limit");
  }],
  ["Ctrl with + saves the size for every window, from the HUD and from the Hub", async (page) => {
    // parity: P19-050, P19-052
    for (const kind of ["hud", "hub"]) {
      if (kind === "hud") await open(page, { card: "" });
      else await hubDriver(page, site.origin).open();
      await settings(page, { app: 1.1 });
      await page.evaluate("(globalThis.__picky ?? globalThis.__hub).source.answer = () => ({ ok: true, value: null })");
      await page.key("=", { code: "Equal", modifiers: CTRL });
      same(await page.evaluate("(globalThis.__picky ?? globalThis.__hub).source.sent.filter(({ name }) => name === 'settings.change').map(({ args }) => args.changes)"), [[{ path: ["fontScales", "app"], value: 1.2 }]]);
    }
  }],
  ["a report keeps its own zoom for the same keys, from 70 to 250%", async (page) => {
    // parity: P19-053, P20-064, P20-081
    await open(page, { recording: "panels" });
    await settings(page, { app: 1.2, report: 2.4 });
    await page.evaluate("__picky.source.answer = () => ({ ok: true, value: null })");
    await page.until("the way to a report", "document.querySelector('.by-button.is-report')");
    await page.evaluate("document.querySelector('.by-button.is-report').click()");
    await page.until("the report", "document.querySelector('.pn-report')");
    const zoom = (): Promise<string> => styleOf(page, ".pn-report", "--pn-zoom");
    same(await zoom(), "2.4");
    await page.evaluate("document.querySelector('.pn-report').focus()");
    await page.key("=", { code: "Equal", modifiers: CTRL });
    // The Host's answer; there is nothing above 250%.
    await settings(page, { app: 1.2, report: 2.5 });
    same(await zoom(), "2.5");
    await page.key("=", { code: "Equal", modifiers: CTRL });
    same(await page.evaluate("__picky.source.sent.filter(({ name }) => name === 'settings.change').map(({ args }) => args.changes[0])"), [{ path: ["fontScales", "markdownReport"], value: 2.5 }]);
    same(await hsl(page, "--hud-font-scale"), "1.2");
    // The outline is closed at first, and Picky remembers that it was opened.
    const outline = "document.querySelector('.pn-report [aria-pressed][aria-label*=\"utline\"]')";
    same(await page.evaluate(`${outline}.getAttribute("aria-pressed")`), "false");
    await page.evaluate(`${outline}.click()`);
    same(await page.evaluate("__picky.source.sent.filter(({ name }) => name === 'settings.change').at(-1).args.changes"), [{ path: ["reportViewerOutlinePresented"], value: true }]);
  }],
  ["surfaces, text, actions and states have the Mac's colors and order", async (page) => {
    // parity: P20-157, P20-158, P20-159, P20-160, P20-163, P20-164, P20-165, P20-166, P20-167
    await open(page, { card: "" });
    const wanted: Record<"light" | "dark", Record<string, string>> = {
      dark: {
        "color-background": "#101211", "color-surface1": "#171918", "color-surface2": "#202221", "color-surface3": "#272A29", "color-surface4": "#2E3130", "color-text-primary": "#ECEEED", "color-text-body": "#D4D8D6",
        "color-disabled-background": "#ECEEED1F", "color-disabled-text": "#ECEEED61", "group-teal": "#34D399", "group-gray": "#8C8C92", "syntax-keyword": "#FF7B72", "syntax-tag": "#7EE787",
        "integration-git-hub-pr-open": "#3FB950", "integration-git-hub-pr-merged": "#A371F7", "integration-git-hub-pr-closed": "#F85149", "integration-git-hub-pr-draft": "#8B949E", "integration-sentry-logo": "#FFFFFF",
        "color-destructive": "#E5484D", "color-success": "#34D399", "color-warning": "#FFB224", "color-caution": "#D9C20A", "color-info": "#70B8FF", "color-notification": "#60A5FA",
      },
      light: {
        "color-background": "#F7F8F8", "color-surface1": "#FFFFFF", "color-surface2": "#F0F1F1", "color-surface3": "#E5E7E6", "color-surface4": "#D9DBDA", "color-text-primary": "#1A1C1B", "color-text-body": "#333836",
        "color-disabled-background": "#1A1C1B1F", "color-disabled-text": "#1A1C1B61", "group-teal": "#059669", "group-gray": "#71717A", "syntax-keyword": "#CF222E", "syntax-tag": "#116329",
        "integration-git-hub-pr-open": "#1A7F37", "integration-git-hub-pr-merged": "#8250DF", "integration-git-hub-pr-closed": "#CF222E", "integration-git-hub-pr-draft": "#59636E", "integration-sentry-logo": "#181225",
        "color-destructive": "#E5484D", "color-success": "#34D399", "color-warning": "#FFB224", "color-caution": "#F5D90A", "color-info": "#2563EB", "color-notification": "#2563EB",
      },
    };
    const everywhere = { "color-accent": "#2563EB", "color-accent-hover": "#1D4ED8", "color-text-on-accent": "#FFFFFF", "color-overlay-cursor-blue": "#3380FF" };
    const brands = (name: string): boolean => name.startsWith("integration-") || name === "color-overlay-cursor-blue";
    /** Every color a theme may set. */
    const loud: ThemeDocument = { colors: Object.fromEntries(Object.keys(themableTokens).map((key) => [key, "#FF00FF"])) };
    for (const appearance of ["light", "dark"] as const) {
      const colors = Object.entries({ ...wanted[appearance], ...everywhere });
      await settings(page, { appearance });
      for (const [name, color] of colors) await sameColor(page, await token(page, `--ds-${name}`), color, `${name}, ${appearance}`);
      await settings(page, { appearance, theme: loud });
      for (const [name, color] of colors.filter(([key]) => brands(key))) await sameColor(page, await token(page, `--ds-${name}`), color, `${name} under a theme, ${appearance}`);
    }
  }],
  ["steps of space, corners, motion and state layers are the Mac's", async (page) => {
    // parity: P20-168, P20-169, P20-171
    await open(page, { card: "" });
    const read = (names: string[]): Promise<string[]> => Promise.all(names.map((name) => hsl(page, name)));
    same(await read([1, 2, 3, 4, 5, 6, 8].map((step) => `--ds-space-${step}`)), ["4px", "8px", "12px", "16px", "20px", "24px", "32px"]);
    same(await read(["compact", "control", "surface", "panel"].map((name) => `--ds-radius-${name}`)), ["6px", "8px", "12px", "14px"]);
    ok(parseFloat((await read(["--ds-radius-pill"]))[0]!) >= 999, "a full capsule");
    same(await read(["fast", "normal", "slow"].map((name) => `--ds-duration-${name}`)), ["150ms", "250ms", "400ms"]);
    same(await read(["opacity", "radius", "yoffset"].map((name) => `--ds-elevation-floating-panel-shadow-${name}`)), ["0.28", "12px", "4px"]);
    same((await read(["hover", "focus", "pressed", "dragged"].map((name) => `--ds-state-${name}`))).map(parseFloat), [0.08, 0.12, 0.12, 0.16]);
  }],
  ["a compact chip takes clicks on 22 points, shows the pointer, a press and the keyboard as a soft fill, and moves nothing", async (page) => {
    // parity: P20-171, P20-175, P20-176
    await page.size(1280, 800);
    await page.open(`${site.origin}/?lang=en&theme=dark&recording=working`);
    await page.evaluate(`(() => {
      const document = { kind: "summary", repositoryName: "shop", branchName: "feat/totals", hasUncommittedChanges: true, insertions: 12, deletions: 3, aheadCount: 0, behindCount: 0 };
      __picky.source.answer = (name) => ({ ok: true, value: name === "repository.query" ? { document, fingerprint: "f" } : null });
    })()`);
    await settings(page);
    await page.click('[data-row="one"]');
    await page.until("the chip", "document.querySelector('[data-card=one]:not(.is-opening) .cx-counts')");
    const box = (await page.box(".cx-counts"))!;
    const line = (await page.box(".cx-line"))!;
    const at = (y: number) => ({ x: box.x + box.width / 2, y });
    const middle = box.y + box.height / 2;
    const hit = (y: number): Promise<boolean> => page.evaluate(`document.elementFromPoint(${box.x + box.width / 2}, ${y})?.closest(".cx-counts") !== null`);
    same([await hit(middle - 10.5), await hit(middle + 10.5), await hit(middle - 12), await hit(middle + 12)], [true, true, false, false]);
    ok(box.height <= 16 && line.height === 24, `the chip looks ${box.height} high in a line of ${line.height}`);
    const settled = "new Promise((resolve) => setTimeout(resolve, 220))";
    const fill = async (): Promise<string> => { await page.evaluate(settled); return styleOf(page, ".cx-counts", "background-color", "::before"); };
    const mix = async (surface: string, alpha: string): Promise<string> => `${themePalette(null, "dark")[surface]!.slice(0, 7)}${alpha}`;
    await page.evaluate("document.querySelector('.composer-editor').focus()");
    // Reached by keyboard: a focus the browser shows.
    await page.evaluate("document.querySelector('.cx-counts').focus({ focusVisible: true })");
    await sameColor(page, await fill(), await mix("surface3", "6B"), "keyboard focus");
    same(await styleOf(page, ".cx-counts", "outline-style"), "none");
    await page.move(at(middle));
    await page.until("the pointer is there", "document.querySelector('.cx-counts[data-hover]')");
    await sameColor(page, await fill(), await mix("surface3", "9E"), "the pointer wins over the keyboard");
    await page.mouse("mousePressed", at(middle));
    await sameColor(page, await fill(), await mix("surface4", "9E"), "a press wins over the pointer");
    await page.move({ x: 5, y: 5 });
    await page.mouse("mouseReleased", { x: 5, y: 5 });
    same(await page.box(".cx-counts"), box);
    same(await styleOf(page, ".cx-counts", "transition-duration", "::before"), "0.15s");
    await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    same(await styleOf(page, ".cx-counts", "transition-duration", "::before"), "0s");
    await page.send("Emulation.setEmulatedMedia", { features: [] });
  }],
  ["the pointer brightens what can be clicked by 6%, without a hand or another size, and a hint never takes a click", async (page) => {
    // parity: P20-172, P20-173
    await open(page, { recording: "panels" });
    await settings(page);
    const chip = ".cx-pull";
    await page.until("a pull request chip", `document.querySelector("${chip}")`);
    const box = await page.box(chip);
    await page.move(await page.centre(chip));
    await page.until("the pointer is there", `document.querySelector("${chip}[data-hover]")`);
    same(await styleOf(page, chip, "cursor"), "default");
    same(await styleOf(page, chip, "transition-duration"), "0.15s");
    same(await page.box(chip), box);
    // SwiftUI adds 0.06 to every channel; read from the screen, in the dark as well, where a factor hardly shows.
    await lightens(page, `document.querySelector("${chip}")`);
    // The hints of the header are the system's: a text on the control itself, with nothing laid over it.
    const hints = await page.evaluate("[...document.querySelectorAll('.room-header [title]')].map((node) => { const { x, y, width, height } = node.getBoundingClientRect(); return width === 0 ? null : [node.title !== '', node.contains(document.elementFromPoint(x + width / 2, y + height / 2))]; }).filter(Boolean)") as [boolean, boolean][];
    ok(hints.length > 0 && hints.every(([hasText, isOnTop]) => hasText && isOnTop), `hints: ${JSON.stringify(hints)}`);
  }],
  ["see-through surfaces turn solid when the system asks for less transparency", async (page) => {
    // parity: P20-174
    await open(page, { recording: "notices", card: "" });
    await settings(page);
    await page.until("a notice", "document.querySelector('.pn-notice')");
    // The page has no desktop to blur behind the dock, so its shell is solid as it is.
    const look = async (selector: string): Promise<[string, boolean]> => [await styleOf(page, selector, "backdrop-filter"), (await painted(page, await styleOf(page, selector, "background-color")))[3] === 255];
    same([(await look(".pn-notice"))[1], (await look(".pn-notice"))[0] !== "none", await look(".dock-surface")], [false, true, ["none", true]]);
    await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value: "reduce" }] });
    same([await look(".pn-notice"), await look(".dock-surface")], [["none", true], ["none", true]]);
    await page.send("Emulation.setEmulatedMedia", { features: [] });
  }],
]).finally(() => site.close());
