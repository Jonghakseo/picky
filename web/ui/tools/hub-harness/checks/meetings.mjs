/** The Meetings page. `meetingHost` in the page is the pretended Host (meetings-fixture.ts): it can refuse, wait, or lack a calendar. */
import assert from "node:assert/strict";

const EMPTY = { scene: "hub", page: "meetings", lang: "en" };
const MEETINGS = { ...EMPTY, meetings: "" };
/** With the words Windows has in place of the Mac's. */
const ON_WINDOWS = { ...MEETINGS, platform: "windows" };
const NARROW = { size: [760, 560] };
const find = (selector, text) => `[...document.querySelectorAll(${JSON.stringify(selector)})].find((node) => node.textContent.trim() === ${JSON.stringify(text)})`;
const button = (text) => find("button", text);
const inDialog = (text) => find(".hb-dialog button", text);
const listed = (text) => `[...document.querySelectorAll('.hm-row-button')].find((node) => node.textContent.includes(${JSON.stringify(text)}))`;
const PRICE = "\uac00\uaca9";
const PRICE_TITLE = "\uac00\uaca9 \uc815\ucc45 \ud68c\uc758";
const TITLE = "document.querySelector('.hm-title')?.textContent";
const fact = (label) => `[...document.querySelectorAll('.hm-fact')].find((node) => node.querySelector('dt').textContent === ${JSON.stringify(label)})`;
const documentOf = (kind) => `document.querySelector('.hm-document[data-kind=${kind}]')`;
const action = (title) => `[...document.querySelectorAll('.hm-action')].find((node) => node.textContent.includes(${JSON.stringify(title)}))`;

const enter = (page) => page.key("Enter", { text: "\r" });
/** Listeners of what just appeared are there after a frame. */
const escape = (page) => page.settle().then(() => page.key("Escape"));
const has = (page, text) => page.evaluate(`document.body.textContent.includes(${JSON.stringify(text)})`);
const asked = (page, name) => page.evaluate(`asked(${JSON.stringify(name)})`);
const gone = (page) => page.until("the dialog has left", "!document.querySelector('.hb-dialog')");
const shows = (page, text) => page.until(`the page says ${text}`, `document.body.textContent.includes(${JSON.stringify(text)})`);
const change = (page, id, part, full = "{}") => page.evaluate(`changeMeeting(${JSON.stringify(id)}, ${part}, ${full})`).then(() => page.settle());
const refuse = (page, code) => page.evaluate(`meetingHost.refusal = ${code ? JSON.stringify(code) : "undefined"}`);
const dialogText = (page) => page.evaluate("document.querySelector('.hb-dialog')?.textContent");
/** A color of the Hub's table, as the page computes it. */
const hue = (name) => `(() => { const probe = document.createElement("i"); probe.style.color = "var(--picky-hub-color-${name})"; $(".hb").append(probe); const { color } = getComputedStyle(probe); probe.remove(); return color; })()`;
/** Presses a link button and answers for how long, in milliseconds, its symbol was a check before it was a link again. */
async function lastsAsCheck(page, target) {
  await page.evaluate(`(() => {
    const button = ${target};
    globalThis.copied = {};
    new MutationObserver(() => {
      const icon = button.querySelector("svg");
      if (isSymbol(icon, "checkmark")) copied.from ??= performance.now();
      else if (copied.from !== undefined && isSymbol(icon, "link")) copied.to ??= performance.now();
    }).observe(button, { subtree: true, childList: true, attributes: true });
  })()`);
  await page.press(target);
  await page.until("the symbol is a link again", "copied.to !== undefined");
  return await page.evaluate("copied.to - copied.from");
}
async function open(page, text = PRICE, tab) {
  await page.press(listed(text));
  if (tab) await page.press(find(".hm-tab", tab));
  await page.settle();
}
async function replace(page, selector, text) {
  await page.press(selector);
  await page.evaluate("document.activeElement.select()");
  await page.type(text);
}
const drop = (page, ...names) => page.evaluate(`(() => {
  const data = new DataTransfer();
  for (const name of ${JSON.stringify(names)}) data.items.add(new File(["x"], name));
  const send = (type) => document.querySelector(".hm-page").dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
  globalThis.dropped = () => send("drop");
  send("dragover");
})()`).then(() => page.settle());

