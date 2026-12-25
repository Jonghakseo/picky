/** The Statistics and Vault pages. */
import assert from "node:assert/strict";

const byText = (text, within = "document") => `[...${within}.querySelectorAll('button')].find((node) => node.textContent === ${JSON.stringify(text)})`;
const inDialog = (text) => `[...document.querySelectorAll('.hb-dialog button')].find((node) => node.textContent === ${JSON.stringify(text)})`;
const labelled = (label, within = ".hb-dialog") => `document.querySelector('${within} [aria-label=${JSON.stringify(label)}]')`;
const gone = (page) => page.until("the dialog has left", "!document.querySelector('.hb-dialog')");
const says = (page, text, within = "body") => page.evaluate(`document.querySelector(${JSON.stringify(within)}).textContent.includes(${JSON.stringify(text)})`);
const run = (page, code) => page.evaluate(code).then(() => page.settle());

function statistics(check) {
  const STATS = { scene: "hub", page: "statistics", lang: "en" };
  const at = (tab) => ({ ...STATS, tab });

  // parity: P11-309
  check("statistics: tabs move with the arrows and underline the chosen one", STATS, async (page) => {
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[role=tab]')].map((node) => node.textContent)"), ["Rhythm", "Badges", "Pickle Hall of Fame", "AI usage"]);
    await page.press("$('[role=tab]')");
    await page.key("ArrowLeft");
    for (const _ of [1, 2, 3, 4]) await page.key("ArrowRight", { keyCode: 39 });
    assert.deepEqual(await page.evaluate("[$('[aria-selected=true]').textContent, focused(), css('[aria-selected=true]', 'background-size')]"), ["AI usage", "hub-statistics-tab-usage", "100% 2px"]);
  });

  // parity: P11-310, P11-312
  check("statistics: a link opens the tab and scrolls to the plan limits, which do not wait for the numbers", { ...STATS, limits: "" }, async (page) => {
    await run(page, "changeStatistics({ load: { kind: 'failed', message: 'no answer' } })");
    await run(page, "harness.navigator.send({ type: 'showStatistics', anchor: 'planLimits' })");
    assert.deepEqual(await page.evaluate("[$('[aria-selected=true]').textContent, Boolean($('#hub-statistics-limits .pl-card')), $('.hb-inline').textContent.includes('no answer')]"), ["AI usage", true, true]);
    await run(page, "showSnapshot(longSnapshot(30))");
    await page.size(1020, 560);
    await run(page, "harness.navigator.send({ type: 'showStatistics', anchor: 'pickleRecords' })");
    await page.settle();
    assert.ok(await page.evaluate("Math.abs(box('#hub-statistics-records').y) < 2 || $('#hub-page-statistics').scrollTop > 200"));
  }, { size: [1020, 760] });

  // parity: P11-311
  check("statistics: loading, an error with a way on, and when the numbers were read", STATS, async (page) => {
    assert.ok(await says(page, "Updated 1 minute ago"));
    await page.press(byText("Refresh"));
    await run(page, "changeStatistics({ load: { kind: 'loading' } })");
    assert.ok(await says(page, "Loading statistics"));
    await run(page, "changeStatistics({ load: { kind: 'failed', message: 'It broke.' } })");
    assert.deepEqual(await page.evaluate("[$('[role=alert] span').textContent, $('.st-footer')]"), ["It broke.", null]);
    await page.press(byText("Try again"));
    assert.deepEqual(await page.evaluate("[asked('statistics.refresh').length, asked('statistics.refreshLimits').length]"), [2, 0]);
    await run(page, "showSnapshot(usageSnapshot)");
    await page.press("$('#hub-statistics-tab-usage')");
    await page.press(byText("Refresh"));
    assert.equal(await page.evaluate("asked('statistics.refreshLimits').length"), 1);
  });

  // parity: P12-032, P12-034, P12-038
  check("statistics: the streak stands beside the calendar and ignores the filter", STATS, async (page) => {
    assert.deepEqual(await page.evaluate("[box('.st-streak').width, box('.st-streak').height === box('.st-calendar').height, box('.st-calendar i').width, document.querySelectorAll('.st-weeks > div').length - 1]"), [220, true, 13, 26]);
    assert.deepEqual(await page.evaluate("[$('.st-streak-days').textContent, $('.st-streak-record').textContent, [...document.querySelectorAll('.st-weekdays span')].map((node) => node.textContent).join('|')]"), ["0 days in a row", "Longest: 3 days3 days to go", "|M||W||F|"]);
    assert.equal(await page.evaluate("$('.st-weeks [data-level=\"4\"]').title"), "Jul 11: 1 Pickle");
    await run(page, "changeStatistics({ filter: { period: 'lastSevenDays' } })");
    assert.ok(await says(page, "3 Pickles on 3 active days so far"));
    await page.size(760, 760);
    await page.settle();
    assert.ok(await page.evaluate("box('.st-calendar').y > box('.st-streak').bottom"));
  });

  // parity: P12-040, P12-041
  check("statistics: the filter, and nothing left of it", STATS, async (page) => {
    await page.pick("$('[aria-label=Project]')", "studio");
    await page.settle();
    assert.deepEqual(await page.evaluate("[asked('statistics.setFilter'), document.querySelectorAll('.st-table-row').length]"), [[[{ period: "all", project: "studio" }]], 1]);
    await page.pick("$('[aria-label=Period]')", "Last 7 days");
    await page.settle();
    assert.ok(await says(page, "No Pickles to show"));
    await page.press(byText("Go to dashboard"));
    assert.equal(await page.evaluate("harness.navigator.state.value.page"), "dashboard");
  });

  // parity: P12-042, P12-045
  check("statistics: the hours, the kinds of work and what is not classified", STATS, async (page) => {
    assert.deepEqual(await page.evaluate("[document.querySelectorAll('.st-bars i').length, document.querySelectorAll('.st-bars [data-peak]').length, box('.st-bars').height, Math.max(...[...document.querySelectorAll('.st-bars i')].map((node) => node.offsetHeight)), Math.min(...[...document.querySelectorAll('.st-bars i')].map((node) => node.offsetHeight))]"), [24, 3, 84, 84, 2]);
    assert.ok(await says(page, "1 Pickle has not been classified."));
  });

  // parity: P12-046, P12-047
  check("statistics: a long table draws the rows in view under a heading that stays", STATS, async (page) => {
    await run(page, "showSnapshot(longSnapshot(3))");
    assert.ok(await page.evaluate("box('.st-table').height < 480 && $('.st-table').scrollHeight <= $('.st-table').clientHeight"));
    assert.ok(await page.evaluate("$('.st-table-title').textContent.endsWith('ZEBRA') && box('.st-table-row').height > 60 && css('.st-table-title', 'user-select') === 'text'"));
    assert.equal(await page.evaluate("$('.st-table-row > :nth-child(2)').title"), "scroll-project");
    await run(page, "showSnapshot(longSnapshot(300))");
    assert.ok(await page.evaluate("box('.st-table').height === 480 && document.querySelectorAll('.st-table-row').length < 60"));
    for (const _ of [1, 2, 3, 4]) await run(page, "$('.st-table').scrollTop = $('.st-table').scrollHeight");
    assert.deepEqual(await page.evaluate("[[...document.querySelectorAll('.st-table-title')].at(-1).textContent, Math.round(box('.st-table-head').y - box('.st-table').y), document.querySelectorAll('.st-table-row').length < 60]"), ["Scroll record 299", 0, true]);
    await page.size(760, 560);
    await page.settle();
    assert.ok(await page.evaluate("$('.st-table').scrollWidth > $('.st-table').clientWidth"));
  });

  // parity: P11-314, P11-316, P12-024, P12-025, P12-028, P12-029
  check("statistics: AI usage draws its cards and two charts", at("usage"), async (page) => {
    await run(page, "showSnapshot(usageSnapshot)");
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.st-usage-card')].map((node) => [...node.children].map((child) => child.textContent))"), [["Total tokens", "1.9M", "About $11.40 at API rates"], ["Input tokens", "1.1M"], ["Output and reasoning", "144.1K"], ["Cache hit rate", "26%", "Read 468.0K \u00b7 Write 252.0K"]]);
    assert.deepEqual(await page.evaluate("[box('.st-chart').height, box('.st-chart', 1).height, document.querySelectorAll('.st-chart')[0].querySelectorAll('.st-dot').length, document.querySelectorAll('.st-chart')[1].querySelectorAll('.st-dot').length, css('.st-line', 'stroke-width')]"), [160, 140, 30, 12, "3px"]);
    assert.deepEqual(await page.evaluate("[[...document.querySelectorAll('.st-hover title')].at(-1).textContent, document.querySelectorAll('.st-chart')[1].querySelectorAll('.st-hover').length]"), ["12/23 \u00b7 211.0K tokens \u00b7 about $1.50", 0]);
    assert.ok(await page.evaluate("$('.st-chart').getAttribute('role') === 'img' && $('.st-chart').getAttribute('aria-label').startsWith('AI usage by date: 11/24')"));
    // Columns meet halfway between the points.
    assert.ok(await page.evaluate("(() => { const [one, two] = document.querySelectorAll('.st-hover'); const dots = document.querySelectorAll('.st-dot'); return Math.abs(two.x.baseVal.value - (dots[0].cx.baseVal.value + dots[1].cx.baseVal.value) / 2) < 0.1 && one.x.baseVal.value === 0; })()"));
    await page.press(byText("24 hours"));
    await page.settle();
    assert.deepEqual(await page.evaluate("[$('.st-usage-head h2').textContent, document.querySelectorAll('.st-chart')[0].querySelectorAll('.st-dot').length, document.querySelectorAll('.st-chart')[1].querySelectorAll('.st-dot').length]"), ["Last 24 hours", 24, 1]);
  });

  // parity: P11-317, P11-318
  check("statistics: models without a cache show a dash, and a window without usage says so", at("usage"), async (page) => {
    assert.ok(await says(page, "No AI usage to show"));
    await run(page, "showSnapshot(usageSnapshot)");
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.st-table-row')].map((row) => [...row.children].map((cell) => cell.textContent))"), [["Claude Sonnet", "Anthropic", "1.1M", "144.0K", "468.0K / 252.0K", "26%"], ["small", "Local", "900", "100", "\u2014", "\u2014"]]);
    await page.pick("$('[aria-label=\"Usage scope\"]')", "Picky");
    await page.settle();
    assert.deepEqual(await page.evaluate("[$('.st-owner-bar'), $('.st-usage-card strong').textContent]"), [null, "1.0K"]);
  });

  // parity: P12-056, P12-057, P12-058
  check("statistics: badges in two sections, with medals, pips and what comes next", at("badges"), async (page) => {
    assert.deepEqual(await page.evaluate("[$('.st-banner-text').textContent, $('.st-banner-count').textContent]"), ["New medal: Read It to Me BronzeNext goal: Tools of the Trade Bronze (42 / 50)", "4 of 93 medalsGold 0Silver 0Bronze 4"]);
    assert.deepEqual(await page.evaluate("[[...document.querySelectorAll('.st-badges h2')].map((node) => node.textContent), document.querySelectorAll('.st-tile').length, box('.st-tile .st-disc').width, getComputedStyle($('.st-tiles')).gridTemplateColumns.split(' ').length, document.querySelectorAll('.st-new').length > 0]"), [["Picky", "Pickle"], 31, 56, 4, true]);
    assert.ok(await page.evaluate("[...document.querySelectorAll('.st-tile')].every((node) => node.offsetHeight >= 196)"));
    await run(page, "changeStatistics({ earned: { 'voice.3': 0 } })");
    assert.deepEqual(await page.evaluate("[$('.st-tile[data-metal=gold]').textContent, css('.st-tile[data-metal=gold]', 'background-color')]"), ["Say ItMake 500 voice requestsGold \u00b7 Jan 1", "rgb(255, 246, 199)"]);
    await page.size(760, 760);
    await page.settle();
    assert.equal(await page.evaluate("getComputedStyle($('.st-tiles')).gridTemplateColumns.split(' ').length"), 3);
  });

  // parity: P12-059
  check("statistics: a tile opens its three medals under it", at("badges"), async (page) => {
    await page.press("[...document.querySelectorAll('.st-tile')].find((node) => node.textContent.startsWith('NewRead') || node.textContent.includes('Read It to Me'))");
    await page.settle();
    assert.deepEqual(await page.evaluate("[box('.st-popover').width, [...document.querySelectorAll('.st-detail li')].map((node) => [node.dataset.metal, node.querySelector('em').textContent])]"), [400, [["bronze", "Earned Dec 22"], ["none", "19 / 100"], ["none", "\u2014"]]]);
    assert.ok(await page.evaluate("(() => { const tile = document.querySelector('.st-tile[aria-expanded=true]').getBoundingClientRect(); const { y, bottom } = box('.st-popover'); return y >= tile.bottom || bottom <= tile.y; })()"));
    await page.key("Escape");
    assert.deepEqual(await page.evaluate("[$('.st-popover'), document.activeElement.classList.contains('st-tile')]"), [null, true]);
  }, { size: [1020, 1000] });

  // parity: P11-319, P12-064, P12-066
  check("statistics: the hall of fame opens Pickles that still exist", at("hallOfFame"), async (page) => {
    assert.deepEqual(await page.evaluate("[document.querySelectorAll('.st-awards > div').length, getComputedStyle($('.st-cards')).gridTemplateColumns.split(' ').length, document.querySelectorAll('.st-awards .hb-link').length]"), [5, 2, 0]);
    await run(page, "changeStatistics({ openable: new Set(['gallery-research']) })");
    await page.press("$('.st-awards .hb-link')");
    assert.deepEqual(await page.evaluate("[document.querySelectorAll('.st-awards .hb-link').length, asked('statistics.openPickle')]"), [2, [["gallery-research"]]]);
    await run(page, "showSnapshot({ ...usageSnapshot, records: [] })");
    assert.ok(await says(page, "No records yet"));
  });
}

