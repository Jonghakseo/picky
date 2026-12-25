/** Shared components against the Mac's own numbers, and dialogs that keep what is in them. */
import assert from "node:assert/strict";

const GALLERY = { scene: "gallery", lang: "en" };

export default (check) => {
  check("components: a dialog is made once, and keeps what was typed until it has left", GALLERY, async (page) => {
    await page.press("$('#open-memo')");
    await page.type("half a thought");
    await page.key("Escape");
    await page.settle();
    // It is still on its way out.
    assert.deepEqual(await page.evaluate("[$('#memo').value, $('.hb-modal').hasAttribute('data-leaving'), $('.hb-modal-page').inert]"), ["half a thought", true, true]);
    await page.until("the dialog has left", "!document.querySelector('.hb-dialog')");
    await page.settle();
    assert.deepEqual(await page.evaluate("[asked('press'), focused(), $('.hb-modal-page').inert]"), [[["made"]], "open-memo", false]);
  });

  check("components: a dialog starts on the control that asks for it, and else on its close button", GALLERY, async (page) => {
    await page.press("$('#open-memo')");
    assert.equal(await page.evaluate("focused()"), "memo");
    await page.key("Escape");
    await page.until("the dialog has left", "!document.querySelector('.hb-dialog')");
    await page.press("$('#open-tall')");
    assert.equal(await page.evaluate("focused()"), "Close");
  });

  // The heights are NSHostingView's for `Text` in the system font, regular and semibold, Latin and Korean.
  check("components: a line is as high as SwiftUI's at every type size and text size", GALLERY, async (page) => {
    const mac = { 9: 11, 10: 13, 11: 14, 11.7: 14, 12: 15, 13: 16, 14: 17, 14.3: 18, 15: 19, 15.6: 19, 16: 19, 16.9: 20, 18: 21, 18.2: 22, 20: 24, 20.8: 25, 22: 26, 22.1: 26, 23.4: 28, 24: 28, 26: 30, 28: 33, 31.2: 37 };
    const page_ = await page.evaluate(`(() => { const node = document.createElement("div"); node.textContent = "Agp"; $(".gallery").append(node); return Object.fromEntries(${JSON.stringify(Object.keys(mac))}.map((size) => { node.style.cssText = "--hb-size: " + size + "px; font-size: var(--hb-size); line-height: var(--hb-line)"; return [size, node.getBoundingClientRect().height]; })); })()`);
    assert.deepEqual(page_, Object.fromEntries(Object.entries(mac)));
  });

  for (const scale of ["1", "1.3"]) {
    check(`components: icons follow the text size, their frames do not, at ${scale}`, { ...GALLERY, scale }, async (page) => {
      const [button, icon, glyph, mark] = await page.evaluate("[box('.hb-glyph-button').height, box('.hb-button svg').height, box('.hb-glyph-button svg').height, box('.hb-empty-mark').height]");
      assert.deepEqual([button, mark], [32, 52]);
      for (const [size, drawn] of [[14, icon], [12, glyph]]) assert.ok(Math.abs(drawn - size * Number(scale)) < 0.1, `${drawn} for ${size}`);
    });
  }

  check("components: an icon that outgrows its frame stays in the middle of it", { scene: "hub", lang: "en", plain: "all", scale: "1.3" }, async (page) => {
    const off = await page.evaluate("[...document.querySelectorAll('.hb-nav-icon, .hb-footer-icon')].map((frame) => { const [out, icon] = [frame, frame.firstElementChild].map((node) => node.getBoundingClientRect()); return Math.max(Math.abs(out.x + out.width / 2 - icon.x - icon.width / 2), Math.abs(out.y + out.height / 2 - icon.y - icon.height / 2)); })");
    assert.ok(off.length > 12 && Math.max(...off) < 0.6, JSON.stringify(off));
  });

  check("components: a section's symbol is as large as the Mac's, and its link stands 4 points above the title's foot", GALLERY, async (page) => {
    const [head, title, link, ink] = await page.evaluate("[box('.hb-section-heading'), box('.hb-section-heading h2'), box('.hb-section-heading .hb-link'), (() => { const all = [...document.querySelectorAll('.hb-section-heading svg path')].map((node) => node.getBoundingClientRect()); return { top: Math.min(...all.map(({ top }) => top)), bottom: Math.max(...all.map(({ bottom }) => bottom)) }; })()]");
    // A frame of 31 points, 8 points, the title's 24.
    assert.deepEqual([title.y - head.y, title.height, title.bottom - link.bottom], [39, 24, 4]);
    // An open book is 24 points high in SF Symbols at 26 points semibold.
    assert.ok(ink.bottom - ink.top > 22 && ink.bottom - ink.top < 28, JSON.stringify(ink));
  });

  // parity: P10-212
  check("components: a popover stays inside the window", GALLERY, async (page) => {
    await page.press("$('#open-edge')");
    const [popover, button] = await page.evaluate("[box('.hb-popover'), box('#open-edge')]");
    assert.ok(popover.x >= 8 && popover.right <= 1020 - 8, JSON.stringify(popover));
    assert.ok(popover.bottom <= button.y || popover.y >= button.bottom || popover.right <= button.x, "it covers its button");
    await page.key("Escape");
    assert.deepEqual(await page.evaluate("[$('.hb-popover'), focused()]"), [null, "open-edge"]);
  });

  check("components: segments look like the Mac's own control, 24 points high at every text size", { ...GALLERY, scale: "1.3" }, async (page) => {
    const look = await page.evaluate("[box('.hb-segments').height, box('.hb-segment').width === box('.hb-segment', 1).width, css('.hb-segment[aria-checked=true]', 'background-color') === css('.hb-button-primary', 'background-color'), css('.hb-segment[aria-checked=true]', 'color'), box('.hb-segments').width < 200]");
    assert.deepEqual(look, [24, true, true, "rgb(255, 255, 255)", true]);
  });
};
