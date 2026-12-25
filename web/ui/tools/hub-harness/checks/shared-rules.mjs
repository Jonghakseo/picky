/** What every page of the Hub has in common: folds, motion, rows that wrap, and motion. */
import assert from "node:assert/strict";

const GALLERY = { scene: "gallery", lang: "en" };
const still = (page, value) => page.send("Emulation.setEmulatedMedia", { features: value ? [{ name: "prefers-reduced-motion", value }] : [] });

export default (check) => {
  // parity: P20-108, P20-109, P20-110
  check("shared: a fold's whole row is one button that a screen reader hears open and close, and it opens at once", GALLERY, async (page) => {
    const look = await page.evaluate("(() => { const label = $('.hb-disclosure-label'); const [mark, words] = label.children; return { height: label.offsetHeight, gap: getComputedStyle(label).columnGap, fills: label.offsetWidth === label.parentElement.clientWidth - 32, stops: label.parentElement.querySelectorAll('button').length, hidden: mark.getAttribute('aria-hidden'), size: mark.getBoundingClientRect().width, words: words.textContent }; })()");
    assert.deepEqual([look.height, look.gap, look.fills, look.stops, look.hidden], [32, "8px", true, 1, "true"]);
    const at = await page.evaluate("(() => { const { right, y, height } = box('.hb-disclosure-label'); $('.hb-disclosure-label').scrollIntoView({ block: 'center' }); const moved = box('.hb-disclosure-label'); return { x: right - 12, y: moved.y + height / 2 }; })()");
    await page.mouse("mouseMoved", at);
    await page.settle();
    assert.equal(await page.evaluate("css('.hb-disclosure-label', 'filter')"), "brightness(1.08)");
    // Far from the mark, at the end of the row.
    await page.click(at);
    const open = await page.evaluate("({ expanded: $('.hb-disclosure-label').getAttribute('aria-expanded'), names: $('.hb-disclosure-label').getAttribute('aria-controls') === $('.hb-disclosure-content').id, moves: $('.hb-disclosure-content').getAnimations().length, fills: $('.hb-disclosure-content').offsetWidth === $('.hb-disclosure-label').offsetWidth, align: css('.hb-disclosure-content', 'text-align') })");
    assert.deepEqual(open, { expanded: "true", names: true, moves: 0, fills: true, align: "start" });
    await page.evaluate("$('.hb-disclosure-label').focus()");
    await page.key("Enter", { text: "\r" });
    assert.deepEqual(await page.evaluate("[$('.hb-disclosure-label').getAttribute('aria-expanded'), $('.hb-disclosure-content')]"), ["false", null]);
  });

  // parity: P10-221, P12-156
  check("shared: hover takes 0.15 s and a dialog 0.26 s, and with Reduce Motion nothing moves", GALLERY, async (page) => {
    const times = async () => {
      const button = await page.evaluate("css('#button-secondary', 'transition-duration')");
      await page.press("$('#open-dialog')");
      const dialog = await page.evaluate("[css('.hb-dialog', 'animation-duration'), css('.hb-backdrop', 'animation-duration'), css('.hb-dialog', 'animation-timing-function')]");
      await page.key("Escape");
      const start = await page.evaluate("performance.now()");
      await page.until("the dialog has left", "!document.querySelector('.hb-dialog')");
      return { button, dialog, left: await page.evaluate(`performance.now() - ${start}`) };
    };
    const moving = await times();
    assert.ok(new Set(moving.button.split(", ")).has("0.15s"), moving.button);
    // A spring with a response of 0.26 s stands still after 0.318 s; it goes a little past its end on the way.
    assert.deepEqual(moving.dialog.slice(0, 2), ["0.318s", "0.318s"]);
    const curve = [...moving.dialog[2].matchAll(/(?:^linear\(|, )(-?[\d.]+)/g)].map(([, value]) => Number(value));
    assert.deepEqual([moving.dialog[2].startsWith("linear("), curve.length, curve[0], curve.at(-1), Math.max(...curve)], [true, 25, 0, 1, 1.0015]);
    await still(page, "reduce");
    try {
      const calm = await times();
      assert.deepEqual([new Set(calm.button.split(", ")), calm.dialog.slice(0, 2)], [new Set(["0s"]), ["0s", "0s"]]);
      // Nothing shrinks or slides under a press either.
      const at = await page.centre("#button-secondary");
      const before = await page.evaluate("box('#button-secondary')");
      await page.mouse("mouseMoved", at);
      await page.mouse("mousePressed", at);
      assert.deepEqual([await page.evaluate("box('#button-secondary')"), await page.evaluate("$('#button-secondary').getAnimations().length")], [before, 0]);
      await page.mouse("mouseReleased", at);
    } finally {
      await still(page);
    }
  });

  for (const lang of ["en", "ko"]) {
    // parity: P11-323
    check(`shared: chips and buttons go to the next line whole, and no word is cut, in ${lang}`, { scene: "hub", page: "plugins", lang, scale: "1.3" }, async (page) => {
      await page.evaluate("$('.hb-chips').style.width = '120px'");
      await page.settle();
      const rows = await page.evaluate("[...$('.hb-chips').children].map((node) => { const { y, right, height } = node.getBoundingClientRect(); return { y: Math.round(y), over: Math.round(right - node.parentElement.getBoundingClientRect().right), height, isCut: node.scrollWidth > node.clientWidth + 1, line: node.getClientRects().length }; })");
      assert.ok(rows.length > 1 && new Set(rows.map(({ y }) => y)).size > 1, `they need two lines: ${JSON.stringify(rows)}`);
      assert.deepEqual(rows.filter(({ over, isCut, line }) => over > 0 || isCut || line !== 1), []);
      assert.equal(new Set(rows.map(({ height }) => Math.round(height))).size, 1);
    }, { size: [760, 900] });

    // parity: P11-323
    check(`shared: a card's buttons go to the next line whole, in ${lang}`, { scene: "hub", page: "integrations", state: "full", lang, scale: "1.3" }, async (page) => {
      await page.until("the cards", "document.querySelector('[data-connector=google] .hi-card-buttons')");
      const row = "document.querySelector('[data-connector=google] .hi-card-buttons')";
      await page.evaluate(`${row}.style.width = Math.ceil(Math.max(...[...${row}.children].map((node) => node.getBoundingClientRect().width))) + 'px'`);
      await page.settle();
      const buttons = await page.evaluate(`[...${row}.children].map((node) => { const [box, own] = [${row}.getBoundingClientRect(), node.getBoundingClientRect()]; return { y: Math.round(own.y), over: Math.round(own.right - box.right), isCut: node.scrollWidth > node.clientWidth + 1, height: Math.round(own.height) }; })`);
      assert.ok(buttons.length >= 2 && new Set(buttons.map(({ y }) => y)).size > 1, JSON.stringify(buttons));
      assert.deepEqual(buttons.filter(({ over, isCut }) => over > 0 || isCut), []);
      assert.equal(new Set(buttons.map(({ height }) => height)).size, 1);
    }, { size: [760, 900] });
  }
};