function vault(check) {
  const VAULT = { scene: "hub", page: "vault", lang: "en", items: "gallery" };
  const GROUPED = { ...VAULT, items: "grouped" };
  const rowOf = (name) => `document.querySelector('.vt-row[aria-label=${JSON.stringify(name)}]')`;
  const open = async (page, name) => {
    await page.press(`${rowOf(name)}.querySelector('.vt-row-open')`);
    await page.until("the dialog is up", "document.querySelector('.hb-dialog')");
    await page.settle();
  };
  const value = (page, label) => page.evaluate(`[...document.querySelectorAll('.vt-summary-row')].find((node) => node.firstChild.textContent === ${JSON.stringify(label)}).children[1].textContent`);
  const type = async (page, label, text) => {
    await page.press(labelled(label));
    await page.type(text);
  };

  // parity: P11-277, P11-286
  check("vault: not loaded, loading, empty, and a search without a match", { ...VAULT, items: "none" }, async (page) => {
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.vt-empty strong')].map((node) => node.textContent)"), ["Add manually", "Import from Chrome"]);
    await run(page, "changeVault({ items: undefined })");
    assert.ok(await says(page, "Loading your credentials"));
    await run(page, "changeVault({ isConnected: false })");
    assert.ok(await says(page, "Not connected to Picky, so your credentials couldn't load."));
    await run(page, "changeVault({ items: vault.value.items ?? [{ id: 'x', name: 'X', kind: 'token', enabled: true, subject: 'both', approval: 'ask', notifySeconds: 5, target: { hosts: [], header: 'A', prefix: '' } }] })");
    await page.press(byText("Off 0"));
    assert.ok(await says(page, "No items in this tab."));
    await page.press(labelled("Search Vault", ".vt-search"));
    await page.type("zzz");
    assert.ok(await says(page, "Nothing matches your search."));
    assert.equal(await page.evaluate(`${byText("Bulk edit")}.disabled`), true);
  });

  // parity: P11-278, P12-070
  check("vault: the toolbar breaks into rows before a title does", VAULT, async (page) => {
    const tops = () => page.evaluate("['.vt-toolbar > .hb-segments', '.vt-toolbar-buttons', '.vt-search'].map((selector) => Math.round(box(selector).y + box(selector).height / 2))");
    const [tabs, buttons, search] = await tops();
    assert.ok(Math.abs(tabs - buttons) < 2 && Math.abs(tabs - search) < 2);
    assert.deepEqual(await page.evaluate("[box('.vt-search').width, box('.hb-segments .hb-segment').height, css('.hb-segments [aria-checked=true]', 'font-weight'), $('.vt-toolbar > .hb-segments').getAttribute('role')]"), [200, 26, "600", "radiogroup"]);
    // Also where the system's font makes a text field ask for more, as Windows' does.
    await page.evaluate("$('.vt-search input').size = 60");
    await page.settle();
    assert.deepEqual(await page.evaluate("[box('.vt-search').width, box('.vt-search input').right <= box('.vt-search').right]"), [200, true]);
    await page.press("$('.hb-segments .hb-segment')");
    await page.key("ArrowRight", { keyCode: 39 });
    assert.equal(await page.evaluate("$('.hb-segments [aria-checked=true]').textContent"), "On 7");
    await page.size(760, 760);
    await page.settle();
    const narrow = await tops();
    assert.ok(Math.abs(narrow[0] - narrow[1]) < 2 && narrow[2] > narrow[1] + 20);
  });

  // parity: P11-280, P12-075, P12-077, P23-298
  check("vault: a row changes at once and goes back with the reason", VAULT, async (page) => {
    await run(page, "holdVault(); vaultAnswers.failure = 'vaultWriteFailed'");
    await page.press(`${rowOf("Sentry API")}.querySelector('[role=switch]')`);
    await page.settle();
    assert.deepEqual(await page.evaluate(`[${rowOf("Sentry API")}.querySelector('[role=switch]').ariaChecked, ${rowOf("Sentry API")}.querySelectorAll('[role=combobox]').length]`), ["false", 0]);
    await run(page, "vaultAnswers.release()");
    await page.settle();
    assert.deepEqual(await page.evaluate(`[${rowOf("Sentry API")}.querySelector('[role=switch]').ariaChecked, $('.vt-failure').textContent, box('.vt-failure').y < box('.vt-toolbar').y]`), ["true", "Couldn't save. Try again in a moment.", true]);
    await run(page, "vaultAnswers.failure = undefined");
    await page.pick(`${rowOf("Sentry API")}.querySelectorAll('[role=combobox]')[1]`, "Ask, deny after 1 minute");
    await page.settle();
    assert.deepEqual(await page.evaluate("[asked('update').at(-1), $('.vt-failure')]"), [["sentry", { approval: "ask", askTimeoutSeconds: 60 }], null]);
    assert.deepEqual(await page.evaluate(`[...${rowOf("Sentry API")}.querySelectorAll('.hb-picker')].map((node) => node.offsetWidth)`), [138, 210]);
    await page.press(`${rowOf("Sentry API")}.querySelector('.vt-row-chevron')`);
    assert.equal(await page.evaluate("$('.hb-dialog h2').textContent"), "Sentry API");
  });

  // parity: P11-281, P12-074, P12-076
  check("vault: a row's marks, and its menus under the name in a narrow window", { ...VAULT, scale: "1.3" }, async (page) => {
    assert.deepEqual(await page.evaluate(`[${rowOf("AWS console")}.querySelector('.vt-badge').textContent, ${rowOf("Datadog")}.querySelector('.vt-row-missing').title, box('.vt-tile').width]`), ["OTP", "No value on this Mac", 30]);
    await run(page, "changeVault({ withoutValue: ['aws'], withoutOtp: ['aws', 'admin'] })");
    assert.deepEqual(await page.evaluate(`[${rowOf("AWS console")}, ${rowOf("Admin")}].map((node) => node.querySelector('.vt-row-missing').title).concat(document.querySelectorAll('.vt-row-missing').length)`), ["No value on this Mac", "No OTP key on this Mac", 2]);
    assert.deepEqual(await page.evaluate("[box('.vt-row-menus .hb-picker').y > box('.vt-row-open').bottom, box('.vt-row-menus .hb-picker').x - box('.vt-row-open').x]"), [true, 42]);
  });

  // parity: P12-078
  check("vault: of 300 logins only those near the view are drawn", { ...VAULT, items: "many" }, async (page) => {
    const count = () => page.evaluate("document.querySelectorAll('.vt-row').length");
    assert.ok(await count() < 40);
    for (const _ of [1, 2, 3]) await run(page, "$('#hub-page-vault').scrollTop = 1e6");
    assert.ok(await count() < 40);
    assert.ok(await page.evaluate(`Boolean(${rowOf("site299.example")}) && box('.vt-footnote').bottom <= innerHeight`));
  });

  // parity: P11-285, P12-079, P12-080, P12-081
  check("vault: a group unfolds, and loses only what is off", GROUPED, async (page) => {
    const group = (index = 0) => `document.querySelectorAll('.vt-group')[${index}]`;
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.vt-group')].map((node) => node.querySelector('.vt-row-open').ariaLabel)"), ["Imported from Chrome \u00b7 Personal, 2 logins off", "Imported from Chrome \u00b7 Work, 1 login off", "Imported from a file, 2 logins off"]);
    await page.press(`${group()}.querySelector('.vt-row-open')`);
    assert.deepEqual(await page.evaluate(`[document.querySelectorAll('.vt-in-group').length, box('.vt-in-group .vt-tile').x - ${group()}.querySelector('.vt-tile').getBoundingClientRect().x]`), [2, 20]);
    await page.pick(`${group()}.querySelector('.hb-glyph-button')`, "Remove 2 logins that are off");
    await page.settle();
    assert.deepEqual(await page.evaluate("[$('.hb-dialog h2').textContent, $('.hb-dialog').offsetWidth]"), ["Remove 2 logins that are off?", 430]);
    // Switched on meanwhile: it stays, and the question counts again.
    await run(page, "changeVault({ items: vault.value.items.map((item) => item.id === 'i1' ? { ...item, enabled: true } : item) })");
    assert.equal(await page.evaluate("$('.hb-dialog h2').textContent"), "Remove 1 login that is off?");
    await run(page, "holdVault()");
    await page.press(inDialog("Remove 1"));
    await page.settle();
    assert.deepEqual(await page.evaluate(`[Boolean(${group()}.querySelector('.vt-removing')), ${byText("Bulk edit")}.disabled]`), [true, true]);
    await run(page, "vaultAnswers.left = 1; vaultAnswers.release()");
    await gone(page);
    assert.deepEqual(await page.evaluate("[$('.vt-failure').textContent, asked('removeDisabled')]"), ["Could not remove them. Try again.", [[{ kind: "chrome", label: "Personal" }]]]);
  });

  // parity: P12-071, P12-072, P12-073, P12-082, P12-083, P12-084
  check("vault: adding a login says what is wrong and keeps what was typed", VAULT, async (page) => {
    await page.press(byText("Add"));
    await page.until("the dialog is up", "document.querySelector('.hb-dialog')");
    assert.deepEqual(await page.evaluate(`[$('.hb-dialog').offsetWidth, $('.hb-dialog [aria-checked=true]').textContent, ${inDialog("Add")}.disabled, $('.hb-dialog textarea').offsetHeight]`), [560, "Web login", true, 72]);
    await type(page, "Name", "GitHub");
    await type(page, "Password", "hunter22");
    assert.equal(await page.evaluate(`${labelled("Password")}.type`), "password");
    await page.press(labelled("Show value"));
    assert.equal(await page.evaluate(`${labelled("Password")}.type`), "text");
    await type(page, "Sites", "com");
    await page.press(labelled("Name"));
    await page.key("Enter", { text: "\r" });
    assert.equal(await page.evaluate("asked('create').length + document.querySelectorAll('.hb-dialog .hb-inline').length"), 0);
    await page.press(inDialog("Add"));
    assert.deepEqual(await page.evaluate(`[$('.hb-dialog .hb-inline').textContent, ${labelled("Sites")}.ariaInvalid]`), ["Enter a site with a dot, like google.com: com", "true"]);
    await page.press(labelled("Sites"));
    await page.evaluate("document.activeElement.select()");
    await page.type("https://github.com/login");
    assert.equal(await page.evaluate("$('.hb-dialog .hb-inline')"), null);
    await page.press(inDialog("API token"));
    assert.deepEqual(await page.evaluate(`[${labelled("Name")}.value, ${labelled("Token")}.value, ${inDialog("Add")}.disabled]`), ["GitHub", "", true]);
    await page.press(inDialog("Web login"));
    await run(page, "vaultAnswers.failure = 'vaultNameTaken'");
    await page.press(inDialog("Add"));
    await page.settle();
    assert.deepEqual(await page.evaluate(`[${labelled("Name")}.ariaInvalid, $('.hb-dialog .hb-inline').textContent]`), ["true", "An item with that name already exists. Choose another name."]);
    await run(page, "vaultAnswers.failure = undefined");
    await page.press(inDialog("Add"));
    await gone(page);
    assert.deepEqual(await page.evaluate("asked('create').at(-1)"), [{ kind: "login", name: "GitHub", target: { hosts: ["github.com"], username: "" }, subject: "both", enabled: true, approval: "notify", notifySeconds: 5 }, "hunter22"]);
  });

  // parity: P12-089, P12-090
  check("vault: a token's custom header and limits, which open for a wrong path", VAULT, async (page) => {
    await page.press(byText("Add"));
    await page.press(inDialog("API token"));
    await type(page, "Name", "Mine");
    await type(page, "Token", "secret-value");
    await page.pick("$('.hb-dialog [aria-label=\"Attach as\"]')", "Custom");
    await type(page, "Header name", "X-Mine");
    await page.press(inDialog("Limit requests (optional)"));
    await page.press(inDialog("GET"));
    await type(page, "Allowed paths", "api");
    await page.press(inDialog("Hide request limits"));
    assert.equal(await page.evaluate(labelled("Allowed paths")), null);
    await page.press(inDialog("Add"));
    assert.equal(await page.evaluate(`${labelled("Allowed paths")}.ariaInvalid`), "true");
    await page.press(labelled("Allowed paths"));
    await page.evaluate("document.activeElement.select()");
    await page.type("/api/");
    await page.press(inDialog("Add"));
    await gone(page);
    assert.deepEqual(await page.evaluate("asked('create')[0][0].target"), { hosts: [], header: "X-Mine", prefix: "", methods: ["GET"], pathPrefixes: ["/api/"] });
  });

  // parity: P12-093, P12-101, P12-102, P12-103, P24-161
  check("vault: who may use an item and how is saved as it is chosen", VAULT, async (page) => {
    await open(page, "AWS console");
    assert.equal(await page.evaluate("$('.hb-modal-header p').textContent"), "Web login \u00b7 Stored in this Mac's Keychain");
    const radios = "[...document.querySelectorAll('.hb-radio')].map((node) => [node.querySelector('[role=radio]').ariaChecked, Boolean(node.querySelector('[role=combobox]'))])";
    assert.deepEqual(await page.evaluate(radios), [["false", false], ["false", false], ["true", true]]);
    await page.pick("$('.hb-radio-more [role=combobox]')", "Deny after 30 seconds");
    await page.press("document.querySelectorAll('.hb-radio > button')[1]");
    await page.settle();
    assert.deepEqual(await page.evaluate(radios), [["false", false], ["true", true], ["false", false]]);
    await page.pick(labelled("Before entering OTP"), "Use without asking");
    await page.press(inDialog("Pickles only"));
    await page.press(labelled("Let the main agent and Pickles use it"));
    await page.settle();
    assert.deepEqual(await page.evaluate("[asked('update').map(([, patch]) => patch), $('.vt-radios'), $('.vt-use .vt-hint').textContent]"), [[{ approval: "ask", askTimeoutSeconds: 30 }, { approval: "notify", notifySeconds: 5 }, { otp: { approval: "direct" } }, { subject: "pickle" }, { enabled: false }], null, "While off, agents can't see or use it."]);
    await run(page, "vaultAnswers.failure = 'disconnected'");
    await page.press(labelled("Let the main agent and Pickles use it"));
    await page.settle();
    assert.deepEqual(await page.evaluate("[$('.hb-dialog [role=switch]').ariaChecked, $('.hb-dialog .hb-inline').textContent]"), ["false", "Not connected to Picky. Try again once it connects."]);
  });

  // parity: P12-095
  check("vault: a stored value shows while its eye is open, and goes with the dialog", VAULT, async (page) => {
    await open(page, "AWS console");
    assert.equal(await page.evaluate("asked('checkValues').length"), 1);
    assert.deepEqual([await value(page, "Password"), await value(page, "OTP")], ["\u2022".repeat(24), "\u2022\u2022\u2022 \u2022\u2022\u2022"]);
    await page.press(labelled("Show value"));
    await page.settle();
    assert.equal(await value(page, "Password"), "hunter22");
    await page.press(labelled("Hide value"));
    assert.deepEqual([await value(page, "Password"), await page.evaluate("asked('value.show').length")], ["\u2022".repeat(24), 1]);
    await page.press(labelled("Show value"));
    await page.settle();
    await page.key("Escape");
    await gone(page);
    await open(page, "AWS console");
    assert.equal(await page.evaluate("document.body.innerHTML.includes('hunter22')"), false);
    await run(page, "vaultAnswers.failure = 'keyStore'");
    await page.press(labelled("Show value"));
    await page.settle();
    assert.match(await page.evaluate("$('.hb-dialog .hb-inline').textContent"), /^Couldn't save the value to the Keychain/);
    await run(page, "vaultAnswers.failure = undefined; vaultAnswers.value = undefined");
    await page.press(labelled("Show value"));
    await page.settle();
    assert.deepEqual([await page.evaluate("$('.hb-dialog .hb-inline').textContent"), await value(page, "Password")], ["No value on this Mac", "\u2022".repeat(24)]);
  });

  check("vault: a value and a code are copied past the page", VAULT, async (page) => {
    await open(page, "AWS console");
    await page.press(labelled("Copy value"));
    await page.settle();
    assert.equal(await page.evaluate("$('.hb-dialog .hb-inline').textContent"), "Copied.");
    await page.press(inDialog("Copy"));
    await page.settle();
    assert.deepEqual(await page.evaluate("[asked('value.copy'), asked('otp.copyCode'), document.body.innerHTML.includes('hunter22')]"), [[["aws"]], [["aws"]], false]);
    assert.match(await page.evaluate("$('.vt-seconds').textContent"), /^([1-9]|[12]\d|30)s$/);
  });

  // parity: P12-097, P12-098
  check("vault: another value waits for Save, and a missing one can be added", VAULT, async (page) => {
    await open(page, "AWS console");
    await page.press(inDialog("Replace"));
    await type(page, "New password", "fresh");
    await page.press(inDialog("Cancel"));
    assert.deepEqual([await page.evaluate("asked('value.replace')"), await value(page, "Password")], [[], "\u2022".repeat(24)]);
    await page.press(inDialog("Replace"));
    assert.equal(await page.evaluate(`${labelled("New password")}.value`), "");
    await type(page, "New password", "fresh");
    await page.press(inDialog("Save"));
    await page.settle();
    assert.deepEqual(await page.evaluate("[asked('value.replace'), $('.hb-dialog input'), document.body.textContent.includes('fresh'), $('.hb-dialog .hb-inline').textContent]"), [[["aws", "fresh"]], null, false, "Value replaced. The new value is used from the next use."]);
    await page.key("Escape");
    await gone(page);
    await open(page, "Datadog");
    assert.equal(await value(page, "Token"), "No value on this Mac");
    assert.ok(await page.evaluate("$('.vt-missing .vt-hint').textContent.length > 20"), "it is explained");
    await page.press(inDialog("Add value"));
    await type(page, "New token value", "fresh");
    await page.press(inDialog("Save"));
    await page.settle();
    assert.equal(await value(page, "Token"), "\u2022".repeat(24));
  });

  // parity: P12-107
  check("vault: removing an OTP asks in the footer, waits, and says that it is done", VAULT, async (page) => {
    await open(page, "AWS console");
    await page.press(inDialog("Remove OTP"));
    assert.deepEqual(await page.evaluate("[document.querySelectorAll('.hb-dialog').length, Boolean($('.vt-question')), asked('otp.remove')]"), [1, true, []]);
    await run(page, "holdVault()");
    await page.press("$('.vt-question .hb-button-danger')");
    assert.equal(await page.evaluate("$('.vt-question .hb-button-danger').getAttribute('aria-busy')"), "true");
    await run(page, "vaultAnswers.release()");
    await page.settle();
    assert.deepEqual(await page.evaluate("[$('.vt-question'), $('.hb-dialog .hb-inline').textContent]"), [null, "OTP removed."]);
    assert.equal(await value(page, "OTP"), "Not set up");
  });

  // parity: P12-104, P12-105, P12-106
  check("vault: allowances are taken back, and uses are listed five at first", VAULT, async (page) => {
    await open(page, "Sentry API");
    const rows = () => page.evaluate("document.querySelectorAll('.vt-log').length");
    assert.deepEqual([await rows(), await page.evaluate("$('.vt-log time').offsetWidth")], [5, 96]);
    await page.press(inDialog("All uses"));
    assert.equal(await rows(), 6);
    await page.press(inDialog("Take back"));
    await page.settle();
    assert.deepEqual(await page.evaluate("[asked('revokeGrant')[0][0].sessionId, $('.vt-grants')]"), ["s1", null]);
    // A use while the dialog is open: read again. What was read stays when that fails.
    await run(page, "vaultAnswers.uses = undefined; changeVault({ items: vault.value.items.map((item) => ({ ...item, lastUsedAt: '2026-12-23T05:59:00Z' })) })");
    await page.settle();
    assert.deepEqual([await page.evaluate("asked('listUses').length"), await rows()], [2, 6]);
    await page.key("Escape");
    await gone(page);
    await run(page, "holdVault()");
    await open(page, "Linear API");
    assert.ok(await says(page, "Loading uses", ".hb-dialog"));
    await run(page, "vaultAnswers.release()");
    await page.settle();
    assert.ok(await says(page, "Couldn't load the uses.", ".hb-dialog"));
    await page.key("Escape");
    await gone(page);
    await run(page, "vaultAnswers.uses = []");
    await open(page, "Linear API");
    assert.ok(await says(page, "Not used yet.", ".hb-dialog"));
  });

  // parity: P12-091, P12-092
  check("vault: the edit form saves what changed, and opens in an empty purpose", VAULT, async (page) => {
    await open(page, "Sentry API");
    await page.press(inDialog("Add"));
    await page.settle();
    assert.equal(await page.evaluate("document.activeElement.ariaLabel"), "Purpose (optional)");
    await page.type("Incidents");
    await page.press(inDialog("Save"));
    await page.settle();
    assert.deepEqual([await page.evaluate("asked('update')"), await value(page, "Purpose")], [[["sentry", { note: "Incidents" }]], "Incidents"]);
    await page.press(inDialog("Edit"));
    assert.ok(await page.evaluate(labelled("Allowed paths")), "limits that are set are in sight");
    await page.press(inDialog("Save"));
    await page.settle();
    assert.deepEqual(await page.evaluate("[asked('update').length, $('.hb-dialog h2').textContent]"), [1, "Sentry API"]);
  });

  // parity: P12-108
  check("vault: deleting asks in place, and an item deleted elsewhere says so", VAULT, async (page) => {
    await open(page, "Admin");
    await page.press(inDialog("Delete"));
    assert.ok(await says(page, "Delete \u201cAdmin\u201d?", ".hb-dialog"));
    await page.press("$('.vt-question .hb-button-danger')");
    await gone(page);
    assert.deepEqual(await page.evaluate(`[asked('remove'), ${rowOf("Admin")}]`), [[["admin"]], null]);
    await open(page, "Linear API");
    await run(page, "changeVault({ items: vault.value.items.filter(({ id }) => id !== 'linear') })");
    assert.equal(await page.evaluate("$('.hb-dialog').textContent"), "This item was deleted.Close");
  });

  // parity: P12-109, P12-110
  check("vault: OTP setup is handed over, unless the item is off", VAULT, async (page) => {
    await open(page, "Admin");
    await page.press(inDialog("Add OTP"));
    await run(page, "vaultAnswers.helper = false");
    await page.press(inDialog("Hand to the main agent"));
    await page.settle();
    assert.ok(await says(page, "Couldn't hand it over.", ".hb-dialog"));
    await run(page, "vaultAnswers.helper = true");
    await page.press(inDialog("Hand to the main agent"));
    await page.settle();
    await page.press(inDialog("Open conversation"));
    assert.deepEqual(await page.evaluate("[asked('otp.handOver').length, asked('otp.openHelper')]"), [2, [[{ kind: "main" }]]]);
    await run(page, "changeVault({ items: vault.value.items.map((item) => item.id === 'admin' ? { ...item, enabled: false, subject: 'pickle' } : item) })");
    await page.press(inDialog("Cancel"));
    await page.press(inDialog("Add OTP"));
    assert.deepEqual(await page.evaluate(`[${inDialog("Hand to a Pickle")}.disabled, $('.vt-hand-over').textContent.includes('Turn on agent use')]`), [true, true]);
  });

  // parity: P12-111, P12-112, P12-113, P12-115
  check("vault: an OTP key comes from a picture, the clipboard or a field, and stays with the shell", VAULT, async (page) => {
    await open(page, "Admin");
    await page.press(inDialog("Add OTP"));
    const drag = (name) => run(page, `(() => { const data = new DataTransfer(); data.items.add(new File(['x'], 'qr.png', { type: 'image/png' })); $('.hb-drop').dispatchEvent(new DragEvent('${name}', { bubbles: true, cancelable: true, dataTransfer: data })); })()`);
    await drag("dragenter");
    assert.equal(await page.evaluate("$('.hb-drop').dataset.over"), "true");
    await run(page, "vaultAnswers.read = { from: 'image', issue: 'noQR' }");
    await drag("drop");
    await page.settle();
    assert.deepEqual(await page.evaluate("[asked('otp.dropped').length, $('.hb-drop').dataset.over ?? null, $('.hb-dialog .hb-inline').textContent]"), [1, null, "Couldn't find a QR code in the image."]);
    await page.press(inDialog("Choose file"));
    assert.equal(await page.evaluate("asked('otp.chooseImage').length"), 1);
    await run(page, "vaultAnswers.read = undefined; document.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true }))");
    await page.settle();
    assert.deepEqual(await page.evaluate("[asked('otp.paste').length, $('.vt-read strong').textContent]"), [1, "Setup key read."]);
    assert.deepEqual([await value(page, "Issuer"), await value(page, "Account"), await value(page, "Type")], ["Amazon Web Services", "ops@example.com", "Time-based \u00b7 6 digits \u00b7 every 30 s"]);
    await page.press(inDialog("Use another key"));
    await type(page, "Setup key", "JBSWY3DPEHPK3PXP");
    await page.press(inDialog("Read"));
    await page.settle();
    assert.deepEqual(await page.evaluate("[asked('otp.typed'), document.body.innerHTML.includes('JBSWY3')]"), [[["JBSWY3DPEHPK3PXP"]], false]);
    await page.press(inDialog("Add"));
    await page.settle();
    assert.deepEqual(await page.evaluate("[asked('otp.add'), $('.hb-dialog h2').textContent]"), [[["admin"]], "Admin"]);
    assert.equal(await value(page, "OTP"), "\u2022\u2022\u2022 \u2022\u2022\u2022");
  });

  // parity: P12-124
  check("vault: an import takes a dropped or a chosen file", { ...VAULT, items: "none" }, async (page) => {
    await page.press(byText("Import"));
    await page.until("the dialog is up", "document.querySelector('.hb-dialog')");
    await run(page, "(() => { const data = new DataTransfer(); data.items.add(new File(['url'], 'a.csv')); $('.hb-drop').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data })); })()");
    assert.deepEqual(await page.evaluate("[asked('imports.dropped').length, $('.hb-drop')]"), [1, null]);
    await run(page, "changeVault({ importing: { kind: 'unreadable' } })");
    assert.ok(await says(page, "Picky can't read this file.", ".hb-dialog"));
    await page.press(inDialog("Choose another file"));
    await page.press(inDialog("Choose file"));
    assert.deepEqual(await page.evaluate("[asked('imports.reset').length, asked('imports.chooseFile').length]"), [1, 1]);
  });

  // parity: P11-282, P12-125, P12-126, P12-127, P12-128, P12-130, P12-132, P24-124
  check("vault: the review counts, names one list at a time, and forgets its settings", { ...VAULT, items: "none" }, async (page) => {
    await page.press(byText("Import"));
    const review = "changeVault({ importing: { kind: 'review', review: importReview } })";
    await run(page, review);
    const counts = "[...document.querySelectorAll('.vt-count')].map((node) => node.textContent)";
    assert.deepEqual(await page.evaluate(counts), ["New308", "Password updates3", "Already the same4", "Can't import204"]);
    await page.press("$('.vt-count button')");
    assert.deepEqual(await page.evaluate("[document.querySelectorAll('.vt-names > div').length, 'scrolls' in $('.vt-names').dataset]"), [3, false]);
    await page.press("$('.vt-count button', 1)");
    assert.deepEqual(await page.evaluate("[document.querySelectorAll('.vt-names').length, document.querySelectorAll('.vt-names > div').length, $('.vt-names').offsetHeight, $('.vt-names > p').textContent]"), [1, 200, 176, "4 more"]);
    await page.pick("$('.hb-dialog [aria-label=\"Who can use it\"]')", "Pickles only");
    // The list behind it changes, and the dialog keeps what was read and chosen.
    await run(page, "changeVault({ items: [{ id: 'x', name: 'X', kind: 'token', enabled: true, subject: 'both', approval: 'ask', notifySeconds: 5, target: { hosts: [], header: 'A', prefix: '' } }] })");
    assert.deepEqual([await page.evaluate("[$('.hb-dialog').offsetWidth, $('.hb-dialog [aria-label=\"Who can use it\"]').textContent]"), (await page.evaluate(counts)).length], [[560, "Pickles only"], 4]);
    await run(page, "changeVault({ importing: { kind: 'choose' } })");
    await run(page, review);
    assert.equal(await page.evaluate("$('.hb-dialog [aria-label=\"Who can use it\"]').textContent"), "Both");
    await page.press(inDialog("Import 308, update 3"));
    assert.deepEqual(await page.evaluate("asked('imports.start')"), [[{ settings: { subject: "both", approval: "notify", notifySeconds: 5 }, trashesFile: true }]]);
    await run(page, "changeVault({ importing: { kind: 'writing', done: 12, total: 300 } })");
    assert.deepEqual(await page.evaluate("[$('[role=progressbar]').ariaValueNow, $('.vt-writing').textContent.includes('12 / 300'), $('.vt-writing').textContent.length > 60]"), ["12", true, true]);
    for (const [isFileTrashed, text] of [[true, "The file is in the Trash"], [false, "The file could not be moved"]]) {
      await run(page, `changeVault({ importing: { kind: 'done', outcome: { created: 3, updated: 0, failed: 0 }, source: { kind: 'file' }, isFileTrashed: ${isFileTrashed} } })`);
      assert.ok(await says(page, text, ".hb-dialog"), text);
    }
    await page.key("Escape");
    await gone(page);
    assert.equal(await page.evaluate("asked('imports.close').length"), 1);
    await page.press(byText("Import"));
    await run(page, "changeVault({ importing: { kind: 'review', review: { ...importReview, added: 0, updates: { count: 0, logins: [] }, skipped: { count: 0, logins: [] } } } })");
    assert.deepEqual([await page.evaluate(counts), await page.evaluate(`${inDialog("Import")}.disabled`)], [["Already the same4"], true]);
  });

  // parity: P11-283, P12-131
  check("vault: after an import the page says where the logins went", GROUPED, async (page) => {
    await page.press("$('.hb-segments .hb-segment', 1)");
    await page.press(byText("Import"));
    await run(page, "changeVault({ importing: { kind: 'writing', done: 12, total: 300 } })");
    assert.equal(await page.evaluate("$('[role=progressbar]').getAttribute('aria-valuetext')"), "12 / 300");
    await run(page, "changeVault({ importing: { kind: 'done', outcome: { created: 3, updated: 2, failed: 1 }, source: { kind: 'file' }, isFileTrashed: false } })");
    await page.settle();
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.vt-result strong, .vt-result p')].map((node) => node.textContent)"), ["Imported: 3", "All of them are switched off. Turn on only the ones Picky and Pickles may use.", "Passwords updated: 2", "Not imported: 1", "The file could not be moved to the Trash. Delete it yourself."]);
    await page.press(inDialog("Done"));
    await gone(page);
    assert.deepEqual(await page.evaluate("[$('.hb-segments [aria-checked=true]').textContent, $('.vt-imported p').textContent.includes('Imported from a file')]"), ["All 14", true]);
    await page.press(labelled("Dismiss", ".vt-imported"));
    assert.equal(await page.evaluate("$('.vt-imported')"), null);
  });

  // parity: P11-284, P12-134, P12-136
  check("vault: bulk edit cannot be closed while it runs, and reports what was left", GROUPED, async (page) => {
    await page.press("$('.hb-segments .hb-segment', 2)");
    await page.press(byText("Bulk edit"));
    await page.settle();
    assert.deepEqual(await page.evaluate(`[$('.hb-dialog').offsetWidth, $('.vt-lead p').textContent, ${inDialog("Change 6")}.disabled]`), [460, "Applies to the items that are off (6). Includes the ones inside closed groups (5).", true]);
    await page.press(inDialog("Turn on"));
    assert.ok(await says(page, "This turns on the ones that are off now (6).", ".hb-dialog"));
    await run(page, "holdVault(); vaultAnswers.left = 2");
    await page.press(inDialog("Change 6"));
    await page.key("Escape");
    await page.click({ x: 5, y: 5 });
    assert.deepEqual(await page.evaluate(`[Boolean($('.hb-dialog')), ${labelled("Close")}, ${inDialog("Cancel")}.disabled]`), [true, null, true]);
    await run(page, "vaultAnswers.release()");
    await gone(page);
    assert.deepEqual(await page.evaluate("[asked('updateMany').map(([ids, patch]) => [ids.length, patch]), $('.vt-failure').textContent]"), [[[6, { enabled: true }]], "Changed 4. 2 could not be changed. Try again."]);
  });
}

export default (check) => {
  statistics(check);
  vault(check);
};
