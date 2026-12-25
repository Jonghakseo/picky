/** The Plugins page on the full fixture (hub-plugins-fixture.ts). */
import assert from "node:assert/strict";

const PLUGINS = { scene: "hub", page: "plugins", state: "full", lang: "en" };
const button = (text, within = "document") => `[...${within}.querySelectorAll('button')].find((node) => node.textContent === ${JSON.stringify(text)})`;
const dialogButton = (text) => button(text, "document.querySelector('.hb-dialog')");
const card = (id) => `document.querySelector('[data-plugin="${id}"]')`;
const installed = (id) => `document.getElementById('installed-row:${id}')`;
const update = (id) => `document.querySelector('[data-update="${id}"]')`;
const text = (page, expression) => page.evaluate(`(${expression})?.textContent ?? null`);
const gone = (page) => page.until("the dialog has left", "!document.querySelector('.hb-dialog')");
const ready = (page) => page.until("the list is there", installed("subagents"));
const menuTitles = "[...document.querySelectorAll('.hb-menu-row')].map((node) => node.textContent)";
/** Scrolls there first: a scroll that comes after the click closes the menu. */
const openMenu = async (page, id) => {
  await page.evaluate(`${installed(id)}.scrollIntoView({ block: 'center' })`);
  await page.settle();
  await page.press(`${installed(id)}.querySelector('.hb-ellipsis button')`);
};
const choose = async (page, id, title) => { await openMenu(page, id); await page.press(`[...document.querySelectorAll('.hb-menu-row')].find((node) => node.textContent === ${JSON.stringify(title)})`); await page.settle(); };
const [NOTIFY, SLACK] = ["local:/Users/gallery/.pi/agent/extensions/notify", "local:/Users/gallery/.pi/agent/extensions/slack-status"];
const OPEN_PR = "package:npm:@acme/pi-extension-open-pr";

