#!/usr/bin/env tsx
/** What the windows do as one app: their language, the standard keys, and cards that leave when another window answered. `check-all.mjs app`. */
import { ok, runChecks, same, type Page } from "./checks";
import { serveRecordings } from "./browser.mjs";
import { hubDriver } from "./hub-check-kit";

const site = await serveRecordings();
const [CTRL, SHIFT] = [2, 8];
const has = (selector: string): string => `document.querySelector(${JSON.stringify(selector)})`;

/** Without `lang` the page takes the language of the settings, as in the app. */
async function start(page: Page, recording: string, lang?: string): Promise<void> {
  await page.send("Emulation.setLocaleOverride", { locale: "en-US" });
  await page.size(1400, 860);
  await page.open(`${site.origin}/?theme=light&recording=${recording}${lang ? `&lang=${lang}` : ""}`);
  await page.move({ x: 5, y: 5 });
}
async function openCard(page: Page): Promise<void> {
  await page.click('[data-row="one"]');
  await page.until("the card is open", "document.querySelector('[data-card=one]:not(.is-opening) .cx-line')");
}
const setLanguage = (page: Page, appLanguage: string): Promise<unknown> => page.evaluate(`__picky.source.set("settings", ${JSON.stringify({ core: null, app: { revision: 1, file: "saved", values: { appLanguage }, secrets: {} }, values: { appLanguage } })})`);
const closeKey = (page: Page, key = "w"): Promise<void> => page.key(key, { code: "KeyW", keyCode: 87, modifiers: CTRL });
/** Sends each standard editing key to what has the keyboard, and says which of them the page kept from it. */
const KEPT = `(() => [["KeyZ", "z"], ["KeyZ", "Z", true], ["KeyY", "y"], ["KeyX", "x"], ["KeyC", "c"], ["KeyV", "v"], ["KeyA", "a"]].filter(([code, key, shiftKey = false]) => !document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { code, key, shiftKey, ctrlKey: true, bubbles: true, cancelable: true }))).map(([code]) => code))()`;

try {
  await runChecks("app", [
    ["the dock and its card speak the language of the settings, and change it where they stand", async (page) => {
      // parity: P26-168, P26-169, P26-170, P26-171, P26-175
      await start(page, "panels");
      await setLanguage(page, "ko");
      await openCard(page);
      await page.until("Korean", "document.documentElement.lang === 'ko'");
      const words = "[...document.querySelectorAll('[data-card] [aria-label], .dock [aria-label]')].map((node) => node.getAttribute('aria-label')).join(' | ')";
      const korean = await page.evaluate(words) as string;
      ok(/[\uac00-\ud7a3]/.test(korean), korean);
      await page.evaluate("document.querySelector('[data-card=one]').dataset.kept = 'yes'");
      await setLanguage(page, "en");
      await page.until("English", "document.documentElement.lang === 'en'");
      const english = await page.evaluate(words) as string;
      ok(english !== korean && !english.includes("\ub2eb\uae30"), english);
      same(await page.evaluate("document.querySelector('[data-card=one]').dataset.kept"), "yes");
      await setLanguage(page, "system");
      await page.until("the system's", "document.documentElement.lang === (navigator.languages.find((language) => /^(ko|en)/.test(language)) ?? 'en').slice(0, 2)");
    }],
    ["the first Ctrl+W closes the card that is open, with the Korean input source on as well, and a minimized dock has nothing for it", async (page) => {
      // parity: P19-045, P19-048
      // Not as on the Mac in every window (contracts/windows-parity/differences.jsonl): P19-046
      await start(page, "panels", "en");
      for (const key of ["w", "\u3148"]) {
        await openCard(page);
        await closeKey(page, key);
        await page.until(`${key} closed it`, "document.querySelector('[data-card]') === null");
      }
      const requests = "__picky.source.sent.filter(({ name }) => name.startsWith('ui.')).length";
      await page.move(await page.centre(".dock-utilities"));
      await page.until("the dock is open", has(".dock.is-expanded"));
      await page.click(".dock-notch");
      await page.until("minimized", has(".dock-minimized"));
      const before = await page.evaluate(requests);
      await closeKey(page);
      same([await page.evaluate(requests), await page.evaluate(`${has(".dock-minimized")} !== null`)], [before, true]);
    }],
    ["Ctrl with + - 0 in a report scales the report alone", async (page) => {
      // parity: P21-025
      await start(page, "panels", "en");
      await openCard(page);
      await page.evaluate("document.querySelector('.by-button.is-report').click()");
      await page.until("the report", has(".hud-side-panel .pn-report"));
      await page.evaluate("document.querySelector('.hud-side-panel .pn-report').focus()");
      // The report's zoom is a setting of the Host, which a recorded page has not: it shows what was chosen here.
      const sizes = "[Number(document.querySelector('.hud-side-panel .pn-report').style.getPropertyValue('--pn-zoom')), __picky.store.state.value.fontScale]";
      const [, app] = await page.evaluate(sizes) as [number, number];
      await page.key("=", { code: "Equal", modifiers: CTRL });
      await page.until("larger", `${sizes}[0] > 1`);
      same((await page.evaluate(sizes) as number[])[1], app);
      await page.key("0", { code: "Digit0", modifiers: CTRL });
      await page.until("as before", `${sizes}[0] === 1`);
      same((await page.evaluate(sizes) as number[])[1], app);
    }],
    ["undo, redo, cut, copy, paste and select all reach the text that is written, in the dock and in the Hub", async (page) => {
      // parity: P19-042, P19-043, P19-044
      await start(page, "panels", "en");
      await openCard(page);
      await page.click(".composer-editor");
      await page.type("one two");
      same(await page.evaluate(KEPT), []);
      const hub = hubDriver(page, site.origin);
      await hub.open();
      await hub.set("connection", { status: "connected", sessions: "complete", everLoaded: true, host: { lifetime: "app" } });
      await hub.settings({ sttProvider: "groq" });
      await page.click("#hub-nav-settings");
      await page.until("a field", has(".hs-key input"));
      await page.evaluate("document.querySelector('.hs-key input').focus()");
      same(await page.evaluate(KEPT), []);
      await page.evaluate("__hub.closed = 0; __hub.host.shell.close = () => { __hub.closed += 1; }");
      await closeKey(page, "\u3148");
      await page.until("the Hub's window closes the same way", "__hub.closed === 1");
      await page.key("W", { code: "KeyW", keyCode: 87, modifiers: CTRL | SHIFT });
      same(await page.evaluate("__hub.closed"), 1);
    }],
    ["a credential's card goes when it was answered anywhere", async (page) => {
      // parity: P21-225
      await start(page, "notices", "en");
      await page.until("the card with its seconds", "/\\d/.test(document.querySelector('[data-corner=vault]')?.innerText ?? '')");
      await page.evaluate(`(() => { const { source } = __picky; let state; source.subscribe("vault", (next) => { state = next; })(); source.set("vault", { ...state, notices: [] }); })()`);
      await page.until("it is gone", `${has("[data-corner=vault]")} === null`);
    }],
  ]);
} finally {
  await site.close();
}
