/** The Memory page on the full fixture (hub-plugins-fixture.ts). */
import assert from "node:assert/strict";

const MEMORY = { scene: "hub", page: "memory", state: "full", lang: "en" };
const DIALOG = "document.querySelector('.hb-dialog')";
const button = (text, within = "document") => `[...${within}.querySelectorAll('button')].find((node) => node.textContent === ${JSON.stringify(text)})`;
const dialogButton = (text) => button(text, DIALOG);
const row = (id) => `document.querySelector('[data-memory="${id}"]')`;
const change = (id) => `document.querySelector('[data-change="${id}"]')`;
const text = (page, expression) => page.evaluate(`(${expression})?.textContent ?? null`);
const gone = (page) => page.until("the dialog has left", "!document.querySelector('.hb-dialog')");
const ready = (page) => page.until("the page is there", `${row("gallery-1")} && document.querySelector('.hmem-line-rules')`);
const typeInto = async (page, field, value) => { await page.press(field); await page.evaluate("document.activeElement.select()"); await page.type(value); };
const SUGGESTIONS = `host.changeCleanup({ proposal: { id: 'p1', createdAt: '2026-11-09T09:00:00.000Z', sessionsReviewed: 4, memoriesReviewed: 3, changes: [
  host.suggestion('one', { kind: 'update', evidence: 'A conversation', adds: [{ scope: 'project', projectId: 'shop', topic: 'git', title: 'New title', content: 'New text', tier: 'note' }] }),
  host.suggestion('two', { principle: 'unused', removes: [{ ...host.memories.snapshot.entries[1], cleanup: { reason: 'unused', idleDays: 40, indexedSessions: 12 } }] }),
  host.suggestion('three', { stale: true }), host.suggestion('four', { kind: 'redact', reason: '', adds: [{ scope: 'user', topic: 'general', title: 'Key', content: '[redacted]', tier: 'log' }] })] } })`;
const review = async (page) => { await ready(page); await page.evaluate(SUGGESTIONS); await page.press(button("Review")); await page.settle(); };

