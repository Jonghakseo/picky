/** The Dashboard and the Guides. The rules behind them are tested in src/hub/dashboard/ and src/hub/guides/. */
import assert from "node:assert/strict";

const DASHBOARD = { scene: "hub", page: "dashboard", lang: "en" };
const GUIDES = { scene: "hub", page: "guides", lang: "en" };
const button = (text, within = "document") => `[...${within}.querySelectorAll('button')].find((node) => node.textContent === ${JSON.stringify(text)})`;
const set = (page, part) => page.evaluate(`changeDashboard(${part})`).then(() => page.settle());
const fill = (page, more = "{}") => set(page, `{ ...fullDashboard, ...${more} }`);
const text = (page, selector) => page.evaluate(`$(${JSON.stringify(selector)}).textContent`);
const at = (page) => page.evaluate("harness.navigator.state.value.page");
const home = (page) => page.evaluate("harness.navigator.send({ type: 'show', page: 'dashboard' })").then(() => page.settle());
const gone = (page) => page.until("the dialog has left", "!document.querySelector('.hb-dialog')");
/** The color of the viewer's canvas. */
/** A guide of three steps that opens with an animation. */
const animated = "$('.hg-card', guides.value.findIndex(({ steps }) => steps.length === 3 && steps.every(({ media }) => media.en.endsWith('.gif'))))";
const pixel = "[...$('.hg-picture canvas').getContext('2d').getImageData(0, 0, 1, 1).data].slice(0, 3).join()";

