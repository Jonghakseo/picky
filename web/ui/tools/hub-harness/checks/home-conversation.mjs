/** The conversation with the main agent in the Hub. The rules behind it are tested in src/hub/conversation/. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/** The generated drawings of the icon `waveform`: its line names them. */
const GLYPHS = readFileSync(new URL("../../../src/icon/glyphs.generated.ts", import.meta.url), "utf8").split("\n");
const WAVEFORM = [...GLYPHS.find((line) => line.startsWith("export const waveform ")).matchAll(/[RF]_\w+/g)].map(([name]) => GLYPHS.find((line) => line.startsWith(`const ${name}:`))).join();

const TALK = { scene: "hub", page: "conversation", lang: "en" };
const button = (text, within = "document") => `[...${within}.querySelectorAll('button')].find((node) => node.textContent === ${JSON.stringify(text)})`;
const set = (page, part) => page.evaluate(`changeConversation(${part})`).then(() => page.settle());
const wait = (page, ms) => page.evaluate(`new Promise((done) => setTimeout(done, ${ms}))`);
const text = (page, selector) => page.evaluate(`$(${JSON.stringify(selector)})?.textContent.replaceAll('\\u202f', ' ') ?? null`);
const fromEnd = "(() => { const { scrollHeight, scrollTop, clientHeight } = $('.hv-scroll'); return Math.round(scrollHeight - scrollTop - clientHeight); })()";
const long = (count) => `{ messages: longConversation(${count}), tasks: [], decisions: [] }`;
const field = "$('.hv-field textarea')";
const menu = (title) => `[...document.querySelectorAll('.hb-menu [role=menuitem]')].find((node) => node.textContent === ${JSON.stringify(title)})`;
const decision = (part) => `{ decisions: [{ ...conversation.value.decisions[0], ...${part} }] }`;
const task = (part) => `{ tasks: [{ ...conversation.value.tasks[0], ...${part} }] }`;
const handed = (part = "{}") => `{ ...${decision("{ state: 'pickle', pickle: { state: 'created', sessionId: 'p1' } }")}, pickles: { p1: { title: 'Fix the discount math', status: 'running', notifies: false, ...${part} } } }`;

