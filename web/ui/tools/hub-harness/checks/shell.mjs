/** The window: sidebar, pages, dialogs, focus. */
import assert from "node:assert/strict";

/** The key of undo on this machine: Command on a Mac, Ctrl elsewhere. */
const UNDO = process.platform === "darwin" ? 4 : 2;
const HUB = { scene: "hub", lang: "en" };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** A dialog's exit, 318 ms, and the frame after it. */
const gone = (page) => page.until("the dialog has left", "!document.querySelector('.hb-dialog')");

export default (check) => {
  for (const scale of [1, 2]) {
    // parity: P10-206, P10-208, P10-183, P10-219, P12-137
    check(`the window has the Mac's sizes at ${scale}x`, { ...HUB, plain: "all" }, async (page) => {
      const sizes = await page.evaluate("({ rail: box('.hb-sidebar').width, logo: box('.hb-logo'), art: box('.hb-logo img').width, first: box('.hb-nav-row'), second: box('.hb-nav-row', 1).y, icon: box('.hb-nav-icon').x, title: box('.hb-nav-title').x, border: css('.hb-sidebar', 'width'), column: box('.hb-page-header'), version: box('.hb-version').bottom })");
      assert.deepEqual([sizes.rail, sizes.logo.x, sizes.logo.y, sizes.art], [190, 16, 52, 128]);
      assert.ok(Math.abs(sizes.logo.height - 34) < 0.5);
      assert.deepEqual([sizes.first.x, sizes.first.width, sizes.first.height], [16, 158, 36]);
      assert.equal(sizes.second - sizes.first.y, 38);
      assert.deepEqual([sizes.icon, sizes.title], [28, 54]);
      assert.deepEqual([sizes.column.x, sizes.column.y, sizes.column.width], [220, 32, 770]);
      assert.equal(sizes.version, 760 - 18);
      assert.deepEqual(await page.evaluate("[css('.hb-nav-title', 'font-size'), css('.hb-nav-title', 'font-weight'), css('.hb-nav-title', 'font-weight', 1), css('.hb-page-header h1', 'font-size')]"), ["13px", "600", "400", "24px"]);
    }, { scale });
  }

  // parity: P10-210
  check("only the page list scrolls in a short window, and its rows keep their width", HUB, async (page) => {
    const [list, foot, width] = await page.evaluate("[document.querySelector('.hb-nav').scrollHeight - document.querySelector('.hb-nav').clientHeight, box('.hb-sidebar-footer').bottom, box('.hb-nav-row').width]");
    assert.ok(list > 0);
    assert.deepEqual([foot, width], [560 - 18, 158]);
  }, { size: [760, 560] });

  // parity: P10-192, P10-193, P10-195, P10-207, P11-321, P12-141, P12-138
  check("pages stay as they were left, and choosing one again scrolls it to the top", { ...HUB, tall: "", plain: "all" }, async (page) => {
    await page.click("#hub-nav-inbox");
    await page.click("#hub-page-inbox input");
    await page.type("half a thought");
    await page.evaluate("$('#hub-page-inbox').scrollTop = 900");
    await page.click("#hub-nav-dashboard");
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[aria-current=page]')].map((node) => node.id)"), ["hub-nav-dashboard"]);
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hb-page')].map((node) => [node.id, node.inert, node.querySelector('.activity').textContent])"), [["hub-page-conversation", true, "waiting"], ["hub-page-inbox", true, "waiting"], ["hub-page-dashboard", false, "active"]]);
    await page.evaluate("harness.navigator.send({ type: 'show', page: 'inbox' })");
    await page.settle();
    assert.deepEqual(await page.evaluate("[$('#hub-page-inbox').scrollTop, $('#hub-page-inbox input').value]"), [900, "half a thought"]);
    await page.click("#hub-nav-inbox");
    assert.equal(await page.evaluate("$('#hub-page-inbox').scrollTop"), 0);
  });

  // parity: P10-194
  check("a page fades in and does not move", HUB, async (page) => {
    await page.evaluate("$('#hub-nav-vault').click()");
    await page.settle();
    assert.deepEqual(await page.evaluate("(() => { const [fade] = $('#hub-page-vault').getAnimations(); const [from] = fade.effect.getKeyframes(); return [fade.effect.getTiming().duration, from.easing, Object.keys(from).filter((name) => !['offset', 'easing', 'composite', 'computedOffset'].includes(name))]; })()"), [160, "ease-out", ["opacity"]]);
    await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await page.evaluate("$('#hub-nav-memory').click()");
    await page.settle();
    assert.equal(await page.evaluate("$('#hub-page-memory').getAnimations().filter((item) => item.playState === 'running').length"), 0);
    await page.send("Emulation.setEmulatedMedia", { features: [] });
  });

  // parity: P10-201
  check("statistics are read at once and every 30 seconds while they are in view", HUB, async (page) => {
    assert.equal(await page.evaluate("asked('refreshStatistics').length"), 0);
    await page.click("#hub-nav-statistics");
    assert.equal(await page.evaluate("asked('refreshStatistics').length"), 1);
    await page.click("#hub-nav-dashboard");
    assert.equal(await page.evaluate("asked('refreshStatistics').length"), 1);
  });

  // parity: P10-209
  check("news on a page shows as a count or a lock and is read out", HUB, async (page) => {
    await page.evaluate("harness.sidebar.value = { ...harness.sidebar.value, badges: { inbox: { count: 3, label: '3 new items' }, meetings: { count: 0, label: 'no notes' }, remote: { isLocked: true } } }");
    await page.settle();
    assert.deepEqual(await page.evaluate("['inbox', 'meetings', 'remote'].map((name) => $('#hub-nav-' + name).getAttribute('aria-label'))"), ["Inbox, 3 new items", "Meetings", "Remote access, Locked"]);
    assert.deepEqual(await page.evaluate("[[...document.querySelectorAll('.hb-nav-count')].map((node) => node.textContent), document.querySelectorAll('.hb-nav-lock').length, box('.hb-nav-count').height]"), [["3"], 1, 18]);
  });

  // parity: P10-212, P10-213
  check("the Dock row lists the displays, and closes when one is left", HUB, async (page) => {
    await page.click("#hub-dock");
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hb-dock-picker .hb-checkbox')].map((node) => [node.textContent, node.getAttribute('aria-checked')])"), [["1. Built-in (HUB)", "true"], ["2. Studio", "true"]]);
    await page.press("$('.hb-dock-picker .hb-checkbox', 1)");
    assert.deepEqual(await page.evaluate("asked('setDockVisible')"), [["2", false]]);
    assert.equal(await page.evaluate("$('.hb-dock-picker .hb-checkbox', 1).getAttribute('aria-checked')"), "false");
    await page.key("Escape");
    assert.deepEqual(await page.evaluate("[$('.hb-popover'), focused()]"), [null, "hub-dock"]);
    await page.click("#hub-dock");
    await page.evaluate("harness.sidebar.value = { ...harness.sidebar.value, dock: { ...harness.sidebar.value.dock, displays: [{ id: '1', name: 'Built-in' }] } }");
    await page.settle();
    assert.deepEqual(await page.evaluate("[$('.hb-popover'), $('#hub-dock').textContent]"), [null, "Hide Dock"]);
    await page.click("#hub-dock");
    assert.deepEqual(await page.evaluate("[asked('setDockVisible').at(-1), $('#hub-dock').textContent]"), [["1", false], "Show Dock"]);
  });

  // parity: P10-211, P10-215, P10-216
  check("the foot of the sidebar: updates, light and dark, and a quit that waits", { ...HUB, theme: "dark" }, async (page) => {
    assert.equal(await page.evaluate("$('#hub-check-updates')"), null);
    await page.click("#hub-appearance-light");
    assert.deepEqual(await page.evaluate("[asked('setAppearance'), document.documentElement.dataset.theme, $('#hub-appearance-light').getAttribute('aria-pressed')]"), [[["light"]], "light", "true"]);
    await page.click("#hub-appearance-light");
    assert.equal(await page.evaluate("asked('setAppearance').length"), 1);
    await page.evaluate("harness.sidebar.value = { ...harness.sidebar.value, update: { currentVersion: '1.0', status: { kind: 'upToDate' }, action: 'checkForUpdates' }, quit: { requiresRestart: false, hostRunsInBackground: true, isBusy: true } }");
    await page.settle();
    assert.deepEqual(await page.evaluate("[$('#hub-check-updates').textContent, $('#hub-quit').disabled, Boolean($('#hub-quit .hb-spinner'))]"), ["Up to date", true, true]);
  });

  // parity: P20-131
  check("the foot of the sidebar names the version, and shows nothing without one", HUB, async (page) => {
    const shown = async (version) => {
      await page.evaluate(`harness.sidebar.value = { ...harness.sidebar.value, version: ${JSON.stringify(version)} }`);
      await page.settle();
      return page.evaluate("[$('.hb-version')?.textContent ?? null, $('.hb-version') && css('.hb-version', 'user-select')]");
    };
    assert.deepEqual([await shown("Picky 1.2.3 (456)"), await shown("")], [["Picky 1.2.3 (456)", "text"], [null, null]]);
  });

  // parity: P10-214, P12-163, P12-161
  check("quitting asks first, with the choices there are", HUB, async (page) => {
    await page.click("#hub-quit");
    assert.deepEqual(await page.evaluate("[$('.hb-dialog h2').textContent, [...document.querySelectorAll('.hb-dialog button')].map((node) => node.textContent), focused()]"), ["Quit Picky?", ["Cancel", "Quit"], "Cancel"]);
    await page.key("Escape");
    await gone(page);
    await page.settle();
    assert.equal(await page.evaluate("focused()"), "hub-quit");
    // The keys are the dialog's from the moment it is drawn, not from the frame after: Esc in the same turn closes it.
    await page.evaluate(`new Promise((resolve) => {
      new MutationObserver((_, observer) => {
        if (!$('.hb-dialog')) return;
        observer.disconnect();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        resolve();
      }).observe(document.body, { childList: true, subtree: true });
      $('#hub-quit').click();
    })`);
    await gone(page);
    await page.settle();
    await page.evaluate("harness.sidebar.value = { ...harness.sidebar.value, quit: { requiresRestart: true, hostRunsInBackground: true, isBusy: false } }");
    await page.settle();
    assert.equal(await page.evaluate("$('#hub-quit').textContent"), "Restart");
    await page.click("#hub-quit");
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hb-dialog button')].map((node) => node.textContent)"), ["Cancel", "Quit Picky", "Restart", "Quit and Stop Background Work"]);
    await page.press("$('.hb-dialog button', 3)");
    assert.deepEqual(await page.evaluate("asked('quit')"), [["quitStoppingBackground"]]);
  });

  // parity: P10-220, P11-322, P12-149
  check("focus rings show for the keyboard only, and always on a field", { scene: "gallery", lang: "en" }, async (page) => {
    const ring = (selector) => page.evaluate(`[css('${selector}', 'outline-style'), css('${selector}', 'outline-width'), css('${selector}', 'outline-offset')]`);
    await page.click("#button-primary");
    assert.equal((await ring("#button-primary"))[0], "none");
    await page.tab();
    assert.equal(await page.evaluate("focused()"), "button-secondary");
    assert.deepEqual(await ring("#button-secondary"), ["solid", "3px", "1px"]);
    await page.click("#button-danger");
    assert.equal((await ring("#button-danger"))[0], "none");
    await page.press("$('#field')");
    assert.deepEqual(await ring("#field"), ["solid", "3px", "1px"]);
    // Chrome keeps whole points here: the Mac draws the ring half a point further out.
  }, { scale: 2 });

  // parity: P10-185
  check("Ctrl+W asks the shell to close, and closing the window takes the dialog away", HUB, async (page) => {
    await page.key("w", { modifiers: 2 });
    assert.equal(await page.evaluate("asked('close').length"), 1);
    await page.click("#hub-quit");
    await page.evaluate("harness.navigator.send({ type: 'windowVisible', visible: false })");
    await gone(page);
  });

  // parity: P10-202
  check("setup takes the place of the pages, and settings and guides stay reachable", { ...HUB, setup: "" }, async (page) => {
    assert.deepEqual(await page.evaluate("[$('#setup').textContent, $('.hb-sidebar')]"), ["Setup", null]);
    await page.evaluate("harness.open('picky://hub/guides')");
    await page.settle();
    assert.deepEqual(await page.evaluate("[$('#setup'), $('.hb-back-to-setup').textContent, Boolean($('#hub-page-guides'))]"), [null, "Back to setup", true]);
    await page.click(".hb-back-to-setup button");
    assert.equal(await page.evaluate("$('#setup').textContent"), "Setup");
    // A scroll under way when the settings leave is told to them a frame later, when they are gone: nothing may be thrown.
    await page.evaluate("harness.open('picky://hub/settings')");
    await page.settle();
    await page.evaluate("(globalThis.__thrown = [], addEventListener('error', (event) => globalThis.__thrown.push(event.message)), 1)");
    await page.evaluate("($('.hs-page').scrollTop = 300, $('.hb-back-to-setup button').click(), 1)");
    await page.evaluate("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(1))))");
    assert.deepEqual(await page.evaluate("[globalThis.__thrown, $('#setup').textContent]"), [[], "Setup"]);
  });

  const GALLERY = { scene: "gallery", lang: "en" };

  // parity: P11-320, P12-157, P12-158, P12-159, P12-161, P12-163, P12-147
  check("a dialog holds the focus, answers Return and Esc, and gives the focus back", GALLERY, async (page) => {
    await page.press("$('#open-dialog')");
    assert.deepEqual(await page.evaluate("[focused(), $('.hb-modal-page').inert, $('.hb-dialog').getAttribute('aria-modal'), $('.hb-dialog').offsetWidth]"), ["Close", true, "true", 540]);
    await page.tab();
    assert.equal(await page.evaluate("focused()"), "Main");
    await page.tab();
    assert.equal(await page.evaluate("focused()"), "Close");
    await page.tab(true);
    assert.equal(await page.evaluate("focused()"), "Main");
    await page.evaluate("$('.hb-dialog').focus()");
    await page.key("Enter", { text: "\r" });
    assert.deepEqual(await page.evaluate("asked('press')"), [["main"]]);
    await page.key("Escape");
    // Leaving takes its time; the page is not usable and the focus is not back before.
    assert.deepEqual(await page.evaluate("[$('.hb-modal-page').inert, asked('press').length]"), [true, 1]);
    await gone(page);
    await page.settle();
    assert.deepEqual(await page.evaluate("[focused(), $('.hb-modal-page').inert, asked('press').at(-1)]"), ["open-dialog", false, ["dismissed"]]);
    await page.press("$('#open-dialog')");
    await page.click({ x: 5, y: 5 });
    await gone(page);
  });

  // parity: P12-164
  check("a confirmation starts on Cancel, and Return there does not confirm", GALLERY, async (page) => {
    await page.press("$('#open-confirm')");
    assert.deepEqual(await page.evaluate("[focused(), $('.hb-dialog').offsetWidth]"), ["Cancel", 430]);
    await page.key("Enter", { text: "\r" });
    await gone(page);
    assert.deepEqual(await page.evaluate("asked('press')"), []);
    await page.press("$('#open-confirm')");
    await page.press("$('.hb-dialog .hb-button-danger')");
    assert.deepEqual(await page.evaluate("asked('press')"), [["confirmed"]]);
  });

  // parity: P12-162
  check("a tall dialog stops at the window and scrolls inside", GALLERY, async (page) => {
    await page.press("$('#open-tall')");
    await wait(350);
    const tall = await page.evaluate("({ ...box('.hb-dialog'), inside: $('.hb-dialog').scrollHeight })");
    assert.deepEqual([tall.y, tall.height], [24, 760 - 48]);
    assert.ok(tall.inside > tall.height);
  });

  // parity: P12-145, P12-146, P12-148, P12-144
  check("buttons change under the pointer and do nothing while busy or disabled", GALLERY, async (page) => {
    assert.equal(await page.evaluate("css('#button-secondary', 'border-top-color')"), "rgb(220, 223, 230)");
    await page.mouse("mouseMoved", await page.centre("#button-secondary"));
    await wait(200);
    assert.deepEqual(await page.evaluate("[css('#button-secondary', 'border-top-color'), css('#button-secondary', 'background-color'), box('#button-secondary').height]"), ["rgb(82, 132, 255)", "rgb(247, 249, 255)", 32]);
    await page.click("#button-disabled");
    assert.deepEqual(await page.evaluate("[css('#button-disabled', 'opacity'), asked('press')]"), ["0.55", []]);
    await page.evaluate("$('#button-primary').focus()");
    await page.key("Enter", { text: "\r" });
    assert.deepEqual(await page.evaluate("asked('press')"), [["primary"]]);
  });

  // parity: P12-142
  check("a menu works with the keyboard alone and shows what does not fit", GALLERY, async (page) => {
    const picker = "$('[role=combobox][aria-label=Fruit]')";
    await page.evaluate(`${picker}.focus()`);
    await page.key("ArrowDown");
    assert.equal(await page.evaluate("$('.hb-menu-row[data-active]').textContent"), "Banana");
    await page.key("b", { text: "b" });
    assert.equal(await page.evaluate("$('.hb-menu-row[data-active]').textContent"), "Blueberry");
    await page.key("Enter", { text: "\r" });
    assert.deepEqual(await page.evaluate(`[$('.hb-menu'), ${picker}.textContent, document.activeElement === ${picker}]`), [null, "Blueberry", true]);
    await page.key("ArrowDown");
    await page.key("Escape");
    assert.deepEqual(await page.evaluate(`[$('.hb-menu'), ${picker}.textContent]`), [null, "Blueberry"]);
    // Sixty rows stay inside the window and open at the chosen one.
    await page.press("$('[role=combobox][aria-label=Many]')");
    const many = await page.evaluate("[box('.hb-menu'), box('.hb-menu-row[aria-selected=true]')]");
    assert.ok(many[0].y >= 8 && many[0].bottom <= 752 && many[1].y >= many[0].y && many[1].bottom <= many[0].bottom, JSON.stringify(many));
    await page.click({ x: 5, y: 5 });
    assert.equal(await page.evaluate("$('.hb-menu')"), null);
  });

  check("the ... menu skips what is off and runs what is chosen", GALLERY, async (page) => {
    await page.press("$('[aria-label=More]')");
    await page.press("$('.hb-menu-row[aria-disabled]')");
    assert.deepEqual(await page.evaluate("[Boolean($('.hb-menu')), asked('press')]"), [true, []]);
    await page.evaluate("$('[aria-label=More]').focus()");
    await page.key("Home", { keyCode: 36 });
    await page.key("ArrowDown");
    assert.equal(await page.evaluate("$('.hb-menu-row[data-active]').textContent"), "Delete");
    await page.key("Enter", { text: "\r" });
    assert.deepEqual(await page.evaluate("[$('.hb-menu'), asked('press')]"), [null, [["delete"]]]);
  });

  // parity: P12-150, P12-151
  check("fields: Return and Esc, a growing box, and a stored key that is never shown", GALLERY, async (page) => {
    await page.press("$('#field')");
    await page.type("hi");
    await page.key("Enter", { text: "\r" });
    await page.key("Escape");
    assert.deepEqual(await page.evaluate("asked('press')"), [["submit"], ["cancel"]]);
    // The key that ends an input method's composition is not a Return.
    await page.evaluate("$('#field').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true }))");
    assert.equal(await page.evaluate("asked('press').length"), 2);
    const two = await page.evaluate("box('#area').height");
    await page.press("$('#area')");
    await page.evaluate("$('#area').setSelectionRange(9, 9)");
    for (let line = 0; line < 2; line += 1) await page.key("Enter", { modifiers: 1 });
    const three = await page.evaluate("[box('#area').height, $('#area').value]");
    assert.deepEqual([three[0] - two, three[1]], [16, "hi\n\n"]);
    for (let line = 0; line < 4; line += 1) await page.key("Enter", { modifiers: 1 });
    assert.equal(await page.evaluate("box('#area').height") - two, 32);
    await page.press("$('#secret')");
    assert.match(await page.evaluate("$('#secret').value"), /^\u2022+$/);
    await page.type("sk-new");
    assert.equal(await page.evaluate("$('#secret').value"), "sk-new");
  });

  // parity: P12-165, P12-168, P12-169, P10-011
  check("cards: rows with a line between them, folds, and a card that waits", GALLERY, async (page) => {
    assert.equal(await page.evaluate("$('#fold-content')"), null);
    await page.press("$('.hb-disclosure-label')");
    assert.deepEqual(await page.evaluate("[$('#fold-content').textContent, $('.hb-disclosure-label').getAttribute('aria-expanded')]"), ["Inside", "true"]);
    await page.press("$('#inert-switch')");
    assert.equal(await page.evaluate("$('#switch').getAttribute('aria-checked')"), "true");
    assert.equal(await page.evaluate("css('.hb-settings-card[inert]', 'opacity')"), "0.55");
    // The control takes 320 points and the labels the rest of the row.
    assert.deepEqual(await page.evaluate("(() => { const [labels, control, line] = ['.hb-row-labels', '.hb-row-control', '.hb-row'].map((name) => box('.hb-settings-card ' + name)); return [control.right === line.right - 16, labels.width < line.width - 32 - 40 - 320 + 0.1]; })()"), [true, true]);
  });

  // parity: P12-143, P12-153, P12-154, P12-155, P11-324
  check("headings, states and glyph buttons say what they are", GALLERY, async (page) => {
    assert.deepEqual(await page.evaluate("[css('.hb-page-header h1', 'font-size'), css('.hb-section-heading h2', 'font-size'), css('.hb-subsection-title', 'font-size'), box('.hb-empty-mark').width]"), ["24px", "20px", "18px", 52]);
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hb-inline')].map((node) => node.getAttribute('role'))"), ["status", "status", "status", "alert"]);
    assert.deepEqual(await page.evaluate("[$('.hb-glyph-button').title, $('.hb-glyph-button').getAttribute('aria-label'), $('.hb-glyph-button svg').getAttribute('aria-hidden')]"), ["Remove", "Remove", "true"]);
  });

  // parity: P12-140
  check("words that are worth copying can be selected, labels cannot", GALLERY, async (page) => {
    assert.deepEqual(await page.evaluate("[css('.hb-row-detail', 'user-select'), css('.hb-row-title', 'user-select'), css('.hb-button', 'user-select')]"), ["text", "none", "none"]);
  });

  // parity: P12-170, P11-091
  check("Markdown: a check box writes back, and the editor continues lists with undo", { ...GALLERY, editor: "" }, async (page) => {
    await page.press("$('.hb-md-task')");
    assert.match(await page.evaluate("editor.value"), /- \[x\] 04:12 Ask Minji/);
    await page.press("$('.hb-md a')");
    assert.deepEqual(await page.evaluate("asked('link')"), [["https://example.com"]]);
    await page.evaluate("editor.select()");
    await page.settle();
    await page.type("- one");
    await page.key("Enter", { text: "\r" });
    await page.type("two");
    await page.tab();
    assert.equal(await page.evaluate("editor.value"), "- one\n  - two");
    await page.key("z", { modifiers: UNDO });
    assert.equal(await page.evaluate("editor.value"), "- one\n- two");
    await page.key("Enter", { modifiers: 2 });
    await page.key("Escape");
    assert.deepEqual(await page.evaluate("asked('press').slice(-2)"), [["editor submit"], ["editor cancel"]]);
  });

  // parity: P12-174
  check("Markdown: the editor colors the source while it is typed", { ...GALLERY, editor: "" }, async (page) => {
    await page.evaluate("editor.select()");
    await page.settle();
    await page.type("## Plan **x**\n- [x] 04:12 done `run`\n- [ ] **big** one\n> said\nplain");
    assert.deepEqual(await page.evaluate("editor.looks"), [
      "heading marker: ##", "heading:  Plan **x**", "marker: - ", "checkbox: [x]", "done time: 04:12", "done:  done ", "done code: `run`", "marker: - ", "checkbox: [ ]",
      "marker: **", "bold: big", "marker: **", "quote marker: >", "quote:  said",
    ]);
    const look = (role, ...names) => page.evaluate(`((style) => ${JSON.stringify(names)}.map((name) => style[name]))(getComputedStyle([...document.querySelectorAll(".hb-src-${role}")].at(-1)))`);
    const [body, gray, blue] = await page.evaluate("[getComputedStyle(editor.node), getComputedStyle($('.hb-md-item[data-done] > span:last-child')), getComputedStyle($('.hb-md-time'))].map((style, index) => index === 0 ? [style.fontSize, style.color] : style.color)");
    assert.deepEqual(await look("heading", "fontSize", "fontWeight", "color"), [`${Number.parseFloat(body[0]) + 1}px`, "600", body[1]]);
    assert.deepEqual([await look("marker", "color"), await look("checkbox", "color"), await look("time", "color"), await look("done", "color", "textDecorationLine")], [[gray], [blue], [blue], [gray, "line-through"]]);
    assert.equal((await look("bold", "fontWeight"))[0], "600");
    assert.notEqual((await look("code", "backgroundColor"))[0], "rgba(0, 0, 0, 0)");
  });

  // parity: P12-175
  check("Markdown: a syllable being composed is left alone, and is colored once it is done", { ...GALLERY, editor: "" }, async (page) => {
    const compose = async (text) => { await page.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length }); await page.settle(); };
    await page.evaluate("editor.select()");
    await page.settle();
    await page.type("- [ ] ");
    await page.evaluate("(() => { globalThis.held = []; new MutationObserver((records) => held.push(...records.filter(({ type }) => type === 'childList'))).observe(editor.node, { childList: true, subtree: true }); })()");
    await compose("\u3131");
    await page.evaluate("held.length = 0");
    for (const text of ["\uac00", "\uac01"]) await compose(text);
    assert.deepEqual(await page.evaluate("[editor.value, held.length]"), ["- [ ] \uac01", 0]);
    // A Return that ends the syllable is the input method's: no new item, nothing sent.
    await page.evaluate("editor.node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true }))");
    await page.type("\uac01");
    assert.equal(await page.evaluate("editor.value"), "- [ ] \uac01");
    // A syllable that makes its words bold is colored when it is done, not while it is made.
    await page.type(" ");
    await page.key("b", { modifiers: 2 });
    for (const text of ["\uad6c", "\uad75"]) await compose(text);
    assert.deepEqual(await page.evaluate("[editor.value, editor.looks.filter((look) => look.endsWith('**') || look.startsWith('bold')).length]"), ["- [ ] \uac01 **\uad75**", 0]);
    await page.type("\uad75");
    await page.until("the bold shows", "editor.looks.includes('bold: \uad75')");
    assert.equal(await page.evaluate("editor.value"), "- [ ] \uac01 **\uad75**");
    // A syllable that begins the moment the last one ended, as on Windows.
    await compose("\ud55c");
    await page.evaluate("(() => { const { node } = editor; node.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '\ud55c' })); node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })); })()");
    await compose("\uae00");
    await page.type("\uae00");
    assert.match(await page.evaluate("editor.value"), /\uae00\*\*$/);
    // One undo at a time takes it all back, down to the words before.
    for (let step = 0; step < 12; step += 1) await page.key("z", { modifiers: UNDO });
    assert.match(await page.evaluate("editor.value"), /04:12 Ask Minji/);
  });
};
