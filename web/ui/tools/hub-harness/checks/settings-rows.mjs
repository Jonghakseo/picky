/** Settings: what each group holds, which rows a system without them leaves out, and that every one saves its own value at once. */
import assert from "node:assert/strict";

const SETTINGS = { scene: "hub", page: "settings", lang: "en" };
const answered = async (page) => { await page.evaluate("new Promise((done) => setTimeout(done, 80))"); await page.settle(); };
const picker = (title) => `row(${JSON.stringify(title)}).querySelector('[role=combobox]')`;
const last = (page) => page.evaluate("asked('changeApp').at(-1)[0]");
const options = async (page, title) => {
  await page.press(picker(title));
  const found = await page.evaluate("[...document.querySelectorAll('.hb-menu-row')].map((node) => node.textContent)");
  await page.key("Escape");
  return found;
};

export default (check) => {
  // parity: P11-288, P11-289, P11-308
  check("settings rows: seven groups on one page, with their badges pinned in rows of four at most", SETTINGS, async (page) => {
    const groups = await page.evaluate("[...document.querySelectorAll('.hs-group')].map((node) => [node.querySelector('h2').textContent, [...node.querySelectorAll('.hb-card-heading h3')].map(({ textContent }) => textContent)])");
    assert.deepEqual(groups.map(([title]) => title), ["General", "Accounts and agents", "Voice and input", "Screen and overlays", "Pickles and workspace", "Notifications, permissions, and privacy", "Advanced and diagnostics"]);
    // The cards the first-run setup and the panel use are the same ones.
    const cards = Object.fromEntries(groups);
    // Accounts, main agent, voice, shortcuts, dispatch, screen capture, overlay and device control among them.
    assert.deepEqual(cards, {
      General: ["Updates"], "Accounts and agents": ["Connected accounts", "Main agent", "Models"],
      "Voice and input": ["Speech recognition", "Meeting transcription", "Meeting helpers", "Spoken replies", "Shortcuts", "Sending to a working Pickle"],
      "Screen and overlays": ["Screen capture", "Cursor", "Bubbles", "Recording and sharing"], "Pickles and workspace": ["Work folders", "Archive"],
      "Notifications, permissions, and privacy": ["Alerts", "Permissions", "Data"], "Advanced and diagnostics": ["Pi runtime", "Operate apps", "Diagnostics"],
    });
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hs-badges > div')].map((node) => [...node.children].map(({ textContent }) => textContent))"), [groups.slice(0, 4), groups.slice(4)].map((part) => part.map(([title]) => title)));
    const top = await page.evaluate("box('.hs-pinned').y");
    await page.evaluate("$('.hs-page').scrollTop = 2_000");
    await page.settle();
    assert.ok(await page.evaluate("box('.hs-pinned').y") <= top && await page.evaluate("box('.hs-pinned').y >= box('.hs-page').y - 1"), "they stay in view");
  });

  // parity: P11-294, P11-295, P11-297, P11-299
  check("settings rows: language, light and dark, and the text sizes are saved as they are chosen", SETTINGS, async (page) => {
    assert.equal(await page.evaluate("$('#hub-settings-general .hs-save')"), null);
    assert.deepEqual(await options(page, "Appearance"), ["Dark", "Light"]);
    const sizes = (from, to) => Array.from({ length: (to - from) / 10 + 1 }, (_, index) => `${from + index * 10}%`);
    const titles = await page.evaluate("[...document.querySelectorAll('#hub-settings-general .hb-row')].filter((node) => node.querySelector('[role=combobox]')).map((node) => node.querySelector('.hb-row-title').textContent)");
    const [language, appearance, ...scales] = titles;
    assert.equal(scales.length, 3);
    assert.deepEqual([await options(page, scales[0]), await options(page, scales[1]), await options(page, scales[2])], [sizes(90, 130), sizes(70, 250), sizes(70, 250)]);
    for (const [title, choice, change] of [[appearance, "Dark", { path: ["appearance"], value: "dark" }], [scales[0], "120%", { path: ["fontScales", "app"], value: 1.2 }], [scales[1], "70%", { path: ["fontScales", "markdownReport"], value: 0.7 }], [scales[2], "250%", { path: ["fontScales", "terminal"], value: 2.5 }], [language, "\ud55c\uad6d\uc5b4", { path: ["appLanguage"], value: "ko" }]]) {
      await page.pick(picker(title), choice);
      await answered(page);
      assert.deepEqual(await last(page), [change]);
    }
  });

  // parity: P11-302, P10-092, P19-210, P20-049
  check("settings rows: the four notification switches are with privacy and nowhere else, and each saves alone", SETTINGS, async (page) => {
    const names = "(id) => [...document.querySelectorAll(id + ' [role=switch]')].map((node) => node.getAttribute('aria-label'))";
    const four = await page.evaluate(`(${names})('#hub-settings-leaf-notifications')`);
    assert.equal(four.length, 4);
    const elsewhere = await page.evaluate("[...document.querySelectorAll('.hs-page [role=switch]')].filter((node) => !node.closest('#hub-settings-leaf-notifications')).map((node) => node.getAttribute('aria-label'))");
    assert.deepEqual(four.filter((name) => elsewhere.includes(name)), []);
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('#hub-settings-leaf-notifications [role=switch]')].map((node) => node.getAttribute('aria-checked'))"), ["false", "false", "true", "true"]);
    for (let index = 0; index < 4; index += 1) {
      await page.press(`$('#hub-settings-leaf-notifications [role=switch]', ${index})`);
      await answered(page);
    }
    assert.deepEqual(await page.evaluate("[asked('changeCore'), asked('changeApp')]"), [
      [[{ "notifications.newPicklesNotifyMainOnCompletion": true }], [{ "notifications.newPicklesNotifyMacOSOnCompletion": true }]],
      [[[{ path: ["notifications", "notifyOnFailed"], value: false }]], [[{ path: ["notifications", "notifyOnWaitingForInput"], value: false }]]],
    ]);
  });

  // parity: P19-211, P19-212, P19-213, P20-053
  check("settings rows: the cursor, its bubbles, screenshots and app control offer the Mac's choices", SETTINGS, async (page) => {
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('#hub-settings-leaf-cursorBubbles [role=switch]')].map((node) => node.getAttribute('aria-checked'))"), ["true", "true", "true", "true", "true", "false"]);
    const size = await page.evaluate("$('#hub-settings-leaf-cursorBubbles [role=combobox]').getAttribute('aria-label')");
    assert.deepEqual(await options(page, size), ["Small", "Default", "Large", "Extra large"]);
    const quality = await page.evaluate("$('#hub-settings-overlay [role=combobox]', 1).getAttribute('aria-label')");
    assert.deepEqual([await options(page, quality), await page.evaluate(`${picker(quality)}.textContent`)], [["1\u00d7 (1280 px)", "1.5\u00d7 (1920 px)", "2\u00d7 (2560 px)"], "1.5\u00d7 (1920 px)"]);
    const control = await page.evaluate("[...document.querySelectorAll('#hub-settings-advanced [role=combobox]')].map((node) => [node.getAttribute('aria-label'), node.textContent])");
    assert.deepEqual(control.map(([, value]) => value), ["Balanced", "Allow after 5 seconds", "5 minutes"]);
    const [away] = await page.evaluate("[...document.querySelectorAll('#hub-settings-advanced .hb-row')].filter((node) => node.querySelector('[role=switch]')).map((node) => [node.querySelector('[role=switch]').getAttribute('aria-label'), node.querySelector('[role=switch]').getAttribute('aria-checked')]).filter(([label]) => /awake/i.test(label))");
    assert.equal(away?.[1], "false");
    await page.press(`row(${JSON.stringify(away[0])}).querySelector('[role=switch]')`);
    await answered(page);
    assert.deepEqual(await last(page), [{ path: ["deviceControlIgnoresKeepAwakeTools"], value: true }]);
    const choices = [];
    for (const [title] of control) choices.push(await options(page, title));
    assert.deepEqual(choices, [
      ["Deliberate", "Balanced", "Fast"],
      ["Off", "Allow after 3 seconds", "Allow after 5 seconds", "Allow after 10 seconds", "Allow right away", "Deny after 3 seconds", "Deny after 5 seconds", "Deny after 10 seconds"],
      ["2 minutes", "5 minutes", "10 minutes", "15 minutes"],
    ]);
  });

  // parity: P11-305
  check("settings rows: the runtime card has Pi's two paths and a fold that counts the tools that are on", SETTINGS, async (page) => {
    const fold = () => page.evaluate("[...document.querySelectorAll('#hub-settings-advanced .hb-disclosure-label')].map((node) => node.textContent).find((text) => text.startsWith('Built-in tools'))");
    assert.equal(await fold(), "Built-in tools \u00b7 3 of 3 on");
    assert.equal(await page.evaluate("[...document.querySelectorAll('#hub-settings-advanced .hb-row')].filter((node) => node.querySelector('input')).length"), 2);
    await page.evaluate("change({ core: { ...settings.value.core, 'mainAgent.disabledBuiltinTools': ['picky_screen_overlay'] } })");
    await page.settle();
    assert.equal(await fold(), "Built-in tools \u00b7 2 of 3 on");
  });

  // parity: P20-047
  check("settings rows: a shortcut that cannot work or is in use changes nothing, and the defaults clear what was wrong", SETTINGS, async (page) => {
    const record = async (role, title, draft) => {
      await page.evaluate(`change({ capture: { role: '${role}', draft: ${JSON.stringify(draft)} } })`);
      await page.settle();
      await page.press(`[...row('${title}').querySelectorAll('button')].find((node) => node.textContent === 'Save changes')`);
      await answered(page);
      await page.evaluate("change({ capture: undefined })");
      await page.settle();
    };
    const problem = () => page.evaluate("$('#hub-settings-voice .hs-section > [role=alert]')?.textContent ?? null");
    await record("pushToTalk", "Push to Talk", { kind: "modifierCombo", modifiers: 0 });
    assert.equal(await problem(), "This shortcut combination isn\u2019t supported. Choose another shortcut.");
    // Control alone starts a double tap of Control, and the other way round.
    await record("pushToTalk", "Push to Talk", { kind: "modifierCombo", modifiers: 262_144 });
    assert.equal(await problem(), "This shortcut is used by another action. Choose another shortcut.");
    assert.equal(await page.evaluate("asked('changeApp').length"), 0);
    await page.press("[...row('Restore all defaults').querySelectorAll('button')].at(-1)");
    await answered(page);
    assert.deepEqual([await problem(), await last(page)], [null, [
      { path: ["pushToTalkShortcut"], value: { kind: "modifierCombo", modifiers: 262_144 + 524_288 } }, { path: ["quickInputShortcut"], value: { kind: "doubleTapModifier", modifiers: 262_144 } },
      { path: ["focusPickleShortcut"], value: { kind: "physicalModifierChord", physicalKeys: ["leftCommand", "rightCommand"] } },
    ]]);
  });

  // parity: P12-069
  check("settings rows: what the classification of work sends is listed before anybody turns it on", SETTINGS, async (page) => {
    const fold = "[...document.querySelectorAll('#hub-settings-privacy .hb-disclosure-label')].at(0)";
    assert.equal(await page.evaluate(`${fold}.getAttribute('aria-expanded')`), "false");
    await page.press(fold);
    const words = await page.evaluate("$('#hub-settings-privacy .hb-disclosure-content').textContent");
    for (const part of ["title", "up to five short user-message excerpts", "tool names and counts", "activity counts", "changed-file count", "subagent count", "authenticated model provider", "incur provider costs", "When off, new work is not sent"]) assert.ok(words.includes(part), part);
    assert.equal(await page.evaluate("asked('setClassification').length"), 0);
  });

  // parity: P12-167
  check("settings rows: menus are 180 points wide, a model's 220 and its level's 136, on one line with the switches", SETTINGS, async (page) => {
    const widths = await page.evaluate("({ plain: box('#hub-settings-general .hb-picker').width, model: box('.hs-pair .hb-picker').width, level: box('.hs-pair .hb-picker', 1).width })");
    assert.deepEqual(widths, { plain: 180, model: 220, level: 136 });
    const ends = await page.evaluate("[...document.querySelectorAll('#hub-settings-general .hb-row')].map((node) => node.querySelector('[role=combobox], [role=switch], .hb-button')).filter(Boolean).map((node) => Math.round(node.closest('.hb-row').getBoundingClientRect().right - node.closest('.hb-row-control').getBoundingClientRect().right))");
    assert.deepEqual([...new Set(ends)], [16]);
    assert.equal(await page.evaluate("Math.round(box('#hub-settings-general .hb-row-control').right - box('#hub-settings-general .hb-picker').right)"), 0);
  });
};
