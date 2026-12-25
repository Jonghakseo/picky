/** One behavior for every box to write in: `PickyIMETextView`, `PickyGrowingTextEditor`. Compositions are driven as an input method drives them. */
import assert from "node:assert/strict";

const BOXES = { scene: "boxes", lang: "en" };
const [ALT, CTRL, SHIFT] = [1, 2, 8];
const set = (page, part) => page.evaluate(`(boxes.value = { ...boxes.value, ...${JSON.stringify(part)} }, 0)`).then(() => page.settle());
const value = (page, id) => page.evaluate(`$('#${id}').value`);
const compose = (page, text) => page.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length }).then(() => page.settle());
const commit = (page, text) => page.send("Input.insertText", { text });
/** The Return an input method takes, and the line break it hands on when it did not need it. */
const taken = (page, modifiers = 0) => page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Process", code: "Enter", windowsVirtualKeyCode: 229, modifiers });
const handedOn = (page) => page.send("Input.dispatchKeyEvent", { type: "char", text: "\r", key: "Enter", code: "Enter" });
const wait = (page, ms = 120) => page.evaluate(`new Promise((done) => setTimeout(done, ${ms}))`);
const enter = (page, modifiers = 0) => page.key("Enter", { modifiers, ...(modifiers === 0 || modifiers === SHIFT ? { text: "\r" } : {}) });
const undo = (page, modifiers = CTRL) => page.key("z", { code: "KeyZ", modifiers });

