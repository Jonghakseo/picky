#!/usr/bin/env tsx
/**
 * What the HUD page shares with every window: indicators that breathe, handles that keep their pointer, a popover whose control goes
 * away, an answered question, and a page that talks to nobody. `tsx tools/shared-check.ts [name part ...]`.
 */
import { asking, request } from "../src/testing/transcript";
import { serveRecordings } from "./browser.mjs";
import { ok, runChecks, same, type Page } from "./checks";

const site = await serveRecordings();
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
async function open(page: Page, recording = "conversation"): Promise<void> {
  await page.size(1280, 800);
  await page.open(`${site.origin}/?lang=en&theme=light&recording=${recording}`);
  await page.move({ x: 5, y: 5 });
}
async function hoverDock(page: Page): Promise<void> {
  await page.move(await page.centre(".dock-utilities"));
  await page.until("the dock expanded", "document.querySelector('.dock.is-expanded') && document.querySelector('.dock-shell').getAnimations().length === 0");
}

/** Each indicator that breathes, alone in the page with the classes it has in its place. */
const INDICATORS = {
  "the presence dots": ['<div class="hud-card"><div class="presence"><span class="presence-dots"><i></i></span></div></div>', ".presence-dots i"],
  "a ringing alarm": ['<span class="dock-alarm-glyph is-ringing"><svg></svg></span>', ".dock-alarm-glyph svg"],
  "a meeting that is recorded": ['<span class="dock-meeting-glyph is-live"></span>', ".dock-meeting-glyph::after"],
  "a notice that waits": ['<div class="pn"><span class="pn-notice-icon is-pulsing"><svg></svg></span></div>', ".pn-notice-icon svg"],
  "a pull request that loads": ['<div class="gh-placeholders"></div>', ".gh-placeholders"],
} as const;