export default (check) => {
  // parity: P11-004, P11-007
  check("meetings: an empty page has one import button, in its middle", EMPTY, async (page) => {
    assert.deepEqual(await page.evaluate("[$('.hb-empty h3').textContent, [...document.querySelectorAll('button')].filter((node) => node.textContent === 'Import File').length, Boolean($('.hm-browser'))]"), ["No meetings yet", 1, false]);
    await page.evaluate("meetingHost.files = ['/tmp/a.txt']; meetingHost.isHolding = true");
    await page.press(button("Import File"));
    await page.until("the sheet is open", "document.querySelector('.hb-dialog')");
    await page.press(inDialog("Import"));
    await gone(page);
    assert.equal(await page.evaluate("$('.hb-empty button').getAttribute('aria-busy')"), "true");
    await page.evaluate("meetingHost.release()");
    await page.until("the meeting is there", TITLE);
    assert.equal(await page.evaluate(TITLE), "a.txt");
  });

  // parity: P11-001, P11-003, P11-005, P11-011
  check("meetings: the list and the first meeting in one card, and the ways to its settings", MEETINGS, async (page) => {
    const look = await page.evaluate("({ list: box('.hm-list'), card: box('.hm-browser'), radius: css('.hm-browser', 'border-radius'), title: $('.hm-title').textContent, selected: asked('select'), tab: $('.hm-tab[aria-current]').textContent })");
    assert.deepEqual([look.radius, look.list.width, look.title, look.selected.at(-1), look.tab], ["12px", 281, "Weekly sync", ["soon"], "Notes"]);
    assert.ok(look.card.bottom <= 760 - 29);
    for (const [name, leaf] of [["Meeting Helpers", "meetingHelpers"], ["Meeting Settings", "meetingTranscriber"]]) {
      await page.press(button(name));
      await page.until("Settings is open", `harness.navigator.state.value.page === "settings" && !harness.navigator.state.value.requests.settings`);
      assert.ok(await page.evaluate(`(() => { const { top } = document.getElementById("hub-settings-leaf-${leaf}").getBoundingClientRect(); return top >= 0 && top < innerHeight; })()`), leaf);
      await page.evaluate("harness.navigator.send({ type: 'show', page: 'meetings' })");
      await page.settle();
    }
  });

  // parity: P11-002, P11-006, P11-036, P11-133
  check("meetings: a narrow window has a narrow list and symbols for words", MEETINGS, async (page) => {
    assert.deepEqual(await page.evaluate("[box('.hm-list').width, [...document.querySelectorAll('.hm-settings')].map((node) => [node.textContent, node.title, node.getAttribute('aria-label')]), $('.hm-header p').textContent]"), [221, [["", "Meeting Helpers", "Meeting Helpers"], ["", "Meeting Settings", "Meeting Settings"]], "Your meetings and conversations with Picky."]);
    await open(page, PRICE, "Info");
    assert.deepEqual(await page.evaluate("[$('.hm-edit').textContent, $('.hm-edit').getAttribute('aria-label'), document.documentElement.scrollWidth, box('.hm-tab-actions').right <= box('.hm-detail').right - 19]"), ["", "Edit", 760, true]);
    await page.evaluate("document.documentElement.style.setProperty('--hud-font-scale', 1.3)");
    assert.ok(await page.evaluate("box('.hm-auto').y >= box('.hm-section .hm-label').bottom && box('.hm-auto').right <= box('.hm-list').right"));
  }, NARROW);

  // parity: P11-008
  check("meetings: a refusal stands above the list until the next command, and a button waits for its answer", MEETINGS, async (page) => {
    await open(page);
    await refuse(page, "meetingWrongState");
    await page.press(`${action("Find the refunds")}.querySelector('.hm-done')`);
    await shows(page, "This isn't possible in the meeting's current state.");
    assert.equal(await has(page, "raw words"), false);
    await page.press(find(".hb-inline button", "Close"));
    assert.equal(await page.evaluate("$('.hm-page > .hb-inline')"), null);
    await page.press(`${action("Find the refunds")}.querySelector('.hm-done')`);
    await shows(page, "This isn't possible");
    await refuse(page);
    await page.evaluate("meetingHost.isHolding = true");
    await open(page, "Customer call");
    await page.press(button("Transcribe Again"));
    await page.settle();
    assert.deepEqual(await page.evaluate("[$('.hm-page > .hb-inline'), $('.hm-banner button').getAttribute('aria-busy'), asked('retranscribe')]"), [null, "true", [["failed", "groq:whisper-large-v3-turbo"]]]);
    await page.evaluate("meetingHost.release()");
    await shows(page, "Transcribing. Notes follow when it finishes.");
  });

  // parity: P11-012, P11-015
  check("meetings: another meeting opens on its notes, and one that is gone gives way to the first", MEETINGS, async (page) => {
    await open(page, PRICE, "Transcript");
    await page.press("$('.hm-find input')");
    await page.type("price");
    await open(page, "Kick-off");
    assert.equal(await page.evaluate("$('.hm-tab[aria-current]').textContent"), "Notes");
    await open(page, PRICE, "Transcript");
    assert.equal(await page.evaluate("$('.hm-find input').value"), "");
    await page.evaluate("changeMeetings({ meetings: meetings.value.meetings.filter(({ id }) => id !== 'price') })");
    await page.settle();
    assert.deepEqual(await page.evaluate(`[${TITLE}, $('.hm-tab[aria-current]').textContent]`), ["Weekly sync", "Notes"]);
  });

  // parity: P11-013, P11-014
  check("meetings: a link waits for the list, opens its moment, or says that the meeting is gone", MEETINGS, async (page) => {
    await page.evaluate("globalThis.held = meetings.value.meetings; changeMeetings({ meetings: undefined }); harness.open('picky://meeting/price?t=32:00')");
    await page.settle();
    assert.equal(await has(page, "Couldn't find"), false);
    await page.evaluate("changeMeetings({ meetings: held })");
    await page.until("the line is tinted", "document.querySelector('.hm-line[data-target]')");
    assert.deepEqual(await page.evaluate("[$('.hm-tab[aria-current]').textContent, $('.hm-line[data-target] .hm-line-time').textContent]"), ["Transcript", "0:32:00"]);
    await page.until("it stands in the middle", "(() => { const [lines, line] = [box('.hm-lines'), box('.hm-line[data-target]')]; return Math.abs(line.y + line.height / 2 - lines.y - lines.height / 2) < 3; })()");
    await page.evaluate("harness.open('picky://meeting/talk')");
    await page.settle();
    assert.deepEqual(await page.evaluate(`[${TITLE}, $('.hm-tab[aria-current]').textContent]`), ["Can we raise the price by 20%?", "Notes"]);
    await page.evaluate("harness.open('picky://meeting/nope')");
    await shows(page, "Couldn't find the meeting. It may have been deleted.");
  }, { size: [1020, 600] });

  check("meetings: notes count as read once they are on screen", MEETINGS, async (page) => {
    // parity: P11-026
    assert.deepEqual(await page.evaluate("[$('.hm-dot').getAttribute('aria-label'), box('.hm-dot').width, box('.hm-dot').height, css('.hm-dot', 'border-radius')]"), ["New notes", 7, 7, "50%"]);
    assert.deepEqual(await page.evaluate(`((title) => [title.firstElementChild.className, getComputedStyle(title.firstElementChild).backgroundColor === ${hue("action")}, title.lastElementChild.textContent, getComputedStyle(title).fontWeight])(${listed(PRICE)}.querySelector('.hm-row-title'))`), ["hm-dot", true, PRICE_TITLE, "600"]);
    // While they are written again there is nothing new to read.
    await change(page, "price", "{ status: 'summarizing' }");
    await open(page);
    assert.deepEqual([await page.evaluate("$('.hm-dot')"), await asked(page, "markNotesRead")], [null, []]);
    await open(page, "Kick-off");
    assert.equal(await page.evaluate(`getComputedStyle(${listed(PRICE)}.querySelector('.hm-row-title')).fontWeight`), "500");
    await change(page, "price", "{ status: 'ready' }");
    // parity: P11-016
    assert.deepEqual(await asked(page, "markNotesRead"), []);
    await page.evaluate("harness.navigator.send({ type: 'windowVisible', visible: false }); harness.open('picky://meeting/price')");
    await page.settle();
    assert.deepEqual(await asked(page, "markNotesRead"), []);
    await page.evaluate("harness.navigator.send({ type: 'windowVisible', visible: true })");
    await page.settle();
    assert.deepEqual([await asked(page, "markNotesRead"), await page.evaluate("$('.hm-dot')")], [[["price"]], null]);
    // parity: P11-017
    await open(page, "Can we raise");
    assert.deepEqual(await asked(page, "conversationNotesSeen"), [["talk"]]);
  });

  // parity: P11-024, P11-025, P11-027, P11-035, P11-036
  check("meetings: a row's symbol, colors and marks", MEETINGS, async (page) => {
    const look = await page.evaluate(`Object.fromEntries([["planned", "Design review"], ["live", "Stand-up"], ["talk", "Can we"], ["failed", "Customer call"], ["plain", "Kick-off"]].map(([key, text]) => {
      const row = [...document.querySelectorAll('.hm-row-button')].find((node) => node.textContent.includes(text));
      const title = row.querySelector('.hm-row-title');
      return [key, { symbol: title.querySelector('svg')?.getAttribute('class') ?? null, title: getComputedStyle(title).color, meta: getComputedStyle(row.querySelector('.hm-row-meta')).color }];
    }))`);
    assert.ok(look.live.symbol.includes("danger") && look.talk.symbol.includes("tertiary") && look.planned.symbol && look.failed.symbol);
    assert.equal(look.plain.symbol, null);
    assert.notEqual(look.planned.title, look.plain.title);
    assert.notEqual(look.failed.meta, look.plain.meta);
    await page.press("$('.hm-row-mark')");
    assert.deepEqual(await page.evaluate(`[${TITLE}, $('.hm-row-mark').title, box('.hm-row-mark').width, asked('setAutoRecord')]`), ["Design review", "Record when it starts", 24, []]);
    await page.press("$('.hm-auto [role=switch]')");
    assert.deepEqual(await asked(page, "changeSettings"), [[{ briefingAuto: true }]]);
    assert.ok(await page.evaluate("$('.hm-auto').title.length > 0"));
  });

  // parity: P11-037, P11-057, P11-058, P11-059
  check("meetings: a title is renamed in its place", MEETINGS, async (page) => {
    // Press and release: Windows opens a context menu when the button comes up, macOS when it goes down.
    const at = await page.evaluate(`(() => { const { x, y } = ${listed("Kick-off")}.getBoundingClientRect(); return { x: x + 40, y: y + 10 }; })()`);
    for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, ...at, button: "right", clickCount: 1 });
    await page.until("the menu is open", "document.querySelector('.hb-menu')");
    await page.press(find(".hb-menu-row", "Rename"));
    assert.deepEqual(await page.evaluate("[document.activeElement.value, document.activeElement.selectionStart, document.activeElement.selectionEnd]"), ["Kick-off", 0, 8]);
    await page.type("First talk");
    await page.evaluate("meetingHost.isHolding = true");
    await enter(page);
    assert.deepEqual([await page.evaluate(TITLE), await asked(page, "edit")], ["First talk", [["old", { title: "First talk" }]]]);
    await refuse(page, "meetingWriteFailed");
    await page.evaluate("meetingHost.release(); meetingHost.isHolding = false");
    await page.until("the old title is back", `${TITLE} === 'Kick-off'`);
    await refuse(page);
    await page.press("$('.hm-title button')");
    await page.type("Not this");
    await escape(page);
    assert.equal(await page.evaluate(TITLE), "Kick-off");
    await page.press("$('.hm-title button')");
    await page.type("   ");
    await page.press("$('.hm-meta')");
    assert.deepEqual([await page.evaluate(TITLE), (await asked(page, "edit")).length], ["Kick-off", 1]);
    await page.press("$('.hm-title button')");
    await page.evaluate("document.activeElement.setRangeText('Two\\nlines', 0, 99, 'end'); document.activeElement.dispatchEvent(new Event('input', { bubbles: true }))");
    await page.press("$('.hm-meta')");
    assert.deepEqual((await asked(page, "edit")).at(-1), ["old", { title: "Two lines" }]);
    await page.press("$('.hm-title button')");
    // The Return that ends a Korean syllable belongs to the input method.
    await page.evaluate("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }))");
    assert.equal(await page.evaluate("document.activeElement.tagName"), "TEXTAREA");
  });

  // parity: P11-038, P11-039, P11-041, P11-042
  check("meetings: search waits for a pause, marks the words and opens the line", MEETINGS, async (page) => {
    await page.press("$('.hm-list input')");
    for (const letter of "discount") await page.type(letter);
    assert.deepEqual([await has(page, "Searching"), await asked(page, "search"), await page.evaluate("$('.hm-row')")], [true, [], null]);
    await page.until("the results are there", "document.querySelector('.hm-hit')");
    assert.deepEqual(await page.evaluate("[asked('search'), $('.hm-hit time').textContent, $('.hm-hit mark').textContent, css('.hm-hit span', '-webkit-line-clamp')]"), [[["discount"]], "13:10", "discount", "2"]);
    await page.press("$('.hm-hit')");
    await page.until("the line is there", "document.querySelector('.hm-line[data-target]')");
    assert.deepEqual(await page.evaluate("[$('.hm-find input').value, $('.hm-line[data-target] .hm-line-time').textContent, $('.hm-run [role=combobox]').textContent.startsWith('Apple')]"), ["discount", "0:13:10", true]);
    await replace(page, "$('.hm-list input')", "zebra");
    await shows(page, "No matches for zebra");
    await refuse(page, "disconnected");
    await page.type("s");
    await shows(page, "Couldn't search. Try again in a moment.");
    await page.press("$('.hm-clear')");
    assert.deepEqual(await page.evaluate("[$('.hm-list input').value, Boolean($('.hm-row'))]"), ["", true]);
  });

  // parity: P11-046, P11-047, P11-050
  check("meetings: dropped files are asked about one after another", ON_WINDOWS, async (page) => {
    await drop(page, "notes.pdf");
    // parity: P11-045
    assert.deepEqual(await page.evaluate(`[$('.hm-drop').textContent, css('.hm-drop', 'border-top-style'), css('.hm-drop', 'border-top-width'), css('.hm-drop', 'border-top-color') === ${hue("action")}]`), ["Drop to import", "dashed", "2px", true]);
    await page.evaluate("dropped()");
    await shows(page, "This file can't be imported.");
    assert.equal(await page.evaluate("$('.hm-drop')"), null);
    await drop(page, "a.m4a", "skip.pdf", "b.m4a", "c.txt");
    await page.evaluate("dropped()");
    await page.until("the first file", "document.querySelector('.hm-file-name')?.textContent === 'a.m4a'");
    assert.deepEqual(await page.evaluate("[document.querySelector('.hb-dialog').offsetWidth, $('.hb-dialog [aria-checked=true] .hb-radio-title').textContent.endsWith('Weekly sync'), document.querySelectorAll('.hb-dialog [role=radio]').length]"), [440, true, 2]);
    await escape(page);
    await page.until("the second file", "document.querySelector('.hm-file-name')?.textContent === 'b.m4a'");
    await page.press(find(".hb-dialog .hb-radio-title", "Don't link to an event"));
    assert.equal(await page.evaluate("$('.hm-transcriber').textContent"), "TranscriptionGroq \u00b7 FastChange");
    await page.press(inDialog("Change"));
    assert.deepEqual(await page.evaluate("[$('.hm-transcriber'), ...[...document.querySelectorAll('.hb-dialog [aria-label=Transcription] [role=radio]')].map((node) => [node.querySelector('.hb-radio-title').textContent, node.querySelector('.hb-radio-detail').textContent, node.ariaChecked])]"), [
      null, ["Apple", "On this PC", "false"], ["Groq \u00b7 Fast", "Faster, a little less accurate", "true"], ["Groq \u00b7 Accurate", "Most accurate, takes longer", "false"],
    ]);
    await page.press(find(".hb-dialog .hb-radio-title", "Apple"));
    // The chosen radio has the focus, and Return is still the sheet's.
    await enter(page);
    await page.until("the third file", "document.querySelector('.hm-file-name')?.textContent === 'c.txt'");
    assert.deepEqual((await asked(page, "importFile")).map(([path, { transcriber, event }]) => [path, transcriber, event]), [["/tmp/b.m4a", "apple", undefined]]);
    await page.press(inDialog("Cancel"));
    await gone(page);
    assert.equal(await page.evaluate(TITLE), "b.m4a");
  });

  // parity: P11-053
  check("meetings: Return imports from the sheet as it opens, and Esc or a click beside it skips the file", MEETINGS, async (page) => {
    const ask = async (name) => {
      await drop(page, name);
      await page.evaluate("dropped()");
      await page.until(`the sheet of ${name}`, `document.querySelector('.hm-file-name')?.textContent === ${JSON.stringify(name)}`);
      await page.settle();
    };
    const imported = async () => (await asked(page, "importFile")).map(([path]) => path);
    await ask("with an event.m4a");
    await enter(page);
    await gone(page);
    assert.deepEqual((await asked(page, "importFile")).map(([path, { event }]) => [path, event.title]), [["/tmp/with an event.m4a", "Weekly sync"]]);
    await ask("words.txt");
    await enter(page);
    await gone(page);
    await page.evaluate("changeMeetings({ meetings: meetings.value.meetings.filter(({ status }) => status !== 'planned') })");
    await ask("without one.m4a");
    assert.equal(await page.evaluate("$('.hb-dialog [role=radio]')"), null);
    await enter(page);
    await gone(page);
    assert.deepEqual(await imported(), ["/tmp/with an event.m4a", "/tmp/words.txt", "/tmp/without one.m4a"]);
    await ask("no.txt");
    await escape(page);
    await gone(page);
    await ask("neither.txt");
    await page.click({ x: 12, y: 12 });
    await gone(page);
    assert.equal((await imported()).length, 3);
  });

  // parity: P11-054
  check("meetings: the button is busy while a file is imported, and the new meeting takes the search's place", MEETINGS, async (page) => {
    await page.press("$('.hm-list input')");
    await page.type("price");
    await page.until("the results are there", "document.querySelector('.hm-hit')");
    await drop(page, "talk.m4a");
    await page.evaluate("dropped()");
    await page.until("the sheet is open", "document.querySelector('.hm-file-name')");
    await page.evaluate("meetingHost.isHolding = true");
    await page.press(inDialog("Import"));
    await gone(page);
    assert.deepEqual(await page.evaluate(`[${button("Import File")}.getAttribute('aria-busy'), Boolean(${button("Import File")}.querySelector('.hb-spinner')), $('.hm-list input').value]`), ["true", true, "price"]);
    await page.evaluate("meetingHost.release()");
    await page.until("the meeting is open", `${TITLE} === "talk.m4a"`);
    assert.deepEqual(await page.evaluate(`[$('.hm-list input').value, ${button("Import File")}.getAttribute('aria-busy'), $('.hm-row-button[aria-current]').textContent.includes('talk.m4a')]`), ["", null, true]);
  });

  // parity: P11-048
  check("meetings: the import sheet describes the file and says what happens to text", EMPTY, async (page) => {
    await drop(page, "talk.m4a");
    await page.evaluate("dropped()");
    await page.until("the sheet is open", "document.querySelector('.hm-file-name')");
    const [width, meta] = await page.evaluate("[document.querySelector('.hb-dialog').offsetWidth, $('.hm-file .hm-note').textContent]");
    assert.equal(width, 440);
    assert.match(meta, /^44 min \u00b7 42 MB \u00b7 Recorded [A-Z][a-z]{2} \d{1,2} \d{1,2}:\d\d [AP]M$/);
    await escape(page);
    await gone(page);
    const name = `${"a very long name ".repeat(6)}2026-11-03.txt`;
    await drop(page, name);
    await page.evaluate("dropped()");
    await page.until("the sheet is open", "document.querySelector('.hm-file-name')");
    assert.ok(await page.evaluate("(() => { const [head, tail] = $('.hm-file-name').children; return head.scrollWidth > head.clientWidth && tail.textContent.endsWith('.txt') && box('.hm-file-name').right <= box('.hb-dialog').right; })()"));
    assert.equal(await page.evaluate("$('.hm-file .hm-note').textContent"), "42 MB");
    // parity: P11-052
    assert.deepEqual(await page.evaluate("[$('.hm-transcriber'), [...document.querySelectorAll('.hb-dialog .hm-dialog > .hm-note')].map((node) => node.textContent)]"), [null, [
      "It's already text, so nothing is transcribed. Picky keeps a copy and leaves the original file alone.", "You can link an event from the Info tab after importing.",
    ]]);
  });

  // parity: P11-055
  check("meetings: a recording imported before opens its meeting", MEETINGS, async (page) => {
    await page.evaluate("meetingHost.files = ['/tmp/again.m4a']");
    await page.press(button("Import File"));
    await page.until("the sheet is open", "document.querySelector('.hb-dialog')");
    await page.press(inDialog("Import"));
    await shows(page, "You already imported this recording. Opened that meeting.");
    assert.equal(await page.evaluate("$('.hm-row-button[aria-current]').textContent.includes('9:00 AM')"), true);
  });

  // parity: P11-056, P11-061, P11-062, P11-063
  check("meetings: title and facts do not wait for the rest; the link and the menu", MEETINGS, async (page) => {
    await open(page);
    await page.evaluate("changeMeetings({ detail: undefined })");
    await page.settle();
    assert.deepEqual(await page.evaluate("[$('.hm-meta').textContent.includes('Me, Maya, Harsha'), $('.hm-notes'), $('.hm-action')]"), [true, null, null]);
    await page.evaluate("changeMeeting('price', {}); changeMeetings({ detail: undefined })");
    await open(page, "Kick-off");
    await open(page);
    assert.deepEqual(await page.evaluate("[css('.hm-tab[aria-current]', 'font-weight'), [...document.querySelectorAll('.hm-tab')].map((node) => node.textContent)]"), ["600", ["Notes", "Transcript", "Info"]]);
    await page.press("$('[aria-label=\"Copy link\"]')");
    const look = "$('[aria-label=\"Copy link\"] svg').outerHTML";
    const check1 = await page.evaluate(look);
    assert.deepEqual(await asked(page, "copyText"), [["picky://meeting/price"]]);
    await page.until("the link symbol is back", `${look} !== ${JSON.stringify(check1)}`, 3_000);
    await page.press("$('[aria-label=More]')");
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hb-menu-row')].map((node) => node.textContent)"), ["Write Notes Again", "Transcribe Again"]);
    for (const key of ["ArrowDown", "ArrowDown", "ArrowRight", "ArrowDown"]) await page.key(key, { keyCode: { ArrowDown: 40, ArrowRight: 39 }[key] });
    await enter(page);
    await page.settle();
    assert.deepEqual([await asked(page, "retranscribe"), await page.evaluate("$('.hb-menu')")], [[["price", "groq:whisper-large-v3-turbo"]], null]);
  });

  // parity: P11-065, P11-066, P11-071, P11-072
  check("meetings: the notes in their order, one selectable text", MEETINGS, async (page) => {
    await open(page);
    await change(page, "price", "{ interrupted: true }");
    assert.deepEqual(await page.evaluate("[...$('.hm-scroll').children].map((node) => node.className.split(' ').at(-1))"), ["hb-inline-warning", "hm-notes", "hm-actions", "hb-focus"]);
    assert.deepEqual(await page.evaluate("[$('.hm-notes strong').textContent, document.querySelectorAll('.hm-notes li').length, $('.hm-notes td').textContent, $('.hm-notes .rd-label').textContent]"), ["20%", 3, "Yearly", "Decisions"]);
    assert.ok(await page.evaluate("(() => { const range = document.createRange(); range.setStart($('.hm-notes p').firstChild, 0); range.setEndAfter($('.hm-notes .rd-label + ul li')); getSelection().removeAllRanges(); getSelection().addRange(range); const text = getSelection().toString(); return text.includes('We settled') && text.includes('Decisions') && text.includes('plan B'); })()"));
    await open(page, "Kick-off");
    assert.equal(await page.evaluate("$('.hm-empty-note').textContent"), "No notes yet.");
    await open(page, "Weekly sync");
    assert.ok(await has(page, "This meeting hasn't been recorded."));
    await change(page, "talk", "{}", "{ notes: undefined }");
    await open(page, "Can we raise");
    assert.ok(await has(page, "You didn't say anything, so there are no notes."));
  });

  // parity: P11-067, P11-068, P11-069, P11-070
  check("meetings: the banner counts, spins, and explains", MEETINGS, async (page) => {
    await open(page, "Stand-up");
    const first = await page.evaluate("$('.hm-banner p').textContent");
    assert.match(first, /^Recording \u00b7 \d\d:\d\d$/);
    await page.until("the banner counts", `$('.hm-banner p').textContent !== ${JSON.stringify(first)}`, 3_000);
    await page.press(button("Open Meeting Card"));
    assert.deepEqual(await asked(page, "openMeetingCard"), [["live"]]);
    await change(page, "live", "{ status: 'transcribing' }");
    assert.ok(await page.evaluate("$('.hm-banner .hb-spinner')"));
    await change(page, "live", "{ wait: { reason: 'groqBudget', resumeAt: new Date(Date.now() + 600000).toISOString() } }");
    assert.deepEqual(await page.evaluate("[$('.hm-banner .hb-spinner'), $('.hm-banner p').textContent.startsWith(\"Groq's limit is used up.\")]"), [null, true]);
    await open(page, "Customer call");
    assert.equal(await page.evaluate("css('.hm-banner', 'color') === getComputedStyle($('.hm-row-button[aria-current] .hm-row-meta')).color"), true);
    await change(page, "failed", "{ visibleRunId: 'r' }");
    await page.press(button("Write Notes Again"));
    assert.deepEqual(await asked(page, "summarize"), [["failed"]]);
  });

  // parity: P11-073, P11-074
  check("meetings: each action shows where it stands and what can be done", MEETINGS, async (page) => {
    await open(page);
    assert.equal(await page.evaluate("$('.hm-actions .hm-label').textContent"), "Action items (8)");
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hm-action')].map((node) => (node.querySelector('.hm-tag, .hm-chip')?.textContent ?? '') + (node.querySelector('.hm-ring') ? ' ring' : ''))"), ["Me", "Maya", "", "Starting Pickle ring", "In Progress ring", "Done", "Hand off again", "Someone else"]);
    assert.deepEqual(await page.evaluate(`[${action("Update the refund")}.querySelector('.hm-chip').disabled, ${action("Make the price list")}.querySelector('.hm-chip').disabled, ${action("Update the refund")}.querySelector('.hm-action-remove').disabled]`), [false, true, true]);
    await page.press(`${action("Update the refund")}.querySelector('.hm-chip')`);
    await page.press(`${action("Mail the price")}.querySelector('.hm-done')`);
    await page.press(`${action("Check the yearly")}.querySelector('.hm-action-remove')`);
    await page.settle();
    assert.deepEqual([await asked(page, "openPickle"), await asked(page, "setActionDone"), await asked(page, "removeAction"), await has(page, "Folder not found \u00b7 ~/work/billing")], [[["s-5"]], [["price", 2, true]], [["price", 3]], true]);
    await change(page, "price", "{}", "{ actions: meetings.value.detail.actions.filter(({ status }) => status === 'done') }");
    assert.equal(await page.evaluate(`Boolean(${button("Hand to a Pickle\u2026")})`), false);
  });

  // parity: P11-074
  check("meetings: a narrow row has its state under the title", MEETINGS, async (page) => {
    await open(page);
    assert.ok(await page.evaluate("$('.hm-action .hm-action-text .hm-tag')"));
  }, NARROW);

  // parity: P11-075, P08-179
  check("meetings: the hand-off lists the actions and the dock's folders", MEETINGS, async (page) => {
    await open(page);
    await page.press(button("Hand to a Pickle\u2026"));
    const checked = "[...document.querySelectorAll('.hm-hand-off-items [role=checkbox]')].map((node) => node.ariaChecked)";
    assert.deepEqual(await page.evaluate(`[document.querySelector('.hb-dialog').offsetWidth, ${checked}]`), [400, ["true", "false", "true", "true", "false"]]);
    await page.press("$('.hm-hand-off-items button')");
    // parity: P11-076
    await page.press("$('.hm-hand-off-folder > button')");
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hm-folder-choose > span > span:first-child')].map((node) => node.textContent)"), ["shop", "site", "api", "notes"]);
    await page.press("[...document.querySelectorAll('.hm-folder')].at(-1).querySelector('[aria-label=\"Pin folder\"]')");
    await page.settle();
    assert.deepEqual(await page.evaluate("[asked('folders.pin'), document.querySelectorAll('.hm-folders section:first-child .hm-folder').length]"), [[["/Users/me/notes"]], 3]);
    await page.press("$('[aria-label=\"Reorder pinned folder: site\"]')");
    await page.key("ArrowUp");
    await page.press("$('.hm-folder [aria-label=\"Unpin folder\"]')");
    await page.press("$('[aria-label=\"Remove from frequent folders\"]')");
    assert.deepEqual([await asked(page, "folders.reorder"), await asked(page, "folders.unpin"), await asked(page, "folders.forgetFrequent")], [[[["/Users/me/work/site", "/Users/me/work/shop", "/Users/me/notes"]]], [["/Users/me/work/site"]], [["/Users/me/work/api"]]]);
    await page.press(button("Choose Folder\u2026"));
    await page.settle();
    await page.press(inDialog("Hand 2 to One Pickle"));
    await gone(page);
    assert.deepEqual(await asked(page, "handOff"), [["price", [3, 7], "/Users/me/elsewhere"]]);
    await change(page, "price", "{}", "{ actions: meetings.value.detail.actions.map((one) => (one.number === 7 ? { ...one, status: 'open' } : one)) }");
    await page.press(button("Hand off again"));
    assert.deepEqual(await page.evaluate(checked), ["false", "false", "true", "false"]);
  });

  // parity: P11-076
  check("meetings: the hand-off offers no folder that is gone, and starts on the first that is there", MEETINGS, async (page) => {
    await page.evaluate("meetingHost.gone = ['/Users/me/work/shop', '/Users/me/work/api']");
    await open(page);
    await page.press(button("Hand to a Pickle\u2026"));
    await page.until("the sheet is open", "document.querySelector('.hm-hand-off')");
    assert.equal(await page.evaluate("$('.hm-hand-off-folder > button').title"), "/Users/me/work/site");
    await page.press("$('.hm-hand-off-folder > button')");
    const listed = () => page.evaluate("[...document.querySelectorAll('.hm-folder')].map((node) => node.title)");
    assert.deepEqual(await listed(), ["/Users/me/work/site", "/Users/me/notes"]);
    // One that comes back is there the next time the list opens.
    await escape(page);
    await page.evaluate("meetingHost.gone = []");
    await page.press("$('.hm-hand-off-folder > button')");
    await page.until("the list was read again", "document.querySelectorAll('.hm-folder').length === 4");
    await page.press("[...document.querySelectorAll('.hm-folder')].at(-1).querySelector('[aria-label=\"Remove from recent folders\"]')");
    assert.deepEqual(await asked(page, "folders.removeRecent"), [["/Users/me/notes"]]);
    // The third pinned one is dragged to the place of the first.
    await page.press("[...document.querySelectorAll('.hm-folder')].at(-1).querySelector('[aria-label=\"Pin folder\"]')");
    await page.settle();
    await page.evaluate(`(() => {
      const [first, , third] = document.querySelectorAll('.hm-folders section:first-child .hm-folder');
      const send = (node, type) => node.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }));
      send(third, "dragstart");
      globalThis.landing = [first, send];
    })()`);
    await page.settle();
    await page.evaluate("(() => { const [first, send] = landing; send(first, 'dragover'); send(first, 'drop'); })()");
    assert.deepEqual(await asked(page, "folders.reorder"), [[["/Users/me/notes", "/Users/me/work/shop", "/Users/me/work/site"]]]);
  });

  // parity: P11-077, P11-078
  check("meetings: a question about the meeting goes to the conversation", MEETINGS, async (page) => {
    await open(page);
    await page.press("$('.hm-ask input')");
    await page.type("Who brought up the discount?");
    await refuse(page, "disconnected");
    await enter(page);
    await shows(page, "Couldn't send the question.");
    assert.equal(await page.evaluate("$('.hm-ask input').value"), "Who brought up the discount?");
    await refuse(page);
    await page.press("$('.hm-send')");
    await page.until("the conversation is open", "harness.navigator.state.value.page === 'conversation'");
    assert.deepEqual((await asked(page, "ask")).at(-1)[1], "Who brought up the discount?");
    await page.evaluate("harness.navigator.send({ type: 'show', page: 'meetings' })");
    await open(page, "Stand-up");
    assert.equal(await page.evaluate("$('.hm-ask')"), null);
  });

  // parity: P11-079, P11-082, P11-083
  check("meetings: a planned meeting offers its briefing and one way to record", { ...MEETINGS, plain: "inbox" }, async (page) => {
    await open(page, "Weekly sync");
    await page.press(button("Prepare Now"));
    await shows(page, "Preparing briefing");
    await change(page, "soon", "{ briefingWriting: undefined, briefingFailure: { at: '', reason: '' } }");
    assert.ok(await page.evaluate(button("Try Again")));
    await page.evaluate("meetingHost.isHolding = true");
    await page.press(button("Start recording"));
    await page.settle();
    assert.equal(await page.evaluate("$('.hm-planned .hb-button-primary').getAttribute('aria-busy')"), "true");
    await page.evaluate("meetingHost.release(); meetingHost.isHolding = false");
    await shows(page, "Open Meeting Card");
    await open(page, "Design review");
    assert.equal(await page.evaluate(`Boolean(${button("Start recording")})`), false);
    await page.press("$('.hm-auto-record [role=switch]')");
    await page.settle();
    assert.deepEqual(await asked(page, "setAutoRecord"), [["review", false]]);
    await page.press(button("Open Briefing"));
    assert.deepEqual(await page.evaluate("[harness.navigator.state.value.page, harness.navigator.state.value.requests.inbox.itemId]"), ["inbox", "mail-1"]);
    await page.evaluate("harness.navigator.send({ type: 'show', page: 'meetings' }); changeMeetings({ settings: { ...meetings.value.settings, briefings: false } }); changeMeeting('review', { briefingItemId: undefined, event: { ...meetings.value.meetings[0].event, start: '2020-01-01T00:00:00Z', end: '2020-01-01T01:00:00Z' } })");
    await page.settle();
    assert.equal(await page.evaluate("$('.hm-planned')"), null);
  });

  // parity: P11-084, P11-085, P11-086, P11-087, P11-097
  check("meetings: the three documents fold into a row that previews them", MEETINGS, async (page) => {
    await open(page);
    const row = "$('.hm-documents-row')";
    assert.deepEqual(await page.evaluate(`[${row}.ariaExpanded, $('.hm-documents-preview').textContent, $('.hm-documents-unread').textContent]`), ["false", "Maya: PM \u00b7 04:12 Check the VAT line \u00b7 3 materials", "1 not read"]);
    await page.press(row);
    await open(page, "Weekly sync");
    assert.deepEqual([await page.evaluate(`${row}.ariaExpanded`), await has(page, "The briefing before this meeting and the notes after it read")], ["true", true]);
    await open(page);
    assert.deepEqual(await page.evaluate(`[${row}.ariaExpanded, $('.hm-documents-preview')]`), ["true", null]);
  });

  // parity: P11-088, P11-089, P11-095, P11-096, P12-171, P12-172
  check("meetings: a document is ticked in place, edited, and kept when it was refused", MEETINGS, async (page) => {
    await open(page);
    await page.press("$('.hm-documents-row')");
    assert.deepEqual(await page.evaluate("[$('.hb-md-time').textContent.trim(), css('.hb-md-time', 'color') === css('.hm-small-link', 'color'), css('.hb-md-item[data-done] > span:last-child', 'text-decoration-line')]"), ["04:12", true, "line-through"]);
    await page.press(`${documentOf("memo")}.querySelector('[aria-label="Mark as done"]')`);
    await page.settle();
    const saved = (await asked(page, "setMemo")).at(-1);
    assert.deepEqual([saved[1].split("\n")[1], saved[2].split("\n")[1]], ["- [x] Get the refund draft", "- [ ] Get the refund draft"]);
    assert.ok(await has(page, "You changed the memo. Apply it to the notes?"));
    await page.press(`${documentOf("context")}.querySelector('.hm-small-link')`);
    await page.type("\n- Lee: CFO");
    await refuse(page, "meetingWriteFailed");
    await page.press(button("Save changes"));
    await shows(page, "Couldn't save. Try again in a moment.");
    assert.ok(await page.evaluate("editor.value.endsWith('- Lee: CFO')"));
    await refuse(page);
    await page.press("$('.hb-md-editor')");
    await page.key("Enter", { modifiers: 2 });
    await page.until("the editor has closed", "!document.querySelector('.hb-md-editor')");
    assert.ok(await has(page, "You changed the context. Apply it to the notes?"));
    await page.press("$('.hm-offer button')");
    await page.settle();
    assert.deepEqual([await asked(page, "summarize"), await page.evaluate("$('.hm-offer')")], [[["price"]], null]);
    await open(page, "Kick-off");
    await page.press("$('.hm-documents-row')");
    await page.press(button("Write Memo"));
    assert.ok(await page.evaluate("document.activeElement === editor.node"));
  });

  // parity: P11-090, P11-091, P11-092, P12-176, P12-177, P12-178, P12-179, P12-180, P12-181
  check("meetings: the memo editor's keys, buttons, height and clock", MEETINGS, async (page) => {
    await open(page, "Stand-up");
    await page.press(button("Write Memo"));
    assert.deepEqual(await page.evaluate("[box('.hb-md-editor').height, $('.hm-editor-text > p').textContent.startsWith('e.g.'), $('.hm-editor-buttons > span').textContent]"), [84, true, "\u2318\u21a9 Save \u00b7 esc Cancel"]);
    await page.press("$('[aria-label=\"Insert Current Time\"]')");
    const value = () => page.evaluate("editor.value");
    assert.match(await value(), /^- \d\d:\d\d $/);
    await page.evaluate("editor.select()");
    await page.press("$('[aria-label=Checklist]')");
    await page.evaluate("editor.select()");
    await page.type("- [ ] one");
    await enter(page);
    await page.type("two");
    await page.key("Tab", { keyCode: 9 });
    assert.equal(await value(), "- [ ] one\n  - [ ] two");
    await page.evaluate("editor.select(6, 9)");
    await page.key("b", { modifiers: 2 });
    assert.equal(await value(), "- [ ] **one**\n  - [ ] two");
    await page.key("z", { modifiers: 4, commands: ["undo"] });
    assert.equal(await value(), "- [ ] one\n  - [ ] two");
    await page.evaluate("editor.select()");
    await page.type("line\n".repeat(60));
    assert.equal(await page.evaluate("box('.hb-md-editor').height"), 320);
    await escape(page);
    assert.deepEqual([await page.evaluate("$('.hb-md-editor')"), await asked(page, "setMemo")], [null, []]);
    await open(page, "Kick-off");
    await page.press("$('.hm-documents-row')");
    await page.press(button("Write Memo"));
    assert.equal(await page.evaluate("$('[aria-label=\"Insert Current Time\"]')"), null);
  });

  // parity: P11-093, P11-094
  check("meetings: a memo that changed under the editor is kept or loaded again", MEETINGS, async (page) => {
    await open(page);
    await page.press("$('.hm-documents-row')");
    await page.press(`${documentOf("memo")}.querySelector('.hm-small-link')`);
    await page.type(" mine");
    await change(page, "price", "{}", "{ memo: meetings.value.detail.memo + '\\n- 17:03 from the card' }");
    assert.deepEqual([await has(page, "1 more memo came in from the meeting card"), await page.evaluate(`${button("Save changes")}.disabled`)], [true, false]);
    await change(page, "price", "{}", "{ memo: 'all new' }");
    assert.deepEqual([await has(page, "The memo was changed elsewhere."), await page.evaluate(`${button("Save changes")}.disabled`)], [true, true]);
    await page.press("$('.hb-md-editor')");
    await page.key("Enter", { modifiers: 2 });
    assert.deepEqual(await asked(page, "setMemo"), []);
    await page.press(button("Load Latest Memo"));
    assert.deepEqual(await page.evaluate(`[editor.value, ${button("Save changes")}.disabled]`), ["all new", false]);
  });

  // parity: P11-104, P11-107
  check("meetings: materials are read, opened, added, written and removed", MEETINGS, async (page) => {
    await open(page);
    await page.press("$('.hm-documents-row')");
    const row = (index) => `document.querySelectorAll('.hm-material')[${index}]`;
    // parity: P11-101
    assert.deepEqual(await page.evaluate(`[${row(2)}.querySelector('.hm-material-reading').textContent, Boolean(${row(2)}.querySelector('.hm-material-reading .hb-spinner')), ${row(1)}.querySelector('.hm-material-failure').textContent, getComputedStyle(${row(1)}.querySelector('.hm-material-failure')).color === ${hue("warning")}, ${row(1)}.querySelector('.hm-material-links').textContent]`), ["Reading", true, "Couldn't read it. It needs a sign-in or a permission.", true, "Paste ContentRead AgainRemove"]);
    assert.ok(await page.evaluate(`${row(1)}.querySelector('.hm-material-links').getBoundingClientRect().y >= ${row(1)}.querySelector('.hm-material-failure').getBoundingClientRect().bottom`));
    // parity: P11-102
    assert.equal(await page.evaluate(`${row(0)}.querySelector('.hm-material-detail')`), null);
    await page.press(`${row(0)}.querySelector('button')`);
    assert.deepEqual(await page.evaluate(`[${row(0)}.querySelector('.hm-label').textContent, ${row(0)}.querySelector('.hb-md .hb-md-item').textContent.includes('Eight of ten put integrations before price'), ${row(0)}.querySelector('.hm-material-links').textContent]`), ["Picky's summary", true, "Open OriginalRead Again"]);
    assert.ok(await page.evaluate(`${row(0)}.querySelector('.hm-material-links').getBoundingClientRect().y >= ${row(0)}.querySelector('.hb-md').getBoundingClientRect().bottom`));
    // parity: P11-103
    await page.press(`${row(0)}.querySelector('.hm-material-links button')`);
    assert.deepEqual(await asked(page, "openLink"), [["https://www.notion.so/team/pricing"]]);
    await page.press(find(".hm-small-link", "Paste Content"));
    await page.type("what the document says");
    await refuse(page, "disconnected");
    await page.press(button("Save changes"));
    await shows(page, "Not connected to Picky.");
    assert.equal(await page.evaluate("$('.hm-material-form textarea').value"), "what the document says");
    await refuse(page);
    await page.press(button("Save changes"));
    await page.until("the row is open", `${row(1)}.querySelector('.hm-material-detail')`);
    // parity: P11-106
    assert.equal(await page.evaluate(`${row(1)}.querySelector('.hm-material-detail .hb-md').textContent.trim()`), "what the document says");
    assert.deepEqual([await page.evaluate(`${row(1)}.querySelector('.hm-material-links').textContent`), await has(page, "The materials changed. Apply them to the notes?")], ["EditOpen OriginalRemove", true]);
    await page.press(`${documentOf("materials")}.querySelector('header .hm-small-link')`);
    const add = find(".hm-material-form button", "Add");
    // parity: P11-105
    const lines = "(() => { const box = $('.hm-material-form textarea'); const { lineHeight, paddingTop, paddingBottom, borderTopWidth, borderBottomWidth } = getComputedStyle(box); return Math.round((box.offsetHeight - [paddingTop, paddingBottom, borderTopWidth, borderBottomWidth].reduce((sum, one) => sum + parseFloat(one), 0)) / parseFloat(lineHeight) * 100) / 100; })()";
    assert.equal(await page.evaluate(lines), 2);
    await page.type("one\ntwo\nthree\nfour");
    assert.equal(await page.evaluate(lines), 4);
    await page.type("\nmore".repeat(20));
    assert.equal(await page.evaluate(lines), 10);
    await page.evaluate("document.activeElement.select()");
    await page.key("Backspace", { keyCode: 8 });
    assert.deepEqual(await page.evaluate(`[document.activeElement.getAttribute('aria-label'), ${add}.disabled]`), ["Paste a link or text", true]);
    await page.type("x".repeat(8_001));
    assert.deepEqual([await page.evaluate(`${add}.disabled`), await has(page, "A material keeps up to 8,000 characters.")], [true, true]);
    await escape(page);
    assert.equal(await page.evaluate("$('.hm-material-form')"), null);
    await page.press(`${documentOf("materials")}.querySelector('header .hm-small-link')`);
    await page.type("https://example.com/a");
    await refuse(page, "disconnected");
    await page.press(add);
    await shows(page, "Not connected to Picky.");
    assert.deepEqual(await page.evaluate("[$('.hm-material-form textarea').value, document.querySelectorAll('.hm-material').length]"), ["https://example.com/a", 3]);
    await refuse(page);
    await page.press(add);
    await page.until("the link is a row", "document.querySelectorAll('.hm-material').length === 4");
    await page.press("[...document.querySelectorAll('.hm-material-links button')].filter((node) => node.textContent === 'Remove')[0]");
    await page.settle();
    assert.deepEqual([await asked(page, "addMaterial"), await asked(page, "removeMaterial")], [[["price", "https://example.com/a"], ["price", "https://example.com/a"]], [["price", "m2"]]]);
  });

  // parity: P11-099
  check("meetings: a material's row has its symbol, both ends of a long title, and its state on the right", MEETINGS, async (page) => {
    await open(page);
    const long = `https://www.notion.so/team/${"quarterly-planning-".repeat(12)}decisions-final`;
    await change(page, "price", "{}", `{ materials: [material('m1', { title: ${JSON.stringify(long)} }), material('m2', { state: 'reading', title: 'short' })] }`);
    await page.press("$('.hm-documents-row')");
    const title = "$('.hm-material-title')";
    await page.until("the title is cut", `${title}.textContent.includes("\u2026")`);
    const [shown, tip, lines, meta, order, symbols, state] = await page.evaluate(`[${title}.textContent, ${title}.title, ${title}.offsetHeight / parseFloat(getComputedStyle(${title}).lineHeight), $('.hm-material-meta').textContent, [...$('.hm-material-face').children].map((node) => Math.round(node.getBoundingClientRect().x)),
      [isSymbol($('.hm-material-face > svg'), 'doc.text'), isSymbol($('.hm-material-face > svg:last-child'), 'chevron.right')], box('.hm-material-reading', 0).right === $('.hm-material-face', 1).getBoundingClientRect().right]`);
    const [head, tail] = shown.split("\u2026");
    assert.ok(long.startsWith(head) && long.endsWith(tail) && Math.abs(head.length - tail.length) <= 1 && shown.length < long.length, shown);
    assert.deepEqual([tip, Math.round(lines * 100) / 100, symbols, state], [long, 2, [true, true], true]);
    assert.match(meta, /^Notion \u00b7 Link in Memo \u00b7 Read \d{1,2}:\d\d [AP]M$/);
    assert.deepEqual(order, [...order].sort((one, other) => one - other));
  });

  // parity: P11-109, P11-112, P11-125
  check("meetings: the lines of a transcript", MEETINGS, async (page) => {
    await open(page);
    await page.evaluate("meetingHost.isHolding = true");
    await page.press(find(".hm-tab", "Transcript"));
    await shows(page, "Loading the transcript");
    // parity: P11-108
    assert.deepEqual(await page.evaluate(`[Boolean($('.hm-lines .hm-working .hb-spinner')), css('.hm-lines .hm-working', 'color') === ${hue("text-tertiary")}]`), [true, true]);
    await refuse(page, "timedOut");
    await page.evaluate("meetingHost.release(); meetingHost.isHolding = false");
    await shows(page, "Couldn't load the transcript.");
    await refuse(page);
    await page.press(button("Try again"));
    await page.until("the lines are there", "document.querySelector('.hm-line')");
    assert.deepEqual(await page.evaluate("[$('.hm-line-time').textContent, box('.hm-speaker').width, css('.hm-line', 'content-visibility'), $('.hm-line-tag').textContent, $('.hm-speaker-notice').textContent.startsWith('Click a speaker')]"), ["0:00:04", 64, "auto", "Action \u00b7 Find the refunds in the failed payment log", true]);
    assert.deepEqual(await page.evaluate("[$('.hm-speaker', 0).querySelector('svg'), Boolean($('.hm-speaker', 1).querySelector('svg')), new Set([...document.querySelectorAll('.hm-line-text')].map((node) => Math.round(node.getBoundingClientRect().x))).size]"), [null, true, 1]);
    // parity: P11-122
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hm-line')].map((node) => [Boolean(node.querySelector('.hm-line-tag')), getComputedStyle(node).backgroundColor !== 'rgba(0, 0, 0, 0)'])"), [true, true, false, false, false, false, true, false].map((isTagged) => [isTagged, isTagged]));
    assert.ok(await page.evaluate("(() => { const probe = document.createElement('i'); probe.style.background = 'var(--picky-hub-color-action-tint)'; $('.hb').append(probe); const same = getComputedStyle(probe).backgroundColor === css('.hm-line', 'background-color'); probe.remove(); return same && box('.hm-line-tag').y >= box('.hm-line-text').bottom; })()"));
    // parity: P11-124
    assert.deepEqual(await page.evaluate(`[$('.hm-speaker').textContent, css('.hm-speaker', 'color') === ${hue("action")}, $('.hm-speaker', 1).textContent, css('.hm-speaker', 'color', 1) === ${hue("text-secondary")}]`), ["Me", true, "Speaker 2", true]);
    // parity: P11-113
    assert.ok(await page.evaluate("(() => { const range = document.createRange(); range.selectNodeContents($('.hm-line-text > span')); getSelection().removeAllRanges(); getSelection().addRange(range); return css('.hm-line-text > span', 'user-select') === 'text' && getSelection().toString() === \"Hello, let's start with the price of the yearly plan.\"; })()"));
    // parity: P11-108
    await open(page, "Stand-up", "Transcript");
    assert.ok(await has(page, "No transcript yet."));
    await change(page, "live", "{ status: 'paused', updatedAt: new Date().toISOString() }");
    assert.ok(await has(page, "No transcript yet."));
    await open(page, "Design review", "Transcript");
    assert.deepEqual([await has(page, "No transcript yet."), (await asked(page, "transcript")).some(([id]) => id !== "price")], [true, false]);
    // parity: P11-111
    await page.evaluate("meetingHost.lines = [{ startMs: 0, endMs: 1000, speaker: 'me', text: 'Hi' }, { startMs: 2000, endMs: 3000, speaker: 'them', text: 'Hello' }]");
    await open(page, "Kick-off", "Transcript");
    await page.until("the lines are there", "document.querySelector('.hm-line')");
    assert.deepEqual(await page.evaluate("[0, 1].map((index) => [$('.hm-speaker', index).textContent, box('.hm-speaker', index).width, box('.hm-line-time', index).right < box('.hm-speaker', index).x, box('.hm-speaker', index).right < box('.hm-line-text', index).x])"), [["Me", 36, true, true], ["Them", 36, true, true]]);
    await page.evaluate("meetingHost.lines = undefined");
    await open(page, "Can we raise", "Transcript");
    await page.until("the lines are there", "document.querySelector('.hm-line')");
    assert.deepEqual(await page.evaluate("[box('.hm-line-text').y > box('.hm-speaker').y, box('.hm-line-text').x === box('.hm-line-time').x, $('.hm-speaker').tagName]"), [true, true, "SPAN"]);
  });

  check("meetings: in a narrow window time and speaker stand above the words", MEETINGS, async (page) => {
    await open(page, PRICE, "Transcript");
    await page.until("the lines are there", "document.querySelector('.hm-line')");
    // parity: P11-111
    assert.deepEqual(await page.evaluate("[box('.hm-line-text').y >= box('.hm-speaker').bottom, box('.hm-line-text').x === box('.hm-line-time').x, box('.hm-speaker').x > box('.hm-line-time').right]"), [true, true, true]);
  }, NARROW);

  // parity: P11-114
  check("meetings: finding, playing and linking a line", MEETINGS, async (page) => {
    await open(page, PRICE, "Transcript");
    await page.until("the lines are there", "document.querySelector('.hm-line')");
    await page.press("$('.hm-find input')");
    await page.type("PRICE");
    assert.deepEqual(await page.evaluate("[$('.hm-matches').textContent, document.querySelectorAll('.hm-line mark').length, document.querySelectorAll('.hm-scrubber b').length, box('.hm-find .hb-framed').width <= 260, document.querySelectorAll('.hm-line').length]"), ["Matches: 3", 3, 3, true, 8]);
    // parity: P11-115
    assert.deepEqual(await page.evaluate("[$('.hm-unclear').textContent, box('.hm-unclear').x >= box('.hm-find .hb-framed').right, Math.abs(box('.hm-unclear').y + box('.hm-unclear').height / 2 - box('.hm-find .hb-framed').y - box('.hm-find .hb-framed').height / 2) < 1]"), ["Show unclear lines1", true, true]);
    await page.press("$('.hm-unclear [role=switch]')");
    await page.settle();
    assert.deepEqual(await page.evaluate("[document.querySelectorAll('.hm-line').length, $('.hm-line[data-suspect] svg[aria-label]').getAttribute('aria-label'), css('.hm-line[data-suspect] .hm-line-text', 'color')]"), [9, "This line may not be accurate", await page.evaluate(hue("text-tertiary"))]);
    assert.deepEqual(await asked(page, "player.load"), [[["/m/price/system.m4a", "/m/price/mic.m4a"]]]);
    // parity: P11-116
    await page.press("$('.hm-line-time', 1)");
    await page.settle();
    assert.deepEqual(await page.evaluate("[$('.hm-player time').textContent, $('.hm-play').getAttribute('aria-label'), box('.hm-play').width]"), ["0:04:12 / 1:08:05", "Pause", 26]);
    // parity: P11-118
    const bar = await page.box(".hm-scrubber");
    await page.click({ x: bar.x + bar.width / 4, y: bar.y + 13 });
    assert.ok(Math.abs(await page.evaluate("player.value.positionMs") - 1_021_250) <= 4_085_000 / bar.width);
    await page.drag({ x: bar.x + 10, y: bar.y + 13 }, { x: bar.x + bar.width / 2, y: bar.y + 13 });
    assert.ok(Math.abs(await page.evaluate("player.value.positionMs") - 2_042_500) < 20_000);
    await page.evaluate("globalThis.before = player.value.positionMs; $('.hm-scrubber').focus()");
    await page.key("ArrowLeft", { keyCode: 37 });
    assert.equal(await page.evaluate("before - player.value.positionMs"), 10_000);
    for (let step = 0; step < 3; step += 1) await page.key("ArrowRight", { keyCode: 39 });
    assert.equal(await page.evaluate("player.value.positionMs - before"), 20_000);
    // parity: P11-121
    const width = await page.evaluate("box('.hm-line-text').width");
    await page.mouse("mouseMoved", await page.centre(".hm-line-text"));
    await page.settle();
    assert.deepEqual(await page.evaluate("[css('.hm-line-link', 'opacity'), css('.hm-line-link', 'opacity', 1), box('.hm-line-text').width]"), ["1", "0", width]);
    const lasted = await lastsAsCheck(page, "$('.hm-line-link')");
    assert.ok(lasted >= 1_490 && lasted < 2_500, String(lasted));
    assert.deepEqual(await asked(page, "copyText"), [["picky://meeting/price?t=00:04"]]);
    // parity: P11-120
    await page.press("$('.hm-line-time', 1)");
    await page.press(find(".hm-tab", "Notes"));
    assert.deepEqual([(await asked(page, "player.stop")).length, await page.evaluate("player.value.isPlaying")], [1, false]);
    await page.press(find(".hm-tab", "Transcript"));
    await page.until("the player is back at the beginning", "document.querySelector('.hm-player time')?.textContent === '0:00:00 / 1:08:05'");
    await open(page, "Kick-off");
    assert.equal((await asked(page, "player.stop")).length, 2);
  });

  check("meetings: there is a player only over open files, and a time plays only then", MEETINGS, async (page) => {
    const look = "[Boolean($('.hm-player')), document.querySelectorAll('.hm-line').length, $('.hm-line-time').tagName]";
    await open(page, PRICE, "Transcript");
    await page.until("the lines are there", "document.querySelector('.hm-line')");
    await page.evaluate("globalThis.opened = player.value; player.value = { ...opened, isReady: false }");
    await page.settle();
    // parity: P11-119
    assert.deepEqual(await page.evaluate(look), [false, 8, "SPAN"]);
    await page.press("$('.hm-line-time', 1)");
    assert.deepEqual(await asked(page, "player.play"), []);
    await page.evaluate("player.value = opened");
    await page.settle();
    assert.deepEqual(await page.evaluate(look), [true, 8, "BUTTON"]);
    await page.press("$('.hm-line-time', 1)");
    await page.settle();
    assert.deepEqual([await asked(page, "player.seek"), (await asked(page, "player.play")).length, await page.evaluate("$('.hm-play').getAttribute('aria-label')")], [[[252_000]], 1, "Pause"]);
    // parity: P11-116
    await change(page, "price", "{ textOnly: true }");
    assert.deepEqual(await page.evaluate(look), [false, 8, "SPAN"]);
    await change(page, "price", "{ textOnly: undefined }");
    assert.equal(await page.evaluate("Boolean($('.hm-player'))"), true);
    await change(page, "price", "{ bytes: 0 }", "{ audio: [] }");
    assert.deepEqual(await page.evaluate(look), [false, 8, "SPAN"]);
  });

  // parity: P11-115
  check("meetings: the unclear switch goes under the find field where both do not fit", MEETINGS, async (page) => {
    await open(page, PRICE, "Transcript");
    await page.until("the switch is there", "document.querySelector('.hm-unclear')");
    assert.ok(await page.evaluate("box('.hm-unclear').y >= box('.hm-find .hb-framed').bottom && box('.hm-find .hb-framed').width >= 200"));
  }, NARROW);

  // parity: P11-126, P11-127, P11-128
  check("meetings: a voice gets a name, and the notes follow when the transcript is left", MEETINGS, async (page) => {
    await open(page, PRICE, "Transcript");
    await page.until("the lines are there", "document.querySelector('.hm-line')");
    // Who said an address is told by its end.
    const long = "someone.with.a.very.long.name@engineering.example.com";
    await change(page, "price", `{ attendees: [...meetings.value.meetings.find(({ id }) => id === 'price').attendees, { name: ${JSON.stringify(long)}, email: ${JSON.stringify(long)} }] }`);
    await page.press("$('.hm-speaker', 1)");
    assert.deepEqual(await page.evaluate(`((name) => [name.textContent, name.title, name.firstChild.scrollWidth > name.firstChild.clientWidth, name.lastChild.textContent.endsWith("@engineering.example.com".slice(-22)), name.lastChild.scrollWidth <= name.lastChild.clientWidth, name.getBoundingClientRect().right <= box('.hm-voices').right])([...document.querySelectorAll('.hm-voice .hm-name')].at(-1))`), [long, long, true, true, true, true]);
    await escape(page);
    await change(page, "price", `{ attendees: meetings.value.meetings.find(({ id }) => id === 'price').attendees.slice(0, 3) }`);
    await page.press("$('.hm-speaker', 1)");
    assert.deepEqual(await page.evaluate("[box('.hm-voices').width, [...document.querySelectorAll('.hm-voice')].map((node) => node.textContent)]"), [240, ["Me", "Maya", "Harsha"]]);
    await refuse(page, "disconnected");
    await page.press(find(".hm-voice", "Maya"));
    await shows(page, "Not connected to Picky.");
    assert.equal(await has(page, "Names saved."), false);
    await refuse(page);
    await page.press("$('.hm-speaker', 1)");
    await page.press(find(".hm-voice", "Maya"));
    await shows(page, "Names saved.");
    assert.equal(await page.evaluate("$('.hm-speaker', 1).textContent"), "Maya");
    await page.press("$('.hm-speaker', 1)");
    assert.deepEqual(await page.evaluate("[$('.hm-voice svg').closest('button').textContent, Boolean([...document.querySelectorAll('.hm-voice')].find((node) => node.textContent === 'Clear name'))]"), ["Maya", true]);
    await page.press("$('.hm-voices input')");
    await page.type("Dana");
    await enter(page);
    await page.settle();
    assert.deepEqual((await asked(page, "nameVoice")).at(-1), ["price", { runId: "run-1", voice: 2, isMe: false, name: "Dana" }]);
    assert.deepEqual(await asked(page, "summarizeScheduled"), []);
    await page.press(find(".hm-tab", "Notes"));
    await shows(page, "Rewriting the notes with the names");
    assert.deepEqual([await asked(page, "summarizeScheduled"), await page.evaluate("$('.hm-banner')")], [[["price"]], null]);
    await change(page, "price", "{ status: 'ready' }", "{ notes: { ...meetings.value.detail.notes, createdAt: new Date().toISOString() } }");
    assert.equal(await has(page, "Rewriting the notes"), false);
  });

  // parity: P11-129, P11-130, P11-131
  check("meetings: choosing which transcript is shown and used", MEETINGS, async (page) => {
    await open(page, PRICE, "Transcript");
    await page.until("the lines are there", "document.querySelector('.hm-line')");
    assert.deepEqual(await page.evaluate("[$('.hm-run [role=combobox]').textContent.endsWith('In use'), $('.hm-transcript-footer .hb-button').textContent]"), [true, "Write Notes Again"]);
    await page.press("$('.hm-run [role=combobox]')");
    await page.press("[...document.querySelectorAll('.hb-menu-row')].at(-1)");
    await page.settle();
    await page.press(button("Use this transcript"));
    await page.settle();
    assert.deepEqual(await asked(page, "useTranscript"), [["price", "run-0"]]);
    const later = (state) => change(page, "price", "{}", `{ runs: [...meetings.value.detail.runs.slice(0, 2), { id: 'run-9', meetingId: 'price', transcriber: 'apple', state: '${state}', createdAt: '2090-01-01T00:00:00Z' }] }`);
    await later("running");
    assert.deepEqual([await has(page, "Transcribing again (Apple)"), await page.evaluate("Boolean($('.hm-line'))")], [true, true]);
    await later("failed");
    assert.deepEqual([await has(page, "Couldn't transcribe again (Apple)"), await page.evaluate("Boolean($('.hm-line'))")], [true, true]);
  });

  // parity: P11-018, P11-132, P11-134, P11-135, P11-136, P11-137, P11-138
  check("meetings: the facts, the speaker count and the linked event", MEETINGS, async (page) => {
    await open(page, PRICE, "Info");
    assert.deepEqual(await page.evaluate("[[...document.querySelectorAll('.hm-fact dt')].map((node) => node.textContent), box('.hm-fact dt').width, asked('calendarEvents').length]"), [["Time", "Attendees", "Location", "Speakers", "Transcriber", "Size"], 72, 1]);
    assert.deepEqual(await page.evaluate(`[${fact("Transcriber")}.querySelector('dd').textContent, ${fact("Transcriber")}.querySelector('dd span').title, ${fact("Speakers")}.querySelector('dd').textContent, ${fact("Time")}.textContent.includes('The linked event starts at')]`), ["Groq \u00b7 Fast", "whisper-large-v3-turbo", "3Set from the number of attendees", true]);
    await page.press(`${fact("Speakers")}.querySelector('button')`);
    assert.equal(await page.evaluate("document.querySelectorAll('[role=menuitemradio]').length"), 21);
    await page.press(find("[role=menuitemradio]", "5"));
    await page.until("the question is there", "document.querySelector('.hb-dialog')");
    assert.match(await dialogText(page), /^Transcribe again\?The speaker count is now set to 5\..*TranscriptionGroq \u00b7 Fast/);
    await page.press(inDialog("Later"));
    await gone(page);
    assert.deepEqual([await asked(page, "edit"), await asked(page, "retranscribe")], [[["price", { speakerCount: 5 }]], []]);
    await page.press(button("Unlink"));
    await page.settle();
    assert.deepEqual([await asked(page, "unlinkEvent"), await page.evaluate(`Boolean(${button("Link calendar event")})`)], [[["price"]], true]);
    await page.evaluate("meetingHost.calendar = 'notConnected'");
    await page.press(find(".hm-tab", "Notes"));
    await page.press(find(".hm-tab", "Info"));
    await page.until("the way to a calendar is there", button("Connect Google in Integrations"));
    await page.press(button("Connect Google in Integrations"));
    assert.equal(await page.evaluate("harness.navigator.state.value.page"), "integrations");
  });

  // parity: P11-139, P11-140, P11-141
  check("meetings: deleting asks first and says what is lost", MEETINGS, async (page) => {
    await open(page, "Stand-up", "Info");
    assert.deepEqual([await page.evaluate(`[${button("Delete meeting")}.disabled, ${button("Delete Recording File")}.disabled]`), await has(page, "A meeting that is recording can't be deleted.")], [[true, true], true]);
    await open(page, PRICE, "Info");
    await page.press(button("Delete Recording File"));
    assert.ok((await dialogText(page)).includes("The transcript, notes, and action items stay."));
    await page.press(inDialog("Delete recording file"));
    await gone(page);
    assert.deepEqual(await asked(page, "deleteAudio"), [["price"]]);
    await page.press(button("Delete meeting"));
    await page.press(inDialog("Cancel"));
    await gone(page);
    assert.deepEqual(await asked(page, "delete"), []);
    await open(page, "Weekly sync", "Info");
    await page.press(button("Delete meeting"));
    assert.equal(await page.evaluate("$('.hb-dialog [aria-checked=true] .hb-radio-title').textContent"), "This meeting only");
    await page.press(find(".hb-dialog .hb-radio-title", "This recurring event from now on"));
    await page.press(inDialog("Delete meeting"));
    await gone(page);
    assert.deepEqual([await asked(page, "excludeSeries"), await asked(page, "delete")], [[["google:weekly", "Weekly sync"]], []]);
    await page.press(button("Delete meeting"));
    await page.press(inDialog("Delete meeting"));
    await gone(page);
    assert.deepEqual([await asked(page, "delete"), await page.evaluate(TITLE)], [[["soon"]], "Design review"]);
  });

  // parity: P11-142
  check("meetings: stopping a series asks with an ordinary button", EMPTY, async (page) => {
    await page.evaluate("confirmSeriesExclusion(harness.modals, 'Weekly sync', () => harness.calls.push(['stopped']))");
    await page.until("the question is there", "document.querySelector('.hb-dialog')");
    assert.ok(await page.evaluate(`${inDialog("Stop")}.classList.contains("hb-button-primary")`));
    await page.press(inDialog("Stop"));
    assert.equal((await asked(page, "stopped")).length, 1);
  });

  // parity: P11-143
  check("meetings: the facts of a conversation", MEETINGS, async (page) => {
    await open(page, "Can we raise", "Info");
    assert.deepEqual(await page.evaluate("[[...document.querySelectorAll('.hm-fact dt')].map((node) => node.textContent), $('.hm-event'), asked('calendarEvents').length]"), [["Persona", "How you talked", "Time", "Transcriber", "Recording"], null, 0]);
    assert.ok(await has(page, "Takes the other side and asks for evidence."));
    await page.press(`${fact("Recording")}.querySelector('button')`);
    await page.press(inDialog("Delete recording file"));
    await gone(page);
    assert.deepEqual([await asked(page, "deleteAudio"), await page.evaluate(`${fact("Recording")}.querySelector('dd').textContent`)], [[["talk"]], "None"]);
  });

  // parity: P11-144, P11-145, P11-146, P11-147, P11-148
  check("meetings: the time editor moves the start", MEETINGS, async (page) => {
    await open(page, PRICE, "Info");
    await page.press(button("Use the event's time"));
    assert.match(await dialogText(page), /Ends 10:13 AM \u00b7 1 hr, 8 min.*Filled in with the start of the linked event/);
    await page.press("$('.hb-dialog .hb-day-button', 1)");
    const list = await page.evaluate("({ width: box('.hm-times-popover').width, height: box('.hm-times').height, at: (() => { const [all, one] = [box('.hm-times'), box('.hm-times [aria-selected=true]')]; return Math.abs(one.y + one.height / 2 - all.y - all.height / 2); })(), chosen: $('.hm-times [aria-selected=true]').textContent })");
    assert.ok(list.width === 180 && list.height === 240 && list.at < 16 && list.chosen === "9:05 AM", JSON.stringify(list));
    await page.press(find(".hm-times button", "9:30 AM"));
    await page.press("$('.hb-dialog .hb-day-button', 0)");
    await page.key("ArrowLeft", { keyCode: 37 });
    await enter(page);
    await page.until("the month has closed", "!document.querySelector('.hb-month')");
    await page.press(inDialog("Save"));
    await gone(page);
    // The day before the meeting's, which was yesterday.
    assert.ok(await page.evaluate("(() => { const day = new Date(); day.setDate(day.getDate() - 2); day.setHours(9, 30, 0, 0); return asked('edit')[0][1].startedAt === day.toISOString(); })()"));
  });

  // parity: P11-149, P11-152
  check("meetings: attendees as chips, and the place on one line", MEETINGS, async (page) => {
    await open(page, PRICE, "Info");
    const chips = "[...document.querySelectorAll('.hm-chip-person')].map((node) => node.textContent)";
    await page.press(`${fact("Attendees")}.querySelector('button')`);
    await page.until("the field has the cursor", "document.activeElement.closest('.hm-chips')");
    assert.deepEqual(await page.evaluate(chips), ["Me", "Maya", "Harsha"]);
    await page.type("Lee <lee@x.y>,");
    await page.type("MAYA@example.com");
    await enter(page);
    assert.deepEqual(await page.evaluate(`[${chips}, Boolean($('.hb-dialog'))]`), [["Me", "Maya", "Harsha", "Lee"], true]);
    await page.press("$('[aria-label=\"Remove Harsha\"]')");
    // A pasted line break ends a name, as Return does; a long address keeps its end, and is whole in the tooltip.
    await page.evaluate("(() => { const data = new DataTransfer(); data.setData('text/plain', 'Ann\\r\\nsomeone.with.a.very.long.name@engineering.example.com'); document.activeElement.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data })); })()");
    await page.settle();
    assert.deepEqual([(await page.evaluate(chips)).slice(-2), await page.evaluate("document.activeElement.value")], [["Ann", "someone.with.a.very.long.name@engineering.example.com"], ""]);
    // parity: P11-150
    assert.deepEqual(await page.evaluate("((name) => [name.title, name.firstChild.scrollWidth > name.firstChild.clientWidth, name.lastChild.textContent, name.lastChild.scrollWidth <= name.lastChild.clientWidth, name.parentElement.offsetWidth])([...document.querySelectorAll('.hm-chip-person .hm-name')].at(-1))"), ["someone.with.a.very.long.name@engineering.example.com", true, "engineering.example.com".slice(-22), true, 260]);
    assert.equal(await page.evaluate("[...document.querySelectorAll('.hm-chip-person')].find((node) => node.textContent === 'Maya').querySelector('.hm-name').title"), "maya@example.com");
    for (const name of ["Ann", "someone.with.a.very.long.name@engineering.example.com"]) await page.press(`$('[aria-label="Remove ${name}"]')`);
    await page.type("Bobby");
    await page.press(inDialog("Save"));
    await gone(page);
    assert.deepEqual((await asked(page, "edit"))[0][1].attendees.map(({ name }) => name), ["me@example.com", "Maya", "Lee", "Bobby"]);
    await page.press(`${fact("Location")}.querySelector('button')`);
    await page.until("the field has the cursor", "document.activeElement.value === '3F'");
    await enter(page);
    await gone(page);
    assert.equal((await asked(page, "edit")).length, 1);
    await replace(page, `${fact("Location")}.querySelector('button')`, "y".repeat(600));
    await enter(page);
    await gone(page);
    assert.equal((await asked(page, "edit"))[1][1].location.length, 500);
    await change(page, "price", "{ location: 'Room 1', event: { ...meetings.value.detail.event, location: 'Room 1' } }");
    await page.press(`${fact("Location")}.querySelector('button')`);
    assert.ok((await dialogText(page)).includes("Changes here don't change your calendar."));
    await replace(page, "$('.hb-dialog input')", "x");
    await page.key("Backspace", { keyCode: 8 });
    await enter(page);
    await gone(page);
    assert.equal((await asked(page, "edit"))[2][1].location, "");
  });

  // parity: P11-153, P11-154, P11-155, P11-156
  check("meetings: the event picker", MEETINGS, async (page) => {
    await open(page, PRICE, "Info");
    await page.press(button("Change event"));
    await page.until("the events are there", "document.querySelector('.hm-event-row')");
    assert.deepEqual(await page.evaluate("[[...document.querySelectorAll('.hm-event-row')].map((node) => [node.querySelector('.hm-event-name > span').textContent, node.ariaChecked]), $('.hm-event-row em').textContent]"), [[["Stand-up", "false"], ["Price talk", "true"], ["Lunch", "false"]], "Overlaps the recording"]);
    await page.press("$('[aria-label=\"Next day\"]')");
    await page.until("another day is asked for", "asked('calendarEvents').length === 3");
    await page.evaluate("meetingHost.calendar = 'failed'");
    await page.press("$('[aria-label=\"Previous day\"]')");
    await shows(page, "Couldn't load the events.");
    assert.deepEqual(await page.evaluate(`[css('.hm-events', 'min-height'), ${inDialog("Link")}.disabled]`), ["120px", true]);
    await page.evaluate("meetingHost.calendar = 'listed'");
    await page.press(inDialog("Try again"));
    await page.until("the events are there", "document.querySelector('.hm-event-row')");
    await page.press("$('.hm-event-row', 2)");
    await page.press(inDialog("Link"));
    await gone(page);
    assert.equal((await asked(page, "linkEvent"))[0][1].title, "Lunch");
    await page.evaluate("meetingHost.calendar = 'notConnected'");
    await page.press(button("Change event"));
    await page.until("the way to a calendar is there", inDialog("Connect Google in Integrations"));
  });

  // parity: P11-157, P11-158, P11-159, P11-160, P11-161, P11-163
  check("meetings: a conversation starts from its sheet", MEETINGS, async (page) => {
    await page.press("$('.hm-list input')");
    await page.type("price");
    await page.press(button("Meeting with Picky"));
    await page.until("the agenda has the cursor", "document.activeElement.getAttribute('aria-label') === 'What do you want to talk about?'");
    const start = inDialog("Start Conversation");
    const chips = "[...document.querySelectorAll('.hm-persona')].map((node) => [node.textContent, node.ariaPressed])";
    assert.deepEqual(await page.evaluate(`[document.querySelector('.hb-dialog').offsetWidth, ${start}.disabled, ${chips}]`), [520, true, [["Picky", "true"], ["Thinking Partner", "false"], ["Devil's Advocate", "false"], ["Interviewer", "false"], ["+ Write your own", "false"]]]);
    await page.type("x".repeat(312));
    assert.deepEqual([await page.evaluate(`${start}.disabled`), await has(page, "Up to 300 characters. This has 312.")], [true, true]);
    await page.evaluate("document.activeElement.select()");
    await page.type("Next year's budget");
    await page.press("$('.hm-persona[aria-label=\"Write your own\"]')");
    await page.settle();
    assert.deepEqual(await page.evaluate(`[document.activeElement.getAttribute('aria-label'), ${start}.disabled, $('.hm-keep input').disabled]`), ["What is this persona like?", true, true]);
    await page.type("Only numbers");
    await page.press("$('.hm-keep [role=checkbox]')");
    assert.equal(await page.evaluate(`${start}.disabled`), true);
    await page.press("$('.hm-keep input')");
    await page.type("CFO");
    await page.press(find(".hb-segments button", "Hands-free"));
    await page.press(start);
    await gone(page);
    assert.deepEqual(await asked(page, "startVirtual"), [[{ title: "Next year's budget", savePersona: true, mode: "handsFree", persona: { name: "CFO", description: "Only numbers" } }]]);
    assert.deepEqual(await page.evaluate(`[${TITLE}, $('.hm-list input').value, asked('remember')]`), ["Next year's budget", "", [[{ mode: "handsFree" }]]]);
  });

  // parity: P11-162, P11-164
  check("meetings: without hands-free it is off with the reason, and a refusal is said in the sheet", MEETINGS, async (page) => {
    await page.evaluate("changeMeetings({ hasHandsFree: false })");
    await page.press(button("Meeting with Picky"));
    assert.deepEqual([await page.evaluate(`${find(".hb-segments button", "Hands-free")}.disabled`), await has(page, "Hands-free needs macOS 26 or later.")], [true, true]);
    await page.press("$('.hb-dialog textarea')");
    await page.type("Budget");
    await refuse(page, "meetingRecordingBusy");
    await enter(page);
    await page.until("the sheet says why", "document.querySelector('.hb-dialog .hb-inline-error')?.textContent === 'Another meeting is recording.'");
  });

  // parity: P11-165, P11-166, P11-167, P11-168, P11-169, P11-170
  check("meetings: personas are listed, written and deleted without losing the sheet", MEETINGS, async (page) => {
    await page.press(button("Meeting with Picky"));
    await page.press("$('.hb-dialog textarea')");
    await page.type("Budget");
    await page.press(inDialog("Manage"));
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hm-persona-list strong')].map((node) => node.textContent)"), ["Thinking Partner", "Devil's Advocate", "Interviewer"]);
    await page.press("$('[aria-label=\"Edit Interviewer\"]')");
    await page.until("the description has the cursor", "document.activeElement.getAttribute('aria-label') === 'What is this persona like?'");
    await refuse(page, "disconnected");
    await page.press(inDialog("Save"));
    await shows(page, "Couldn't save the persona. Try again.");
    await refuse(page);
    await page.press(inDialog("Cancel"));
    await page.press(inDialog("New Persona"));
    await page.until("the name has the cursor", "document.activeElement.getAttribute('aria-label') === 'Name'");
    assert.equal(await page.evaluate(`${inDialog("Save")}.disabled`), true);
    await page.type("CFO");
    await page.press("$('.hb-dialog textarea', 1)");
    await page.type("Only numbers");
    await page.press(find(".hb-segments button", "Me"));
    await page.press(inDialog("Save"));
    await page.until("the list is back", "document.querySelectorAll('.hm-persona-list li').length === 4");
    assert.deepEqual((await asked(page, "savePersona")).at(-1)[0], { name: "CFO", description: "Only numbers", opens: "me", feedback: "" });
    await page.press("$('[aria-label=\"Delete CFO\"]')");
    await page.evaluate("meetingHost.isHolding = true");
    await page.press(inDialog("Delete"));
    await page.settle();
    await escape(page);
    assert.equal(await page.evaluate("$('.hb-dialog .hb-button-danger').getAttribute('aria-busy')"), "true");
    await page.evaluate("meetingHost.release(); meetingHost.isHolding = false");
    await page.until("the list is back", "document.querySelectorAll('.hm-persona-list li').length === 3");
    await page.evaluate("changeMeetings({ personas: Array.from({ length: 50 }, (_, index) => ({ ...PERSONAS[0], id: String(index) })) })");
    await page.settle();
    assert.deepEqual([await page.evaluate(`${inDialog("New Persona")}.disabled`), await has(page, "You can keep up to 50 personas.")], [true, true]);
    await page.evaluate("changeMeetings({ personas: [] })");
    await page.settle();
    assert.ok(await has(page, "No personas yet. Make a new one."));
    await escape(page);
    assert.equal(await page.evaluate("$('.hb-dialog textarea').value"), "Budget");
  });

  // parity: P11-173, P11-174, P11-175, P11-176, P11-177, P11-178
  check("meetings: the two settings cards", { ...EMPTY, page: "settings" }, async (page) => {
    const [first, helpers] = ["#hub-settings-leaf-meetingTranscriber", "#hub-settings-leaf-meetingHelpers"];
    const inCard = (selector, index = 0) => `document.querySelectorAll('${helpers} ${selector}')[${index}]`;
    const set = (part) => page.evaluate(`change({ meetings: { changeFailed: false, settings: { transcriber: "groq:custom", calendarSync: true, briefings: true, briefingAuto: false, briefingLeadMinutes: 20, briefingInstructions: "", detectCalls: true, liveCandidates: true }, ...${part} } })`).then(() => page.settle());
    assert.deepEqual(await page.evaluate(`[$('${first} [role=combobox]').disabled, $('${helpers}').inert]`), [true, true]);
    await set("{}");
    const rows = "[...document.querySelectorAll('.hb-menu-row')].map((node) => node.textContent)";
    await page.press(`$('${first} [role=combobox]')`);
    assert.deepEqual(await page.evaluate(rows), ["Apple", "Groq \u00b7 Fast", "Groq \u00b7 Accurate", "Groq custom"]);
    await escape(page);
    await page.press(inCard("[role=combobox]"));
    assert.deepEqual(await page.evaluate(`${rows}.map((text) => parseInt(text))`), [5, 10, 15, 20, 30, 60]);
    await escape(page);
    assert.equal(await page.evaluate(`document.querySelectorAll('${helpers} [role=switch]').length`), 5);
    await page.press(inCard("textarea"));
    await page.type(`  ${"x".repeat(2_010)}  `);
    assert.deepEqual(await asked(page, "changeMeetings"), []);
    await enter(page);
    assert.equal((await asked(page, "changeMeetings"))[0][0].briefingInstructions.length, 2_000);
    await page.evaluate("document.activeElement.blur()");
    await set("{ changeFailed: true }");
    assert.equal(await page.evaluate(`document.querySelectorAll('${first} .hb-inline-error, ${helpers} .hb-inline-error').length`), 2);
    await page.press(inCard("[role=switch]", 1));
    await page.settle();
    assert.deepEqual(await page.evaluate(`[$('${helpers} textarea'), $('${helpers} [role=combobox]'), document.querySelectorAll('${helpers} [role=switch]').length, $('.hb-inline-error')]`), [null, null, 4, null]);
  });

  // parity: P11-064, P11-172
  check("meetings: a finished conversation goes on", MEETINGS, async (page) => {
    await open(page, "Can we raise");
    assert.deepEqual(await page.evaluate(`[${button("Continue Conversation")} !== undefined, [...document.querySelectorAll('.hm-notes .hm-label')].map((node) => node.textContent), box('.hm-tabs').height]`), [true, ["Feedback"], 32]);
    await page.press(button("Continue Conversation"));
    await page.settle();
    assert.deepEqual([await asked(page, "continueVirtual"), await page.evaluate("$('.hm-banner p').textContent.startsWith('In conversation')")], [[["talk"]], true]);
  });

  // parity: P11-064
  check("meetings: in a narrow window going on is the menu's first entry", MEETINGS, async (page) => {
    await open(page, "Can we raise");
    assert.equal(await page.evaluate(`Boolean(${button("Continue Conversation")})`), false);
    await page.press("$('[aria-label=More]')");
    assert.equal(await page.evaluate("$('.hb-menu-row').textContent"), "Continue Conversation");
  }, NARROW);
};