export default (check) => {
  // parity: P13-203
  check("text box: a draft from outside waits for the end of a composition, and then what was typed stays", BOXES, async (page) => {
    await page.press("$('#one')");
    await compose(page, "\ud558");
    await set(page, { one: "From elsewhere" });
    assert.equal(await value(page, "one"), "\ud558");
    await compose(page, "\ud55c");
    await commit(page, "\ud55c");
    await wait(page);
    assert.deepEqual([await value(page, "one"), await page.evaluate("boxes.value.one")], ["\ud55c", "\ud55c"]);
    await set(page, { one: "From elsewhere" });
    assert.equal(await value(page, "one"), "From elsewhere");
  });

  // parity: P13-204
  check("text box: one Return ends a syllable and submits, and one that chooses a candidate does not", BOXES, async (page) => {
    const submits = () => page.evaluate("asked('submit').length");
    await page.press("$('#one')");
    // The input method hands the Return on as a line break ...
    await compose(page, "\ud55c\uae00");
    await taken(page);
    await commit(page, "\ud55c\uae00");
    await handedOn(page);
    await wait(page);
    assert.deepEqual([await submits(), await value(page, "one")], [1, "\ud55c\uae00"]);
    // ... also late, or as a key of its own: it is one press ...
    await compose(page, "\ub2e4");
    await taken(page);
    await commit(page, "\ub2e4");
    await wait(page, 40);
    await handedOn(page);
    await enter(page);
    await wait(page, 120);
    assert.deepEqual([await submits(), await value(page, "one")], [2, "\ud55c\uae00\ub2e4"]);
    // ... or keeps it.
    await compose(page, "\uac00");
    await taken(page);
    await commit(page, "\uac00");
    await wait(page);
    assert.deepEqual([await submits(), await value(page, "one")], [3, "\ud55c\uae00\ub2e4\uac00"]);
    // Kana become a word: the Return only chose it. The next one submits.
    await compose(page, "\u306b\u307b\u3093");
    await taken(page);
    await commit(page, "\u65e5\u672c");
    await wait(page);
    assert.equal(await submits(), 3);
    await enter(page);
    assert.deepEqual([await submits(), await value(page, "one")], [4, "\ud55c\uae00\ub2e4\uac00\u65e5\u672c"]);
    // Alt with it starts a line, as without an input method.
    await compose(page, "\ub098");
    await taken(page, ALT);
    await commit(page, "\ub098");
    await handedOn(page);
    await wait(page);
    assert.deepEqual([await submits(), (await value(page, "one")).endsWith("\ub098\n")], [4, true]);
  });

  // parity: P13-206, P13-207
  check("text box: Return submits a line and breaks a paragraph", BOXES, async (page) => {
    await page.press("$('#one')");
    await page.type("a");
    await enter(page, ALT);
    await enter(page, CTRL);
    assert.deepEqual([await value(page, "one"), await page.evaluate("asked('submit').length")], ["a\n", 0]);
    await enter(page, SHIFT);
    assert.deepEqual([await value(page, "one"), await page.evaluate("asked('submit').length")], ["a\n", 1]);
    // Without a submit of its own the key goes to the dialog, and not with Shift.
    await page.press("$('#two')");
    await enter(page, SHIFT);
    assert.deepEqual([await value(page, "two"), await page.evaluate("asked('around').length")], ["", 0]);
    await enter(page);
    assert.deepEqual(await page.evaluate("asked('around')"), [["Enter"]]);
    await page.press("$('#lines')");
    for (const modifiers of [0, SHIFT, ALT]) await enter(page, modifiers);
    assert.deepEqual([await value(page, "lines"), await page.evaluate("asked('lines').length")], ["\n\n\n", 0]);
    await enter(page, CTRL);
    assert.deepEqual([await value(page, "lines"), await page.evaluate("asked('lines').length")], ["\n\n\n", 1]);
    // While an input method composes, Ctrl+Return only ends the syllable.
    await compose(page, "\uac00");
    await taken(page, CTRL);
    await commit(page, "\uac00");
    await wait(page);
    assert.deepEqual([await value(page, "lines"), await page.evaluate("[asked('lines').length, asked('around').length]")], ["\n\n\n\uac00", [1, 1]]);
  });

  // parity: P13-208
  check("text box: Tab goes to the next control and back, and never into the text", BOXES, async (page) => {
    await page.press("$('#one')");
    await page.type("text");
    await page.tab();
    assert.equal(await page.evaluate("document.activeElement.id"), "two");
    await page.tab();
    await page.tab(true);
    await page.tab(true);
    await page.tab(true);
    assert.deepEqual([await page.evaluate("document.activeElement.id"), await value(page, "one"), await value(page, "two"), await value(page, "lines")], ["before", "text", "", ""]);
  });

  // parity: P13-214
  check("text box: each box has its own undo, and a replaced draft cannot come back", BOXES, async (page) => {
    await page.press("$('#one')");
    await page.type("one");
    await page.press("$('#two')");
    await page.type("two");
    await page.press("$('#one')");
    await undo(page);
    assert.deepEqual([await value(page, "one"), await value(page, "two"), await page.evaluate("boxes.value.one")], ["", "two", ""]);
    await undo(page);
    assert.deepEqual([await value(page, "one"), await value(page, "two")], ["", "two"]);
    await undo(page, CTRL + SHIFT);
    assert.equal(await value(page, "one"), "one");
    await set(page, { one: "Another draft" });
    await undo(page);
    assert.equal(await value(page, "one"), "Another draft");
    await undo(page, CTRL + SHIFT);
    assert.equal(await value(page, "one"), "Another draft");
    // Also as the browser's own menu asks for it.
    await page.type("!");
    await page.evaluate("$('#one').dispatchEvent(new InputEvent('beforeinput', { inputType: 'historyUndo', bubbles: true, cancelable: true }))");
    await page.settle();
    assert.equal(await value(page, "one"), "Another draft");
    // A syllable is one step, whatever letters it was made of.
    for (const part of ["\u3131", "\uac00", "\uac04"]) await compose(page, part);
    await commit(page, "\uac04");
    await wait(page);
    await undo(page);
    assert.equal(await value(page, "one"), "Another draft");
  });

  // parity: P13-215
  check("text box: only plain text goes in, and nothing corrects it", BOXES, async (page) => {
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('textarea')].map((node) => ['spellcheck', 'autocorrect', 'autocapitalize', 'autocomplete'].map((name) => node.getAttribute(name)).join())"), Array(4).fill("false,off,off,off"));
    await page.press("$('#one')");
    await page.evaluate("navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob(['<b>bold</b> <i>words</i>'], { type: 'text/html' }), 'text/plain': new Blob(['bold words -- \"quoted\"'], { type: 'text/plain' }) })])");
    await page.key("v", { modifiers: 4, commands: ["paste"] });
    assert.equal(await value(page, "one"), 'bold words -- "quoted"');
  });

  for (const scale of ["1", "1.3"]) {
    // parity: P13-216, P13-217, P13-222
    check(`text box: Hangul alone is as high as Latin, and the box grows from its least to its most lines, at ${scale}`, { ...BOXES, scale }, async (page) => {
      // 13 points: 16 a line, 17 points: 20.
      const line = scale === "1" ? 16 : 20;
      const height = () => page.evaluate("$('#one').getBoundingClientRect().height");
      const seen = [];
      for (const one of ["", "Latin", "\ud55c\uae00", "\ud55c\uae00 a"]) { await set(page, { one }); seen.push(await height()); }
      assert.deepEqual(seen, Array(4).fill(Math.max(32, line + 16)));
      const grown = [];
      for (const count of [2, 3, 4, 5, 40]) { await set(page, { one: Array(count).fill("\ud55c\uae00").join("\n") }); grown.push(await height() - 16); }
      assert.deepEqual(grown, [2, 3, 4, 4, 4].map((count) => count * line));
      assert.deepEqual(await page.evaluate("[$('#one').scrollTop, $('#one').scrollHeight > $('#one').clientHeight, css('#one', 'font-size')]"), [0, true, scale === "1" ? "13px" : "16.9px"]);
      await set(page, { one: "" });
      assert.equal(await height(), seen[0]);
    });
  }

  // parity: P13-218
  check("text box: typing after a long pasted text is as quick as in a short one", BOXES, async (page) => {
    await page.press("$('#one')");
    const text = Array.from({ length: 4_000 }, (_, index) => `Line ${index} of a long text that somebody pasted into the box.`).join("\n");
    await page.evaluate(`boxes.value = { ...boxes.value, one: ${JSON.stringify(text)} }`);
    await page.settle();
    await page.evaluate("$('#one').setSelectionRange(0, 0)");
    // Nothing of the page's own measures the text again on a key.
    await page.evaluate(`(() => { globalThis.measured = 0; for (const [owner, name] of [[Element.prototype, "scrollHeight"], [Element.prototype, "clientHeight"], [HTMLElement.prototype, "offsetHeight"]]) { const own = Object.getOwnPropertyDescriptor(owner, name); Object.defineProperty(owner, name, { ...own, get() { if (this.id === "one") measured += 1; return own.get.call(this); } }); } })()`);
    for (let index = 0; index < 5; index += 1) await page.type("x");
    assert.deepEqual([await page.evaluate("measured"), (await value(page, "one")).slice(0, 9)], [0, "xxxxxLine"]);
  });

  // parity: P13-219
  check("text box: the placeholder is only there while it is empty, and a screen reader hears the box's own name", BOXES, async (page) => {
    await page.send("Accessibility.enable");
    const heard = async () => { const { nodes } = await page.send("Accessibility.getFullAXTree"); return nodes.filter(({ role, name }) => role?.value === "textbox" && name?.value === "One").map(({ name, value: words }) => [name.value, words?.value ?? ""]); };
    assert.deepEqual(await heard(), [["One", ""]]);
    assert.deepEqual(await page.evaluate("[$('#one').placeholder, $('#one').matches(':placeholder-shown')]"), ["Say something", true]);
    // A press on it is a press on the box.
    await page.click(await page.evaluate("(({ x, y }) => ({ x: x + 20, y: y + 16 }))(box('#one'))"));
    await page.type("a");
    assert.deepEqual([await page.evaluate("$('#one').matches(':placeholder-shown')"), await heard()], [false, [["One", "a"]]]);
  });

  // parity: P13-220
  check("text box: asked to take the cursor it puts it at the end, or selects a name to replace", BOXES, async (page) => {
    await set(page, { one: "A name", focus: 1 });
    const at = () => page.evaluate("[document.activeElement.id, $('#one').selectionStart, $('#one').selectionEnd]");
    assert.deepEqual(await at(), ["one", 6, 6]);
    await set(page, { focus: 2, selectsAll: true });
    assert.deepEqual(await at(), ["one", 0, 6]);
    await page.type("B");
    assert.equal(await value(page, "one"), "B");
  });

  // parity: P13-221
  check("text box: one that is off can be selected and copied but not changed, and Esc still works", BOXES, async (page) => {
    await page.press("$('#off')");
    await page.type("x");
    await enter(page);
    await undo(page);
    assert.deepEqual([await value(page, "off"), await page.evaluate("[asked('off').length, $('#off').getAttribute('aria-disabled')]")], ["Kept as it is", [0, "true"]]);
    const { x, y } = await page.evaluate("box('#off')");
    await page.click({ x: x + 20, y: y + 16 }, { count: 2 });
    // A double click takes the space after the word with it on Windows, in every program.
    assert.equal(await page.copy(), await page.evaluate("/Windows/.test(navigator.userAgent)") ? "Kept " : "Kept");
    await page.key("Escape");
    assert.deepEqual(await page.evaluate("[asked('off cancel').length, asked('around').filter(([key]) => key === 'Escape').length]"), [1, 0]);
    // A box with nothing to cancel leaves Esc to what is around it.
    await page.press("$('#two')");
    await page.key("Escape");
    assert.equal(await page.evaluate("asked('around').filter(([key]) => key === 'Escape').length"), 1);
  });

  // parity: P13-226
  check("text box: a box that goes away gives up the keyboard, and nothing of it answers any more", BOXES, async (page) => {
    await page.press("$('#two')");
    await compose(page, "\ud55c");
    await taken(page);
    await page.evaluate("globalThis.old = $('#two')");
    await set(page, { showsTwo: false });
    await wait(page);
    assert.deepEqual(await page.evaluate("[document.activeElement === document.body, asked('around').length]"), [true, 0]);
    await page.evaluate("(old.value = 'late', old.dispatchEvent(new InputEvent('input', { bubbles: true })))");
    assert.notEqual(await page.evaluate("boxes.value.two"), "late");
  });
};
