/** The Inbox. The rules behind it are tested in src/hub/inbox/. */
import assert from "node:assert/strict";

const INBOX = { scene: "hub", page: "inbox", lang: "en" };
const button = (text, within = "document") => `[...${within}.querySelectorAll('button')].find((node) => node.textContent === ${JSON.stringify(text)})`;
const row = (title) => `[...document.querySelectorAll('.hin-row')].find((node) => node.querySelector('strong').textContent.startsWith(${JSON.stringify(title)}))`;
const tab = (name) => `[...document.querySelectorAll('.hin-tabs button')].find((node) => node.textContent.startsWith('${name}'))`;
const text = (page, selector) => page.evaluate(`$(${JSON.stringify(selector)})?.textContent.replaceAll('\\u202f', ' ') ?? null`);
const settled = (page) => page.evaluate("new Promise((done) => setTimeout(done, 30))").then(() => page.settle());
const fill = (page) => page.evaluate("fillInbox()").then(() => settled(page));
const sent = (page, name) => page.evaluate(`asked('inbox.host.${name}').map(([{ id }]) => id)`);
const press = (page, expression) => page.press(expression).then(() => settled(page));
const at = (page) => page.evaluate("harness.navigator.state.value.page");
const home = (page) => page.evaluate("harness.navigator.send({ type: 'show', page: 'inbox' })").then(() => settled(page));
const menu = (title) => `[...document.querySelectorAll('.hb-menu [role=menuitem]')].find((node) => node.textContent === ${JSON.stringify(title)})`;