export default (check) => {
  // parity: P11-230, P11-237
  check("dashboard: the cards stand in the Mac's order, and absent ones leave no gap", DASHBOARD, async (page) => {
    const order = () => page.evaluate("[...$('.hd').children].map((node) => node.className.replace('hb-card', '').trim().split(' ')[0] + (node.querySelector('.hb-section-heading h2')?.textContent ?? ''))");
    assert.deepEqual(await order(), ["hd-greeting", "hd-setup", "hd-sectionYour days with Picky", "hd-upcoming", "hd-sectionGuides", "hd-remote", "hd-sectionRecommended plugins", "hd-share"]);
    await fill(page, "{ identity: { ...dashboard.value.identity, needsSetup: true }, health: { kind: 'restarting', title: 'x', detail: 'y', secondary: [] }, setup: { ...dashboard.value.setup, permissions: [{ id: 'microphone', isGranted: false }] } }");
    assert.deepEqual(await order(), ["hd-greeting", "hd-name", "hd-health", "hd-update", "hd-setup", "hd-attention", "hd-sectionYour days with Picky", "hd-upcoming", "hd-sectionGuides", "hd-remote", "hd-sectionRecommended plugins", "hd-share"]);
    // Everything granted: the open-at-login choice stands where the checklist was.
    await fill(page, "{ identity: { ...dashboard.value.identity, needsSetup: false }, health: undefined, setup: { ...fullDashboard.setup, loginItem: { isOn: true, needsApproval: false, isFirstRun: true } } }");
    assert.deepEqual((await order()).slice(0, 5), ["hd-greeting", "hd-update", "hd-setup", "hd-attention", "hd-sectionYour days with Picky"]);
    assert.deepEqual(await page.evaluate("[Boolean($('.hd-setup .hs-login-checklist')), $('.hd-setup .hd-setup-row')]"), [true, null]);
  });

  // parity: P11-231, P11-232, P12-248
  check("dashboard: the greeting says who, and what needs the user", DASHBOARD, async (page) => {
    const greeting = () => page.evaluate("$('.hd-greeting div').innerText.split('\\n').filter(Boolean)");
    assert.deepEqual(await greeting(), ["Good morning, Nookpi", "Take a short stretch, then start your next task."]);
    await fill(page);
    assert.equal((await greeting())[1], "4 things need your attention.");
    await fill(page, "{ sessions: [], jobs: { kind: 'empty' }, memory: undefined, expiredServices: [], activity: { kind: 'loaded', startedAt: [calendarNow.value - 1000] } }");
    assert.equal((await greeting())[1], "You started 1 Pickle today.");
    assert.equal(await page.evaluate("$('.hd-attention')"), null);
  });

  // parity: P11-233
  check("dashboard: a name is asked for until one is saved", DASHBOARD, async (page) => {
    await set(page, "{ identity: { ...dashboard.value.identity, needsSetup: true } }");
    await page.press("$('.hd-name input')");
    await page.type("x");
    await page.press("$('.hd-name .hb-button')");
    assert.deepEqual([await page.evaluate("asked('identity.save').length"), await page.evaluate("Boolean($('.hd-name'))")], [1, true]);
    await set(page, "{ identity: { ...dashboard.value.identity, needsSetup: false } }");
    assert.equal(await page.evaluate("$('.hd-name')"), null);
  });

  // parity: P11-234, P11-235, P10-103, P10-104
  check("dashboard: the setup lists what the system asks for, an account, and a stale command", DASHBOARD, async (page) => {
    await set(page, "{ setup: { ...dashboard.value.setup, hasNoUsableModel: true, loginItem: { isOn: true, needsApproval: false, isFirstRun: true } } }");
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hd-setup-row strong')].map((node) => node.textContent)"), ["AI account", "Microphone", "Device Control and Data Access", "Screen & System Audio Recording"]);
    assert.deepEqual(await page.evaluate("[$('.hd-setup-row div span').textContent, $('.hd-setup-row .hd-capsule').textContent]"), ["No account is connected, so requests can’t run", "Connect account"]);
    // Who runs, what goes along with a request, and that no account of Picky's is needed.
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hd-setup-copy p')].map((node) => node.textContent.split(/[ .]/).slice(0, 3).join(' '))"), ["Picky runs on", "When you send", "Picky needs no"]);
    assert.ok(await page.evaluate("box('.hd-setup-copy').bottom <= box('.hd-permissions').y"));
    // The command's name is code, not a word between backticks.
    assert.deepEqual(await page.evaluate("[$('.hd-stale code').textContent, $('.hd-stale strong').textContent.includes('`')]"), ["picky", false]);
    await page.press("$('.hd-stale button')");
    await page.press("$('[aria-label=\"Grant, Microphone\"]')");
    await page.press(button("Find App"));
    await page.press("$('.hd-setup-row .hd-capsule')");
    await page.press("$('.hs-login-checklist [role=switch]')");
    assert.deepEqual(await page.evaluate("['reinstallCommand', 'grant', 'findApp', 'connectAccount', 'setLoginItem'].map((name) => asked('dashboard.setup.' + name).length)"), [1, 1, 1, 1, 1]);
    assert.deepEqual(await page.evaluate("[asked('dashboard.setup.grant'), asked('dashboard.setup.setLoginItem')]"), [[["microphone"]], [[false]]]);
    await set(page, "{ setup: { permissions: [], hasNoUsableModel: false, isCommandStale: false } }");
    assert.equal(await page.evaluate("$('.hd-setup')"), null);
  });

  // parity: P11-237, P11-238, P12-242, P11-240
  check("dashboard: each line of what needs attention opens where the user can act", DASHBOARD, async (page) => {
    await fill(page);
    const press = async (id) => { await home(page); await page.press(`document.querySelector('[id="hub-attention-${id}"] button')`); return at(page); };
    assert.deepEqual([await press("blockedJobs"), await press("memory"), await press("service.google")], ["calendar", "memory", "integrations"]);
    assert.deepEqual([await press("questions"), await page.evaluate("asked('dashboard.openPickle')")], ["dashboard", [["s1"]]]);
    await set(page, "{ sessions: [{ ...fullDashboard.sessions[0], id: 'gone' }] }");
    assert.equal(await press("questions"), "conversation");
    await set(page, "{ mainAskedAt: 99 }");
    await home(page);
    assert.equal(await page.evaluate("document.querySelector('#hub-attention-questions div').textContent"), "2 questions are waiting for your answerPicky");
    await page.press(button("View calendar"));
    assert.equal(await at(page), "calendar");
  });

  // parity: P11-240, P12-246, P12-247
  check("dashboard: the next runs with their times", DASHBOARD, async (page) => {
    assert.equal(await page.evaluate("$('.hd-upcoming p').textContent"), "Nothing is scheduled for the next 7 days.");
    await fill(page);
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hd-upcoming li')].map((row) => [...row.children].map((node) => node.textContent.replace('\\u202f', ' ')))"), [["Today 10:00 AM", "PR watch", "Repeats"], ["Tomorrow 9:00 AM", "Morning brief", "Repeats"], ["Fri 10:00 AM", "Send the invoice", "Once"]]);
  });

  // parity: P11-239, P12-244, P12-243
  check("dashboard: reads again every 30 seconds while in view, and follows questions without that", DASHBOARD, async (page) => {
    const reads = () => page.evaluate("asked('dashboard.refresh').length");
    assert.equal(await reads(), 1);
    await fill(page);
    assert.deepEqual([await reads(), await page.evaluate("Boolean(document.querySelector('#hub-attention-questions'))")], [1, true]);
    await page.evaluate("globalThis.timers = new Map(); const [set, clear] = [setInterval, clearInterval]; globalThis.setInterval = (run, ms) => { const id = set(run, ms); timers.set(id, [run, ms]); return id; }; globalThis.clearInterval = (id) => { timers.delete(id); clear(id); }; harness.navigator.send({ type: 'show', page: 'guides' })");
    await page.settle();
    await home(page);
    assert.equal(await reads(), 2);
    await page.evaluate("for (const [run, ms] of timers.values()) if (ms === 30000) run()");
    assert.equal(await reads(), 3);
    await page.evaluate("harness.navigator.send({ type: 'windowVisible', visible: false })");
    await page.settle();
    assert.deepEqual([await reads(), await page.evaluate("timers.size")], [3, 0]);
  });

  // parity: P11-241, P11-242
  check("dashboard: the days with Picky load, fail, start empty, and lead to the statistics", { ...DASHBOARD, plain: "statistics" }, async (page) => {
    const activity = (value) => set(page, `{ activity: ${value} }`);
    await activity("{ kind: 'loading' }");
    assert.equal(await page.evaluate("Boolean($('.hd .hb-loading'))"), true);
    await activity("{ kind: 'failed', message: 'No answer' }");
    await page.press(button("Try again"));
    assert.equal(await page.evaluate("asked('dashboard.refreshStatistics').length"), 1);
    await activity("{ kind: 'loaded', startedAt: [] }");
    assert.match(await page.evaluate("$('.hd-no-work').textContent"), /^No records yet/);
    await fill(page);
    assert.deepEqual(await page.evaluate("[$('.hd-medal-progress > i').offsetWidth, $('.hd-medal-progress i i').offsetWidth, $('.hd-medal em').textContent]"), [120, 84, "Next medal"]);
    await page.press("$('.hd-medal')");
    assert.deepEqual(await page.evaluate("[harness.navigator.state.value.page, harness.navigator.state.value.requests.statistics.tab]"), ["statistics", "badges"]);
    await home(page);
    await activity("{ kind: 'loaded', startedAt: [1], medal: { kind: 'all', icon: 'trophy.fill', tier: 'gold', name: '' } }");
    assert.equal(await text(page, '.hd-medal strong'), 'Every badge is gold.');
    assert.equal(await page.evaluate("$('.hd-medal-progress')"), null);
    await page.press(button("View statistics"));
    assert.equal(await page.evaluate("harness.navigator.state.value.requests.statistics.tab"), "rhythm");
  });

  // parity: P11-243, P11-244
  check("dashboard: the guides move card by card and take the focus along", DASHBOARD, async (page) => {
    await page.evaluate("$('.hd-carousel').scrollIntoView({ block: 'center' })");
    const arrows = () => page.evaluate("[Boolean($('.hd-carousel-back')), Boolean($('.hd-carousel-forward'))]");
    assert.deepEqual([await arrows(), await page.evaluate("$('.hd-guide').offsetWidth")], [[false, true], 246]);
    await page.evaluate("$('.hd-guide').focus()");
    await page.key("ArrowRight");
    await page.until("the second card leads", "Math.abs($('.hd-guide', 1).getBoundingClientRect().x - $('.hd-carousel').getBoundingClientRect().x - 2) < 2");
    assert.deepEqual([await arrows(), await page.evaluate("document.activeElement === $('.hd-guide', 1)")], [[true, true], true]);
    await page.press("$('.hd-carousel-back button')");
    await page.until("the first card leads", "!$('.hd-carousel-back')");
    await page.evaluate("guides.value = guides.value.slice(0, 2); changeDashboard({ guides: guides.value })");
    await page.settle();
    assert.deepEqual(await arrows(), [false, false]);
    await page.press("$('.hd-guide', 1)");
    await page.until("the viewer stands still", "document.querySelector('.hb-dialog')?.getBoundingClientRect().width === 720");
    await page.key("Escape");
    await page.until("the card has the focus", "document.activeElement === $('.hd-guide', 1)");
  });

  // parity: P11-245
  check("dashboard: remote access shows only while something is on", DASHBOARD, async (page) => {
    const remote = (part) => set(page, `{ remote: { ...fullDashboard.remote, ...${part} } }`);
    await remote("{}");
    assert.equal(await page.evaluate("$('.hd-remote div').textContent"), "Remote access is running2 paired · 1 online · Telegram on");
    await remote("{ isWebOn: false, gateway: 'failed' }");
    assert.equal(await page.evaluate("$('.hd-remote div').textContent"), "Remote access couldn't startTelegram on");
    await page.press(button("Manage"));
    assert.equal(await at(page), "remote");
    await remote("{ isWebOn: false, isTelegramOn: false }");
    assert.equal(await page.evaluate("$('.hd-remote')"), null);
  });

  // parity: P11-246, P11-247
  check("dashboard: plugins are installed, looked at, and removed after a question", DASHBOARD, async (page) => {
    assert.equal(await page.evaluate("document.body.textContent.includes('No recommended plugins to show.')"), true);
    await fill(page, "{ pluginError: 'npm failed' }");
    await page.press(button("Install"));
    await page.mouse("mouseMoved", await page.centre(".hd-installed"));
    await page.settle();
    assert.deepEqual(await page.evaluate("[$('.hd-installed').innerText, $('.hd-installed').getAttribute('aria-label'), css('.hd-installed', 'color') === css('.hd-section .hb-inline-error', 'color')]"), ["Remove", "Remove", true]);
    await page.press("$('.hd-installed')");
    assert.equal(await page.evaluate("$('.hb-dialog').offsetWidth"), 390);
    await page.press(button("Remove", "$('.hb-dialog')"));
    await gone(page);
    assert.deepEqual(await page.evaluate("[asked('dashboard.plugins.install'), asked('dashboard.plugins.remove')]"), [[["cron"]], [["delayed-action"]]]);
    assert.equal(await page.evaluate("document.querySelectorAll('.hd-section .hb-inline-error').length"), 1);
    await fill(page, "{ pluginError: 'Catalog is offline' }");
    assert.equal(await page.evaluate("document.querySelectorAll('.hd-section .hb-inline-error').length"), 2);
    await fill(page, "{ pluginError: undefined, pluginFeedback: 'Installed.' }");
    assert.equal(await page.evaluate("$('.hd-plugins + .hb-inline-success').textContent"), "Installed.");
    await page.press("$('[aria-label=\"Show plugin details\"]')");
    await page.until("the details stand still", "document.querySelector('.hb-dialog')?.getBoundingClientRect().width === 540");
    assert.equal(await page.evaluate("$('.hp-dialog .hb-modal-header h2').textContent.length > 0"), true);
    await page.press(button("Done", "$('.hb-dialog')"));
    await gone(page);
    // The focus comes back a moment after the dialog has left.
    await page.until("the focus is back on the button", "document.activeElement.getAttribute('aria-label') === 'Show plugin details'");
  });

  // parity: P11-248
  check("dashboard: the share link is copied and says so for a moment", DASHBOARD, async (page) => {
    await page.press(button("Copy share link"));
    assert.deepEqual(await page.evaluate("[asked('dashboard.copy'), $('.hd-share .hb-inline').textContent]"), [[["https://picky.day"]], "Copied"]);
    await page.until("the link is back", "$('.hd-share .hb-link')", 3_000);
  });

  // parity: P11-249, P11-250
  check("dashboard: trouble with the local service stays, with its ways out", DASHBOARD, async (page) => {
    await set(page, "{ health: { kind: 'restarting', title: 'Restarting', detail: 'It quit.', secondary: [] } }");
    assert.deepEqual(await page.evaluate("[Boolean($('.hd-health .hb-spinner')), $('.hd-health button')]"), [true, null]);
    await set(page, "{ health: { kind: 'failed', title: 'It keeps quitting', detail: 'Report it.', technicalDetail: `Port 17631 ${'x'.repeat(900)} exit code 1`, primary: 'retry', secondary: ['reportProblem', 'viewLogs'] } }");
    assert.deepEqual(await page.evaluate("[css('.hd-health', 'box-shadow') === css('.hd-stale', 'box-shadow'), $('.hb-middle-lines').offsetHeight, css('.hd-health p', 'user-select')]"), [true, 30, "text"]);
    assert.match(await text(page, ".hb-middle-lines"), /^Port 17631 x+…x+ exit code 1$/);
    await set(page, "{ health: { ...dashboard.value.health, technicalDetail: 'Last exit code: 1' } }");
    assert.equal(await text(page, ".hb-middle-lines"), "Last exit code: 1");
    for (const text of ["Try again", "Report a problem", "Show logs"]) await page.press(button(text));
    assert.deepEqual(await page.evaluate("asked('dashboard.health')"), [["retry"], ["reportProblem"], ["viewLogs"]]);
    assert.equal(await page.evaluate("$('.hd-health-buttons').hasAttribute('data-wrapped')"), false);
    await page.evaluate("$('.hd-health').style.width = '260px'");
    await page.settle();
    await page.settle();
    assert.equal(await page.evaluate("$('.hd-health-buttons').hasAttribute('data-wrapped')"), true);
  });

  // parity: P11-252, P11-253, P11-254, P11-251
  check("dashboard: the update card offers what fits its state", DASHBOARD, async (page) => {
    const phase = (value, more = "{}") => set(page, `{ update: { currentVersion: '0.20.6', notice: { ...fullDashboard.update.notice, phase: ${value}, ...${more} } } }`);
    const buttons = () => page.evaluate("[...document.querySelectorAll('.hd-update button')].map((node) => node.textContent)");
    await phase("{ kind: 'available' }");
    assert.deepEqual([await buttons(), await page.evaluate("$('.hd-update .hb-badge').textContent")], [["Later", "What's New", "Update"], "0.20.6 → 0.21.0"]);
    for (const text of await buttons()) await page.press(button(text));
    assert.deepEqual(await page.evaluate("['later', 'openReleaseNotes', 'run'].map((name) => asked('dashboard.update.' + name).length)"), [1, 1, 1]);
    await phase("{ kind: 'downloading', progress: 0.424 }");
    assert.match(await page.evaluate("$('.hd-update').textContent"), /Downloaded 42%/);
    await phase("{ kind: 'ready' }");
    assert.deepEqual(await buttons(), ["Later", "What's New", "Update and Restart"]);
    const says = async (value) => { await phase(value); return page.evaluate("$('.hd-update')?.textContent ?? null"); };
    const texts = [await says("{ kind: 'checking' }"), await says("{ kind: 'installing' }"), await says("{ kind: 'failed' }"), await says("{ kind: 'downloading' }")];
    assert.ok(texts.every((text) => text) && new Set(texts).size === 4, JSON.stringify(texts));
    assert.equal(await says("{ kind: 'none' }"), null);
    await phase("{ kind: 'available' }");
    assert.equal(await page.evaluate("css('.hd-update', 'animation-duration')"), "0.16s");
    await phase("{ kind: 'ready' }", "{ dismissedVersion: '0.21.0' }");
    assert.equal(await page.evaluate("$('.hd-update')"), null);
    await page.evaluate("const later = setTimeout; globalThis.waits = []; globalThis.setTimeout = (run, ms, ...rest) => { waits.push(ms); return later(run, ms === 8000 ? 50 : ms, ...rest); }");
    await phase("{ kind: 'upToDate' }");
    assert.deepEqual([await buttons(), await page.evaluate("$('.hd-update strong').textContent")], [[], "Picky is up to date"]);
    await page.until("the notice has gone", "!$('.hd-update')");
    assert.equal(await page.evaluate("waits.includes(8000)"), true);
  });

  // parity: P11-256, P11-257, P12-238
  check("guides: a section for each level, in columns by width and text size", GUIDES, async (page) => {
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hg-sections h2')].map((node) => node.textContent)"), ["Getting started", "Basics", "Intermediate", "Advanced"]);
    assert.equal(await page.evaluate("css('.hg-grid', 'grid-template-columns').split(' ').length"), 2);
    await page.until("a cover is drawn", "$('.hg-cover canvas').width > 300");
    // The covers of the harness turn from red to blue ten times a second when they play.
    const cover = "[...$('.hg-cover canvas').getContext('2d').getImageData(5, 5, 1, 1).data].join()";
    const first = await page.evaluate(cover);
    await page.evaluate("new Promise((done) => setTimeout(done, 150))");
    assert.equal(await page.evaluate(cover), first);
    assert.ok(Math.abs(await page.evaluate("box('.hg-cover').width / box('.hg-cover').height") - 1.6) < 0.02);
    const border = "getComputedStyle($('.hg-card'), '::after').borderTopColor";
    const before = await page.evaluate(border);
    await page.mouse("mouseMoved", await page.centre(".hg-card"));
    await page.until("the border turns", `${border} !== ${JSON.stringify(before)}`);
  });
  check("guides: one column when text is large or the window narrow", { ...GUIDES, scale: "1.3" }, async (page) => {
    // parity: P11-257
    assert.equal(await page.evaluate("css('.hg-grid', 'grid-template-columns').split(' ').length"), 1);
  }, { size: [760, 760] });

  // parity: P11-258
  check("guides: no guides say so", GUIDES, async (page) => {
    await page.evaluate("guides.value = []");
    await page.settle();
    assert.equal(await page.evaluate("$('.hb-empty h3').textContent"), "No guides yet");
  });

  // parity: P12-239, P12-240, P11-258
  check("guides: the viewer steps with buttons and arrows, and plays or holds its pictures", GUIDES, async (page) => {
    await page.press(animated);
    await page.until("the picture plays", "$('.hg-picture').dataset.state === 'animated'");
    const step = () => page.evaluate("$('.hb-modal-header p').textContent");
    assert.deepEqual([await step(), await page.evaluate("$('.hb-dialog').offsetWidth"), await page.evaluate("[...document.querySelectorAll('.hg-viewer footer button')].map((node) => [node.textContent, node.disabled])")], ["1 of 3", 720, [["Previous", true], ["Next", false]]]);
    const first = await page.evaluate(pixel);
    await page.until("the next frame is drawn", `${pixel} !== ${JSON.stringify(first)}`);
    await page.press("$('[aria-label=\"Pause animation\"]')");
    const held = await page.evaluate(pixel);
    await page.evaluate("new Promise((done) => setTimeout(done, 350))");
    assert.equal(await page.evaluate(pixel), held);
    await page.key("ArrowRight");
    await page.key("ArrowRight");
    await page.key("ArrowLeft");
    assert.equal(await step(), "2 of 3");
    await page.until("the next picture is held too", "$('[aria-label=\"Play animation\"]')");
    await page.key("ArrowRight");
    await page.key("ArrowRight");
    await page.key("ArrowRight");
    assert.equal(await step(), "3 of 3");
    await page.press("$('.hg-viewer footer .hb-button-primary')");
    await page.until("the card has the focus", "document.activeElement.matches('.hg-card')");
  }, { size: [1020, 900] });
  // parity: P12-240
  check("guides: pictures stand still for someone who wants less motion", GUIDES, async (page) => {
    await page.evaluate("const ask = matchMedia; globalThis.matchMedia = (query) => (query.includes('reduced-motion') ? { matches: true } : ask(query))");
    await page.press(animated);
    await page.until("the picture is there", "$('.hg-picture').dataset.state === 'animated'");
    assert.equal(await page.evaluate("Boolean($('[aria-label=\"Play animation\"]'))"), true);
  });
};