try {
  await runChecks("shared", [
    ["indicators fade where they stand, between full and dimmed, and rest under Reduce Motion", async (page) => {
      // parity: P21-233
      await open(page);
      const look = (): Promise<Array<[string, { properties: string[]; least: number; half: number; opacity: string } | null]>> => page.evaluate(`Object.entries(${JSON.stringify(INDICATORS)}).map(([name, [html, selector]]) => {
        const stage = document.createElement("div");
        stage.innerHTML = html;
        document.querySelector(".hud").append(stage);
        const [target, pseudo] = selector.split("::");
        const node = stage.querySelector(target);
        const animation = node.getAnimations({ subtree: true })[0];
        const style = getComputedStyle(node, pseudo ? "::" + pseudo : undefined);
        const found = animation ? (() => {
          const frames = animation.effect.getKeyframes();
          const { duration, direction } = animation.effect.getTiming();
          return { properties: [...new Set(frames.flatMap((frame) => Object.keys(frame)))].filter((key) => !["offset", "computedOffset", "easing", "composite"].includes(key)), least: Math.min(...frames.map(({ opacity }) => Number(opacity ?? 1))), half: direction === "alternate" ? duration : duration / 2, opacity: style.opacity };
        })() : { properties: [], least: 1, half: 0, opacity: style.opacity };
        stage.remove();
        return [name, found];
      })`);
      for (const [name, found] of await look()) {
        ok(found && found.least >= 0.35 && found.least <= 0.5, `${name} dims to ${found?.least}`);
        // The presence line has a cycle of its own; the others breathe at one pace.
        ok(name === "the presence dots" ? found.half > 0 : found.half >= 700 && found.half <= 800, `${name}: ${found.half} ms each way`);
        // Nothing moves or grows.
        same(found.properties, ["opacity"], name);
      }
      await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
      try {
        for (const [name, found] of await look()) ok(found!.half === 0 && Number(found!.opacity) >= 0.35, `${name} rests: ${JSON.stringify(found)}`);
      } finally {
        await page.send("Emulation.setEmulatedMedia", { features: [] });
      }
    }],
    ["a handle keeps its own pointer while it is dragged, wherever the pointer is", async (page) => {
      // parity: P19-153
      await open(page);
      await hoverDock(page);
      const cursorAt = (selector: string): Promise<string> => page.evaluate(`getComputedStyle(document.querySelector('${selector}')).cursor`);
      same([await cursorAt(".dock-resize-tab"), await cursorAt(".dock-handle")], ["ew-resize", "grab"]);
      for (const [selector, dragged] of [[".dock-resize-tab", "ew-resize"], [".dock-handle", "grabbing"]] as const) {
        await hoverDock(page);
        const at = await page.centre(selector);
        // With the pointer captured, the browser shows the cursor of what holds it.
        await page.evaluate(`(() => { const node = document.querySelector('${selector}'); globalThis.held = []; node.addEventListener("pointermove", (event) => { if (event.buttons) held.push([node.hasPointerCapture(event.pointerId), getComputedStyle(node).cursor]); }); })()`);
        await page.move(at);
        await page.mouse("mousePressed", at);
        for (const step of [6, 60, 140]) await page.mouse("mouseMoved", { x: at.x - step, y: at.y + step / 2 }, { buttons: 1 });
        const held = await page.evaluate("held") as Array<[boolean, string]>;
        await page.mouse("mouseReleased", { x: at.x - 140, y: at.y + 70 });
        ok(held.length >= 3 && held.slice(1).every(([isHeld, cursor]) => isHeld && cursor === dragged), `${selector}: ${JSON.stringify(held)}`);
      }
    }],
    ["the popover of a control that fades away does not come back while it fades", async (page) => {
      // parity: P19-140
      await open(page);
      await hoverDock(page);
      await page.move(await page.centre('[data-group="group"]'));
      await page.click('[data-group="group"] .dock-mini-button');
      await page.until("it opened", "document.querySelector('.hud-popover')");
      await page.evaluate("(() => { globalThis.seen = []; const look = () => { seen.push(document.querySelector('.hud-popover') !== null); if (seen.length < 60) requestAnimationFrame(look); }; globalThis.watch = () => { seen.length = 0; look(); }; })()");
      await page.key("Escape", { keyCode: 27 });
      await page.until("it closed", "document.querySelector('.hud-popover') === null");
      await page.evaluate("watch()");
      await page.move({ x: 40, y: 700 });
      await page.until("a second of frames", "seen.length >= 60");
      ok((await page.evaluate("seen") as boolean[]).every((isThere) => !isThere), "it flashed");
    }],
    ["an answered question is one line, and opens into its answers by name", async (page) => {
      // parity: P23-054
      await open(page, "waiting");
      const { messages } = asking(request({ id: "c", method: "confirm", title: "Which plan?" }));
      const answered = { ...messages, items: messages!.items.map((item) => (item.id === "ask" ? { ...item, answerRows: [{ label: "Plan", value: "Pro" }, { label: "Reason", value: "More room" }] } : item)) };
      await page.click('[data-row="one"]');
      await page.until("the card is open", "document.querySelector('[data-card=one]:not(.is-opening) .msgs')");
      await page.evaluate(`(() => { const { source } = __picky; let state; source.subscribe("session/one", (next) => { state = next; })(); source.set("session/one", { ...state, session: { ...state.session, question: null, messages: ${JSON.stringify(answered)} } }); })()`);
      await page.until("one line", "document.querySelector('.q-bubble.is-closed .q-collapse')");
      ok((await page.evaluate("document.querySelector('.q-collapse').textContent") as string).includes("Pro \u00b7 More room"), "the answers on its line");
      same(await page.evaluate("document.querySelector('.q-answers')"), null);
      await page.click(".q-collapse");
      same(await page.evaluate("[...document.querySelectorAll('.q-answers > *')].map((node) => node.textContent)"), ["Plan", "Pro", "Reason", "More room"]);
    }],
    ["keys go to the open list first, then to what was sent before, and to an input method before both", async (page) => {
      // parity: P13-211
      await open(page, "transcript");
      await page.evaluate(`(() => { const items = ["cart.ts", "card.ts"].map((label) => ({ value: "@" + label, label })); const table = {
        "session.autocomplete.capabilities": () => ({ triggerCharacters: ["@"] }), "session.autocomplete.query": () => ({ generation: 1, prefix: "@ca", items }),
        "session.autocomplete.apply": ({ item }) => ({ lines: [item.value + " "], cursorLine: 0, cursorCol: 9 }) };
        __picky.source.answer = (name, args) => ({ ok: true, value: table[name]?.(args) ?? null }); })()`);
      await page.click('[data-row="one"]');
      await page.until("the card is open", "document.querySelector('[data-card=one]:not(.is-opening) .msgs')");
      const words = (): Promise<string> => page.evaluate("document.querySelector('.composer-editor').value");
      const chosen = (): Promise<string | null> => page.evaluate("document.querySelector('.slash-row.is-selected .slash-name')?.textContent ?? null");
      const key = async (name: string, keyCode: number): Promise<void> => { await page.key(name, { keyCode }); await pause(50); };
      await page.click(".composer-editor");
      // The first arrow comes in the turn the list is drawn: it moves in the list for good, and nothing sets the list back a frame later.
      await page.evaluate(`(globalThis.__drawn = new Promise((resolve) => {
        new MutationObserver((_, observer) => {
          if (document.querySelectorAll('.slash-row').length !== 2) return;
          observer.disconnect();
          const first = document.querySelector('.slash-row.is-selected .slash-name')?.textContent ?? null;
          document.querySelector('.composer-editor').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
          resolve(first);
        }).observe(document.body, { childList: true, subtree: true });
      }), 1)`);
      await page.type("@ca");
      await page.until("the list", "document.querySelectorAll('.slash-row').length === 2");
      same(await page.evaluate("globalThis.__drawn"), "cart.ts");
      await pause(300);
      same([await chosen(), await words()], ["card.ts", "@ca"]);
      await key("ArrowUp", 38);
      same(await chosen(), "cart.ts");
      await key("ArrowDown", 40);
      same([await chosen(), await words()], ["card.ts", "@ca"]);
      await key("Escape", 27);
      same(await page.evaluate("[document.querySelector('.slash-row'), document.querySelector('[data-card=one]') !== null, document.querySelector('.composer-editor').value]"), [null, true, "@ca"]);
      await page.evaluate("document.querySelector('.composer-editor').select()");
      await page.type("@card");
      await page.until("the list again", "document.querySelectorAll('.slash-row').length === 2");
      await key("Tab", 9);
      await page.until("Tab takes the row", "document.querySelector('.composer-editor').value === '@cart.ts '");
      // Without a list Up brings back what was sent; not while a syllable is composed, whose candidates it walks through.
      await page.evaluate("document.querySelector('.composer-editor').select()");
      await page.key("Backspace", { keyCode: 8 });
      await page.send("Input.imeSetComposition", { text: "\uac00", selectionStart: 1, selectionEnd: 1 });
      await key("ArrowUp", 229);
      same(await words(), "\uac00");
      await page.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
      await page.until("nothing is left of it", "document.querySelector('.composer-editor').value === ''");
      await key("ArrowUp", 38);
      ok((await words()).length > 0, "what was sent before");
    }],
    ["nothing of what is done here is sent anywhere", async (page) => {
      // parity: P19-157
      const asked: string[] = [];
      const stop = page.listen((method: string, params: { request?: { url: string }; url?: string }) => {
        if (method === "Network.requestWillBeSent") asked.push(params.request!.url);
        if (method === "Network.webSocketCreated") asked.push(params.url!);
      });
      await page.send("Network.enable");
      try {
        await open(page);
        await hoverDock(page);
        await page.click('[data-row="one"]');
        await page.until("the card is open", "document.querySelector('[data-card=one]:not(.is-opening) .msgs')");
        await page.click(".composer-editor");
        await page.type("Words");
        await page.key("Enter", { keyCode: 13, text: "\r" });
        await page.click(".hud-card-close");
        await pause(500);
      } finally {
        stop();
        await page.send("Network.disable");
      }
      ok(asked.length > 0, "the page's own files are seen");
      same(asked.filter((url) => !url.startsWith(`${site.origin}/`) && !/^(?:data|blob):/.test(url)), []);
    }],
  ]);
} finally {
  await site.close();
}
