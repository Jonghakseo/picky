/** The Calendar page. The rules behind it are tested in src/hub/calendar/. */
import assert from "node:assert/strict";

const CALENDAR = { scene: "hub", page: "calendar", lang: "en" };
const button = (text, within = "document") => `[...${within}.querySelectorAll('button')].find((node) => node.textContent === ${JSON.stringify(text)})`;
const block = (title) => `[...document.querySelectorAll('.hc-block')].find((node) => node.title === ${JSON.stringify(title)})`;
const lane = (title) => `[...document.querySelectorAll('.hc-lane-row')].find((node) => node.querySelector('strong').textContent === ${JSON.stringify(title)})`;
const has = (page, text) => page.evaluate(`document.querySelector('.hc-page').textContent.includes(${JSON.stringify(text)})`);
const panel = (page) => page.evaluate("$('.hc-panel-scroll')?.textContent.replaceAll('\\u202f', ' ') ?? null");
const set = (page, part) => page.evaluate(`changeCalendar(${part})`).then(() => page.settle());
const fill = (page, more = "{}") => set(page, `{ ...fullCalendar, ...${more} }`);
/** Lets the calendar's own clock move on. */
const clock = (page, day, hour) => page.evaluate(`calendarNow.value = new Date(2026, 11, ${day}, 0, ${hour * 60}).getTime(); harness.navigator.send({ type: 'windowVisible', visible: false })`).then(() => page.settle()).then(() => page.evaluate("harness.navigator.send({ type: 'windowVisible', visible: true })")).then(() => page.settle());