export default (check) => {
  // parity: P11-264, P11-265, P09-013, P09-015, P09-019
  check("plugins: what needs attention, then the tabs, what is recommended, and what is installed", PLUGINS, async (page) => {
    await ready(page);
    const top = (selector) => `document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().top`;
    assert.equal(await page.evaluate(`[${[".hp-notices", ".hp-updates", ".hp-tabs", ".hp-search", ".hp-recommended", "#installed-row\\:subagents", ".hp-folders"].map(top).join(", ")}].every((at, index, all) => index === 0 || at > all[index - 1])`), true);
    assert.deepEqual(await page.evaluate(`(() => { const node = ${card("delayed-action")}; return [node.getAttribute('aria-label'), node.offsetHeight >= 224, node.querySelector('.hp-card-meta').textContent, node.querySelector('.hb-badge'), [...node.querySelectorAll('button')].map((one) => one.textContent), node.querySelector('.hp-tile').getAttribute('aria-hidden')]; })()`), ["Delayed action", true, "Task management \u00b7 @ryan_nookpi", null, ["View details", "Install"], "true"]);
    assert.deepEqual(await page.evaluate(`[${card("picky-auto-delivery")}.querySelector('.hb-badge').textContent, [...${card("picky-auto-delivery")}.querySelectorAll('button')].map((one) => one.getAttribute('aria-label') ?? one.textContent)]`), ["Installed", ["View details", "Auto delivery, Remove"]]);
    await page.press(button("Skills"));
    await page.settle();
    assert.deepEqual(await page.evaluate("[document.querySelector('.hp-recommended h2').textContent, document.querySelector('.hp-search input').placeholder, Boolean(document.querySelector('.hp-updates')), document.querySelectorAll('.hp-notice').length]"), ["Recommended skills", "Search skills", true, 1]);
  });

  // parity: P09-017, P09-025, P11-271
  check("plugins: a card spins while it installs, keeps its details open to view, and then says so", PLUGINS, async (page) => {
    await ready(page);
    await page.evaluate("host.hold.isOn = true");
    await page.press(button("Install", card("clipboard")));
    await page.settle();
    assert.deepEqual(await page.evaluate(`[...${card("clipboard")}.querySelectorAll('button')].map((node) => [node.textContent, node.disabled, Boolean(node.querySelector('.hb-spinner'))])`), [["View details", false, false], ["Install", true, true]]);
    await page.evaluate("host.hold.release()");
    await page.until("it is in the list", installed("clipboard"));
    assert.equal(await page.evaluate(card("clipboard")), null);
    assert.match(await text(page, `${installed("clipboard")}.querySelector('.hp-row-messages')`), /^Installed Clipboard\.$/);
    assert.deepEqual(await page.evaluate("asked('plugins.runPackage')"), [["install", "npm:@ryan_nookpi/pi-extension-clipboard"]]);
  });

  // parity: P09-029, P09-033
  check("plugins: a failure stays on its card, and one that nothing shows is told above with a way on", PLUGINS, async (page) => {
    await ready(page);
    await page.evaluate("host.failures['plugins.runPackage'] = { kind: 'timedOut' }");
    await page.press(button("Install", card("clipboard")));
    await page.until("the card says it", `${card("clipboard")}.querySelector('.hb-inline-error')`);
    const line = "[...document.querySelectorAll('.hb-column > .hp-block > .hb-inline-error')].map((node) => node.textContent)";
    assert.deepEqual(await page.evaluate(line), []);
    await page.press(button("Skills"));
    await page.settle();
    assert.match((await page.evaluate(line))[0], /Clipboard.*Try again$/);
    await page.evaluate("delete host.failures['plugins.runPackage']; host.failures['plugins.reload'] = { kind: 'failed', detail: 'No daemon.' }");
    await page.press(button("Try again"));
    await page.until("the change could not be applied", "document.querySelector('.hp-apply')");
    assert.match(await text(page, "document.querySelector('.hp-apply')"), /^Couldn't apply plugin changes\. No daemon\./);
    await page.evaluate("delete host.failures['plugins.reload']");
    await page.press("document.querySelector('.hp-apply button')");
    await page.until("it is applied", "!document.querySelector('.hp-apply')");
  });

  // parity: P09-020, P09-021, P09-022, P11-275
  check("plugins: details follow what happens, and removal is asked in the dialog", PLUGINS, async (page) => {
    await ready(page);
    await page.press(button("View details", card("web-access")));
    assert.deepEqual(await page.evaluate("[$('.hb-dialog').offsetWidth, $('.hb-dialog h2').textContent, $('.hb-modal-header p').textContent, document.querySelectorAll('.hb-dialog li').length, [...document.querySelectorAll('.hb-dialog h3')].map((node) => node.textContent), $('.hb-dialog .hb-badge').textContent]"), [540, "Web Access", "Research \u00b7 @ryan_nookpi", 2, ["When to use it", "One-time setup"], "Not installed"]);
    await page.press(dialogButton("Install"));
    await page.until("it is installed", "document.querySelector('.hb-dialog .hb-badge').textContent === 'Installed'");
    await page.press(dialogButton("Remove"));
    await page.settle();
    assert.equal(await text(page, "$('.hp-ask strong')"), "Remove this plugin?");
    assert.deepEqual(await page.evaluate("asked('plugins.runPackage').length"), 1);
    await page.press(button("Cancel", "document.querySelector('.hp-ask')"));
    await page.settle();
    assert.equal(await page.evaluate("$('.hp-ask')"), null);
    await page.press(dialogButton("Remove"));
    await page.press("document.querySelector('.hp-dialog-foot .hb-button-danger')");
    await page.until("it is gone", "document.querySelector('.hb-dialog .hb-badge').textContent === 'Not installed'");
    await page.press(dialogButton("Done"));
    await gone(page);
    await page.press(button("View details", card("clipboard")));
    await page.key("Escape");
    await gone(page);
    await page.until("the focus is back", `document.activeElement === ${button("View details", card("clipboard"))}`);
  });

  // parity: P09-040, P09-041, P09-023, P09-045
  check("plugins: advice shows both plugins side by side or one above the other, and stays in the details once kept", PLUGINS, async (page) => {
    await ready(page);
    const pair = "(() => { const [one, other] = [...document.querySelectorAll('.hp-pair-plugin')].map((node) => node.getBoundingClientRect()); return one.bottom <= other.top ? 'above' : 'beside'; })()";
    assert.equal(await page.evaluate(pair), "beside");
    await page.evaluate("document.querySelector('.hp-notice').style.width = '260px'; harness.navigator.send({ type: 'windowVisible', visible: false }); harness.navigator.send({ type: 'windowVisible', visible: true }); host.pluginsModel.search('zzz')");
    await page.settle();
    assert.equal(await page.evaluate(pair), "above");
    await page.press(button("Keep using"));
    await page.settle();
    assert.deepEqual(await page.evaluate("[document.querySelectorAll('.hp-notice').length, asked('plugins.keepRecommendations')]"), [0, [[["generative-ui-to-excalidraw-v1"]]]]);
    await page.evaluate("host.pluginsModel.clearFilters()");
    await page.settle();
    await choose(page, "generative-ui", "View details");
    assert.match(await text(page, "$('.hp-advice')"), /Excalidraw is recommended for visualization work\..*Install Excalidraw$/);
  });

  // parity: P09-044
  check("plugins: the old plugin goes only after a question", PLUGINS, async (page) => {
    await ready(page);
    await page.press(button("Install Excalidraw"));
    await page.until("the old one may go", button("Remove Generative UI\u2026"));
    await page.press(button("Remove Generative UI\u2026"));
    assert.deepEqual(await page.evaluate("[$('.hb-dialog').offsetWidth, asked('plugins.runPackage').length]"), [390, 1]);
    await page.press(dialogButton("Remove"));
    await page.until("the advice is gone", "!document.querySelector('.hp-notice')");
    assert.deepEqual(await page.evaluate("asked('plugins.runPackage').at(-1)"), ["remove", "npm:@ryan_nookpi/pi-extension-generative-ui"]);
  });

  // parity: P09-047, P09-050, P09-051
  check("plugins: Update All counts, keeps what is done, and leaves the edited skill", PLUGINS, async (page) => {
    await ready(page);
    assert.deepEqual(await page.evaluate("[document.querySelector('.hp-updates h2').textContent, document.querySelector('.hp-updates header .hp-update-text > span').textContent]"), ["Updates available: 3", "2 extensions \u00b7 1 skill"]);
    assert.match(await text(page, update(OPEN_PR)), /open-prExtensionsv0\.2\.4 \u2192 v0\.3\.0Update$/);
    await page.evaluate("host.hold.isOn = true");
    await page.press(button("Update All"));
    await page.settle();
    assert.deepEqual([await text(page, "document.querySelector('.hp-updates header button')"), await text(page, `${update(OPEN_PR)}.querySelector('.hp-queued')`)], ["Updating 0/2", "Queued"]);
    await page.evaluate("host.hold.release()");
    await page.until("both are done", "document.querySelectorAll('.hp-done').length === 2");
    assert.equal(await text(page, "document.querySelector('.hp-updates h2')"), "Updates available: 1");
    assert.equal(await page.evaluate(`${button("Update All")} === undefined`), true);
    // The next visit starts afresh.
    await page.evaluate("harness.navigator.send({ type: 'select', page: 'memory' })");
    await page.settle();
    await page.evaluate("harness.navigator.send({ type: 'select', page: 'plugins' })");
    await page.until("the done rows left", "document.querySelectorAll('.hp-done').length === 0");
  });

  // parity: P09-052, P09-055, P09-056, P09-057
  check("plugins: an edited skill is compared before it is replaced", PLUGINS, async (page) => {
    await ready(page);
    assert.match(await text(page, update("picky-cli")), /Updating will replace your edits\.Compare changesUpdate$/);
    await page.press(button("Compare changes"));
    await page.until("the comparison is there", "document.querySelector('.hp-diff')");
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hp-diff-removed, .hp-diff-added')].map((node) => node.textContent)"), ["\u2212My own five", "+Five"]);
    assert.deepEqual(await page.evaluate("[[...document.querySelectorAll('.hp-diff h4')].map((node) => node.textContent), document.querySelector('.hp-unavailable').textContent, css('.hp-diff', 'max-height')]"), [["SKILL.md", "notes.bin"], "Can\u2019t display the changes for this file.", "260px"]);
    await page.evaluate("host.failures['plugins.openSkill'] = { kind: 'failed', detail: '' }");
    await page.press(button("Open SKILL.md"));
    await page.until("it says that it failed", "document.querySelector('.hp-comparison .hb-inline-error')");
    await page.press(button("Close comparison"));
    await page.settle();
    assert.equal(await page.evaluate("document.querySelector('.hp-diff')"), null);
    await page.press(button("Update", update("picky-cli")));
    await page.settle();
    assert.deepEqual(await page.evaluate("asked('plugins.installBundled')"), [["picky-cli", { updateOnly: true, reviewed: "v1" }]]);
  });

  // parity: P09-054
  check("plugins: a skill that cannot be verified has no buttons", PLUGINS, async (page) => {
    await ready(page);
    await page.evaluate("host.plugins.bundled = host.plugins.bundled.map((row) => row.name === 'picky-cli' ? { ...row, modifiedSkill: { fingerprint: null } } : row); host.pluginsModel.refresh()");
    await page.until("the row says so", `/Update paused/.test(${update("picky-cli")}.textContent)`);
    assert.equal(await page.evaluate(`${update("picky-cli")}.querySelectorAll('button').length`), 0);
  });

  // parity: P09-058, P09-063, P09-064, P09-075
  check("plugins: a switch turns a resource off for Picky and Pi, and the row says it in words", PLUGINS, async (page) => {
    await ready(page);
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hp-section .hp-heading')].slice(1, 2).map((node) => node.textContent)"), ["Installed extensions9Open Pi folder"]);
    await page.press(button("Open Pi folder"));
    assert.deepEqual(await page.evaluate("asked('plugins.open')"), [["/Users/gallery/.pi/agent"]]);
    await page.evaluate("host.hold.isOn = true");
    await page.press(`${installed(NOTIFY)}.querySelector('[role=switch]')`);
    await page.settle();
    assert.equal(await page.evaluate(`Boolean(${installed(NOTIFY)}.querySelector('.hb-spinner'))`), true);
    await page.evaluate("host.hold.release()");
    await page.until("it is off", `${installed(NOTIFY)}.querySelector('[role=switch][aria-checked=false]')`);
    assert.deepEqual(await page.evaluate(`[asked('plugins.setResourceEnabled'), ${installed(NOTIFY)}.querySelector('.hp-state').textContent, getComputedStyle(${installed(NOTIFY)}.querySelector('.hp-tile')).opacity]`), [[["extension", NOTIFY, false]], "Off", "0.55"]);
    const color = `getComputedStyle(${installed(SLACK)}).backgroundColor`;
    await page.mouse("mouseMoved", { x: 0, y: 0 });
    const before = await page.evaluate(color);
    const at = await page.evaluate(`(() => { ${installed(SLACK)}.scrollIntoView({ block: 'center' }); const { x, y } = ${installed(SLACK)}.getBoundingClientRect(); return { x: x + 300, y: y + 10 }; })()`);
    await page.mouse("mouseMoved", at);
    await page.until("the row lights up", `${color} !== ${JSON.stringify(before)}`);
  });

  // parity: P09-065, P09-071, P11-276
  check("plugins: cron is required, and its jobs are in the calendar", PLUGINS, async (page) => {
    await ready(page);
    assert.match(await text(page, installed("cron")), /Required by Picky.*Scheduled runs depend on it/);
    assert.equal(await page.evaluate(`${installed("cron")}.querySelector('[role=switch]')`), null);
    await openMenu(page, "cron");
    assert.deepEqual(await page.evaluate(menuTitles), ["View details", "View scheduled jobs", "Set up background scheduling", "Show in Finder"]);
    await page.press("[...document.querySelectorAll('.hb-menu-row')][1]");
    assert.equal(await page.evaluate("harness.navigator.state.value.page"), "calendar");
  });

  // parity: P09-066, P09-067, P09-068
  check("plugins: subagents are one switch, and their skills say when it is off", PLUGINS, async (page) => {
    await ready(page);
    await page.press(`${installed("subagents")}.querySelector('[role=switch]')`);
    await page.until("it is off", `${installed("subagents")}.querySelector('[aria-checked=false]')`);
    await page.press(button("Skills"));
    await page.settle();
    const skill = "local:/Users/gallery/.pi/agent/skills/self-healing";
    assert.match(await text(page, "document.querySelector('.hp-off-notice')"), /^Subagents are off, so these skills can't be used\.Turn on subagents$/);
    assert.deepEqual(await page.evaluate(`[${installed(skill)}.classList.contains('hp-row-off'), ${installed(skill)}.querySelector('[role=switch]').ariaChecked]`), [true, "true"]);
    await page.press(button("Turn on subagents"));
    await page.until("the notice is gone", "!document.querySelector('.hp-off-notice')");
    assert.equal(await text(page, "document.querySelector('.hp-group-note')"), "Installed with subagents");
  });

  // parity: P09-069, P09-080, P11-270
  check("plugins: groups fold, a search opens them, and Show goes to the problem", PLUGINS, async (page) => {
    await ready(page);
    const group = "[...document.querySelectorAll('.hp-group')].find((node) => /^Your folder/.test(node.textContent))";
    await page.press(`${group}.querySelector('header button')`);
    await page.settle();
    assert.deepEqual(await page.evaluate(`[${group}.querySelector('header button').ariaExpanded, ${installed(SLACK)}]`), ["false", null]);
    await page.evaluate("host.pluginsModel.search('slack')");
    await page.settle();
    assert.equal(await page.evaluate(`Boolean(${installed(SLACK)})`), true);
    await page.evaluate("host.pluginsModel.search('')");
    await page.settle();
    assert.equal(await page.evaluate(installed(SLACK)), null);
    await page.press(button("Show"));
    await page.until("the row is in the middle", `(() => { const node = ${installed(SLACK)}; if (!node) return false; const { top, height } = node.getBoundingClientRect(); return Math.abs(top + height / 2 - innerHeight / 2) < 60; })()`);
  });

  // parity: P09-070, P09-072, P09-082
  check("plugins: a folder can be opened and an item shown in it, and paths can be copied", PLUGINS, async (page) => {
    await ready(page);
    await page.press("[...document.querySelectorAll('.hp-group header')].find((node) => /extensions/.test(node.textContent)).querySelector('.hb-link')");
    await choose(page, NOTIFY, "Show in Finder");
    assert.deepEqual(await page.evaluate("[asked('plugins.open'), asked('plugins.reveal')]"), [[["/Users/gallery/.pi/agent/extensions"]], [["/Users/gallery/.pi/agent/extensions/notify"]]]);
    assert.deepEqual(await page.evaluate("[document.querySelector('.hb-middle').textContent, css('.hb-middle', 'user-select'), css('.hp-row-title small', 'user-select'), css('.hp-row-title strong', 'user-select')]"), ["~/.pi/agent/extensions", "text", "text", "none"]);
  });

  // parity: P11-273
  check("plugins: a folder of the user's goes to the trash after a question with its path", PLUGINS, async (page) => {
    await ready(page);
    await choose(page, NOTIFY, "Move to Trash");
    await page.until("the question is up", "document.querySelector('.hb-dialog')");
    assert.deepEqual(await page.evaluate("[$('.hb-dialog').offsetWidth, $('.hb-dialog h2').textContent, /~\\/\\.pi\\/agent\\/extensions\\/notify$/.test($('.hb-confirm p').textContent)]"), [420, "Move the \u201cnotify\u201d folder to the Trash?", true]);
    await page.press(dialogButton("Move to Trash"));
    await page.until("the row is gone", `!${installed(NOTIFY)}`);
    assert.deepEqual(await page.evaluate("asked('plugins.moveToTrash')"), [["/Users/gallery/.pi/agent/extensions/notify"]]);
  });

  // parity: P09-074, P11-272
  check("plugins: a package from outside the catalog is removed after a question that names it", PLUGINS, async (page) => {
    await ready(page);
    await choose(page, OPEN_PR, "Remove");
    assert.match(await text(page, "$('.hb-confirm p')"), /npm:@acme\/pi-extension-open-pr/);
    await page.press(dialogButton("Remove"));
    await page.until("the row is gone", `!${installed(OPEN_PR)}`);
    assert.match(await text(page, "document.querySelector('.hb-column > .hp-block > .hb-inline-success')"), /^Removed open-pr\.$/);
  });

  // parity: P09-083, P09-084, P09-085
  check("plugins: a resource's details show why it failed and follow its switch", PLUGINS, async (page) => {
    await ready(page);
    await choose(page, SLACK, "View details");
    assert.deepEqual(await page.evaluate("[$('.hb-dialog').offsetWidth, $('.hb-modal-header p').textContent, $('.hp-failure code').textContent, css('.hp-failure code', 'user-select')]"), [540, "Your folder \u00b7 ~/.pi/agent/extensions", "Cannot find module '@slack/web-api'", "text"]);
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hp-dialog-foot button:not([role=switch])')].map((node) => node.textContent)"), ["Done", "Move to Trash", "Reload"]);
    await page.press(dialogButton("Reload"));
    await page.press("$('.hb-dialog [role=switch]')");
    await page.until("the failure is not one any more", "!document.querySelector('.hp-failure')");
    await page.key("Escape");
    await gone(page);
    await choose(page, OPEN_PR, "View details");
    assert.deepEqual(await page.evaluate("[$('.hb-dialog dl').textContent, document.querySelectorAll('.hp-location code').length]"), ["Commands/open-pr", 2]);
    await page.key("Escape");
    await gone(page);
    await page.press(button("Skills"));
    await page.settle();
    await choose(page, "local:/Users/gallery/.pi/agent/skills/self-healing", "View details");
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hp-dialog-foot button:not([role=switch])')].map((node) => node.textContent)"), ["Done"]);
  });

  // parity: P09-076
  check("plugins: the installed list says when it could not be read, and tries again", PLUGINS, async (page) => {
    await ready(page);
    await page.evaluate("host.failures['plugins.listResources'] = { kind: 'failed', detail: 'boom' }; host.pluginsModel.refreshList()");
    await page.until("it says so", "document.querySelector('.hp-section > .hb-inline-error')");
    assert.match(await text(page, "document.querySelector('.hp-section > .hb-inline-error')"), /^Couldn't load the installed list\./);
    await page.evaluate("delete host.failures['plugins.listResources']; host.plugins.resources = []; host.plugins.files = { packages: [], manifests: {} }; host.plugins.bundled = []");
    await page.press(button("Skills"));
    await page.press("document.querySelector('.hp-section > .hb-inline-error button')");
    await page.evaluate("host.pluginsModel.refresh()");
    await page.until("it is empty", "document.querySelector('.hp-none')");
    assert.equal(await text(page, "document.querySelector('.hp-none')"), "No skills are installed.");
  });

  // parity: P09-086, P11-274
  check("plugins: what one project folder adds is listed for reading, and another folder can be chosen", PLUGINS, async (page) => {
    await ready(page);
    const list = "document.querySelector('.hp-folders')";
    assert.deepEqual(await page.evaluate(`[${list}.querySelector('.hp-group b').textContent, ${list}.querySelectorAll('[role=switch]').length, ${list}.querySelector('.hb-picker').offsetWidth]`), [".pi/extensions", 0, 280]);
    await page.pick(`${list}.querySelector('[role=combobox]')`, "~/site");
    await page.until("the other folder is listed", `${list}.querySelector('.hp-none')`);
    assert.deepEqual(await page.evaluate("asked('plugins.listResources').at(-1)"), ["/Users/gallery/site"]);
  });

  // parity: P11-266, P11-267, P09-077
  check("plugins: Ctrl+F goes to the search unless a dialog is up, and an empty result clears it", PLUGINS, async (page) => {
    await ready(page);
    await page.key("f", { modifiers: 2, keyCode: 70 });
    assert.equal(await page.evaluate("focused()"), "Search extensions");
    await page.type("zzzz");
    await page.settle();
    assert.equal(await text(page, "document.querySelector('.hb-empty h3')"), "We couldn't find a matching plugin");
    await page.press(button("Clear filters"));
    await page.settle();
    assert.deepEqual(await page.evaluate("[document.activeElement.value, Boolean(document.querySelector('.hb-empty')), focused()]"), ["", false, "Search extensions"]);
    await page.press(button("View details", card("clipboard")));
    await page.key("f", { modifiers: 2, keyCode: 70 });
    assert.equal(await page.evaluate("Boolean(document.activeElement.closest('.hb-dialog'))"), true);
  });

  // parity: P11-268, P11-269
  check("plugins: categories filter the cards, and the last one installed takes its filter away", PLUGINS, async (page) => {
    await ready(page);
    await page.press(button("Research"));
    await page.settle();
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hp-card')].map((node) => node.dataset.plugin)"), ["web-access"]);
    assert.equal(await page.evaluate(`${button("Research")}.ariaPressed`), "true");
    await page.press(button("Install", card("web-access")));
    await page.until("the filter is gone", `!${button("Research")} && document.querySelectorAll('.hp-card').length > 3`);
    assert.equal(await page.evaluate("new Set([...document.querySelectorAll('.hp-card')].map((node) => node.getBoundingClientRect().x)).size"), 2);
  });

  // parity: P09-221, P11-269
  check("plugins: larger text puts the cards in one column", { ...PLUGINS, scale: "1.3" }, async (page) => {
    await ready(page);
    assert.deepEqual(await page.evaluate("[new Set([...document.querySelectorAll('.hp-card')].map((node) => node.getBoundingClientRect().x)).size, css('.hp-card h3', 'font-size')]"), [1, "23.4px"]);
  }, { size: [900, 760] });

  // parity: P12-227, P12-228, P12-229, P12-230, P12-231, P12-232, P12-233, P12-234
  check("plugins: roles are edited one at a time, refused beside their field, deleted and brought back", PLUGINS, async (page) => {
    await ready(page);
    const role = (name) => `document.querySelector('[data-role="${name}"]')`;
    await page.press(button("Role settings"));
    assert.deepEqual(await page.evaluate(`[$('.hb-dialog').offsetWidth, [...document.querySelectorAll('.hp-role-name')].map((node) => node.textContent), ${role("worker")}.querySelector('[role=radio][aria-checked=true]').textContent]`), [560, ["workerEdited", "searcher", "security-auditorYours"], "Balanced"]);
    await page.press(button("Fast", role("worker")));
    await page.until("the level is saved", `${role("worker")}.querySelector('[aria-checked=true]').textContent === 'Fast'`);
    await page.press(`${role("security-auditor")}.querySelector('.hp-role-title')`);
    await page.press(`${role("worker")}.querySelector('.hp-role-title')`);
    assert.deepEqual(await page.evaluate(`[document.querySelectorAll('.hp-role-editor').length, ${button("Save", "document.querySelector('.hb-dialog')")}.disabled, ${button("Restore default")} !== undefined]`), [1, true, true]);
    await page.press(button("Delete role"));
    assert.match(await text(page, "$('.hp-question')"), /These skills use this role: self-healing\./);
    await page.press(button("Delete", "document.querySelector('.hp-question')"));
    await page.until("it is below", "document.querySelector('[data-deleted=worker]')");
    await page.press(button("Bring back", "document.querySelector('[data-deleted=worker]')"));
    await page.until("it is back", role("worker"));
    await page.press(button("Add role"));
    assert.equal(await page.evaluate("$('.hp-role-new [aria-checked=true]').textContent"), "Balanced");
    await page.evaluate("host.failures['plugins.subagents'] = { kind: 'rejected', code: 'name_taken', detail: '' }");
    for (const [index, value] of ["worker", "Again", "Do it."].entries()) { await page.press(`document.querySelectorAll('.hp-role-new :is(input, textarea)')[${index}]`); await page.type(value); }
    await page.press(button("Add", "document.querySelector('.hp-role-new')"));
    await page.until("it is refused", "document.querySelector('.hp-field-note[role=alert]')");
    assert.deepEqual(await page.evaluate("[$('.hp-field').querySelector('[role=alert]').textContent, $('.hp-role-new input').value]"), ["A role with this name already exists.", "worker"]);
    await page.press("$('.hp-role-new input')");
    await page.type("2");
    await page.settle();
    assert.equal(await page.evaluate("$('.hp-field-note[role=alert]')"), null);
    await page.press(button("Open task models"));
    await page.until("the settings are open", "harness.navigator.state.value.page === 'settings' && !document.querySelector('.hb-dialog')");
  });

  // parity: P09-218, P09-219
  check("plugins: a dialog can be closed while its work goes on", PLUGINS, async (page) => {
    await ready(page);
    await page.press(button("View details", card("clipboard")));
    await page.evaluate("host.hold.isOn = true");
    await page.press(dialogButton("Install"));
    assert.equal(await page.evaluate("document.querySelector('.hb-modal-page').inert"), true);
    await page.click({ x: 5, y: 5 });
    await gone(page);
    await page.evaluate("host.hold.release()");
    await page.until("it is installed", installed("clipboard"));
  });

  // parity: P09-222
  check("plugins: with reduced motion nothing slides or fades", PLUGINS, async (page) => {
    await ready(page);
    await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    try {
      assert.deepEqual(await page.evaluate("[css('.hp-row', 'transition-duration'), css('.hb-chip', 'transition-duration')]"), ["0s", "0s"]);
    } finally {
      await page.send("Emulation.setEmulatedMedia", { features: [] });
    }
  });
};
