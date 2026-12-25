/** Popovers, pickers, switches and check boxes as the Mac's: `PickyInstantPopover`, `PickyNativeMenuPicker`, `PickyToggleStyles`. */
import assert from "node:assert/strict";

const POPOVERS = { scene: "popovers", lang: "en" };
const near = (one, other, by = 1) => Math.abs(one - other) <= by;
const set = (page, part) => page.evaluate(`(popovers.value = { ...popovers.value, ...${JSON.stringify(part)} }, 0)`).then(() => page.settle());
const places = (page, id) => page.evaluate(`[box('.hb-popover'), box('#${id}'), box('.hb-popover-arrow'), $('.hb-popover-arrow').dataset.side]`);
const middle = ({ x, y, width, height }) => [x + width / 2, y + height / 2];
const picker = (label) => `$('[role=combobox][aria-label="${label}"]')`;
/** The color a token has here. */
const token = (page, name) => page.evaluate(`(() => { const node = document.createElement("i"); node.style.color = "var(--${name})"; $('.hb').append(node); const { color } = getComputedStyle(node); node.remove(); return color; })()`);

export default (check) => {
  // parity: P19-133, P19-134
  check("popovers: one is there at once on its side with an arrow at its control, and on another side where there is no room", POPOVERS, async (page) => {
    const sides = { above: "bottom", below: "top", beside: "left", before: "right", "no-above": "top", "no-below": "bottom", "no-beside": "right", "no-before": "left" };
    for (const [id, side] of Object.entries(sides)) {
      // In the same task as the click, and nothing moves or fades.
      const atOnce = await page.evaluate(`(() => { $('#${id}').focus(); $('#${id}').click(); return new Promise((done) => requestAnimationFrame(() => { const node = $('.hb-popover'); done(node && [getComputedStyle(node).opacity, node.getAnimations().length]); })); })()`);
      assert.deepEqual(atOnce, ["1", 0], id);
      const [popover, button, arrow, stands] = await places(page, id);
      assert.equal(stands, side, id);
      const isUpright = side === "top" || side === "bottom";
      const [axis, tip, edge] = isUpright ? [0, side === "top" ? arrow.y : arrow.bottom, side === "top" ? button.bottom : button.y] : [1, side === "left" ? arrow.x : arrow.right, side === "left" ? button.right : button.x];
      assert.ok(near(middle(arrow)[axis], middle(button)[axis]) && near(tip, edge), `${id}: ${JSON.stringify([popover, button, arrow])}`);
      assert.ok(popover.x >= 8 && popover.y >= 8 && popover.right <= 1012 && popover.bottom <= 752, id);
      await page.key("Escape");
      assert.deepEqual(await page.evaluate("[$('.hb-popover'), $('.hb-popover-arrow'), focused()]"), [null, null, id]);
    }
    // In a corner the popover keeps inside, and only its arrow goes to the control.
    await page.press("$('#corner')");
    const [popover, button, arrow] = await places(page, "corner");
    assert.ok(near(popover.right, 1012) && near(arrow.x + arrow.width / 2, button.x + button.width / 2, 12), JSON.stringify([popover, button, arrow]));
  });

  // parity: P19-135, P19-136
  check("popovers: a click outside and a second click on the control close it, and it stays closed", POPOVERS, async (page) => {
    await page.press("$('#below')");
    await page.click({ x: 900, y: 600 });
    assert.equal(await page.evaluate("$('.hb-popover')"), null);
    await page.press("$('#below')");
    await page.press("$('#below')");
    await page.evaluate("new Promise((done) => setTimeout(done, 100))");
    assert.equal(await page.evaluate("$('.hb-popover')"), null);
    // Another control's click closes the first and opens its own.
    await page.press("$('#below')");
    await page.press("$('#before')");
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hb-popover')].map((node) => node.getAttribute('aria-label'))"), ["before"]);
  });

  // parity: P19-139
  check("popovers: one goes with its control", POPOVERS, async (page) => {
    await page.press("$('#gone')");
    await set(page, { isThere: false });
    assert.equal(await page.evaluate("$('.hb-popover')"), null);
    await page.press("$('#above')");
    await page.evaluate("$('#above').parentElement.style.display = 'none'");
    await page.until("a hidden control takes it along", "!$('.hb-popover')");
  });

  // parity: P19-139
  check("popovers: one closes when its page is left, and is not there on the way back", { scene: "hub", page: "calendar", lang: "en" }, async (page) => {
    await page.evaluate("changeCalendar(fullCalendar)");
    await page.settle();
    await page.press("$('.hc-chip')");
    assert.ok(await page.evaluate("Boolean($('.hb-popover'))"));
    await page.evaluate("harness.navigator.send({ type: 'show', page: 'guides' })");
    await page.settle();
    assert.equal(await page.evaluate("$('.hb-popover')"), null);
    await page.evaluate("harness.navigator.send({ type: 'show', page: 'calendar' })");
    await page.settle();
    assert.equal(await page.evaluate("$('.hb-popover')"), null);
  }, { size: [760, 760] });

  // parity: P19-137, P19-138, P19-136
  check("popovers: in a calendar the arrow is at the pointer, and one click goes from one item to the next", { scene: "hub", page: "calendar", lang: "en" }, async (page) => {
    await page.evaluate("changeCalendar(fullCalendar)");
    await page.settle();
    const title = () => page.evaluate("$('.hc-popover h3')?.textContent ?? null");
    const chip = await page.evaluate("($('.hc-chip').scrollIntoView({ block: 'center' }), box('.hc-chip'))");
    const at = { x: chip.x + 30, y: chip.y + 6 };
    await page.click(at);
    const first = await title();
    const [popover, arrow] = await page.evaluate("[box('.hb-popover'), box('.hb-popover-arrow')]");
    assert.ok(near(arrow.y + arrow.height / 2, at.y, 1.5) && near(arrow.x, at.x, 1.5), JSON.stringify([at, arrow, popover]));
    // The same item again: closed, and it stays so.
    await page.click(at);
    assert.equal(await title(), null);
    await page.click(at);
    assert.equal(await title(), first);
    // Another one that shows beside the popover.
    const other = await page.evaluate("(() => { const over = box('.hb-popover'); const node = [...document.querySelectorAll('.hc-chip')].slice(1).map((chip) => chip.getBoundingClientRect()).find(({ x, y, height }) => y + height < innerHeight && y > 0 && (x + 10 < over.x || y > over.bottom || y + height < over.y)); return node && { x: node.x + 8, y: node.y + node.height / 2 }; })()");
    await page.click(other);
    const second = await title();
    assert.ok(second !== null && second !== first, String([first, second]));
    await page.key("Escape");
    // From the keyboard there is no spot: the arrow is at the item itself.
    await page.evaluate("$('.hc-chip').focus()");
    await page.key("Enter", { text: "\r" });
    const [item, pointing] = await page.evaluate("[box('.hc-chip'), box('.hb-popover-arrow')]");
    assert.ok(near(pointing.y + pointing.height / 2, item.y + item.height / 2, 1.5) || near(pointing.x + pointing.width / 2, item.x + item.width / 2, 1.5), JSON.stringify([item, pointing]));
  }, { size: [760, 760] });

  // parity: P19-141
  check("popovers: what changes inside one moves it only when its size does", POPOVERS, async (page) => {
    await page.press("$('#above')");
    const before = await page.evaluate("[box('.hb-popover'), box('.hb-popover .row', 1)]");
    await set(page, { rows: ["three", "one", "two"] });
    assert.deepEqual(await page.evaluate("[box('.hb-popover'), box('.hb-popover .row', 1)]"), before);
    await set(page, { rows: ["one", "two", "three", "four"] });
    const [popover, button] = await places(page, "above");
    assert.ok(near(popover.bottom, before[0].bottom) && near(popover.height, before[0].height + 24) && popover.bottom <= button.y);
  });

  for (const theme of ["light", "dark"]) {
    // parity: P19-142
    check(`popovers: the surface is nearly solid, arrow and all, in ${theme}`, { ...POPOVERS, theme }, async (page) => {
      await page.press("$('#below')");
      const [fill, blur, arrow] = await page.evaluate("[css('.hb-popover', 'background-color'), css('.hb-popover', 'backdrop-filter'), getComputedStyle($('.hb-popover-arrow'), '::after').backgroundColor]");
      assert.deepEqual([fill, arrow], Array(2).fill(await token(page, "ds-color-dock-shell-scrim")));
      assert.match(fill, /, 0\.94\)$/);
      assert.match(blur, /^blur/);
    });
  }

  // parity: P19-143
  check("popovers: the content has the text size, the language and the direction of its control", { ...POPOVERS, lang: "ko", scale: "1.3" }, async (page) => {
    await page.evaluate("$('#below').parentElement.dir = 'rtl'");
    await page.press("$('#below')");
    assert.deepEqual(await page.evaluate("[css('.hb-popover .hb-caption', 'font-size'), $('.hb-popover').textContent.endsWith('닫기'), css('.hb-popover', 'direction')]"), ["15.6px", true, "rtl"]);
    await page.key("Escape");
    // One that is off opens nothing.
    await page.evaluate("$('#below').parentElement.inert = true");
    await page.press("$('#below')");
    assert.equal(await page.evaluate("$('.hb-popover')"), null);
  });

  // parity: P19-145, P19-146, P19-151
  check("pickers: the quiet control has the Mac's measures, and each state its fill", POPOVERS, async (page) => {
    const look = `(() => { const node = ${picker("Off")}; const { x, right, height } = node.getBoundingClientRect(); const [title, mark] = [...node.children].map((part) => part.getBoundingClientRect()); return [height, getComputedStyle(node).borderTopLeftRadius, title.x - x, right - mark.x - mark.width / 2, [mark.width, mark.height]]; })()`;
    assert.deepEqual(await page.evaluate(look), [30, "8px", 8, 12, [8, 4]]);
    const fill = () => page.evaluate(`getComputedStyle(${picker("Stored")}).backgroundColor`);
    const [canvas, highlight] = [await token(page, "picky-hub-color-canvas"), await token(page, "picky-hub-color-nav-highlight")];
    assert.equal(await fill(), canvas);
    await page.mouse("mouseMoved", await page.centre('[role=combobox][aria-label="Stored"]'));
    await page.settle();
    assert.equal(await fill(), highlight);
    assert.deepEqual(await page.evaluate(`[getComputedStyle(${picker("Off")}).backgroundColor, getComputedStyle(${picker("Off")}).color]`), [highlight, await token(page, "picky-hub-color-text-tertiary")]);
    await page.evaluate(`${picker("Stored")}.focus()`);
    await page.key("Shift", { keyCode: 16 });
    await page.tab();
    await page.tab(true);
    assert.deepEqual(await page.evaluate(`(({ outlineStyle, outlineWidth, borderTopLeftRadius }) => [document.activeElement.getAttribute("aria-label"), outlineStyle, outlineWidth, borderTopLeftRadius])(getComputedStyle(document.activeElement))`), ["Stored", "solid", "3px", "8px"]);
  });

  // parity: P19-145
  check("pickers: they grow with the text", { ...POPOVERS, scale: "1.3" }, async (page) => {
    const [height, size, mark] = await page.evaluate(`[${picker("Off")}.offsetHeight, getComputedStyle(${picker("Off")}).fontSize, ${picker("Off")}.lastElementChild.getBoundingClientRect().width]`);
    assert.deepEqual([height, size, Math.round(mark * 10) / 10], [39, "16.9px", 10.4]);
  });

  // parity: P19-147
  check("pickers: with more contrast the line is stronger", POPOVERS, async (page) => {
    const line = () => page.evaluate(`getComputedStyle(${picker("Stored")}).boxShadow`);
    assert.ok((await line()).startsWith(await token(page, "picky-hub-color-border")));
    await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-contrast", value: "more" }] });
    try {
      assert.ok((await line()).startsWith(await token(page, "picky-hub-color-text-tertiary")), await line());
    } finally {
      await page.send("Emulation.setEmulatedMedia", { features: [] });
    }
  });

  // parity: P19-144, P19-148, P19-149, P19-150
  check("pickers: a value that is not in the list stays as it is, equal names are two rows, and a cut title is its tooltip", POPOVERS, async (page) => {
    const tip = async () => { await page.mouse("mouseMoved", { x: 900, y: 700 }); await page.mouse("mouseMoved", await page.centre('[role=combobox][aria-label="Stored"]')); await page.settle(); return page.evaluate(`${picker("Stored")}.title`); };
    assert.deepEqual([await page.evaluate(`${picker("Stored")}.textContent`), await page.evaluate("$('#asked').textContent"), await page.evaluate(`${picker("Empty")}.disabled`), await tip()], ["", "0", true, ""]);
    await page.press(picker("Stored"));
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hb-menu-row')].map((node) => [node.textContent, node.getAttribute('aria-selected')])"), [["Same name", "false"], ["Same name", "false"], ["A title that is much longer than its control", "false"]]);
    await page.key("Escape");
    assert.equal(await page.evaluate("$('#asked').textContent"), "0");
    await page.press(picker("Stored"));
    await page.press("$('.hb-menu-row', 1)");
    assert.deepEqual([await page.evaluate("$('#asked').textContent"), await tip()], ["1", ""]);
    await page.press(picker("Stored"));
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hb-menu-row')].map((node) => [node.getAttribute('aria-selected'), Boolean(node.querySelector('svg'))])"), [["false", false], ["true", true], ["false", false]]);
    // Typed letters and arrows find a row, Return takes it.
    await page.key("a", { text: "a" });
    await page.key("Enter", { text: "\r" });
    assert.deepEqual([await page.evaluate("[$('.hb-menu'), $('#asked').textContent]"), await tip()], [[null, "2"], "A title that is much longer than its control"]);
  });

  // parity: P19-152
  check("pickers: a list full of them holds no rows until one is opened", POPOVERS, async (page) => {
    await set(page, { pickers: 150 });
    assert.deepEqual(await page.evaluate("[document.querySelectorAll('#many [role=combobox]').length, document.querySelectorAll('.hb-menu-row').length, $('#many').querySelectorAll('*').length < 150 * 8]"), [150, 0, true]);
    const slowest = await page.evaluate("new Promise((done) => { const box = $('#many'); let [last, worst, step] = [performance.now(), 0, 0]; const next = () => { const now = performance.now(); worst = Math.max(worst, now - last); last = now; box.scrollTop += 90; if (++step < 40) requestAnimationFrame(next); else done([worst, box.scrollTop, document.querySelectorAll('.hb-menu-row').length]); }; requestAnimationFrame(next); })");
    assert.ok(slowest[1] > 3000 && slowest[2] === 0, String(slowest));
    await page.press(picker("Model 140"));
    assert.equal(await page.evaluate("document.querySelectorAll('.hb-menu-row').length"), 200);
  });

  // parity: P21-229, P21-230, P21-231
  check("switches and check boxes: the Mac's sizes, places and colors", POPOVERS, async (page) => {
    const knob = `(node) => { const [track, own] = [node, node.firstElementChild].map((part) => part.getBoundingClientRect()); return [track.width, track.height, own.width, own.height, own.x - track.x, track.right - own.right, getComputedStyle(node.firstElementChild).backgroundColor, getComputedStyle(node).opacity]; }`;
    await page.until("the knob is there", "$('[role=switch]').getAnimations({ subtree: true }).length === 0");
    // 1.65 times as wide as it is high, rounded; 2 points from the edge it is at.
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[role=switch]')].map(${knob})`), [[54, 24, 33, 20, 19, 2, "rgb(255, 255, 255)", "1"], [44, 20, 26, 16, 2, 16, "rgb(255, 255, 255)", "1"], [36, 16, 20, 12, 14, 2, "rgb(255, 255, 255)", "0.5"]]);
    assert.deepEqual(await page.evaluate("[css('[role=switch] > span', 'transition-duration'), css('[role=switch] > span', 'transition-timing-function')]"), ["0.16s", "ease-out"]);
    const fill = (selector) => page.evaluate(`css(${JSON.stringify(selector)}, 'background-color')`);
    assert.deepEqual([await fill("[role=switch]"), await fill("[role=switch][aria-label=Small]"), await fill(".hb-checkbox-box")], [await token(page, "picky-hub-color-action"), await token(page, "picky-hub-color-border"), await token(page, "picky-hub-color-action")]);
    assert.deepEqual(await page.evaluate("[box('.hb-checkbox-box').width, box('.hb-checkbox-box').height, css('.hb-checkbox-box', 'border-top-left-radius'), css('.hb-checkbox-box', 'border-top-width', 1), box('.hb-checkbox > :last-child').x - box('.hb-checkbox-box').right]"), [16, 16, "4px", "1px", 6]);
    // The words toggle it too.
    await page.press("$('.hb-checkbox > :last-child')");
    assert.equal(await page.evaluate("$('.hb-checkbox').getAttribute('aria-checked')"), "false");
    // A theme that changes while it is shown.
    await page.press("$('.hb-checkbox')");
    const before = await fill("[role=switch]");
    await page.evaluate("document.documentElement.style.setProperty('--picky-hub-color-action', 'rgb(1, 2, 3)')");
    await page.evaluate("new Promise((done) => setTimeout(done, 200))");
    assert.deepEqual([await fill("[role=switch]"), before === "rgb(1, 2, 3)"], ["rgb(1, 2, 3)", false]);
  });

  // parity: P21-228
  check("switches: one that is on keeps its color when its window is no longer in front", POPOVERS, async (page) => {
    const fill = () => page.evaluate("[css('[role=switch]', 'background-color'), css('[role=switch]', 'opacity'), css('.hb-checkbox-box', 'background-color')]");
    await page.press("$('[role=switch]')");
    await page.press("$('[role=switch]')");
    await page.evaluate("new Promise((done) => setTimeout(done, 250))");
    const before = await fill();
    // What a page hears of it, and what it loses: the focus in it.
    await page.evaluate("(document.activeElement.blur(), window.dispatchEvent(new Event('blur')))");
    await page.evaluate("new Promise((done) => setTimeout(done, 250))");
    assert.deepEqual(await fill(), before);
    assert.equal(before[0], await token(page, "picky-hub-color-action"));
  });

  // parity: P21-229
  check("switches: with Reduce Motion the knob is at its end at once", POPOVERS, async (page) => {
    await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    try {
      assert.ok(await page.evaluate("(() => { $('[role=switch]').click(); return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => { const node = $('[role=switch]'); done(node.firstElementChild.getBoundingClientRect().x - node.getBoundingClientRect().x < 2.5); }))); })()"));
    } finally {
      await page.send("Emulation.setEmulatedMedia", { features: [] });
    }
  });

  // parity: P21-232
  check("switches and check boxes: a screen reader hears what they are, their name and their state", POPOVERS, async (page) => {
    await page.send("Accessibility.enable");
    const { nodes } = await page.send("Accessibility.getFullAXTree");
    const heard = nodes.filter(({ role }) => ["switch", "checkbox"].includes(role?.value)).map(({ role, name, properties }) => [role.value, name.value, properties.find(({ name: one }) => one === "checked")?.value.value]);
    assert.deepEqual(heard, [["switch", "Regular", "true"], ["switch", "Small", "false"], ["switch", "Mini", "true"], ["checkbox", "With its words", "true"], ["checkbox", "Unseen name", "false"]]);
  });
};