export default (check) => {
  // parity: P11-179, P11-180, P11-181, P10-223
  check("calendar: reads its period when it opens, moves, and every 30 seconds, but not while hidden", CALENDAR, async (page) => {
    const loads = () => page.evaluate("asked('calendar.load').map(([{ start }, isForced]) => [new Date(start).getDate(), isForced])");
    assert.deepEqual(await loads(), [[21, false]]);
    await page.press("$('[aria-label=\"Next period\"]')");
    assert.deepEqual(await loads(), [[21, false], [28, false]]);
    await page.press(button("Today"));
    await page.press("$('[aria-label=Refresh]')");
    assert.deepEqual((await loads()).slice(2), [[21, false], [21, true]]);
    await page.evaluate("globalThis.timers = new Map(); const [every, clear] = [setInterval, clearInterval]; globalThis.setInterval = (run, ms) => { const id = every(run, ms); timers.set(id, [run, ms]); return id; }; globalThis.clearInterval = (id) => { timers.delete(id); clear(id); }; harness.navigator.send({ type: 'windowVisible', visible: false })");
    await page.settle();
    const before = (await loads()).length;
    await page.evaluate("harness.navigator.send({ type: 'windowVisible', visible: true })");
    await page.settle();
    assert.deepEqual([await page.evaluate("[...timers.values()].map(([, ms]) => ms)"), (await loads()).length], [[30_000], before + 1]);
    await page.evaluate("[...timers.values()][0][0]()");
    assert.equal((await loads()).length, before + 2);
    await page.evaluate("harness.navigator.send({ type: 'show', page: 'conversation' })");
    await page.settle();
    assert.equal(await page.evaluate("[...timers.values()].filter(([, ms]) => ms === 30_000).length"), 0);
  });

  // parity: P11-184
  check("calendar: the refresh button reads past what the Host remembers", CALENDAR, async (page) => {
    await page.press("$('[aria-label=Refresh]')");
    assert.equal(await page.evaluate("asked('calendar.load').at(-1)[1]"), true);
  });

  // parity: P10-224, P10-225, P10-226, P11-183
  check("calendar: what the toolbar says about Google, and where it leads", CALENDAR, async (page) => {
    assert.equal(await page.evaluate("Boolean($('.hc-up-next .hb-spinner'))"), true);
    await set(page, "{ google: 'notConnected' }");
    assert.equal(await has(page, "Connect Google Calendar to see your events here"), true);
    await set(page, "{ google: 'failed' }");
    await page.press(button("Try Again"));
    assert.equal(await page.evaluate("asked('calendar.load').at(-1)[1]"), true);
    await fill(page, "{ google: 'notConnected' }");
    assert.equal(await has(page, "to see your events here"), false);
    assert.equal(await page.evaluate("$('.hc-up-next').textContent.replaceAll('\\u202f', ' ')"), "Next10:30 AMDaily stand-up");
    await page.press("$('.hc-up-next')");
    assert.match(await panel(page), /Daily stand-up/);
    await page.press("$('.hc-connect')");
    assert.equal(await page.evaluate("harness.navigator.state.value.page"), "integrations");
    // The next one takes its place once this one is over.
    await page.evaluate("harness.navigator.send({ type: 'show', page: 'calendar' })");
    await clock(page, 23, 11.5);
    assert.equal(await page.evaluate("$('.hc-up-next-title').textContent"), "Design review");
  });

  // parity: P10-229, P11-185
  check("calendar: a missing Cron says what is happening, and offers only what helps", CALENDAR, async (page) => {
    assert.equal(await has(page, "Setting up scheduled jobs."), true);
    const cron = (part) => set(page, `{ cron: { isInstalled: false, isBusy: false, conflicts: [], canRemoveConflicts: false, ...${part} } }`);
    await cron("{ error: 'npm failed' }");
    assert.equal(await has(page, "Scheduled jobs aren’t set up yet. npm failed"), true);
    await page.press(button("Try Again"));
    await cron("{ conflicts: ['/a/cron'] }");
    assert.deepEqual([await has(page, "/a/cron"), await page.evaluate("Boolean($('.hc-duplicate button'))")], [true, false]);
    await cron("{ conflicts: ['/a/cron'], canRemoveConflicts: true }");
    await page.press("$('.hc-duplicate button')");
    assert.deepEqual(await page.evaluate("[asked('calendar.installCron').length, asked('calendar.removeCronConflicts').length]"), [1, 1]);
  });

  // parity: P11-186, P11-187
  check("calendar: a job file that cannot be read warns, and no jobs explain how to make one", CALENDAR, async (page) => {
    const jobs = (kind) => set(page, `{ cron: fullCalendar.cron, jobs: { kind: '${kind}' } }`);
    for (const [kind, text] of [["malformed", "Could not read Cron jobs"], ["unsupportedVersion", "The schedule file has not been changed."], ["unreadable", "Cron job store is unavailable"]]) {
      await jobs(kind);
      assert.equal(await has(page, text), true, kind);
      await page.press("$('.hb-inline button')");
      assert.equal(await page.evaluate("asked('calendar.load').at(-1)[1]"), true);
    }
    await jobs("empty");
    assert.equal(await has(page, "Create your first schedule by talking to Picky."), true);
    await page.press(button("Talk to Picky"));
    assert.equal(await page.evaluate("harness.navigator.state.value.page"), "conversation");
  });

  // parity: P10-238, P10-239, P10-241, P10-242, P10-243, P10-237
  check("calendar: the week places and sizes items by their time", CALENDAR, async (page) => {
    await fill(page);
    const height = (title) => page.evaluate(`${block(title)}.offsetHeight`);
    assert.deepEqual([await height("Planning"), await height("CTO 1:1 - Seo"), await page.evaluate("$('.hc-week-scroll').clientHeight")], [74, 18, 380]);
    const lefts = await page.evaluate(`[${block("Planning")}, ${block("Vendor call")}].map((node) => [node.getBoundingClientRect().width, node.getBoundingClientRect().x])`);
    assert.ok(Math.abs(lefts[0][0] - lefts[1][0]) < 1 && lefts[1][1] > lefts[0][1] + lefts[0][0]);
    assert.deepEqual(await page.evaluate("[document.querySelectorAll('.hc-day-column[data-today] .hc-now').length, document.querySelectorAll('.hc-now').length, $('.hc-day-heading[data-today] b').textContent]"), [1, 1, "23"]);
    assert.deepEqual(await page.evaluate(`[${block("Hiring sync")}, ${block("Vendor call")}, ${block("Lunch")}].map((node) => getComputedStyle(node).opacity)`), ["0.6", "0.45", "1"]);
    assert.deepEqual(await page.evaluate(`[getComputedStyle(${block("Vendor call")}.querySelector('strong')).textDecorationLine, getComputedStyle(${block("Planning")}, '::after').borderTopStyle]`), ["line-through", "dashed"]);
    assert.deepEqual(await page.evaluate("[css('.hc-day-column[data-today]', 'background-color') !== css('.hc-day-column', 'background-color'), css('.hc-day-heading[data-today] b', 'background-color') !== css('.hc-day-heading b', 'background-color')]"), [true, true]);
    // Over 40 points a title has two lines; Lunch, an hour, has one.
    assert.deepEqual(await page.evaluate(`[${block("Planning")}, ${block("Lunch")}].map((node) => getComputedStyle(node.querySelector('strong')).webkitLineClamp)`), ["2", "1"]);
    const look = (title) => page.evaluate(`(() => { const { backgroundColor, boxShadow } = getComputedStyle(${block(title)}); return [backgroundColor, boxShadow]; })()`);
    const [rest] = [await look("Early call")];
    await page.evaluate(`${block("Early call")}.scrollIntoView({ block: "center" })`);
    await page.mouse("mouseMoved", await page.evaluate(`(() => { const { x, y } = ${block("Early call")}.getBoundingClientRect(); return { x: x + 9, y: y + 9 }; })()`));
    await page.settle();
    assert.notEqual((await look("Early call"))[0], rest[0]);
    await page.press(block("Early call"));
    assert.notEqual((await look("Early call"))[1], rest[1]);
    await page.key("Escape");
    assert.deepEqual(await page.evaluate(`[${block("Lunch")}.querySelector('em').textContent, ${block("CTO 1:1 - Seo")}.querySelector('em'), ${block("CTO 1:1 - Seo")}.textContent]`), ["Seongsu", null, "Seo · CTO 1:1"]);
    assert.match(await page.evaluate(`${block("Design review")}.getAttribute('aria-label')`), /^Design review, Wednesday, December 23, 2026 2:00.PM, Upcoming meeting, Briefing ready$/);
    assert.equal(await page.evaluate("[...document.querySelectorAll('.hc-all-day > div')][4].querySelector('.hc-line-title').textContent"), "Company day");
    await page.press(button("+1"));
    assert.match(await panel(page), /Fri, Dec 25.*Company day.*Holiday/);
  });

  // parity: P10-240
  check("calendar: events that arrive later move an empty week once", CALENDAR, async (page) => {
    const top = () => page.evaluate("$('.hc-week-scroll').scrollTop / 38");
    assert.equal(await top(), 8);
    await set(page, "{ events: fullCalendar.events.filter(({ title }) => title === 'Series off'), google: 'listed' }");
    assert.equal(await top(), 14);
    await page.evaluate("$('.hc-week-scroll').scrollTop = 0");
    await fill(page);
    assert.equal(await top(), 0);
    await page.press(button("Today"));
    assert.equal(await top(), 8);
  });

  // parity: P10-243, P10-247, P10-248, P11-192
  check("calendar: a wide calendar opens details beside the grid, and the keys walk through them", CALENDAR, async (page) => {
    await fill(page);
    await page.press(block("Daily stand-up"));
    assert.deepEqual(await page.evaluate(`[$('.hc-panel').offsetWidth, ${block("Daily stand-up")}.getAttribute('aria-pressed'), $('.hb-popover')]`), [300, "true", null]);
    await page.key("ArrowDown");
    assert.match(await panel(page), /Design review/);
    await page.key("ArrowUp");
    await page.key("ArrowDown", { modifiers: 1 });
    assert.match(await panel(page), /Daily stand-up/);
    await page.evaluate("const field = document.createElement('input'); field.id = 'typing'; document.querySelector('.hc-page').append(field); field.focus()");
    await page.key("ArrowDown");
    await page.key("Escape");
    assert.match(await panel(page), /Daily stand-up/);
    await page.evaluate("$('#typing').blur(); harness.modals.present({ label: 'x', content: () => null })");
    await page.settle();
    await page.key("ArrowDown");
    await page.key("Escape");
    await page.until("the dialog has left", "!document.querySelector('.hb-dialog')");
    assert.match(await panel(page), /Daily stand-up/);
    await page.key("Escape");
    assert.equal(await panel(page), null);
  }, { size: [1020, 900] });

  // parity: P10-247, P10-227
  check("calendar: the details stand beside a calendar of 760 points, and the grid needs 660, times the text size", CALENDAR, async (page) => {
    const at = async (width) => {
      await page.size(width, 900);
      await page.settle();
      const calendar = await page.evaluate("$('.hc-card').offsetWidth");
      const hasGrid = await page.evaluate("Boolean($('.hc-week'))");
      await page.press(hasGrid ? block("Early call") : "$('.hc-chip')");
      const isPanel = await page.evaluate("Boolean($('.hc-panel'))");
      await page.key("Escape");
      return [calendar, hasGrid, isPanel];
    };
    await fill(page);
    const beside = 1020 - (await page.evaluate("$('.hc-card').offsetWidth"));
    assert.deepEqual([await at(760 + beside), await at(759 + beside), await at(660 + beside), await at(659 + beside)], [[760, true, true], [759, true, false], [660, true, false], [659, false, false]]);
  });
  check("calendar: large text asks for a wider calendar", { ...CALENDAR, scale: "1.3" }, async (page) => {
    // parity: P10-247, P10-227
    await fill(page);
    assert.deepEqual(await page.evaluate("[$('.hc-card').offsetWidth < 660 * 1.3, $('.hc-week'), Boolean($('.hc-agenda'))]"), [true, null, true]);
  });

  // parity: P10-227, P10-246, P10-247
  check("calendar: a narrow calendar lists its days and opens details in a popover", CALENDAR, async (page) => {
    await fill(page);
    assert.deepEqual(await page.evaluate("[$('.hc-week'), $('.hc-agenda').offsetHeight, $('.hc-toolbar').hasAttribute('data-wrapped')]"), [null, 440, true]);
    const monday = await page.evaluate("[...$('.hc-agenda section').querySelectorAll('strong')].map((node) => node.textContent)");
    assert.deepEqual(monday, ["Imported talk", "Morning brief", "PR watch", "Hiring sync"]);
    assert.equal(await page.evaluate("$('.hc-chip-job em').textContent"), "2 runs");
    await page.press("$('.hc-chip')");
    assert.deepEqual(await page.evaluate("[$('.hc-popover').offsetWidth, $('.hc-popover h3').textContent]"), [360, "Imported talk"]);
    await page.key("Escape");
    assert.deepEqual(await page.evaluate("[$('.hc-popover'), document.activeElement.title]"), [null, "Imported talk"]);
    await page.press("$('.hc-chip[title^=\"PR watch\"]')");
    assert.equal(await page.evaluate("document.querySelectorAll('.hc-popover .hc-day-list button').length"), 2);
    await page.press("$('.hc-popover .hc-day-list button')");
    assert.deepEqual(await page.evaluate("[$('.hc-popover').offsetWidth, $('.hc-popover h3').textContent]"), [560, "PR watch"]);
  }, { size: [760, 760] });

  // parity: P10-244, P10-265
  check("calendar: a day is a strip and two lists", CALENDAR, async (page) => {
    await fill(page);
    await page.press("[...document.querySelectorAll('.hc-modes button')][0]");
    assert.deepEqual(await page.evaluate("[document.querySelectorAll('.hc-strip-item').length, document.querySelectorAll('.hc-strip-label').length, Boolean($('.hc-strip-now')), $('.hc-strip-hour').textContent]"), [3, 3, true, "08"]);
    const rows = await page.evaluate("[...document.querySelectorAll('.hc-day-lists section')].map((list) => [...list.querySelectorAll('strong')].map((node) => node.textContent))");
    assert.deepEqual(rows, [["Trip", "Early call", "Daily stand-up", "Design review"], ["Old worktree check", "PR watch", "Morning brief"]]);
    assert.equal(await page.evaluate("[...document.querySelectorAll('.hc-day-lists section:last-child em')].at(-1).textContent.replace('\\u202f', ' ')"), "9:00 AM Completed");
    // A row keeps its height beside a taller list.
    assert.ok(await page.evaluate("$('.hc-day-lists section:last-child .hc-day-row').offsetHeight") < 44);
    // An evening item makes the strip longer.
    const width = await page.evaluate("$('.hc-strip-item[title=\"Design review\"]').offsetWidth");
    await fill(page, "{ events: [...fullCalendar.events, { ...fullCalendar.events[0], ref: 'google:late', title: 'Late call', start: new Date(2026, 11, 23, 22).getTime(), end: new Date(2026, 11, 23, 23).getTime() }] }");
    assert.ok(await page.evaluate("$('.hc-strip-item[title=\"Design review\"]').offsetWidth") < width);
    assert.ok(await page.evaluate("$('.hc-strip-item[title=\"Late call\"]').getBoundingClientRect().right <= box('.hc-strip').right + 1"));
    await page.press("$('.hc-strip-item[title=\"Design review\"]')");
    assert.match(await panel(page), /Design review/);
  });

  // parity: P10-245, P10-222
  check("calendar: a month shows three lines a day and only the jobs that failed", CALENDAR, async (page) => {
    await fill(page);
    await page.press("[...document.querySelectorAll('.hc-modes button')][2]");
    const day = (date) => `[...document.querySelectorAll('.hc-month-day:not([data-outside])')][${date - 1}]`;
    assert.deepEqual(await page.evaluate(`[document.querySelectorAll('.hc-month-day').length, $('.hc-month-day').offsetHeight, ${day(24)}.querySelectorAll('.hc-line').length, ${day(24)}.querySelector('.hc-more').textContent, ${day(25)}.querySelectorAll('.hc-line').length]`), [35, 100, 2, "+2 more", 3]);
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hc-month-day[data-failed]')].map((node) => [node.querySelector('b').textContent, node.querySelector('.hc-failures').textContent])"), [["22", "Failed · 2"], ["23", "Failed · 1"]]);
    await page.press(`${day(22)}.querySelector('.hc-failures')`);
    assert.match(await panel(page), /^FailedMorning brief/);
    await page.press(`${day(23)}.querySelector('.hc-failures')`);
    assert.match(await panel(page), /^Old worktree check/);
    await page.press(`${day(24)}.querySelector('.hc-date')`);
    assert.match(await panel(page), /Thu, Dec 24.*Trip.*Planning.*Vendor call.*Lunch/);
  }, { size: [1020, 900] });

  // parity: P10-257, P10-258, P10-259, P10-268
  check("calendar: the jobs lane opens on a failure, and a choice lasts for its period", CALENDAR, async (page) => {
    await fill(page);
    assert.match(await page.evaluate("$('.hc-lane-header').textContent"), /^Scheduled jobs · 46 runs in this periodFailed · 2.*Hide$/);
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hc-lane-name strong')].map((node) => node.textContent)"), ["Old worktree check", "PR watch", "Morning brief", "One-time jobs · 1"]);
    assert.equal(await page.evaluate(`${lane("PR watch")}.offsetHeight`), 36);
    assert.deepEqual(await page.evaluate(`[...${lane("PR watch")}.querySelectorAll('.hc-lane-cell')].slice(0, 3).map((node) => node.title)`), ["Sent to chat 2", "Sent to chat 1", "Scheduled 18"]);
    await page.press("$('.hc-lane-header')");
    assert.equal(await page.evaluate("$('.hc-lane-row')"), null);
    await page.press("$('[aria-label=\"Next period\"]')");
    await page.press("$('[aria-label=\"Previous period\"]')");
    assert.equal(await page.evaluate("Boolean($('.hc-lane-row'))"), true);
    await fill(page, "{ jobs: { kind: 'jobs', jobs: fullCalendar.jobs.jobs.filter(({ id }) => id === 'PR watch') } }");
    assert.equal(await page.evaluate("$('.hc-lane-row')"), null);
  }, { size: [1020, 1000] });

  // parity: P10-266, P10-267
  check("calendar: a run shows its outcome, its rule in words and its instructions", CALENDAR, async (page) => {
    await fill(page);
    await page.press(`${lane("Morning brief")}.querySelectorAll('.hc-lane-cell')[0]`);
    assert.match(await panel(page), /^CompletedMorning briefmorning-briefMon, Dec 21 9:00 AMEvery day at 9:00 AMInstructions for this run[^]*Summarize what changed/);
    assert.equal(await page.evaluate("$('.hc-rule code')"), null);
    await page.press("$('.hc-rule button')");
    assert.equal(await page.evaluate("$('.hc-rule code').textContent"), "0 9 * * *");
    await page.press("$('[aria-label=\"Copy instructions\"]')");
    assert.match((await page.evaluate("asked('calendar.copy')"))[0][0], /Summarize/);
    await page.press(`${lane("PR watch")}.querySelectorAll('.hc-lane-cell')[1]`);
    const reasons = new Set([await page.evaluate("$('.hc-problem').textContent")]);
    assert.match(await panel(page), /^Sent to chatPR watch.*The registered instructions file could not be found\./);
    for (const [kind, day] of [["tooLarge", 0], ["unsafePath", 1], ["unreadable", 0]]) {
      await page.evaluate(`instructionsAnswer.value = { kind: '${kind}' }`);
      await page.press(`${lane("Morning brief")}.querySelectorAll('.hc-lane-cell')[${day}]`);
      await page.settle();
      reasons.add(await page.evaluate("$('.hc-problem').textContent"));
    }
    assert.equal(reasons.size, 4);
  }, { size: [1020, 1000] });

  // parity: P10-268, P10-269, P10-270, P10-271, P11-189, P11-190, P11-191
  check("calendar: a job that cannot run is asked about, mended or deleted", CALENDAR, async (page) => {
    await fill(page);
    const open = () => page.press(`${lane("Old worktree check")}.querySelector('.hc-lane-name')`);
    const dialog = (text) => page.press(button(text, "$('.hb-dialog')")).then(() => page.until("the dialog has left", "!document.querySelector('.hb-dialog')"));
    await open();
    assert.match(await panel(page), /Can't run because its working folder is missing.*311 in a row.*\/work\/goneMissing/);
    await page.press(button("Recreate folder and resume"));
    assert.match(await page.evaluate("$('.hb-dialog').textContent"), /Creates an empty folder at \/work\/gone so “Old worktree check”/);
    await dialog("Create folder");
    await open();
    await page.press(button("Delete job"));
    await dialog("Cancel");
    await open();
    await page.press(button("Delete job"));
    await dialog("Delete job");
    assert.deepEqual(await page.evaluate("[asked('calendar.createJobFolder'), asked('calendar.deleteJob')]"), [[["orphan"]], [["orphan"]]]);
    await set(page, "{ recovery: { orphan: { kind: 'folderCreated', at: Date.now() } } }");
    await open();
    assert.deepEqual([await has(page, "Folder created. Waiting for the next check."), await page.evaluate(`Boolean(${button("Recreate folder and resume")})`)], [true, false]);
    await set(page, "{ recovery: { orphan: { kind: 'failed', message: 'Disk full' } } }");
    assert.equal(await has(page, "Disk full"), true);
    await page.press(button("Ask Picky why"));
    await page.settle();
    const [[id, message]] = await page.evaluate("asked('calendar.askAboutJob')");
    assert.deepEqual([id, message.includes("- cwd: /work/gone"), await page.evaluate("harness.navigator.state.value.page")], ["orphan", true, "conversation"]);
  }, { size: [1020, 1000] });

  // parity: P10-249, P10-250, P10-254, P11-188
  check("calendar: a planned meeting offers its switch, its briefing and the way out of the series", { ...CALENDAR, plain: "inbox" }, async (page) => {
    await fill(page);
    await page.press(block("Design review"));
    assert.match(await panel(page), /^Wed, Dec 23 2:00–3:00 PMDesign reviewRepeatsMinji, SamRecord when it starts/);
    await page.press("$('.hc-switch [role=switch]')");
    assert.deepEqual(await page.evaluate("[asked('calendar.setAutoRecord'), $('.hc-switch [role=switch]').getAttribute('aria-checked')]"), [[["Design review", false]], "false"]);
    // parity: P11-142
    await page.press(button("Stop Making It a Meeting"));
    assert.deepEqual(await page.evaluate("[asked('calendar.setSeriesExcluded'), $('.hb-dialog').offsetWidth, $('.hb-dialog h2').textContent, [...document.querySelectorAll('.hb-dialog footer button')].map((node) => [node.textContent, node.className.match(/hb-button-(\\w+)/)[1]])]"), [[], 390, "Stop making this recurring event a meeting?", [["Cancel", "secondary"], ["Stop", "primary"]]]);
    await page.press(button("Stop", "$('.hb-dialog')"));
    assert.deepEqual(await page.evaluate("asked('calendar.setSeriesExcluded')"), [["meeting:Design review", "google:weekly", true, "Design review"]]);
    await page.until("the dialog has left", "!document.querySelector('.hb-dialog')");
    await clock(page, 23, 13.9);
    assert.deepEqual(await page.evaluate("[$('.hc-switch'), $('.hc-buttons').textContent]"), [null, "Start recordingOpen Briefing"]);
    await page.press(button("Start recording"));
    assert.deepEqual(await page.evaluate("asked('calendar.startRecording')"), [[{ meetingId: "Design review" }, false]]);
    await clock(page, 23, 15);
    assert.deepEqual(await page.evaluate("[$('.hc-switch'), $('.hc-buttons').textContent]"), [null, "Open Briefing"]);
    await page.press(button("Open Briefing"));
    assert.deepEqual(await page.evaluate("[harness.navigator.state.value.page, harness.navigator.state.value.requests.inbox.itemId]"), ["inbox", "brief-1"]);
    await page.evaluate("harness.navigator.send({ type: 'show', page: 'calendar' })");
    await page.settle();
    await page.press(block("Hiring sync"));
    await page.press(button("Open in Meetings"));
    assert.deepEqual(await page.evaluate("[asked('calendar.openMeeting'), harness.navigator.state.value.page]"), [[["Hiring sync"]], "meetings"]);
  }, { size: [1020, 900] });

  // parity: P10-251, P10-255, P10-256, P10-249
  check("calendar: an event becomes a meeting while its details stay open", CALENDAR, async (page) => {
    await fill(page);
    await page.press(block("Daily stand-up"));
    assert.match(await panel(page), /Your response: Going.*meet\.google\.com.*If this is a meeting/);
    await page.press("$('.hc-link-row')");
    assert.deepEqual(await page.evaluate("asked('calendar.openLink')"), [["https://meet.google.com/abc"]]);
    await set(page, "{ busy: new Set(['event:google:Daily stand-up']) }");
    assert.equal(await page.evaluate(`${button("Make It a Meeting")}.getAttribute('aria-busy')`), "true");
    await set(page, "{ busy: new Set(), failures: { 'event:google:Daily stand-up': 'Not now' } }");
    assert.equal(await page.evaluate("$('.hc-panel .hb-inline-error').textContent"), "Not now");
    await page.press(button("Make It a Meeting"));
    await page.settle();
    assert.match(await panel(page), /Daily stand-up.*Record when it starts/);
    await set(page, "{ meetings: [], events: [] }");
    assert.equal(await panel(page), null);
  }, { size: [1020, 900] });

  // parity: P10-252, P10-253, P10-254
  check("calendar: a running recording is linked or ended, never doubled, and an excluded series comes back", CALENDAR, async (page) => {
    await fill(page, "{ recording: { ...fullCalendar.meetings[1], id: 'live', title: 'Price review', status: 'recording', startedAt: new Date(2026, 11, 23, 9, 30).getTime(), durationMs: undefined } }");
    await set(page, "{ meetings: [...fullCalendar.meetings, calendar.value.recording] }");
    await page.press(block("Early call"));
    assert.match(await panel(page), /^A meeting is being recorded nowPrice review/);
    assert.equal(await page.evaluate(`Boolean(${button("Start recording")})`), false);
    await page.press(button("Link This Recording"));
    assert.equal(await page.evaluate("asked('calendar.linkMeeting')[0][0]"), "live");
    await clock(page, 23, 10.4);
    await set(page, "{ recording: { ...calendar.value.recording, id: 'other', startedAt: 0 } }");
    await page.press(block("Daily stand-up"));
    assert.match(await panel(page), /The meeting being recorded \(Price review\) ends and its notes start\./);
    await page.press(button("Start recording"));
    assert.equal(await page.evaluate("asked('calendar.startRecording')[0][1]"), true);
    await page.press(block("Series off"));
    await page.press(button("Make Every One a Meeting"));
    assert.deepEqual(await page.evaluate("asked('calendar.setSeriesExcluded')"), [["event:google:Series off", "google:off", false, "Series off"]]);
    await page.press(button("Just This One"));
    assert.equal(await page.evaluate("asked('calendar.planMeeting').length"), 1);
  }, { size: [1020, 900] });

  // parity: P10-228
  check("calendar: warnings under it, and jobs that are off in a fold", CALENDAR, async (page) => {
    await fill(page, "{ jobs: { kind: 'jobs', jobs: [...fullCalendar.jobs.jobs, { id: 'odd', name: 'odd', status: 'active', isEnabled: true, executions: [], schedule: '0 9 * * MON', isHistoryTruncated: true }, ...Array.from({ length: 4 }, (_, index) => ({ id: `m${index}`, name: `m${index}`, status: 'active', isEnabled: true, executions: [], schedule: '* * * * *' }))] } }");
    const lines = () => page.evaluate("[...document.querySelectorAll('.hc-page > .hb-inline')].map((node) => node.textContent.split('.')[0])");
    assert.deepEqual(await lines(), ["Only some execution records were read", "Some planned runs are left out because there are too many", "Some recurrence rules cannot be previewed"]);
    await page.press("[...document.querySelectorAll('.hc-modes button')][2]");
    assert.equal((await lines()).length, 2);
    await page.press("$('.hc-inactive button')");
    assert.match(await page.evaluate("$('.hc-inactive .hb-disclosure-content').textContent"), /^Paused jobDisabled$/);
  });
};