export default (check) => {
  // parity: P11-206, P11-207, P11-211
  check("conversation: a fixed head and field around a column of 780 points", TALK, async (page) => {
    await page.size(1400, 700);
    await page.settle();
    const places = await page.evaluate("[box('.hv-head > div'), box('.hv-entries > div'), box('.hv-field')].map(({ x, width }) => [x, width])");
    assert.deepEqual(places, Array(3).fill([places[0][0], 780]));
    const head = await page.evaluate("box('.hv-head').y");
    await page.evaluate("$('.hv-scroll').scrollTop = 0");
    assert.equal(await page.evaluate("box('.hv-head').y"), head);
    assert.deepEqual([await text(page, ".hv-head p"), await page.evaluate("[$('.hv-head p').title, css('.hv-head p', '-webkit-line-clamp')]")], ["Pick up your latest conversation with Picky.", ["Picky", "2"]]);
    await set(page, "{ messages: [], tasks: [], decisions: [] }");
    assert.equal(await text(page, ".hb-empty h3"), "No conversations with Picky yet");
    await set(page, "{ isLoaded: false }");
    assert.equal(await page.evaluate("$('.hb-empty')"), null);
  });

  // parity: P11-208, P11-209, P11-210, P23-091
  check("conversation: the menu copies, starts anew and leads to the name", TALK, async (page) => {
    const open = () => page.press("$('.hv-head .hb-glyph-button')");
    await open();
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hb-menu-row')].map((node) => node.textContent)"), ["Copy resume command", "New conversation", "Change name"]);
    await page.press(menu("Copy resume command"));
    assert.deepEqual(await page.evaluate("[asked('conversation.copy')[0][0].startsWith('cd '), $('.hv-head [role=status]').textContent]"), [true, "Copied"]);
    await page.until("the note has gone", "!$('.hv-head [role=status]')", 3_000);
    await set(page, "{ resumeCommand: undefined, isResetting: true }");
    await open();
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hb-menu-row')].map((node) => [node.textContent, node.getAttribute('aria-disabled')])"), [["New conversation", "true"], ["Change name", null]]);
    await page.evaluate("const { navigator } = harness; const { send } = navigator; globalThis.moves = []; navigator.send = (event) => { moves.push(event); send(event); }");
    await page.press(menu("Change name"));
    assert.deepEqual(await page.evaluate("[harness.navigator.state.value.page, moves[0]]"), ["settings", { type: "showSettings", leaf: "mainAgentName" }]);
  });

  // parity: P11-212, P21-234
  check("conversation: opens at its newest message, also when the page is seen for the first time", { ...TALK, page: "inbox" }, async (page) => {
    await set(page, long(60));
    await page.evaluate("globalThis.tops = []; new MutationObserver(() => { const box = $('.hv-scroll'); if (box) tops.push(box.scrollTop > 0); }).observe(document.body, { childList: true, subtree: true }); harness.navigator.send({ type: 'show', page: 'conversation' })");
    await wait(page, 200);
    assert.deepEqual(await page.evaluate(`[${fromEnd}, tops.includes(false), document.querySelectorAll('.hv-message').length]`), [0, false, 60]);
  });

  // parity: P11-213
  check("conversation: follows a new message at the end, and offers it to someone who reads further up", TALK, async (page) => {
    await set(page, long(20));
    await wait(page, 300);
    assert.equal(await page.evaluate(fromEnd), 0);
    const places = await page.evaluate(`new Promise((done) => {
      const [seen, start] = [new Set(), performance.now()];
      changeConversation({ messages: longConversation(21) });
      const look = () => { seen.add(${fromEnd}); if (performance.now() - start < 400) requestAnimationFrame(look); else done([...seen]); };
      requestAnimationFrame(look);
    })`);
    // It glides there instead of jumping.
    assert.ok(places.length > 2 && places.at(-1) === 0, String(places));
    await page.evaluate("$('.hv-scroll').scrollTop = 100");
    await page.settle();
    await set(page, long(22));
    await wait(page, 250);
    assert.equal(await page.evaluate("$('.hv-scroll').scrollTop"), 100);
    await page.press(button("New messages"));
    await wait(page, 300);
    assert.deepEqual(await page.evaluate(`[${fromEnd}, Boolean($('.hv-news'))]`), [0, false]);
  });

  // parity: P11-214, P12-218
  check("conversation: goes to the reply that was asked for, once the transcript has it", TALK, async (page) => {
    const ask = (index) => page.evaluate(`harness.navigator.send({ type: 'showConversation', replyDate: Date.parse(longConversation(40)[${index}].createdAt) })`).then(() => page.settle());
    const topOf = (index) => page.evaluate(`Math.round($('[data-entry="l${index}"]').getBoundingClientRect().y - box('.hv-scroll').y) || 0`);
    await set(page, "{ isLoaded: false, messages: [], tasks: [], decisions: [] }");
    await ask(9);
    assert.equal(await page.evaluate("Boolean(harness.navigator.state.value.requests.conversation)"), true);
    await set(page, "{ isLoaded: true, messages: longConversation(40) }");
    await wait(page, 300);
    assert.deepEqual([await topOf(9), await page.evaluate("harness.navigator.state.value.requests.conversation ?? null")], [0, null]);
    await page.evaluate("harness.navigator.send({ type: 'showConversation', replyDate: 5 })");
    await wait(page, 100);
    assert.equal(await page.evaluate(fromEnd), 0);
  });

  // parity: P11-215, P11-216
  check("conversation: the user's words stand right in a bubble, the agent's are reading text", TALK, async (page) => {
    await set(page, "{ messages: [{ ...longConversation(2)[0], text: 'word '.repeat(200) }, longConversation(2)[1]], tasks: [], decisions: [] }");
    await page.size(1020, 760);
    assert.deepEqual(await page.evaluate("[$('.hv-bubble').offsetWidth, $('.hb-reading').offsetWidth, css('.hb-reading', 'background-color')]"), [560, 560, "rgba(0, 0, 0, 0)"]);
    assert.ok(await page.evaluate("Math.abs(box('.hv-bubble').right - box('.hv-entries > div').right) < 1 && Math.abs(box('.hb-reading').x - box('.hv-entries > div').x) < 1"));
    assert.deepEqual([await text(page, ".hv-message[data-role=user] .hv-meta"), await text(page, ".hv-message[data-role=assistant] .hv-meta")], ["You · Jul 14, 2026 at 12:33 PM", "Picky · Jul 14, 2026 at 12:34 PM"]);
  });

  // parity: P11-217, P12-214
  check("conversation: a right click quotes a message, which goes along with the next one", TALK, async (page) => {
    await page.evaluate("$('.hv-message[data-role=assistant] .rd').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 300 }))");
    await page.settle();
    await page.press(menu("Reply"));
    await page.settle();
    assert.deepEqual(await page.evaluate("[$('.hv-reply span').textContent.slice(0, 20), document.activeElement.tagName]"), ["You agreed to ship t", "TEXTAREA"]);
    await page.press("$('.hv-reply button')");
    assert.equal(await page.evaluate("$('.hv-reply')"), null);
    // Of a selection only that part is quoted, and the agent is told that it is one.
    await page.evaluate("(() => { const node = $('.hv-message[data-role=assistant] .rd'); const range = document.createRange(); range.setStart(node.querySelector('p').firstChild, 0); range.setEnd(node.querySelector('p').firstChild, 3); getSelection().removeAllRanges(); getSelection().addRange(range); node.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 300 })); })()");
    await page.settle();
    await page.press(menu("Reply to Selection"));
    assert.deepEqual(await page.evaluate("draft.state.value.replyTo"), { role: "assistant", excerpt: "You", partial: true });
    await page.evaluate("draft.reply({ role: 'assistant', excerpt: 'Quoted' })");
    await page.settle();
    await page.type("Why?");
    await page.key("Enter", { text: "\r" });
    await wait(page, 30);
    assert.deepEqual(await page.evaluate("[asked('conversation.send'), $('.hv-reply'), draft.state.value.text]"), [[["Why?", { role: "assistant", excerpt: "Quoted" }]], null, ""]);
    await set(page, "{ messages: [{ id: 'q', role: 'user', text: 'Why?', createdAt: conversation.value.messages[0].createdAt, replyTo: { role: 'assistant', excerpt: 'Quoted\\nwords' } }] }");
    assert.equal(await text(page, ".hv-quote"), "Quoted words");
    assert.ok(await page.evaluate("box('.hv-quote').bottom <= box('.hv-bubble').y"));
  });

  // parity: P11-218, P01-200
  check("conversation: what a message was about stands under it and opens", TALK, async (page) => {
    await set(page, `{ tasks: [], decisions: [], messages: [conversation.value.messages[0], conversation.value.messages[2], { id: 'x', role: 'user', text: 'See this\\npicky://hub/calendar', createdAt: conversation.value.messages[0].createdAt, screenContext: { screenshots: [{ path: '/tmp/a.png', widthInPixels: 800, heightInPixels: 500, isCursorScreen: true }], appName: 'Safari' } }, { id: 'y', role: 'user', text: 'picky://settings', createdAt: conversation.value.messages[0].createdAt }] }`);
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hv-reference')].map((node) => node.textContent)"), ["Weekly product sync", "Monthly report failed overnight", "Hub › Calendar", "Hub › Settings"]);
    assert.deepEqual(await page.evaluate("[document.querySelectorAll('.hv-bubble').length, $('.hv-bubble', 2).textContent, document.querySelectorAll('[data-grouped]').length]"), [3, "See this", 1]);
    const drawn = await page.evaluate("[...$('.hv-reference').querySelectorAll('path')].map((node) => node.getAttribute('d'))");
    assert.ok(drawn.length > 0 && drawn.every((path) => WAVEFORM.includes(JSON.stringify(path))), "a waveform for the meeting");
    for (let index = 0; index < 4; index += 1) await page.press(`$('.hv-reference', ${index})`);
    assert.deepEqual((await page.evaluate("asked('conversation.openLink')")).flat(), ["picky://meeting/m_gallery01", "picky://inbox/inbox-gallery-report", "picky://hub/calendar", "picky://settings"]);
    await page.press("$('.screen-context-thumb')");
    assert.deepEqual(await page.evaluate("asked('conversation.openFile')"), [["/tmp/a.png"]]);
    await page.press("$('.screen-context-info')");
    assert.match(await text(page, ".screen-context-details"), /Safari/);
  });

  // parity: P23-046
  check("conversation: a message shows what was on the screen, and nothing for a screenshot that is gone", TALK, async (page) => {
    const shot = (path) => `{ path: '${path}', widthInPixels: 800, heightInPixels: 500 }`;
    await set(page, `{ tasks: [], decisions: [], messages: [{ id: 'x', role: 'user', text: 'Look', createdAt: conversation.value.messages[0].createdAt, screenContext: { screenshots: [${shot("/tmp/a.png")}, ${shot("/tmp/b.png")}], appName: 'Safari', windowTitle: 'Shop', url: 'https://example.com/cart', selectedText: 'the total' } }] }`);
    assert.equal(await page.evaluate("document.querySelectorAll('.screen-context-thumb').length"), 2);
    // parity: P01-190
    const sizes = () => page.evaluate("[...document.querySelectorAll('.screen-context-thumb')].map((node) => [node.offsetWidth, node.offsetHeight])");
    // The harness has one picture for every file; here each is as large as its message says.
    const draw = (width, height) => page.evaluate(`Promise.all([...document.querySelectorAll('.screen-context-thumb img')].map((node) => { node.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"/>'); return node.decode(); })).then(() => true)`);
    const drawn = async (width, height, count) => { await set(page, `{ tasks: [], decisions: [], messages: [{ id: '${width}x${height}-${count}', role: 'user', text: 'Look', createdAt: conversation.value.messages[0].createdAt, screenContext: { screenshots: Array.from({ length: ${count} }, (_, index) => ({ path: '/tmp/${width}-' + index + '.png', widthInPixels: ${width}, heightInPixels: ${height} })) } }] }`); await draw(width, height); };
    await drawn(800, 500, 1);
    assert.deepEqual(await sizes(), [[176, 110]]);
    await drawn(500, 1000, 1);
    assert.deepEqual(await sizes(), [[176, 160]]);
    await drawn(800, 500, 2);
    assert.deepEqual(await sizes(), [[137, 86], [137, 86]]);
    await set(page, `{ tasks: [], decisions: [], messages: [{ id: 'x', role: 'user', text: 'Look', createdAt: conversation.value.messages[0].createdAt, screenContext: { screenshots: [${shot("/tmp/a.png")}, ${shot("/tmp/b.png")}], appName: 'Safari', windowTitle: 'Shop', url: 'https://example.com/cart', selectedText: 'the total' } }] }`);
    await page.press("$('.screen-context-info')");
    const details = await text(page, ".screen-context-details");
    for (const part of ["Safari", "Shop", "https://example.com/cart", "the total"]) assert.ok(details.includes(part), details);
    const gone = () => page.evaluate("$('.screen-context img').dispatchEvent(new Event('error'))").then(() => page.settle());
    await gone();
    assert.equal(await page.evaluate("document.querySelectorAll('.screen-context-thumb').length"), 1);
    await gone();
    assert.deepEqual(await page.evaluate("[$('.screen-context'), $('.hv-bubble').textContent]"), [null, "Look"]);
  });

  // parity: P11-219
  check("conversation: a question out of view is pointed at from above the field", TALK, async (page) => {
    await page.size(1020, 560);
    await wait(page, 100);
    await page.evaluate("$('.hv-scroll').scrollTop = 0");
    await page.settle();
    assert.equal(await text(page, ".hv-bar strong"), "Hand the discount fix to a Pickle?");
    await page.press(button("Answer"));
    await wait(page, 300);
    assert.equal(await page.evaluate("$('.hv-bar')"), null);
    await set(page, decision("{ state: 'cancelled' }"));
    await page.evaluate("$('.hv-scroll').scrollTop = 0");
    await page.settle();
    assert.equal(await page.evaluate("$('.hv-bar')"), null);
  });

  // parity: P11-220, P12-216
  check("conversation: typing draws only the field, and the draft survives another page and setup", TALK, async (page) => {
    await page.evaluate("globalThis.drawn = 0; new MutationObserver((changes) => { drawn += changes.length; }).observe($('.hv-scroll'), { childList: true, subtree: true, characterData: true, attributes: true })");
    await page.press(field);
    await page.type("Half a thou");
    assert.equal(await page.evaluate("drawn"), 0);
    await page.evaluate("harness.navigator.send({ type: 'show', page: 'inbox' })");
    await page.settle();
    await page.evaluate("harness.navigator.send({ type: 'show', page: 'conversation' })");
    await page.settle();
    assert.equal(await page.evaluate(`${field}.value`), "Half a thou");
    // Setup takes the page away altogether, unlike another page, which only hides it. Nothing of the draft is written down.
    await page.evaluate("isConversationDrawn.value = false");
    await page.settle();
    assert.equal(await page.evaluate("$('.hv-page')"), null);
    await page.evaluate("isConversationDrawn.value = true");
    await page.settle();
    assert.deepEqual(await page.evaluate(`[${field}.value, localStorage.length + sessionStorage.length]`), ["Half a thou", 0]);
  });

  // parity: P11-222, P11-223, P11-224, P11-226, P23-118, P23-119
  check("conversation: a Task is a card in its turn, and its state moves nothing", TALK, async (page) => {
    await page.size(1020, 560);
    await wait(page, 100);
    await set(page, task("{ status: 'running', report: undefined, canStop: true, revisionStartedAt: new Date(Date.now() - 75_000).toISOString(), selection: { provider: 'openai', model: 'gpt-5', thinking: 'high' } }"));
    await page.evaluate("$('.hv-scroll').scrollTop = 40");
    await page.settle();
    const place = () => page.evaluate("[...document.querySelectorAll('[data-entry]')].map((node) => node.dataset.entry)");
    const [before, top] = [await place(), await page.evaluate("$('.hv-scroll').scrollTop")];
    assert.deepEqual([await text(page, ".hv-block time"), await text(page, ".hv-block em"), await page.evaluate("$('.hv-block .hb-badge').parentElement.title")], ["1:15", "Running", "openai/gpt-5 · High reasoning"]);
    await set(page, task("{ status: 'completed', canStop: false, report: { status: 'success', summary: 'Done', artifacts: ['/tmp/a.csv'], verification: [], blockers: [] } }"));
    assert.deepEqual([await place(), await page.evaluate("$('.hv-scroll').scrollTop"), await page.evaluate("$('.hv-block time')"), await text(page, ".hv-block em")], [before, top, null, "Completed"]);
    await page.press(button("Details"));
    const details = await page.evaluate("[...document.querySelectorAll('.hv-task-details .rd-label')].map((node) => `${node.textContent}: ${node.nextElementSibling.textContent}`)");
    assert.deepEqual(details, ["Instructions: Run scripts/monthly_report.py and find out why it fails.", "Summary: Done", "Artifacts: /tmp/a.csv", "Verification: No verification run", "Model: openai/gpt-5 · High reasoning", "Working folder: /Users/you/shop"]);
    assert.deepEqual(await page.evaluate("[css('.hv-task-details .rd-lines p', 'user-select'), css('.hv-block-head strong', '-webkit-line-clamp')]"), ["text", "2"]);
    await set(page, task("{ status: 'failed', error: 'It ran out of time', report: { status: 'blocked', summary: 'Stuck', artifacts: [], verification: [], blockers: ['No key'] } }"));
    assert.match(await text(page, ".hv-task-details"), /No key[^]*It ran out of time|It ran out of time[^]*No key/);
  });

  // parity: P11-224
  check("conversation: a running clock ticks every five seconds", TALK, async (page) => {
    await page.evaluate("const every = setInterval; globalThis.ticks = []; globalThis.setInterval = (run, ms) => { ticks.push([run, ms]); return every(run, ms); }");
    await set(page, task("{ status: 'running', revisionStartedAt: new Date(Date.now() - 60_000).toISOString() }"));
    assert.equal(await text(page, ".hv-block time"), "1:00");
    await page.evaluate("const real = Date.now; Date.now = () => real() + 5000; ticks.find(([, ms]) => ms === 5000)[0]()");
    await page.settle();
    assert.equal(await text(page, ".hv-block time"), "1:05");
  });

  // parity: P11-225, P23-115, P23-129
  check("conversation: a Task is stopped or continued only when the daemon allows it", TALK, async (page) => {
    assert.equal(await page.evaluate("$('.hv-block:not(.hv-question) .hb-button')"), null);
    // Long enough for the button to be read while it waits, also on a slow or busy system.
    await page.evaluate("answersConversation.delay = 1500; answersConversation.refusal = 'It has already ended.'");
    await set(page, task("{ canStop: true }"));
    await page.press(button("Stop"));
    assert.equal(await page.evaluate("$('.hv-block .hb-button').getAttribute('aria-busy')"), "true");
    await page.until("the refusal shows", "$('.hv-block .hb-inline-error')");
    assert.deepEqual(await page.evaluate("[asked('conversation.controlTask'), $('.hv-block .hb-inline-error span').textContent]"), [[["report", "stop"]], "It has already ended."]);
    await page.press(button("Dismiss"));
    assert.equal(await page.evaluate("$('.hv-block .hb-inline-error')"), null);
    await set(page, task("{ status: 'interrupted', report: undefined, canStop: false, canResume: true }"));
    assert.match(await text(page, ".hv-block-note"), /You can continue it/);
    await page.press(button("Continue"));
    assert.deepEqual(await page.evaluate("asked('conversation.controlTask').at(-1)"), ["report", "resume"]);
  });

  // parity: P11-227, P11-228, P11-229, P23-123, P23-124, P23-125, P23-126, P23-127
  check("conversation: a question is answered in place and leaves its outcome", TALK, async (page) => {
    assert.equal(await page.evaluate("css('.hv-question', 'box-shadow') === css('.hv-block', 'box-shadow')"), false);
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hv-question button')].map((node) => node.textContent)"), ["Cancel request", "Don't hand off", "Hand to Pickle"]);
    for (const answer of ["Cancel request", "Don't hand off", "Hand to Pickle"]) { await page.press(button(answer)); await wait(page, 20); }
    assert.deepEqual(await page.evaluate("asked('conversation.resolveDelegation').map(([, choice]) => choice)"), ["cancel", "task", "pickle"]);
    await set(page, decision("{ state: 'pickle', pickle: { state: 'creating' } }"));
    assert.deepEqual([await text(page, ".hv-question .hb-loading"), await page.evaluate("$('.hv-question button')")], ["Creating a Pickle", null]);
    await set(page, decision("{ state: 'pickle', canRunAsTask: false, pickle: { state: 'failed', error: 'No folder' } }"));
    assert.deepEqual([await text(page, ".hv-question strong"), await text(page, ".hv-question .hb-inline-error"), await page.evaluate("[...document.querySelectorAll('.hv-question button')].map((node) => node.textContent)")], ["Could not create the Pickle.", "No folder", ["Cancel request", "Retry"]]);
    await set(page, decision("{ state: 'task', pickle: undefined }"));
    assert.match(await text(page, ".hv-record"), /^Fix the discount math and rerun the report·Not handed off\. The main agent is on it$/);
    await set(page, decision("{ state: 'cancelled', pickle: undefined }"));
    assert.match(await text(page, ".hv-record"), /·Request cancelled$/);
    await set(page, decision("{ state: 'pickle', pickle: { state: 'created' } }"));
    assert.match(await text(page, ".hv-record"), /·Handed to a Pickle$/);
    await set(page, handed());
    assert.equal(await page.evaluate("$('.hv-record')"), null);
    await page.press(button("Open Pickle"));
    assert.deepEqual(await page.evaluate("asked('conversation.openPickle')"), [["p1"]]);
  });

  // parity: P12-219, P12-220, P12-221, P12-222
  check("conversation: the card of a Pickle follows it, but not its every word", TALK, async (page) => {
    await set(page, `{ ...${handed()}, pickles: {} }`);
    assert.deepEqual([await text(page, ".hv-pickle em"), await page.evaluate("$('.hv-pickle button')")], ["Status unknown", null]);
    await set(page, handed());
    const role = () => page.evaluate(`${button("Open Pickle")}.className.includes('hb-button-primary')`);
    assert.equal(await role(), false);
    await page.evaluate("globalThis.drawn = 0; new MutationObserver((changes) => { drawn += changes.length; }).observe($('.hv-pickle'), { childList: true, subtree: true, characterData: true, attributes: true })");
    for (let index = 0; index < 5; index += 1) await set(page, handed(`{ lastSummary: 'token ${index}' }`));
    assert.deepEqual([await page.evaluate("drawn"), await page.evaluate("$('.hv-pickle-summary')")], [0, null]);
    await set(page, handed("{ status: 'waiting_for_input' }"));
    assert.equal(await role(), true);
    await set(page, handed("{ status: 'completed', lastSummary: 'Fixed.' }"));
    assert.deepEqual([await role(), await text(page, ".hv-pickle-summary"), await page.evaluate("css('.hv-pickle-summary', '-webkit-line-clamp')")], [true, "Fixed.", "4"]);
    const looks = [];
    for (const status of ["queued", "running", "waiting_for_input", "blocked", "completed", "failed", "cancelled"]) {
      await set(page, handed(`{ status: '${status}' }`));
      looks.push(await page.evaluate("[$('.hv-pickle svg').innerHTML, $('.hv-pickle em').textContent].join()"));
    }
    assert.equal(new Set(looks).size, 7);
    assert.equal(await page.evaluate("css('.hv-pickle .hv-block-head strong', '-webkit-line-clamp')"), "2");
  });

  // parity: P12-223, P12-225
  check("conversation: the notification of a Pickle's end, and a system that shows none", TALK, async (page) => {
    await set(page, handed());
    await page.press(button("Turn on"));
    await wait(page, 20);
    assert.deepEqual(await page.evaluate("[asked('conversation.setNotify'), $('.hv-notify button').textContent]"), [[["p1", true]], "Turn off"]);
    const rechecks = await page.evaluate("asked('conversation.recheckNotifications').length");
    await page.evaluate("dispatchEvent(new Event('focus'))");
    assert.equal(await page.evaluate("asked('conversation.recheckNotifications').length"), rechecks + 1);
    await set(page, "{ notificationsBlocked: true }");
    assert.match(await text(page, ".hv-notify"), /isn't allowing Picky notifications/);
    await page.press(button("Open System Settings"));
    assert.equal(await page.evaluate("asked('conversation.openNotificationSettings').length"), 1);
    await set(page, `{ ...${handed()}, notificationsBlocked: false }`);
    await page.evaluate("answersConversation.notify = 'blocked'");
    await page.press(button("Turn on"));
    await wait(page, 20);
    assert.match(await text(page, ".hv-notify"), /then turn on completion notifications here.*Turn on$/);
    // The user went to the settings and allowed them.
    await set(page, "{ notificationsBlocked: true }");
    await set(page, "{ notificationsBlocked: false }");
    assert.doesNotMatch(await text(page, ".hv-notify"), /System Settings/);
    await page.evaluate("answersConversation.notify = 'failed'");
    await page.press(button("Turn on"));
    await wait(page, 20);
    assert.equal(await text(page, ".hv-pickle .hb-inline-error span"), "Couldn't change the notification: offline");
    await set(page, handed("{ status: 'completed' }"));
    assert.equal(await page.evaluate("$('.hv-notify button')"), null);
  });

  // parity: P12-226, P11-221
  check("conversation: next steps after the first answer", TALK, async (page) => {
    await set(page, "{ messages: conversation.value.messages.slice(0, 2), tasks: [], decisions: [], firstReplyAt: Date.parse(conversation.value.messages[1].createdAt) }");
    assert.equal(await text(page, ".hv-next h2"), "What to try next");
    assert.match(await text(page, ".hv-next > p"), /reopen Picky from the menu bar/);
    await page.press("$('.hv-next button')");
    assert.equal(await page.evaluate("asked('conversation.openVoicePractice').length"), 1);
    await set(page, "{ messages: longConversation(6) }");
    assert.equal(await page.evaluate("$('.hv-next')"), null);
  });

  // parity: P12-212, P12-213, P12-215
  check("conversation: the field grows, sends with Return, and keeps what was refused", TALK, async (page) => {
    const height = () => page.evaluate(`${field}.offsetHeight`);
    assert.equal(await height(), 22);
    await page.press(field);
    await page.type("one");
    await page.key("Enter", { text: "\r", modifiers: 8 });
    await page.type("two");
    assert.deepEqual([await page.evaluate(`${field}.value`), await page.evaluate("asked('conversation.send').length")], ["one\ntwo", 0]);
    await page.evaluate("draft.setText('line\\n'.repeat(30))");
    await page.settle();
    assert.equal(await height(), 110);
    await page.evaluate("draft.setText('Plan it'); answersConversation.delay = 1500; answersConversation.sent = { ok: false, reason: 'Finish setup first.' }");
    await page.settle();
    await page.key("Enter", { text: "\r" });
    assert.deepEqual(await page.evaluate("[Boolean($('.hv-send .hb-spinner')), $('.hv-send').disabled]"), [true, true]);
    await page.key("Enter", { text: "\r" });
    await page.until("the refusal shows", "$('.hv-composer .hb-inline-error')");
    assert.deepEqual(await page.evaluate(`[${field}.value, asked('conversation.send').length]`), ["Plan it", 1]);
    await page.evaluate("answersConversation.sent = { ok: true }");
    await page.key("Enter", { text: "\r" });
    await page.type(" and more");
    await wait(page, 100);
    assert.equal(await page.evaluate(`${field}.value`), "Plan it and more");
  });

  // parity: P12-213
  check("conversation: Return while Korean composes ends the syllable and sends once", TALK, async (page) => {
    await page.press(field);
    const syllable = "\uc548\ub155";
    await page.send("Input.imeSetComposition", { text: syllable, selectionStart: 2, selectionEnd: 2 });
    const press = (part) => page.evaluate(`${field}.dispatchEvent(new KeyboardEvent('keydown', { code: 'Enter', bubbles: true, cancelable: true, ...${part} }))`);
    await press("{ key: 'Process', keyCode: 229, isComposing: true }");
    assert.equal(await page.evaluate("asked('conversation.send').length"), 0);
    await page.send("Input.insertText", { text: syllable });
    // Some input methods report the press a second time.
    await press("{ key: 'Enter', keyCode: 13 }");
    await wait(page, 50);
    assert.deepEqual(await page.evaluate(`[asked('conversation.send').map(([text]) => text), ${field}.value]`), [[syllable], ""]);
    // The usual input method reports it once.
    await page.send("Input.imeSetComposition", { text: syllable, selectionStart: 2, selectionEnd: 2 });
    await press("{ key: 'Process', keyCode: 229, isComposing: true }");
    await page.send("Input.insertText", { text: syllable });
    await wait(page, 50);
    assert.deepEqual(await page.evaluate(`[asked('conversation.send').length, ${field}.value]`), [2, ""]);
  });

  // parity: P12-212
  check("conversation: the field grows with the text size", { ...TALK, scale: "1.3" }, async (page) => {
    const height = () => page.evaluate(`${field}.getBoundingClientRect().height`);
    assert.ok(Math.abs((await height()) - 28.6) < 0.5, String(await height()));
    await page.evaluate("draft.setText('line\\n'.repeat(30))");
    await page.settle();
    assert.ok(Math.abs((await height()) - 143) < 0.5, String(await height()));
  });

  // parity: P12-217, P10-205
  check("conversation: an example fills the field and is not sent", TALK, async (page) => {
    await page.evaluate("draft.insertExample('Sum up my week')");
    await wait(page, 50);
    assert.deepEqual(await page.evaluate(`[${field}.value, document.activeElement === ${field}, asked('conversation.send').length]`), ["Sum up my week", true, 0]);
  });
};
