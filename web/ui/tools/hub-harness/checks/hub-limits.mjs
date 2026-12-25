/** "Plan limits" of the Statistics page. The rules behind the words are in src/hub/limits/limits.test.ts. */
import assert from "node:assert/strict";

const LIMITS = { scene: "hub", page: "statistics", lang: "en", tab: "usage", limits: "" };
const ACCOUNTS = { ...LIMITS, limits: "accounts" };
const TALL = { size: [1020, 1500] };
const run = (page, code) => page.evaluate(code).then(() => page.settle());
const button = (text) => `[...document.querySelectorAll('.pl button')].find((node) => node.textContent === ${JSON.stringify(text)})`;
const texts = (selector) => `[...document.querySelectorAll(${JSON.stringify(selector)})].map((node) => node.textContent)`;
const other = (index) => `document.querySelectorAll('.pl-other')[${index}]`;

export default (check) => {
  // parity: P25-152, P25-159, P25-162
  check("limits: a card per plan, Claude first, with its sizes", LIMITS, async (page) => {
    assert.deepEqual(await page.evaluate(texts(".pl-head header")), ["ClaudeMax 20xChecked 3m ago", "ChatGPTPlusChecked just now"]);
    assert.deepEqual(await page.evaluate("[...$('.pl-card').querySelectorAll('.pl-row > strong')].map((node) => node.textContent)"), ["Session", "Weekly", "Fable weekly"]);
    assert.deepEqual(await page.evaluate("[box('.pl-logo svg').height, css('.pl-logo', 'color'), css('.pl-logo', 'color', 1) === css('.pl-head h3', 'color', 1), css('.pl-card', 'padding-top'), css('.pl-card', 'row-gap')]"), [18, "rgb(217, 119, 87)", true, "20px", "16px"]);
  }, TALL);

  // parity: P25-163, P25-164, P25-165
  check("limits: bars by what is left, with a tick at the even pace", LIMITS, async (page) => {
    assert.deepEqual(await page.evaluate(texts(".pl-row .pl-value")), ["25% left", "60% left", "8% left", "\u2014", "80% left"]);
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.pl-row')].map((node) => node.dataset.tone)"), ["warning", "normal", "danger", "unknown", "normal"]);
    assert.equal(await page.evaluate("new Set([0, 1, 2].map((index) => css('.pl-row .pl-bar b', 'background-color', index))).size"), 3);
    assert.deepEqual(await page.evaluate("(() => { const bar = box('.pl-bar'); const tick = box('.pl-bar u'); return [bar.height, Math.round(100 * box('.pl-bar b').width / bar.width), tick.width, tick.height, Math.round(100 * (tick.x + tick.width / 2 - bar.x) / bar.width)]; })()"), [6, 25, 1.5, 12, 50]);
    // Neither without a reset time nor without a window.
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.pl-row')].map((node) => Boolean(node.querySelector('u')))"), [true, true, true, false, false]);
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.pl-ahead')].map((node) => [node.textContent, node.title])"), [["Ahead of pace", "At an even pace until the reset, about 50% would be left now."], ["Ahead of pace", "At an even pace until the reset, about 17% would be left now."]]);
  }, TALL);

  // parity: P25-172, P25-155
  check("limits: used is the other side of remaining, and warns the same", LIMITS, async (page) => {
    const tones = "[...document.querySelectorAll('.pl-row')].map((node) => node.dataset.tone).join()";
    const before = await page.evaluate(tones);
    assert.ok((await page.evaluate("$('.pl-captions').textContent")).endsWith("The tick marks what would be left at an even pace until the reset."));
    await page.press(button("Used"));
    await page.settle();
    assert.deepEqual(await page.evaluate(texts(".pl-row .pl-value")), ["75% used", "40% used", "92% used", "\u2014", "20% used"]);
    assert.deepEqual(await page.evaluate("[$('.pl-bar b').style.width, $('.pl-bar u', 2).style.left.slice(0, 4), document.querySelectorAll('.pl-ahead').length]"), ["75%", "83.3", 2]);
    assert.equal(await page.evaluate(tones), before);
    assert.ok((await page.evaluate("$('.pl-captions').textContent")).endsWith("The tick marks what would be used by now at an even pace until the reset."));
  }, TALL);

  // parity: P25-154
  check("limits: two columns from 460 points on, by the size of the text", LIMITS, async (page) => {
    const layout = "[Math.round($('.pl').clientWidth), getComputedStyle($('.pl-cards')).gridTemplateColumns.split(' ').length, css('.pl-cards', 'column-gap'), [...document.querySelectorAll('.pl-card')].every((node) => node.scrollWidth <= node.clientWidth), [...document.querySelectorAll('.pl-plan, .pl-checked, .pl-reset')].every((node) => node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().right <= node.closest('.pl-card').getBoundingClientRect().right - 19)]";
    const wide = await page.evaluate(layout);
    await page.size(760, 1500);
    await page.settle();
    const narrow = await page.evaluate(layout);
    assert.deepEqual([wide.slice(1), narrow.slice(1)], [[2, "16px", true, true], [2, "16px", true, true]]);
    assert.ok(narrow[0] >= 460 && narrow[0] / 1.3 < 460, `${narrow[0]} points`);
  }, TALL);
  check("limits: large text takes one column in the same window", { ...ACCOUNTS, scale: "1.3" }, async (page) => {
    assert.deepEqual(await page.evaluate("[getComputedStyle($('.pl-cards')).gridTemplateColumns.split(' ').length, [...document.querySelectorAll('.pl-card')].every((node) => node.scrollWidth <= node.clientWidth)]"), [1, true]);
  }, { size: [760, 1500] });

  // parity: P25-156
  check("limits: refresh asks past the daemon's reuse and waits for the answer", LIMITS, async (page) => {
    await run(page, "limitsWorld.hold()");
    await page.press(button("Refresh"));
    await page.settle();
    assert.deepEqual(await page.evaluate(`[asked('limits.read').at(-1), ${button("Refresh")}.disabled]`), [[true], true]);
    await run(page, "limitsWorld.release()");
    assert.equal(await page.evaluate(`${button("Refresh")}.disabled`), false);
  }, TALL);

  // parity: P25-160, P25-161
  check("limits: after a failed check the last values stay, faded", LIMITS, async (page) => {
    await run(page, "limitsWorld.answer = { ok: false, message: 'HTTP 503' }; limitsLoader.refresh()");
    assert.deepEqual(await page.evaluate(texts(".pl-checked")), ["Value from 3m ago", "Last value from just now"]);
    assert.deepEqual(await page.evaluate("[css('.pl-row', 'opacity'), $('.pl-value').textContent, document.querySelectorAll('.pl-bar u').length, css('.pl-checked', 'color') === css('.pl-error p', 'color')]"), ["0.55", "25% left", 0, true]);
    assert.deepEqual(await page.evaluate("[$('.pl-error').textContent, $('.pl-error').title]"), ["Couldn't refresh limits. Showing the last checked values.", "HTTP 503"]);
    assert.ok((await page.evaluate(texts(".pl-credits")))[0].includes("Balance unavailable"));
    await run(page, "limitsWorld.answer = { ok: true, snapshot: { providers: [{ ...oneAccount.providers[0], checkedAt: null, weekly: null, errorMessage: 'HTTP 503' }] } }; limitsLoader.refresh()");
    assert.deepEqual(await page.evaluate("[$('.pl-checked').textContent, $('.pl-error').textContent]"), ["Not checked yet", "Couldn't load limits. Try refreshing."]);
  }, TALL);

  // parity: P25-153
  check("limits: without a plan there is no section, only the usage", LIMITS, async (page) => {
    const top = await page.evaluate("box('.st-usage-head').y");
    await run(page, "limitsWorld.answer = { ok: true, snapshot: { providers: [] } }; limitsLoader.refresh()");
    assert.deepEqual(await page.evaluate("[$('#hub-statistics-limits').childElementCount, box('.st-usage-head').y - box('.st-tabs').bottom]"), [0, 24]);
    assert.ok(top > await page.evaluate("box('.st-usage-head').y"));
  }, TALL);

  // parity: P25-168, P25-169
  check("limits: resets with their deadline, and the credits of ChatGPT alone", LIMITS, async (page) => {
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.pl-resets')].map((node) => [node.textContent, node.title, node.querySelector('i')?.dataset.deadline ?? null])"), [
      ["1 available", "The earliest reset expires in 1d 16h.", "soon"], ["2 available", "The earliest reset expires in 60d.", "later"], ["None", "", null],
    ]);
    assert.deepEqual(await page.evaluate("[box('.pl-resets i').width, css('.pl-resets i', 'background-color') === css('.pl-row[data-tone=danger] b', 'background-color')]"), [7, true]);
    assert.deepEqual(await page.evaluate(texts(".pl-credits")), ["Codex credits125.5 leftCredits are available after you reach your plan limit and may be used automatically."]);
  }, TALL);

  // parity: P25-170
  check("limits: the provider's pages open in the browser", LIMITS, async (page) => {
    await page.press("$('.pl-link')");
    await page.press("$('.pl-link', 3)");
    assert.deepEqual(await page.evaluate("[asked('planLimits.openUrl'), $('.pl-link', 1).title, box('.pl-link').height]"), [[["https://status.claude.com"], ["https://chatgpt.com/settings/usage?tab=overview"]], "https://claude.ai/settings/usage", 30]);
    assert.notEqual(await page.evaluate("css('.pl-link', 'background-color', 3)"), await page.evaluate("css('.pl-link', 'background-color', 0)"), "it darkens under the pointer");
  }, TALL);

  check("limits: the check box is there only where the limits can show outside the Hub", LIMITS, async (page) => {
    assert.equal(await page.evaluate("$('.pl-pin')"), null);
    await page.open({ ...LIMITS, pins: "" });
    await page.press("document.querySelectorAll('.pl-pin button')[1]");
    await page.settle();
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.pl-pin button')].map((node) => [node.textContent, node.ariaChecked])"), [["Show in menu bar", "false"], ["Show in menu bar", "true"]]);
  }, TALL);

  // parity: P25-167
  check("limits: the times move with the minute, and at once when the page is back in view", LIMITS, async (page) => {
    const reset = "$('.pl-reset').textContent";
    const reads = await page.evaluate("asked('limits.read').length");
    assert.equal(await page.evaluate(reset), "Resets in 2h 30m");
    await run(page, "harness.navigator.send({ type: 'select', page: 'dashboard' })");
    // The next minute of the clock is a moment away.
    await run(page, "Date.now = () => 59_800; limitsWorld.now += 60_000; harness.navigator.send({ type: 'select', page: 'statistics' })");
    assert.equal(await page.evaluate(reset), "Resets in 2h 29m");
    await page.evaluate("limitsWorld.now += 60_000");
    await page.until("the minute", `${reset} === 'Resets in 2h 28m'`);
    assert.equal(await page.evaluate("asked('limits.read').length"), reads);
  }, TALL);

  // parity: P25-173
  check("limits: each row is one sentence to a screen reader", LIMITS, async (page) => {
    assert.deepEqual(await page.evaluate("[$('.pl-row').getAttribute('role'), $('.pl-row').ariaLabel, [...$('.pl-row').children].every((node) => node.ariaHidden === 'true'), $('.pl-logo svg').getAttribute('aria-hidden')]"), ["group", "Session, 25% left, Ahead of pace, Resets in 2h 30m", true, "true"]);
  }, TALL);

  // parity: P25-174, P25-175, P25-177, P25-181
  check("limits: the other accounts, with what each has left", ACCOUNTS, async (page) => {
    assert.deepEqual(await page.evaluate("[$('.pl-head .pl-name').textContent, $('.hb-inline').textContent]"), ["me@example.comIn use", "This account has no session limit left. Switch to another account to keep going."]);
    assert.deepEqual(await page.evaluate(texts(".pl-other")), ["WorkMax 5xSession90%Weekly25%Fable weekly88%Switch", "spare@example.comMax 5xSession5%Weekly90%Session: Resets in 2hSwitch", "old@example.comMax 5xSign-in expiredSign in again", "Account 5Max 5xCouldn't load limitsSwitch"]);
    assert.deepEqual(await page.evaluate("[box('.pl-meter .pl-bar').width, box('.pl-meter .pl-bar').height, $('.pl-other [title=\"HTTP 503\"]').textContent]"), [36, 5, "Couldn't load limits"]);
    assert.ok(await page.evaluate("$('.pl-captions').textContent.endsWith('After a switch, conversations in progress use the new account from their next request.')"));
  }, TALL);

  // parity: P25-182
  check("limits: beside other accounts it says when running conversations change over", ACCOUNTS, async (page) => {
    const captions = () => page.evaluate("[...document.querySelectorAll('.pl-captions p')].map((node) => node.textContent)");
    const both = await captions();
    assert.equal(both.length, 2);
    assert.match(both[1], /next request/);
    await page.open(LIMITS);
    assert.deepEqual([(await captions()).length, (await captions())[0]], [1, both[0]]);
  }, TALL);

  // parity: P25-174
  check("limits: a single account has nothing to switch to", LIMITS, async (page) => {
    assert.deepEqual(await page.evaluate("[$('.pl-head .pl-name').textContent, $('.pl-others'), document.querySelectorAll('.pl-captions p').length]"), ["me@example.com", null, 1]);
  }, TALL);

  // parity: P25-176, P25-178
  check("limits: a switch is confirmed by the new account's limits", ACCOUNTS, async (page) => {
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.pl-other .hb-button')].map((node) => node.className.includes('primary'))"), [true, false, false, false]);
    assert.equal(await page.evaluate("asked('limits.switchAccount').length"), 0, "never by itself");
    await run(page, "limitsWorld.hold(); limitsWorld.answer = { ok: true, snapshot: { ...severalAccounts, accounts: severalAccounts.accounts.map((account) => ({ ...account, active: account.accountId === 'work' })) } }");
    await page.press(`${other(0)}.querySelector('.hb-button')`);
    await page.settle();
    assert.deepEqual(await page.evaluate("[asked('limits.switchAccount'), [...document.querySelectorAll('.pl-other .hb-button')].every((node) => node.disabled), $('.pl .hb-inline')]"), [[["anthropic", "work"]], true, null]);
    await run(page, "limitsWorld.release()");
    assert.deepEqual(await page.evaluate("[$('.pl-head .pl-name').textContent, $('.pl .hb-inline').textContent, $('.pl-other .hb-button').disabled]"), ["WorkIn use", "Switched to this account.", false]);
  }, TALL);

  // parity: P25-179, P25-180
  check("limits: a refused switch says why, and an expired account is signed in again", ACCOUNTS, async (page) => {
    await run(page, "limitsWorld.failure = 'Unknown account'");
    await page.press(`${other(0)}.querySelector('.hb-button')`);
    await page.settle();
    assert.deepEqual(await page.evaluate("[$('.pl [role=alert]').textContent, $('.pl-head .pl-name').textContent, document.querySelectorAll('.pl-other').length]"), ["Unknown account", "me@example.comIn use", 4]);
    await run(page, "limitsWorld.failure = undefined");
    const reads = await page.evaluate("asked('limits.read').length");
    await page.press(`${other(2)}.querySelector('.hb-button')`);
    await page.settle();
    assert.deepEqual(await page.evaluate("[asked('limits.signInAgain'), $('.pl [role=alert]'), asked('limits.read').length]"), [[["anthropic", "old"]], null, reads + 1]);
  }, TALL);
};