export default (check) => {
  // parity: P11-262, P09-187, P09-190
  check("memory: cleanup, then the shared memories and each project's, with their locks", MEMORY, async (page) => {
    await ready(page);
    assert.equal(await text(page, "document.querySelector('.hb-page:not([data-hidden]) .hb-page-header p')"), "Rules and decisions Picky and Pickles keep using across conversations.");
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hmem-group header')].map((node) => node.textContent)"), ["SharedUsed in every project2 memories", "shopUsed only in this project1 memory"]);
    assert.deepEqual(await page.evaluate(`[${row("gallery-1")}.textContent, ${row("gallery-1")}.title, Boolean(${row("gallery-1")}.querySelector('.hmem-row-locks svg'))]`), ["Reply in KoreanCoreEnglish terms are fine inside Korean sentences.generalDon't move \u00b7 Don't delete", "Reply in Korean", true]);
  });

  // parity: P09-186
  check("memory: every visit reads the list, and only the first one says so", MEMORY, async (page) => {
    await ready(page);
    await page.evaluate("harness.navigator.send({ type: 'select', page: 'plugins' })");
    await page.settle();
    await page.evaluate("host.hold.isOn = true; harness.navigator.send({ type: 'select', page: 'memory' })");
    await page.settle();
    assert.deepEqual(await page.evaluate("[asked('memory.list').length, document.querySelector('.hmem-page > .hb-loading')]"), [2, null]);
  });

  // parity: P09-188, P09-189, P09-192
  check("memory: search and filters narrow the list, and nothing left offers to clear them", MEMORY, async (page) => {
    await ready(page);
    const rows = "[...document.querySelectorAll('[data-memory]')].map((node) => node.dataset.memory)";
    await page.press("document.querySelector('.hmem-toolbar input')");
    await page.type("characters git");
    await page.settle();
    assert.deepEqual(await page.evaluate(rows), ["gallery-3"]);
    await page.pick("document.querySelectorAll('.hmem-toolbar [role=combobox]')[0]", "shop (1)");
    await page.settle();
    assert.equal(await text(page, "document.querySelector('.hb-empty h3')"), "No matching memories");
    await page.press(button("Clear filters"));
    await page.pick("document.querySelectorAll('.hmem-toolbar [role=combobox]')[1]", "Log");
    await page.settle();
    assert.deepEqual(await page.evaluate(rows), ["gallery-2"]);
    await page.evaluate("host.memories.snapshot = { ...host.memories.snapshot, entries: [] }; host.memoryModel.refresh()");
    await page.until("there are none", "document.querySelector('.hb-empty')?.textContent.includes('No memories yet')");
    await page.press(button("Add memory", "document.querySelector('.hb-empty')"));
    assert.equal(await text(page, `${DIALOG}.querySelector('h2')`), "Add memory");
  });

  // parity: P09-191
  check("memory: a long list lays out what is near, and a dialog does not draw it again", MEMORY, async (page) => {
    await ready(page);
    await page.evaluate("host.memories.snapshot = { ...host.memories.snapshot, entries: Array.from({ length: 2000 }, (_, index) => ({ ...host.memories.snapshot.entries[0], memoryId: `m${index}`, title: `Memory ${index}` })) }; host.memoryModel.refresh()");
    await page.until("the list is there", "document.querySelectorAll('.hmem-row').length === 2000");
    assert.deepEqual(await page.evaluate("[document.querySelector('[data-memory=m0] strong').checkVisibility({ contentVisibilityAuto: true }), document.querySelector('[data-memory=m1500] strong').checkVisibility({ contentVisibilityAuto: true })]"), [true, false]);
    await page.evaluate("globalThis.touched = 0; new MutationObserver((all) => { touched += all.length; }).observe(document.querySelector('.hmem-group'), { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'title', 'aria-label'] }); document.querySelector('[data-memory=m0]').click()");
    await page.until("the dialog is up", DIALOG);
    await page.settle();
    assert.equal(await page.evaluate("touched"), 0);
  });

  // parity: P09-193
  check("memory: a list that cannot be read, and files that cannot, are told apart", MEMORY, async (page) => {
    await ready(page);
    await page.evaluate("host.memories.snapshot = { ...host.memories.snapshot, readErrors: ['user/a.md', 'user/b.md'] }; host.memoryModel.refresh()");
    await page.until("the files are named", "document.querySelector('.hmem-page > .hb-inline-warning')");
    assert.deepEqual(await page.evaluate("[/user\\/a\\.md, user\\/b\\.md/.test($('.hmem-page > .hb-inline-warning').textContent), document.querySelectorAll('.hmem-row').length]"), [true, 3]);
    await page.evaluate("host.failures['memory.list'] = { kind: 'timedOut' }; host.memoryModel.refresh()");
    await page.until("it says so", "document.querySelector('.hmem-page > .hb-inline-error')");
    assert.match(await text(page, "$('.hmem-page > .hb-inline-error')"), /^Couldn't load memories\..*Try again$/);
  });

  // parity: P09-194, P09-196
  check("memory: details show the whole memory, and a lock is saved from there", MEMORY, async (page) => {
    await ready(page);
    await page.press(row("gallery-1"));
    assert.deepEqual(await page.evaluate(`[${DIALOG}.offsetWidth, $('.hb-modal-header p').textContent, css('.hmem-content', 'max-height'), css('.hmem-content', 'user-select'), $('.hmem-path').textContent, [...${DIALOG}.querySelectorAll('[role=switch]')].map((node) => node.ariaChecked)]`), [560, "Shared \u00b7 general", "320px", "text", "~/.pi/agent/memory/user/general.md", ["true", "false", "true"]]);
    await page.evaluate("host.hold.isOn = true");
    await page.press("document.querySelectorAll('.hb-dialog [role=switch]')[1]");
    await page.settle();
    assert.equal(await page.evaluate("[...document.querySelectorAll('.hb-dialog [role=switch]')].every((node) => node.disabled)"), true);
    await page.evaluate("host.hold.release()");
    await page.until("it is locked", "document.querySelectorAll('.hb-dialog [role=switch]')[1].ariaChecked === 'true'");
    assert.deepEqual(await page.evaluate("asked('memory.setLocks')"), [["gallery-1", { move: true, edit: true, delete: true }]]);
    await page.evaluate("host.failures['memory.setLocks'] = { kind: 'rejected', code: 'busy', detail: '' }");
    await page.press("document.querySelectorAll('.hb-dialog [role=switch]')[0]");
    await page.until("the failure shows", "document.querySelector('.hb-dialog .hb-inline-error')");
  });

  // parity: P09-197, P09-198, P09-199
  check("memory: one is written, refused in place, changed and deleted", MEMORY, async (page) => {
    await ready(page);
    const fields = "document.querySelectorAll('.hb-dialog :is(input, textarea)')";
    await page.press(button("Add memory"));
    assert.deepEqual(await page.evaluate(`[focused(), ${fields}[1].offsetHeight, ${fields}[1].placeholder, ${fields}[2].value, ${dialogButton("Save")}.disabled]`), ["Title", 110, "What should Picky and Pickles remember?", "general", true]);
    await page.type("Tabs");
    await typeInto(page, `${fields}[1]`, "Use tabs.");
    await page.evaluate("host.failures['memory.save'] = { kind: 'rejected', code: 'duplicateTitle', detail: '' }");
    await page.press(dialogButton("Save"));
    await page.until("it is refused", "document.querySelector('.hb-dialog .hb-inline-error')");
    assert.equal(await page.evaluate(`${fields}[0].value`), "Tabs");
    await page.evaluate("delete host.failures['memory.save']");
    await page.press(dialogButton("Save"));
    await gone(page);
    assert.equal(await text(page, "$('.hmem-page > .hb-inline-success')"), "Added \u201cTabs\u201d.");
    await page.press(row("added"));
    await page.press(dialogButton("Edit"));
    await page.settle();
    assert.equal(await page.evaluate("focused()"), "Content");
    await page.key("Escape");
    await gone(page);
    await page.press(row("added"));
    await page.press(dialogButton("Delete"));
    await page.settle();
    assert.deepEqual(await page.evaluate(`[${DIALOG}.offsetWidth, $('.hb-confirm p').textContent.endsWith("You can't undo this.")]`), [420, true]);
    await page.press(dialogButton("Delete"));
    await page.until("it is gone", `!${row("added")}`);
    assert.equal(await text(page, "$('.hmem-page > .hb-inline-success')"), "Deleted \u201cTabs\u201d.");
  });

  // parity: P09-200, P09-202
  check("memory: cleanup is switched, run and stopped", MEMORY, async (page) => {
    await ready(page);
    assert.match(await text(page, "$('.hmem-cleanup')"), /No cleanup yet3 conversations waiting for the next cleanupClean up now.*Cleanup sends conversation summaries/);
    await page.evaluate("host.hold.isOn = true");
    await page.press(button("Clean up now"));
    await page.settle();
    assert.equal(await page.evaluate("$('.hmem-cleanup [role=switch]').disabled"), true);
    await page.evaluate("host.hold.release()");
    await page.until("it runs", "/^Cleaning up/.test(document.querySelector('.hmem-line-running')?.textContent)");
    await page.press(button("Stop"));
    await page.until("it stopped", "!document.querySelector('.hmem-line-running')");
    await page.press("$('.hmem-cleanup [role=switch]')");
    await page.until("it is off", "$('.hmem-cleanup [role=switch]').ariaChecked === 'false' && !document.querySelector('.hmem-line-neverRun')");
  });

  // parity: P09-204, P09-205, P09-206, P09-207, P09-208
  check("memory: suggestions are all chosen and the first is open, except what cannot be applied", MEMORY, async (page) => {
    await ready(page);
    await page.evaluate(SUGGESTIONS);
    await page.settle();
    assert.equal(await text(page, "$('.hmem-line-pending')"), "Review 4 cleanup suggestionsRewrite 1 \u00b7 Delete 2 \u00b7 Mask secret 1Review");
    await page.press(button("Review"));
    await page.settle();
    assert.deepEqual(await page.evaluate(`[${DIALOG}.offsetWidth, $('.hmem-select-all').ariaChecked, $('.hmem-select-all small').textContent, css('.hmem-changes', 'max-height'), [...document.querySelectorAll('.hmem-change-title')].map((node) => node.ariaExpanded)]`), [640, "true", "3/3", "440px", ["true", "false", "false", "false"]]);
    assert.deepEqual(await page.evaluate(`[${change("one")}.querySelector('.hmem-memory-removed').textContent, ${change("one")}.querySelector('.hmem-memory-added').textContent, ${change("one")}.querySelector('.hmem-evidence').textContent]`), ["Reply in KoreanCoreShared \u00b7 generalEnglish terms are fine inside Korean sentences.", "New titleNoteshop \u00b7 gitNew text", "Based on: A conversation"]);
    assert.match(await text(page, change("two")), /12 conversations over 40 days/);
    assert.deepEqual(await page.evaluate(`[getComputedStyle(${change("three")}).opacity, ${change("three")}.querySelector('[role=checkbox]').disabled]`), ["0.7", true]);
    await page.press(`${change("four")}.querySelector('.hmem-change-title')`);
    await page.settle();
    assert.equal(await page.evaluate(`${change("four")}.querySelectorAll('.hmem-memory').length`), 1);
    await page.press(`${change("two")}.querySelector('[role=checkbox]')`);
    await page.settle();
    assert.deepEqual(await page.evaluate("[$('.hmem-select-all').ariaChecked, $('.hmem-select-all small').textContent]"), ["mixed", "2/3"]);
    // The daemon finds that another memory changed while the dialog is open.
    await page.evaluate("host.changeCleanup({ proposal: { ...host.memories.cleanup.proposal, changes: host.memories.cleanup.proposal.changes.map((one) => one.id === 'one' ? { ...one, stale: true } : one) } })");
    await page.settle();
    assert.equal(await text(page, "$('.hmem-select-all small')"), "1/2");
  });

  // parity: P09-209, P09-210
  check("memory: feedback becomes a rule and unchecks the suggestion, and a lock takes the check box's place", MEMORY, async (page) => {
    await review(page);
    await page.press(button("Give feedback"));
    await page.settle();
    assert.equal(await page.evaluate("document.activeElement.tagName"), "TEXTAREA");
    await page.type("Keep it");
    await page.press(button("Save feedback"));
    await page.until("it is saved", `${change("one")}.querySelector('q')`);
    assert.deepEqual(await page.evaluate(`[asked('memory.cleanup.addRule'), ${change("one")}.querySelector('[role=checkbox]').ariaChecked, ${change("one")}.querySelector('q').textContent]`), [[["Keep it", "one"]], "false", "Keep it"]);
    await page.press(button("Edit", change("one")));
    await typeInto(page, `${change("one")}.querySelector('textarea')`, "Keep it always");
    await page.press(button("Save feedback"));
    await page.until("it is corrected", `${change("one")}.querySelector('q')?.textContent === 'Keep it always'`);
    await page.press(`${change("two")}.querySelector('.hmem-change-title')`);
    await page.press(button("Turn on \u201cDon't delete\u201d"));
    await page.until("it is locked", "asked('memory.setLocks').length === 1");
    await page.evaluate("host.changeCleanup({ proposal: { ...host.memories.cleanup.proposal, changes: host.memories.cleanup.proposal.changes.map((one) => one.id === 'two' ? { ...one, locked: 'delete' } : one) } })");
    await page.settle();
    assert.deepEqual(await page.evaluate(`[${change("two")}.querySelector('[role=checkbox]'), Boolean(${change("two")}.querySelector('.hmem-change-lock svg'))]`), [null, true]);
    await page.press(button("Unlock"));
    await page.until("it is unlocked", "asked('memory.setLocks').length === 2");
    assert.deepEqual(await page.evaluate("asked('memory.setLocks').map(([, locks]) => locks.delete)"), [true, false]);
  });

  // parity: P09-211, P09-212
  check("memory: the chosen suggestions are applied, looked at, and undone", MEMORY, async (page) => {
    await review(page);
    await page.press(dialogButton("Apply 3 selected"));
    await gone(page);
    assert.deepEqual(await page.evaluate("asked('memory.cleanup.apply')"), [["p1", ["one", "two", "four"]]]);
    assert.equal(await text(page, "$('.hmem-notice')"), "Not applied because their memories changed: 2.");
    assert.match(await text(page, "$('.hmem-line-applied')"), /^Suggestions applied: 1 .*What changedUndo/);
    await page.press(button("What changed"));
    await page.settle();
    assert.deepEqual(await page.evaluate(`[${DIALOG}.offsetWidth, document.querySelectorAll('.hb-dialog [role=checkbox]').length, document.querySelectorAll('.hmem-change').length]`), [640, 0, 3]);
    await page.press(dialogButton("Undo"));
    await gone(page);
    assert.equal(await text(page, "$('.hmem-line-undone span')"), "Cleanup undone");
  });

  // parity: P09-211
  check("memory: suggestions can wait or be dropped", MEMORY, async (page) => {
    await review(page);
    await page.press(dialogButton("Later"));
    await gone(page);
    assert.equal(await page.evaluate("Boolean($('.hmem-line-pending'))"), true);
    await page.press(button("Review"));
    await page.press(dialogButton("Discard suggestions"));
    await gone(page);
    assert.deepEqual(await page.evaluate("[asked('memory.cleanup.discard'), $('.hmem-line-pending')]"), [[["p1"]], null]);
  });

  // parity: P09-213, P09-214, P09-215
  check("memory: rules are written, corrected and deleted, and held to their length", MEMORY, async (page) => {
    await ready(page);
    await page.press(button("Write a rule"));
    const add = "document.querySelector('.hmem-rule-add textarea')";
    await page.press(add);
    const height = await page.evaluate(`${add}.offsetHeight`);
    await page.type("One");
    await page.key("Enter", { modifiers: 1, text: "\r" });
    await page.type("two");
    await page.settle();
    assert.equal(await page.evaluate(`${add}.offsetHeight > ${height} && ${add}.value === 'One\\ntwo'`), true);
    await page.key("Enter", { text: "\r" });
    await page.until("it is a rule", "document.querySelector('[data-rule]')");
    assert.match(await text(page, "$('[data-rule]')"), /^One\ntwo.* \u00b7 Written hereEditDelete$/);
    await page.press(button("Edit", "document.querySelector('[data-rule]')"));
    await page.settle();
    const edited = "document.querySelector('.hmem-rule-edited textarea')";
    await page.evaluate(`document.activeElement.select()`);
    await page.type("x".repeat(501));
    await page.settle();
    assert.deepEqual(await page.evaluate(`[${edited}.getAttribute('aria-invalid'), $('.hmem-rule-edited [role=alert]').textContent, ${button("Save", "document.querySelector('.hmem-rule-edited')")}.disabled]`), ["true", "A rule can be up to 500 characters.", true]);
    await page.press(button("Cancel", "document.querySelector('.hmem-rule-edited')"));
    await page.press(button("Delete", "document.querySelector('[data-rule]')"));
    await page.settle();
    assert.equal(await page.evaluate("asked('memory.cleanup.removeRule').length"), 0);
    await page.press(button("Delete rule"));
    await page.until("it is gone", "!document.querySelector('[data-rule]')");
  });
};