export default (check) => {
  // parity: P11-193, P12-182, P12-183
  check("inbox: three tabs with counts over a list and the open item", INBOX, async (page) => {
    await fill(page);
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hin-tabs button:not([role])')].map((node) => [node.textContent, node.getAttribute('aria-pressed')])"), [["Scheduled 1", "false"], ["Remaining 3", "true"], ["Handled 1", "false"]]);
    assert.deepEqual(await page.evaluate("[$('.hin-list').offsetWidth - 1, $('.hin-row > i').offsetWidth, css('.hin-row[data-state=new] > strong', 'font-weight'), $('.hin-row-files').textContent]"), [290, 8, "600", "2"]);
    assert.match(await text(page, ".hin-row"), /^Weekly dependency reportScheduled job · weekly-deps2Today 9:00 AM$/);
    await press(page, tab("Handled"));
    const handled = await page.evaluate("css('.hin-row > strong', 'color')");
    await press(page, tab("Remaining"));
    assert.deepEqual(await page.evaluate("[css('.hin-row > strong', 'color'), css('.hin-row > strong', '-webkit-line-clamp')]").then(([color, lines]) => [color === handled, lines]), [false, "2"]);
    await page.size(760, 700);
    await settled(page);
    assert.equal(await page.evaluate("$('.hin-list').offsetWidth - 1"), 220);
  });

  // parity: P11-194
  check("inbox: the switch for arrival notices", INBOX, async (page) => {
    await fill(page);
    await page.press("$('.hin-tabs [role=switch]')");
    assert.deepEqual(await page.evaluate("[asked('inbox.setArrivalNotices'), $('.hin-tabs [role=switch]').getAttribute('aria-checked')]"), [[[false]], "false"]);
  });

  // parity: P11-197, P11-198
  check("inbox: only a page in view opens an item, and a link waits for the list", { ...INBOX, page: "conversation" }, async (page) => {
    await fill(page);
    await home(page);
    assert.deepEqual(await sent(page, "open"), ["deps-4"]);
    await page.evaluate("harness.navigator.send({ type: 'show', page: 'conversation' }); inbox.value.mailbox.items.length; fillInbox(inboxItems.map((item) => ({ ...item, state: 'new' })))");
    await settled(page);
    assert.deepEqual(await sent(page, "open"), ["deps-4"]);
    // Nor does it choose one when what was open has gone.
    await page.evaluate("fillInbox(inboxItems.filter(({ id }) => id !== 'deps-4').map((item) => ({ ...item, state: 'new' })))");
    await settled(page);
    assert.deepEqual(await sent(page, "open"), ["deps-4"]);
    await page.evaluate("inboxActions.mailbox({ type: 'reset' }); harness.open('picky://inbox/deps-3')");
    await settled(page);
    assert.equal(await page.evaluate("harness.navigator.state.value.requests.inbox.itemId"), "deps-3");
    await fill(page);
    assert.deepEqual([await page.evaluate("$('.hin-tabs [aria-pressed=true]').textContent"), await page.evaluate("inbox.value.mailbox.selectedId"), await page.evaluate("harness.navigator.state.value.requests.inbox ?? null")], ["Handled 1", "deps-3", null]);
    await page.evaluate("harness.open('picky://inbox/gone')");
    await settled(page);
    assert.equal(await page.evaluate("harness.navigator.state.value.requests.inbox ?? null"), null);
  });

  // parity: P12-184
  check("inbox: a row under the pointer swaps its time for two buttons and keeps its height", INBOX, async (page) => {
    await fill(page);
    const height = await page.evaluate(`${row("Design review")}.offsetHeight`);
    const at = await page.evaluate(`(() => { const { x, y, width } = ${row("Design review")}.getBoundingClientRect(); return { x: x + width / 2, y: y + 12 }; })()`);
    await page.mouse("mouseMoved", at);
    await page.settle();
    assert.deepEqual(await page.evaluate(`[${row("Design review")}.offsetHeight, getComputedStyle(${row("Design review")}.querySelector('time')).visibility, ${row("Design review")}.querySelector('.hin-row-actions').offsetWidth]`), [height, "hidden", 50]);
    await press(page, `${row("Design review")}.querySelector('[aria-label=Handled]')`);
    assert.deepEqual([await sent(page, "setDone"), await page.evaluate("inbox.value.mailbox.selectedId")], [["brief"], "deps-4"]);
  });

  // parity: P12-185, P12-189, P11-199
  check("inbox: the row's menu, by a right click and by the menu key", INBOX, async (page) => {
    await fill(page);
    const open = (title) => page.evaluate(`${row(title)}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 250 }))`).then(() => page.settle());
    await open("The release");
    const rows = (menu) => page.evaluate(`[...document.querySelectorAll('.hb-menu')].at(${menu}).querySelectorAll(':scope > .hb-menu-rows > [role]').values().map((node) => node.textContent).toArray()`);
    assert.deepEqual(await rows(0), ["Handled", "Remind me again", "Copy link", "", "Delete"]);
    // The times are a menu of their own, as on the Mac.
    await press(page, menu("Remind me again"));
    assert.deepEqual(await rows(1), ["Tomorrow, same time", "In 3 days", "In a week"]);
    await press(page, menu("In 3 days"));
    const [{ id, at: when }] = (await page.evaluate("asked('inbox.host.reschedule')"))[0];
    assert.deepEqual([id, Math.round((when - Date.now()) / 86_400_000), when % 60_000], ["release", 3, 0]);
    await open("Design review");
    assert.equal(await page.evaluate("document.querySelectorAll('.hb-menu [aria-haspopup]').length"), 0);
    await press(page, menu("Copy link"));
    assert.deepEqual(await page.evaluate("asked('inbox.copy')"), [["picky://inbox/brief"]]);
    await page.press(row("Weekly"));
    await page.evaluate("$('.hin-list').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))");
    await page.settle();
    await page.key("ArrowUp");
    await page.key("Enter");
    await settled(page);
    assert.deepEqual([await text(page, ".hin-undo span"), await page.evaluate("document.activeElement.className.includes('hin-list')")], ["Deleted", true]);
  });

  // parity: P12-186, P12-187, P12-188, P11-200
  check("inbox: the list has the keyboard", INBOX, async (page) => {
    await fill(page);
    await press(page, row("Weekly"));
    const open = () => page.evaluate("inbox.value.mailbox.selectedId");
    await page.key("ArrowDown");
    await settled(page);
    assert.equal(await open(), "brief");
    for (let step = 0; step < 3; step += 1) await page.key("ArrowDown");
    assert.equal(await open(), "release");
    await page.key("e", { code: "KeyE", modifiers: 2, keyCode: 69 });
    assert.deepEqual(await sent(page, "setDone"), []);
    // What a Korean input method reports for the same key.
    await page.key("Process", { code: "KeyE", keyCode: 229 });
    await settled(page);
    assert.deepEqual([await sent(page, "setDone"), await open()], [["release"], "brief"]);
    // Both keys of a full keyboard that delete.
    await page.key("Delete", { keyCode: 46 });
    await settled(page);
    assert.equal(await page.evaluate(`${row("Design review")} ?? null`), null);
    await press(page, button("Undo"));
    await press(page, row("Design review"));
    await page.key("Backspace", { keyCode: 8 });
    await settled(page);
    assert.deepEqual([await page.evaluate(`${row("Design review")} ?? null`), await sent(page, "remove"), await open()], [null, [], "deps-4"]);
    await press(page, button("Undo"));
    assert.equal(await page.evaluate(`Boolean(${row("Design review")})`), true);
    // A row below the edge is brought into view.
    await page.evaluate("fillInbox(Array.from({ length: 40 }, (_, index) => ({ ...inboxItems[1], id: `many-${index}`, title: `Many ${index}`, state: 'pending', topic: undefined })))");
    await press(page, row("Many 0"));
    for (let step = 0; step < 20; step += 1) await page.key("ArrowDown");
    await settled(page);
    assert.ok(await page.evaluate("$('.hin-list').scrollTop > 0 && box('.hin-row[aria-selected=true]').bottom <= box('.hin-list').bottom + 1"));
  });

  // parity: P11-200, P12-188, P22-202
  check("inbox: a deletion is sent when five seconds have passed", INBOX, async (page) => {
    await page.evaluate("const later = setTimeout; globalThis.waits = []; globalThis.setTimeout = (run, ms, ...rest) => { waits.push(ms); return later(run, ms === 5000 ? 200 : ms, ...rest); }");
    await fill(page);
    await press(page, "$('.hin-buttons [aria-label=Delete]')");
    assert.deepEqual([await sent(page, "remove"), await page.evaluate("waits.includes(5000)")], [[], true]);
    await page.until("the bar has gone", "!$('.hin-undo')");
    assert.deepEqual(await sent(page, "remove"), ["deps-4"]);
  });

  // parity: P12-189
  check("inbox: a screen reader hears what is new and which row is open", INBOX, async (page) => {
    await fill(page);
    assert.match(await page.evaluate(`${row("Design review")}.getAttribute('aria-label')`), /^New, Design review, Meeting briefing · starts 2:00.PM, Today 8:30.AM$/);
    assert.equal(await page.evaluate("document.getElementById($('.hin-list').getAttribute('aria-activedescendant')).getAttribute('aria-selected')"), "true");
  });

  // parity: P12-192, P12-193, P12-202
  check("inbox: the head shows at once, then the body as reading text with its files", INBOX, async (page) => {
    await page.evaluate("answersInbox.bodies = false");
    await fill(page);
    assert.deepEqual([await text(page, ".hin-title h2"), await page.evaluate("Boolean($('.hin-body .hb-spinner'))")], ["Weekly dependency report", true]);
    await page.evaluate("answersInbox.bodies = true; inboxActions.mailbox({ type: 'quietlyFailed', command: 'read', id: 'deps-4' })");
    await fill(page);
    await page.until("the text is rendered", "$('.hb-reading table')");
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hb-reading li')].map((node) => node.textContent)"), ["esbuild 0.28", "vitest 5"]);
    await page.press("$('.hb-reading a')");
    await page.press("$('.hin-file')");
    await page.evaluate("$('.hin-file').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 500, clientY: 400 }))");
    await page.settle();
    await page.press(menu("Show in Finder"));
    assert.deepEqual(await page.evaluate("[asked('inbox.openLink'), asked('inbox.openAttachment'), $('.hin-file em').textContent]"), [[["https://example.com/checks"]], [["/files/report.csv", false], ["/files/report.csv", true]], "12 KB"]);
    // The end of the name stays whole.
    assert.deepEqual(await page.evaluate("(() => { const [head, tail] = $('.hin-file strong').children; return [tail.textContent, tail.scrollWidth <= tail.clientWidth + 1, getComputedStyle(head).textOverflow]; })()"), ["report.csv", true, "ellipsis"]);
    await page.size(1600, 700);
    await settled(page);
    assert.equal(await page.evaluate("$('.hb-reading').offsetWidth"), 600);
    const fixed = await page.evaluate("[box('.hin-title').y, box('.hin-buttons').y]");
    await page.evaluate("$('.hin-body').scrollTop = 200");
    assert.deepEqual(await page.evaluate("[box('.hin-title').y, box('.hin-buttons').y]"), fixed);
  });

  // parity: P12-195, P11-205
  check("inbox: a topic leads to its other items, in whichever tab they are", INBOX, async (page) => {
    await fill(page);
    await page.press("$('.hin-topic')");
    assert.deepEqual(await page.evaluate("[$('.hin-topic-menu').offsetWidth, [...document.querySelectorAll('.hin-topic-menu button')].map((node) => [Boolean(node.querySelector('.hin-topic-check svg')), node.querySelector('em')?.textContent ?? ''])]"), [380, [[true, ""], [false, "Handled"]]]);
    await press(page, "$('.hin-topic-menu button', 1)");
    assert.deepEqual([await page.evaluate("$('.hin-tabs [aria-pressed=true]').textContent"), await page.evaluate("inbox.value.mailbox.selectedId")], ["Handled 1", "deps-3"]);
    await press(page, button("Show latest"));
    assert.deepEqual([await page.evaluate("$('.hin-tabs [aria-pressed=true]').textContent"), await page.evaluate("inbox.value.mailbox.selectedId")], ["Remaining 3", "deps-4"]);
  });

  // parity: P12-196, P12-198, P12-199, P12-194
  check("inbox: a scheduled item is received now or moved, and has no field", INBOX, async (page) => {
    await fill(page);
    await press(page, tab("Scheduled"));
    assert.match(await text(page, ".hin-arrives"), /^Arrives Fri, Dec 25/);
    assert.deepEqual([await page.evaluate("Boolean($('.hin-row time svg'))"), await text(page, ".hin-row time")], [true, "Fri, Dec 25, 9:00 AM"]);
    assert.match(await text(page, ".hin-meta"), /Scheduled Yesterday 9:00 AM/);
    assert.deepEqual(await page.evaluate("[$('.hin-continue'), [...document.querySelectorAll('.hin-buttons button')].map((node) => node.getAttribute('aria-label') ?? node.textContent)]"), [null, ["Receive now", "Change time", "Open conversation", "Delete"]]);
    await page.press(button("Change time"));
    assert.equal(await page.evaluate("document.querySelectorAll('.hin-remind-row em').length"), 3);
    await page.press("[...document.querySelectorAll('.hin-remind-row')].at(-1)");
    const { left, right } = await page.evaluate("(() => { const { left, right } = $('.hb-popover').getBoundingClientRect(); return { left, right }; })()");
    assert.ok(left >= 0 && right <= 1020);
    await page.press("$('.hin-custom-time input')");
    await page.evaluate("document.activeElement.select()");
    await page.type("soon");
    await page.key("Enter", { text: "\r" });
    assert.deepEqual(await page.evaluate("[$('.hin-custom-time input').getAttribute('aria-invalid'), asked('inbox.host.reschedule').length]"), ["true", 0]);
    await page.pick("$('.hin-custom-row [role=combobox]')", "Other date…");
    await page.press("$('[aria-label=\"Next month\"]')");
    assert.equal(await page.evaluate("document.querySelectorAll('.hin-month > div:last-child button').length"), 42);
    await page.press("[...document.querySelectorAll('.hin-month > div:last-child button:enabled')][9]");
    await page.evaluate("$('.hin-custom-time input').focus(); document.activeElement.select()");
    await page.type("1507");
    await page.key("Enter", { text: "\r" });
    await settled(page);
    const when = new Date((await page.evaluate("asked('inbox.host.reschedule')"))[0][0].at);
    assert.deepEqual([when.getHours(), when.getMinutes(), await page.evaluate("$('.hb-popover')")], [15, 7, null]);
    await press(page, button("Receive now"));
    assert.deepEqual(await sent(page, "receiveNow"), ["trip"]);
  });

  // parity: P12-197, P12-201, P11-199
  check("inbox: the buttons of an item wrap instead of leaving the pane", INBOX, async (page) => {
    await page.size(1300, 700);
    await fill(page);
    const tops = () => page.evaluate("new Set([...document.querySelectorAll('.hin-buttons button')].map((node) => Math.round(box('.hin-buttons').y - node.getBoundingClientRect().y))).size");
    assert.equal(await tops(), 1);
    await page.size(800, 700);
    await settled(page);
    assert.deepEqual([await tops(), await page.evaluate("[...document.querySelectorAll('.hin-buttons button')].every((node) => node.getBoundingClientRect().right <= $('.hin-browser').getBoundingClientRect().right)")], [2, true]);
    await page.press("$('[aria-label=\"Copy link\"]')");
    assert.deepEqual(await page.evaluate("asked('inbox.copy')"), [["picky://inbox/deps-4"]]);
    await press(page, button("Handled"));
    await press(page, tab("Handled 2"));
    await press(page, button("Back to remaining"));
    assert.deepEqual(await page.evaluate("asked('inbox.host.setDone').map(([{ done }]) => done)"), [true, false]);
  });

  // parity: P12-200, P11-203
  check("inbox: opening the source goes where the item came from", INBOX, async (page) => {
    await fill(page);
    await press(page, button("Open scheduled job"));
    assert.equal(await at(page), "calendar");
    await home(page);
    await press(page, row("The release"));
    await press(page, button("Open Pickle"));
    await page.evaluate("changeInbox({ livePickles: new Set() })");
    await page.settle();
    assert.deepEqual([await page.evaluate("asked('inbox.openPickle')"), await page.evaluate(`${button("Open Pickle")}.disabled`)], [[["s1"]], true]);
    await press(page, row("Design review"));
    await press(page, button("Open meeting"));
    assert.deepEqual([await page.evaluate("asked('inbox.openMeeting')"), await at(page)], [[["m1"]], "meetings"]);
    for (const kind of ["cli", "remote"]) {
      await page.evaluate(`fillInbox([{ ...inboxItems[1], id: '${kind}', source: { kind: '${kind}', label: 'bot' }, topic: undefined }])`);
      await home(page);
      assert.deepEqual(await page.evaluate("[$('.hin-row').textContent.includes('bot'), [...document.querySelectorAll('.hin-buttons button')].some((node) => node.textContent.startsWith('Open'))]"), [true, false], kind);
    }
  });

  // parity: P12-203, P12-204, P11-201, P11-202
  check("inbox: words written under an item go to whoever left it, and stay when they do not arrive", INBOX, async (page) => {
    await fill(page);
    const field = "$('.hin-continue input')";
    await page.press(field);
    await page.type("Later");
    await press(page, row("The release"));
    assert.deepEqual(await page.evaluate(`[${field}.value, ${field}.placeholder]`), ["", "Continue with Release notes"]);
    await page.evaluate("answersInbox.sends = false");
    await page.press(field);
    await page.type("Ship it");
    await page.evaluate(`${field}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true }))`);
    assert.equal(await page.evaluate("asked('inbox.send').length"), 0);
    await page.key("Enter", { text: "\r" });
    await settled(page);
    assert.deepEqual([await page.evaluate(`${field}.value`), await text(page, ".hin-continue .hb-inline"), await page.evaluate("asked('inbox.openPickle').length")], ["Ship it", "Couldn't send. Try again.", 0]);
    await page.evaluate("answersInbox.sends = true; answersInbox.delay = 1500");
    const before = await page.evaluate("asked('inbox.send').length");
    await page.press("$('.hin-send')");
    await page.key("Enter", { text: "\r" });
    // One at a time, also from another item.
    await page.press(row("Weekly"));
    await page.press(field);
    await page.key("Enter", { text: "\r" });
    assert.equal(await page.evaluate("asked('inbox.send').length"), before + 1);
    await page.until("it was sent", "asked('inbox.openPickle').length === 1");
    await page.evaluate("answersInbox.delay = 0");
    assert.deepEqual(await page.evaluate("[asked('inbox.send').at(-1).slice(0, 2), Object.keys(asked('inbox.send').at(-1)[2]), asked('inbox.openPickle')]"), [[{ kind: "pickle", sessionId: "s1" }, "Ship it"], ["id", "title"], [["s1"]]]);
    await press(page, row("Weekly"));
    assert.equal(await page.evaluate(`${field}.value`), "Later");
    await press(page, "$('.hin-send')");
    assert.deepEqual([await page.evaluate("asked('inbox.send').at(-1)[0].kind"), await at(page)], ["main", "conversation"]);
  });

  // parity: P12-205, P12-206, P12-207, P12-208, P11-204
  check("inbox: a briefing has its meeting's switch and no reminder", INBOX, async (page) => {
    await fill(page);
    await press(page, row("Design review"));
    assert.equal(await page.evaluate(`${button("Remind me again")} ?? null`), null);
    await page.press("$('.hin-record [role=switch]')");
    assert.deepEqual(await page.evaluate("asked('inbox.setAutoRecord')"), [["m1", true]]);
    // parity: P11-142
    await page.press(button("Stop Making It a Meeting"));
    assert.deepEqual(await page.evaluate("asked('inbox.excludeSeries')"), []);
    assert.deepEqual(await page.evaluate("[$('.hb-dialog h2').textContent, $('.hb-dialog p').textContent, [...document.querySelectorAll('.hb-dialog footer button')].map((node) => [node.textContent, node.className.match(/hb-button-(\\w+)/)[1]])]"), [
      "Stop making this recurring event a meeting?", "From the next occurrence of Design review on, Picky plans no meeting and sends no briefing. This occurrence's planned meeting and briefing are removed too.\n\nThe event stays in your calendar, where you can change this back anytime.", [["Cancel", "secondary"], ["Stop", "primary"]],
    ]);
    await page.press(button("Stop", "$('.hb-dialog')"));
    assert.deepEqual(await page.evaluate("asked('inbox.excludeSeries')"), [["google:weekly", "Design review"]]);
    await page.evaluate("changeInbox({ meetings: { m1: { ...inbox.value.meetings.m1, status: 'ready' } } })");
    await page.settle();
    assert.equal(await page.evaluate("$('.hin-record')"), null);
    await page.evaluate("changeInbox({ meetings: {} })");
    await page.settle();
    assert.deepEqual([await page.evaluate(`${button("Open meeting")} ?? null`), await text(page, ".hin-body .hc-hint")], [null, "You’ll be told when a new briefing arrives."]);
  });

  // parity: P11-195, P12-209, P12-210, P12-211
  check("inbox: every empty case says what it is, in the same place", INBOX, async (page) => {
    const title = () => text(page, ".hin-empty h2");
    const marks = new Set();
    const mark = async () => marks.add(await page.evaluate("$('.hin-empty .hb-empty-mark').innerHTML"));
    await mark();
    assert.equal(await title(), "Your inbox is empty");
    await page.press("$('.hin-examples p')");
    assert.deepEqual(await page.evaluate("harness.calls.filter(([name]) => name.startsWith('inbox.') && name !== 'inbox.mailbox')"), []);
    await fill(page);
    const place = await page.evaluate("box('.hin-browser')");
    await page.evaluate("fillInbox(inboxItems.filter(({ state }) => state === 'scheduled'))");
    await settled(page);
    assert.deepEqual([await title(), await page.evaluate("box('.hin-empty')"), await page.evaluate("$('.hin-examples')")], ["You're all caught up", place, null]);
    await mark();
    assert.match(await text(page, ".hin-next"), /^Next · Fri, Dec 25.*Check in for the flight/);
    await press(page, tab("Handled"));
    assert.equal(await title(), "Nothing handled yet");
    await mark();
    await press(page, tab("Remaining"));
    await press(page, "$('.hin-next')");
    assert.deepEqual([await page.evaluate("$('.hin-tabs [aria-pressed=true]').textContent"), await page.evaluate("inbox.value.mailbox.selectedId")], ["Scheduled 1", "trip"]);
    await page.evaluate("fillInbox(inboxItems.filter(({ state }) => state === 'done'))");
    await settled(page);
    assert.equal(await title(), "Nothing scheduled");
    await mark();
    assert.equal(marks.size, 4);
  });

  // parity: P11-196, P23-253, P21-154
  check("inbox: a full mailbox and a refused change are said above the tabs", INBOX, async (page) => {
    await fill(page);
    await page.evaluate("inboxActions.mailbox({ type: 'snapshot', revision: 99, items: inboxItems, usage: { items: 1900, maxItems: 2000, attachmentBytes: 0, maxAttachmentBytes: 1 } }); inboxActions.mailbox({ type: 'changeFailed' })");
    await page.settle();
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hin-page > .hb-inline')].map((node) => [node.textContent.split('.').slice(0, 2).join('.'), node.getBoundingClientRect().y < box('.hin-tabs').y])"), [["Your inbox is almost full. Deleting handled items frees up space", true], ["Couldn't make that change. Try again in a moment", true]]);
  });
};
