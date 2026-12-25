/** The shared components a few pages need (gallery-parts.tsx), worked as a user would. */
import assert from "node:assert/strict";

const PARTS = { scene: "parts", lang: "en" };
const row = (title) => `[...document.querySelectorAll('.hb-menu-row')].find((node) => node.textContent === ${JSON.stringify(title)})`;
const active = "[...document.querySelectorAll('.hb-menu-row[data-active]')].at(-1)?.textContent";
const NEAR = (one, other) => Math.abs(one - other) < 1;

export default (check) => {
  // parity: P11-164
  check("parts: a popover opens under, over or beside its control, and always inside the window", PARTS, async (page) => {
    const open = async (id) => {
      await page.press(`$('#${id}')`);
      const boxes = await page.evaluate(`[box('.hb-popover'), box('#${id}')]`);
      await page.key("Escape");
      assert.deepEqual(await page.evaluate("[$('.hb-popover'), focused()]"), [null, id]);
      return boxes;
    };
    // Its button is brought to the middle of the window first, where both sides have room.
    let [popover, button] = await open("below");
    assert.ok(NEAR(popover.y, button.bottom + 8) && NEAR(popover.x + popover.width / 2, Math.max(8 + popover.width / 2, button.x + button.width / 2)), JSON.stringify([popover, button]));
    [popover, button] = await open("below-end");
    assert.ok(NEAR(popover.y, button.bottom + 8) && NEAR(popover.right, button.right), JSON.stringify([popover, button]));
    [popover, button] = await open("beside");
    assert.ok(NEAR(popover.x, button.right + 8) && popover.y >= 8, JSON.stringify([popover, button]));
    [popover, button] = await open("above");
    // The row is at the top of the page, so the one that belongs above goes under it.
    assert.ok(NEAR(popover.y, button.bottom + 8), JSON.stringify([popover, button]));
    await page.press("$('#below')");
    await page.click({ x: 900, y: 700 });
    assert.equal(await page.evaluate("$('.hb-popover')"), null);
    await page.press("$('#below')");
    await page.press("$('#below')");
    assert.equal(await page.evaluate("$('.hb-popover')"), null);
    await page.press("$('#below')");
    await page.evaluate("$('.gallery').scrollTop = 40");
    await page.until("a scroll closes it", "!$('.hb-popover')");
  });

  // parity: P11-083
  check("parts: a menu is as wide as its words, and its submenu opens beside the row", PARTS, async (page) => {
    await page.press("$('#menu-button')");
    const [menu, wide] = await page.evaluate("[box('.hb-menu'), Math.max(...[...document.querySelectorAll('.hb-menu-row')].map((node) => node.scrollWidth))]");
    assert.ok(menu.width < 220 && menu.width >= wide, JSON.stringify([menu, wide]));
    assert.deepEqual(await page.evaluate("[$('.hb-menu-heading').textContent, document.querySelectorAll('.hb-menu-row svg').length, Boolean($('.hb-menu-divider'))]"), ["Meeting", 4, true]);
    await page.mouse("mouseMoved", await page.evaluate(`(() => { const { x, y, width, height } = ${row("Speakers")}.getBoundingClientRect(); return { x: x + width / 2, y: y + height / 2 }; })()`));
    await page.until("the submenu shows", "document.querySelectorAll('.hb-menu').length === 2");
    const [sub, parent] = await page.evaluate("[box('.hb-menu', 1), box('.hb-menu')]");
    assert.ok(sub.x >= parent.right - 6 && sub.right <= 1012, JSON.stringify([sub, parent]));
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[role=menuitemradio]')].map((node) => [node.textContent, node.getAttribute('aria-checked'), Boolean(node.querySelector('svg'))])"), [["Automatic", "false", false], ["Two speakers in one room", "true", true]]);
    await page.press(row("Two speakers in one room"));
    assert.deepEqual(await page.evaluate("[$('.hb-menu'), asked('press'), focused()]"), [null, [["two"]], "menu-button"]);
  });

  check("parts: a menu works with the keyboard alone, submenu and all", PARTS, async (page) => {
    await page.evaluate("$('#menu-button').focus()");
    await page.key("Enter", { text: "\r" });
    await page.key("ArrowDown");
    await page.key("ArrowDown");
    assert.equal(await page.evaluate(active), "Speakers");
    await page.key("ArrowRight");
    assert.equal(await page.evaluate(active), "Automatic");
    await page.key("ArrowLeft");
    assert.deepEqual(await page.evaluate(`[document.querySelectorAll('.hb-menu').length, ${active}]`), [1, "Speakers"]);
    await page.key("d", { text: "d" });
    assert.equal(await page.evaluate(active), "Delete");
    await page.key("Escape");
    assert.deepEqual(await page.evaluate("[$('.hb-menu'), focused(), asked('press')]"), [null, "menu-button", []]);
  });

  // parity: P11-041
  check("parts: a right click opens the menu at the pointer, and inside the window", PARTS, async (page) => {
    const right = async (at) => {
      for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, ...at, button: "right", clickCount: 1 });
      await page.settle();
    };
    const at = await page.centre("#context");
    await right(at);
    const menu = await page.evaluate("box('.hb-menu')");
    assert.ok(NEAR(menu.x, at.x) && NEAR(menu.y, at.y), JSON.stringify([menu, at]));
    await page.press(row("Not now"));
    assert.deepEqual(await page.evaluate("[Boolean($('.hb-menu')), asked('press')]"), [true, []]);
    await page.key("Tab", { keyCode: 9 });
    assert.equal(await page.evaluate("$('.hb-menu')"), null);
    await page.evaluate("$('#context').dispatchEvent(new MouseEvent('contextmenu', { clientX: innerWidth - 3, clientY: innerHeight - 3, bubbles: true, cancelable: true }))");
    await page.settle();
    const corner = await page.evaluate("box('.hb-menu')");
    assert.ok(corner.right <= 1012 && corner.bottom <= 752, JSON.stringify(corner));
  });

  // parity: P11-164
  check("parts: a segment that is off cannot be chosen, by pointer or key", PARTS, async (page) => {
    await page.press("$('.hb-segments-large .hb-segment', 2)");
    assert.equal(await page.evaluate("$('.hb-segments-large [aria-checked=true]').textContent"), "Ask");
    await page.press("$('.hb-segments-large .hb-segment', 1)");
    await page.key("ArrowRight", { keyCode: 39 });
    assert.deepEqual(await page.evaluate("[$('.hb-segments-large [aria-checked=true]').textContent, box('.hb-segments-large').height, css('.hb-segments-large [aria-checked=true]', 'font-weight'), css('.hb-segments-large .hb-segment:disabled', 'opacity')]"), ["Ask", 32, "600", "0.55"]);
  });

  check("parts: radio rows and chips say which is chosen, and only the chosen one shows what it needs", PARTS, async (page) => {
    await page.press("$('.hb-radio-plain [role=radio]', 1)");
    assert.deepEqual(await page.evaluate("[[...document.querySelectorAll('.hb-radio-plain [role=radio]')].map((node) => node.getAttribute('aria-checked')), document.querySelectorAll('.hb-radio-plain .hb-radio-more').length, document.querySelectorAll('.hb-radio-framed .hb-radio-more').length]"), [["false", "true", "false"], 1, 0]);
    await page.key("ArrowDown", { keyCode: 40 });
    assert.equal(await page.evaluate("$('.hb-radio-plain [aria-checked=true] .hb-radio-title').textContent"), "Never ask");
    await page.press("$('.hb-chip', 1)");
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hb-chip')].map((node) => node.getAttribute('aria-pressed'))"), ["false", "true", "false"]);
    // A picker as wide as its value.
    const before = await page.evaluate("box('.hb-picker-fitted').width");
    await page.pick("$('.hb-picker-fitted button')", "A much longer choice");
    assert.ok(await page.evaluate("box('.hb-picker-fitted').width") > before + 60);
  });

  // parity: P09-004
  check("parts: a field with a frame takes the focus wherever it is pressed, and wears the ring", PARTS, async (page) => {
    await page.press("$('.hb-framed svg')");
    assert.deepEqual(await page.evaluate("[focused(), css('.hb-framed', 'outline-style'), css('.hb-framed', 'outline-width'), box('.hb-framed').height]"), ["search", "solid", "3px", 32]);
    await page.type("abc");
    await page.key("Enter", { text: "\r" });
    await page.key("Escape");
    assert.deepEqual(await page.evaluate("[$('#search').value, $('.hb-framed .hb-badge').textContent, asked('press')]"), ["abc", "3", [["submit"], ["cancel"]]]);
  });

  check("parts: a secret is hidden until the eye is pressed", PARTS, async (page) => {
    await page.press("$('#hidden')");
    await page.type("hunter2");
    assert.equal(await page.evaluate("$('#hidden').type"), "password");
    await page.press("$('.hb-framed .hb-glyph-button')");
    assert.deepEqual(await page.evaluate("[$('#hidden').type, $('#hidden').value, $('.hb-framed .hb-glyph-button').title]"), ["text", "hunter2", "Hide value"]);
    await page.press("$('.hb-framed .hb-glyph-button')");
    assert.equal(await page.evaluate("$('#hidden').type"), "password");
  });

  // parity: P11-155, P12-152
  check("parts: a text area takes the cursor when asked, with its text selected", PARTS, async (page) => {
    await page.press("$('#focus-area')");
    await page.type("Daily");
    assert.equal(await page.evaluate("$('#lines').value"), "Daily");
    await page.press("$('#focus-area')");
    assert.deepEqual(await page.evaluate("[focused(), $('#lines').selectionStart, $('#lines').selectionEnd]"), ["lines", 0, 5]);
    // In a dialog too, where the close button would have it; and Return is the text's, not the dialog's.
    await page.press("$('#open-area')");
    await page.until("the box has the focus", "focused() === 'dialog-area'");
    await page.key("Enter", { text: "\r" });
    assert.deepEqual(await page.evaluate("[$('#dialog-area').value, asked('press')]"), ["Kept\n", []]);
  });

  check("parts: a text area in points grows between two heights at every text size", { ...PARTS, scale: "1.3" }, async (page) => {
    assert.equal(await page.evaluate("$('#points').offsetHeight"), 56 + 16);
    await page.press("$('#points')");
    for (let line = 0; line < 8; line += 1) await page.key("Enter", { text: "\r" });
    assert.deepEqual(await page.evaluate("[$('#points').offsetHeight, $('#points').value.length, asked('press')]"), [96 + 16, 8, []]);
  });

  // parity: P11-141
  check("parts: a month opens on its day, turns, and leaves out what cannot be picked", PARTS, async (page) => {
    await page.press("$('.hb-day-button')");
    const at = () => page.evaluate("document.activeElement.getAttribute('aria-label')");
    assert.equal(await at(), "Saturday, January 31, 2026");
    await page.press("$('.hb-month header button', 1)");
    assert.equal(await page.evaluate("$('.hb-month strong').textContent"), "February 2026");
    const day = (label) => `$('.hb-month-days [aria-label="${label}"]')`;
    await page.press(day("Friday, February 13, 2026"));
    assert.deepEqual(await page.evaluate("[Boolean($('.hb-month')), $('.hb-month-days [aria-disabled]').textContent]"), [true, "13"]);
    await page.evaluate("$('.hb-month-days [tabindex=\"0\"]').focus()");
    await page.key("ArrowUp", { keyCode: 38 });
    assert.equal(await at(), "Saturday, February 21, 2026");
    await page.key("Enter", { text: "\r" });
    assert.deepEqual(await page.evaluate("[$('.hb-month'), $('.hb-day-button').getAttribute('aria-label').includes('Feb 21')]"), [null, true]);
  });

  // parity: P09-104
  check("parts: a dropped file is handed over, and a dropped link is not", PARTS, async (page) => {
    const drop = (kind, fill, index = 0) => page.evaluate(`(() => { const data = new DataTransfer(); ${fill}; $('.hb-drop', ${index}).dispatchEvent(new DragEvent('${kind}', { dataTransfer: data, bubbles: true, cancelable: true })); })()`);
    const file = "data.items.add(new File(['x'], 'logins.csv'))";
    await drop("dragenter", file);
    await page.settle();
    assert.equal(await page.evaluate("$('.hb-drop').dataset.over"), "true");
    await drop("drop", file);
    await page.settle();
    assert.deepEqual(await page.evaluate("[$('.hb-drop').dataset.over ?? null, $('#file').textContent]"), [null, "logins.csv"]);
    await drop("drop", "data.setData('text/uri-list', 'https://example.com/a.json')", 1);
    await page.settle();
    assert.equal(await page.evaluate("$('#file').textContent"), "refused");
  });

  check("parts: a narrow row turns into a column, and a path loses its middle", PARTS, async (page) => {
    const [one, two] = await page.evaluate("[box('.hb-fit .hb-button'), box('.hb-fit .hb-button', 1)]");
    assert.equal(one.y, two.y);
    await page.press("$('#narrower')");
    await page.settle();
    const narrow = await page.evaluate("({ one: box('.hb-fit .hb-button'), two: box('.hb-fit .hb-button', 1), path: box('.hb-middle'), end: box('.hb-middle > :last-child'), lines: $('.hb-middle-lines').textContent, room: [$('.hb-middle-lines').clientHeight, parseFloat(css('.hb-middle-lines', 'line-height'))], title: $('.hb-middle').title })");
    assert.ok(narrow.two.y >= narrow.one.bottom && NEAR(narrow.one.x, narrow.two.x), JSON.stringify(narrow));
    assert.ok(narrow.path.width <= 180 && narrow.end.right <= narrow.path.right + 0.5);
    assert.match(narrow.lines, /^~\/Lib.*\u2026.*code 78$/);
    assert.ok(narrow.room[0] <= narrow.room[1] * 2 + 1 && narrow.title.endsWith("a-folder-with-a-long-name/index.ts"));
  });

  check("parts: a sentence counts each of its parts by itself", PARTS, async (page) => {
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('#counted p')].map((node) => node.textContent)"), ["1 Pickle on 1 active day so far", "3 Pickles on 1 active day so far", "2 Pickles on 5 active days so far"]);
  });

  check("parts: of a long list only what is near the view is drawn, to the end and after it shrinks", PARTS, async (page) => {
    assert.ok(await page.evaluate("document.querySelectorAll('.row').length") < 60);
    for (let step = 0; step < 6; step += 1) {
      await page.evaluate("$('#list').scrollTop = 1e6");
      await page.settle();
    }
    const [last, drawn] = await page.evaluate("[(() => { const rows = document.querySelectorAll('.row'); const end = rows[rows.length - 1]; return [end.textContent, Math.round(end.getBoundingClientRect().bottom - box('#list').bottom)]; })(), document.querySelectorAll('.row').length]");
    assert.deepEqual(last, ["Row 299", 0]);
    assert.ok(drawn < 60);
    await page.evaluate("$('#list-short').click()");
    await page.until("three rows are left", "document.querySelectorAll('.row').length === 3");
  });

  check("parts: an empty Markdown editor says what goes in it", { ...PARTS, editor: "" }, async (page) => {
    assert.equal(await page.evaluate("$('.cm-placeholder').textContent"), "Write the agenda");
    await page.type("a");
    assert.equal(await page.evaluate("$('.cm-placeholder')"), null);
  });
};
