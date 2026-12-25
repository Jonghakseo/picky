/** The Settings page. */
import assert from "node:assert/strict";

const SETTINGS = { scene: "hub", page: "settings", lang: "en" };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** The harness's Host answers after 30 ms. */
const answered = async (page) => { await wait(80); await page.settle(); };
const control = (title, role) => `row(${JSON.stringify(title)}).querySelector('[role=${role}]')`;
const button = (title, text) => `[...row(${JSON.stringify(title)}).querySelectorAll('button')].find((node) => node.textContent === ${JSON.stringify(text)})`;
const save = "[...document.querySelectorAll('.hs-save button')][0]";
const dialogButton = (text) => `[...document.querySelectorAll('.hb-dialog button')].find((node) => node.textContent === ${JSON.stringify(text)})`;
const replace = async (page, field, text) => {
  await page.press(field);
  await page.evaluate("document.activeElement.select()");
  await page.type(text);
};

export default (check) => {
  check("settings: on Windows a string that names the Mac has its Windows text", { ...SETTINGS, platform: "windows" }, async (page) => {
    const names = async (text) => (await page.evaluate("document.querySelector('.hs-page').textContent")).includes(text);
    assert.deepEqual([await names("Turn on missing permissions in Windows Settings."), await names("System Settings"), await names("Agent name")], [true, false, true]);
    await page.open(SETTINGS);
    assert.deepEqual([await names("Turn on missing permissions in System Settings."), await names("Windows Settings")], [true, false]);
  });

  // parity: P10-001, P10-197, P10-198, P11-289
  check("settings: links and badges bring a group or one control under the badges", SETTINGS, async (page) => {
    const top = (id) => page.evaluate(`Math.round(box('#${id}').y - box('.hs-pinned').bottom)`);
    const active = () => page.evaluate("$('.hb-group-badge[aria-current]').textContent");
    assert.equal(await page.evaluate("document.querySelectorAll('.hs-group').length"), 7);
    assert.equal(await active(), "General");
    await page.press("$('.hb-group-badge', 2)");
    await page.settle();
    assert.ok(Math.abs(await top("hub-settings-voice") - 16) <= 1, String(await top("hub-settings-voice")));
    assert.equal(await active(), await page.evaluate("$('.hb-group-badge', 2).textContent"));
    // The tools stand in a fold: it opens first.
    await page.evaluate("harness.open('picky://settings/tools')");
    await page.settle();
    await page.settle();
    assert.equal(await page.evaluate("Boolean($('#hub-settings-leaf-builtinTools'))"), true);
    assert.ok(await page.evaluate("(() => { const { y } = box('#hub-settings-leaf-builtinTools'); return y > box('.hs-pinned').bottom && y < innerHeight; })()"));
    await page.evaluate("$('#hub-nav-settings').click()");
    await page.settle();
    assert.equal(await page.evaluate("$('.hs-page').scrollTop"), 0);
  });

  // parity: P10-012, P10-062
  check("settings: narrow rows put the control under the label", { ...SETTINGS, scale: "1.3" }, async (page) => {
    const [label, menu] = await page.evaluate("[box('.hb-row .hb-row-labels'), box('.hb-row [role=combobox]')]");
    assert.ok(menu.y >= label.bottom);
    assert.equal(await page.evaluate("$('.hs-columns')"), null);
  }, { size: [760, 760] });

  // parity: P10-002, P10-011, P10-088, P11-294
  check("settings: a switch saves at once and dims what depends on it", SETTINGS, async (page) => {
    await page.press(control("Show Picky Cursor", "switch"));
    await answered(page);
    assert.deepEqual(await page.evaluate("[asked('changeApp'), settings.value.app.cursor.showPiCursor]"), [[[[{ path: ["cursor", "showPiCursor"], value: false }]]], false]);
    assert.equal(await page.evaluate("$('.hs-saved').textContent"), "Saved");
    await page.evaluate(`${control("Smooth cursor follow", "switch")}.click()`);
    await answered(page);
    assert.equal(await page.evaluate("asked('changeApp').length"), 1);
  });

  // parity: P10-003, P10-004, P10-005, P10-006, P10-008, P10-043, P20-035
  check("settings: a path waits for Save, a refusal keeps it, Choose saves", SETTINGS, async (page) => {
    const field = "row('Main agent working folder').querySelector('input')";
    await replace(page, field, "/nope");
    assert.equal(await page.evaluate("asked('changeApp').length"), 0);
    await page.evaluate("answers.failure = { code: 'appSettingsInvalidMainFolder' }");
    await page.press(save);
    await answered(page);
    assert.deepEqual(await page.evaluate(`[$('.hs-section [role=alert]').textContent.endsWith(': /nope'), ${field}.value, Boolean(${save})]`), [true, "/nope", true]);
    await page.evaluate("answers.failure = undefined");
    await page.press(field);
    await page.key("Enter", { text: "\r" });
    await answered(page);
    assert.deepEqual(await page.evaluate("[settings.value.app.mainAgentCwd, $('.hs-section > [role=alert]'), $('.hs-saved').textContent]"), ["/nope", null, "Saved"]);
    await wait(1_700);
    assert.equal(await page.evaluate("$('.hs-saved')"), null);
    await page.evaluate("answers.chosenPath = '/work'");
    await page.press(button("Main agent working folder", "Choose"));
    await answered(page);
    assert.deepEqual(await page.evaluate("[asked('choosePath'), settings.value.app.mainAgentCwd]"), [[["mainAgentFolder", "/nope"]], "/work"]);
  });

  // parity: P10-045, P10-047, P10-048, P10-050
  check("settings: the name is saved with Return, dropped with Esc, and does not move the field", SETTINGS, async (page) => {
    const width = () => page.evaluate("box('#hub-main-agent-name').width");
    const before = await width();
    await replace(page, "$('#hub-main-agent-name')", "Lumi");
    assert.equal(await width(), before);
    await page.key("Escape");
    assert.equal(await page.evaluate("$('#hub-main-agent-name').value"), "Picky");
    await replace(page, "$('#hub-main-agent-name')", "Lumi");
    await page.key("Enter", { text: "\r" });
    await answered(page);
    assert.deepEqual(await page.evaluate("[asked('identity.save'), $('.hs-name [role=status]').textContent]"), [[["Lumi"]], "Name saved."]);
    await page.press("$('.hs-name-reset button')");
    await answered(page);
    assert.equal(await page.evaluate("settings.value.identity.name"), "Picky");
  });

  // parity: P10-054, P10-055, P10-058, P10-061
  check("settings: a preset sets every model at once, and one change makes it custom", SETTINGS, async (page) => {
    assert.equal(await page.evaluate("asked('reloadModels').length"), 1);
    assert.equal(await page.evaluate("document.querySelectorAll('.hs-pair .hb-spinner').length"), 1);
    await page.pick(control("Preset", "combobox"), "Claude subscription");
    await answered(page);
    const model = await page.evaluate("settings.value.core['mainAgent.model']");
    assert.match(model, /^anthropic\//);
    await page.evaluate(`change({ models: { isLoading: false, options: [{ pattern: '${model}', name: 'Main', supportsFastMode: false }, { pattern: 'a/other', name: 'Other' }] } })`);
    await page.settle();
    assert.equal(await page.evaluate(`${control("Fast mode", "switch")}.disabled`), true);
    await page.pick(control("Main agent", "combobox"), "Other");
    await answered(page);
    assert.deepEqual(await page.evaluate(`[${control("Preset", "combobox")}.textContent, ${control("Fast mode", "switch")}.disabled]`), ["Custom", false]);
  });

  // parity: P10-027, P10-030, P10-031, P10-033, P10-036, P10-037, P10-038
  check("settings: accounts sign in with a code, switch, are renamed and removed", SETTINGS, async (page) => {
    assert.equal(await page.evaluate("asked('accounts.refresh').length"), 1);
    const provider = (state) => page.evaluate(`change({ accounts: { ...settings.value.accounts, providers: { ...settings.value.accounts.providers, 'openai-codex': ${JSON.stringify(state)} } } })`).then(() => page.settle());
    await provider({ status: { kind: "notConfigured" }, accounts: [] });
    await page.press(button("ChatGPT / OpenAI Codex", "Sign in with code"));
    assert.deepEqual(await page.evaluate("asked('accounts.signIn')"), [["openai-codex", { method: "deviceCode" }]]);
    await provider({ status: { kind: "signingIn", method: "deviceCode", code: { userCode: "ABCD-1234", url: "https://auth.example.com/device" } }, accounts: [] });
    await page.press("$('.hs-code button')");
    assert.deepEqual(await page.evaluate("[$('.hs-code strong').textContent, $('.hs-code button').textContent, asked('accounts.copyCode')]"), ["ABCD-1234", "Copied", [["ABCD-1234"]]]);
    await wait(1_300);
    assert.notEqual(await page.evaluate("$('.hs-code button').textContent"), "Copied");
    await provider({ status: { kind: "configured" }, accounts: [{ id: "1", label: "a@b.c", isActive: true }, { id: "2", label: "d@e.f", isActive: false }] });
    await page.press("$('.hs-account-choice', 1)");
    await page.settle();
    assert.deepEqual(await page.evaluate("[asked('accounts.use'), $('.hs-account-choice', 1).getAttribute('aria-pressed')]"), [[["openai-codex", "2"]], "true"]);
    await page.pick("$('.hs-account > :last-child')", "Rename");
    await page.type("Work");
    await page.key("Enter", { text: "\r" });
    await page.until("the dialog has left", "!document.querySelector('.hb-dialog')");
    assert.deepEqual(await page.evaluate("[asked('accounts.rename'), $('.hs-account-name span').textContent]"), [[["openai-codex", "1", "Work"]], "Work"]);
    await page.pick("$('.hs-account > :last-child')", "Disconnect");
    assert.equal(await page.evaluate("$('.hb-dialog h2').textContent"), "Disconnect Work?");
    await page.press(dialogButton("Disconnect"));
    assert.deepEqual(await page.evaluate("asked('accounts.signOut')"), [["openai-codex", "1"]]);
  });

  // parity: P10-064, P10-065, P10-067, P10-068, P10-069, P10-074
  check("settings: a key is stored before its check, and never shown again", SETTINGS, async (page) => {
    await page.press("[...document.querySelectorAll('.hs-offer button')].find((node) => node.textContent === 'Switch to Groq')");
    await answered(page);
    assert.equal(await page.evaluate("settings.value.app.sttProvider"), "groq");
    assert.equal(await page.evaluate("Boolean($('.hs-guide'))"), true);
    await page.press("$('.hs-key input')");
    await page.type("gsk_1");
    await page.press("$('.hs-key button')");
    await answered(page);
    await answered(page);
    assert.deepEqual(await page.evaluate("[asked('saveSecret'), asked('checkKey'), $('.hs-check').textContent, $('.hs-guide')]"), [[["GROQ_STT_API_KEY", "gsk_1"]], [["groq", { model: "whisper-large-v3", baseUrl: "" }]], "Connected. The response took 0.8 s.", null]);
    assert.doesNotMatch(await page.evaluate("$('.hs-key input').value"), /gsk/);
    // Typed text goes along when the service changes.
    await page.press("$('.hs-key input')");
    await page.type("gsk_2");
    assert.equal(await page.evaluate("$('.hs-check')"), null);
    await page.pick(control("Speech recognition service", "combobox"), "OpenAI");
    await answered(page);
    assert.deepEqual(await page.evaluate("asked('saveSecret').at(-1)"), ["GROQ_STT_API_KEY", "gsk_2"]);
  });

  // parity: P10-075, P10-077, P10-078, P10-079, P10-081
  check("settings: reading replies aloud and Edge voices", SETTINGS, async (page) => {
    await page.pick(control("Speech playback service", "combobox"), "OpenAI");
    await answered(page);
    assert.equal(await page.evaluate("Boolean(row('Skip speech while the Mac is muted'))"), true);
    await page.evaluate("change({ app: { ...settings.value.app, ttsProvider: 'edge' } })");
    await page.settle();
    assert.deepEqual(await page.evaluate("[asked('loadEdgeVoices').length, row('Skip speech while the Mac is muted'), Boolean($('.hs-voices-loading'))]"), [1, null, true]);
    await page.evaluate("change({ edgeVoices: { kind: 'loaded', voices: [{ id: 'ko-KR-SunHiNeural', name: 'SunHi', locale: 'ko-KR', gender: 'Female' }, { id: 'en-US-AriaNeural', name: 'Aria', locale: 'en-US', gender: 'Female' }] } })");
    await page.settle();
    await page.pick("$('[role=combobox][aria-label=\"Edge TTS language\"]')", "en-US");
    await answered(page);
    assert.equal(await page.evaluate("settings.value.app.edgeTTSVoice"), "en-US-AriaNeural");
    await page.press(control("Read replies aloud", "switch"));
    await answered(page);
    assert.equal(await page.evaluate("$('[role=combobox][aria-label=\"Edge TTS language\"]')"), null);
  });

  // parity: P10-082
  check("settings: meeting helpers wait for the Host, and briefing rows follow their switch", SETTINGS, async (page) => {
    assert.equal(await page.evaluate("$('#hub-settings-leaf-meetingHelpers').inert"), true);
    await page.evaluate("change({ meetings: { changeFailed: false, settings: { transcriber: 'apple', calendarSync: true, briefings: true, briefingAuto: false, briefingLeadMinutes: 10, briefingInstructions: '', detectCalls: true, liveCandidates: true } } })");
    await page.settle();
    await page.press("$('#hub-settings-leaf-meetingHelpers textarea')");
    await page.type("Short");
    await page.evaluate("document.activeElement.blur()");
    assert.deepEqual(await page.evaluate("asked('changeMeetings')"), [[{ briefingInstructions: "Short" }]]);
    await page.press(control("Briefing before meetings", "switch"));
    await page.settle();
    assert.equal(await page.evaluate("$('#hub-settings-leaf-meetingHelpers textarea')"), null);
  });

  // parity: P10-083, P10-084, P10-085, P10-086
  check("settings: the shell records a shortcut, a used one is refused, defaults come back", SETTINGS, async (page) => {
    await page.press("row('Push to Talk').querySelector('button')");
    assert.deepEqual(await page.evaluate("asked('startShortcutCapture')"), [["pushToTalk"]]);
    const press = (draft) => page.evaluate(`change({ capture: { role: 'pushToTalk', draft: ${JSON.stringify(draft)} } })`).then(() => page.settle());
    await press({ kind: "modifierCombo", modifiers: 262_144 });
    await page.press(button("Push to Talk", "Save changes"));
    await answered(page);
    assert.deepEqual(await page.evaluate("[asked('changeApp').length, document.querySelector('.hs-section > [role=alert]').textContent]"), [0, "This shortcut is used by another action. Choose another shortcut."]);
    await press({ kind: "modifierCombo", modifiers: 131_072 + 524_288, keyCode: 49 });
    await page.press(button("Push to Talk", "Save changes"));
    await answered(page);
    assert.deepEqual(await page.evaluate("[...row('Push to Talk').querySelectorAll('kbd')].map((node) => node.textContent)"), ["option", "shift", "space"]);
    await page.press(button("Restore all defaults", "Restore"));
    await answered(page);
    assert.deepEqual(await page.evaluate("[asked('changeApp').at(-1)[0].length, settings.value.app.pushToTalkShortcut.modifiers]"), [3, 262_144 + 524_288]);
    await page.press("[...document.querySelectorAll('.hs-dispatch [role=radio]')].at(-1)");
    await answered(page);
    assert.equal(await page.evaluate("settings.value.app.armedPickleDispatchMode"), "steer");
  });

  // parity: P10-013, P10-015, P10-016, P10-018, P10-020, P10-021, P10-023, P10-024, P10-025, P10-026, P11-298
  check("settings: rows that only some systems have, and questions before what cannot be undone", SETTINGS, async (page) => {
    assert.deepEqual(await page.evaluate("[row('Open Picky at login'), row('Keep running after quitting'), row('Theme')]"), [null, null, null]);
    await page.evaluate("change({ loginItem: { isOn: false, needsApproval: true, error: 'denied' }, backgroundHost: { isAvailable: true, isOn: true, registration: 'enabled', hostRunsInBackground: true, isBusy: false, stopFailed: false }, app: { ...settings.value.app, uiTheme: { name: 'Forest' } }, update: { currentVersion: '1.0', status: { kind: 'upToDate' }, action: 'checkForUpdates' } })");
    await page.settle();
    assert.equal(await page.evaluate(`${control("Open Picky at login", "switch")}.getAttribute('aria-checked')`), "false");
    await page.press(control("Keep running after quitting", "switch"));
    assert.equal(await page.evaluate("asked('setBackgroundHost').length"), 0);
    await page.press(dialogButton("Turn Off"));
    assert.deepEqual(await page.evaluate("asked('setBackgroundHost')"), [[false]]);
    await page.until("the dialog has left", "!document.querySelector('.hb-dialog')");
    await page.evaluate("answers.themeReset = false");
    await page.press(button("Theme", "Reset to Picky's Look"));
    assert.equal(await page.evaluate("$('.hb-dialog').offsetWidth"), 430);
    await page.press(dialogButton("Reset"));
    await page.until("the dialog has left", "!document.querySelector('.hb-dialog')");
    await page.settle();
    assert.match(await page.evaluate("row('Theme').textContent"), /Couldn't reset the look/);
    await page.press("$('.hs-update button')");
    assert.equal(await page.evaluate("asked('runUpdate').length"), 1);
  });

  // parity: P10-094, P10-095, P10-096
  check("settings: the archive is folded, and deleting takes two presses", SETTINGS, async (page) => {
    await page.evaluate("change({ archived: [{ id: 'a', title: 'One' }, { id: 'b', title: 'Two' }], folders: { pinned: ['/work/shop'], recent: [] } })");
    await page.settle();
    assert.equal(await page.evaluate("$('.hs-archive')"), null);
    await page.press("[...document.querySelectorAll('.hb-disclosure-label')].find((node) => node.textContent.includes('Archived Pickles (2)'))");
    await page.press("$('.hs-archive-delete')");
    assert.deepEqual(await page.evaluate("[$('.hs-archive-delete').textContent, asked('deletePickle')]"), ["Click again to delete", []]);
    await page.press("$('.hs-archive-delete', 1)");
    await page.press("$('.hs-archive-delete', 1)");
    assert.deepEqual(await page.evaluate("asked('deletePickle')"), [["b"]]);
    await page.press("$('.hs-archive-restore')");
    assert.deepEqual(await page.evaluate("asked('restorePickle')"), [["a"]]);
    await page.press("$('.hs-folders button')");
    assert.deepEqual(await page.evaluate("asked('unpinFolder')"), [["/work/shop"]]);
  });

  // parity: P10-102, P10-106, P10-107, P10-108, P11-293
  check("settings: permissions, built-in tools and app control", SETTINGS, async (page) => {
    await page.evaluate("change({ permissions: [{ target: 'microphone', isGranted: true }, { target: 'browserContent', isGranted: false }], requiresRestart: true })");
    await page.settle();
    await page.press("$('.hs-restart button')");
    assert.equal(await page.evaluate("asked('restartApp').length"), 1);
    await page.press("[...document.querySelectorAll('#hub-settings-privacy button')].find((node) => node.getAttribute('aria-label')?.includes(', '))");
    assert.deepEqual(await page.evaluate("asked('requestPermission')"), [["browserContent"]]);
    await page.evaluate("harness.open('picky://settings/tools')");
    await page.settle();
    const cards = () => page.evaluate("[...document.querySelectorAll('#hub-settings-advanced .hb-card-heading')].map((node) => node.textContent).some((text) => text.startsWith('Operate apps'))");
    assert.equal(await cards(), true);
    await page.press("$('#hub-settings-leaf-builtinTools [role=switch]', 2)");
    await answered(page);
    assert.deepEqual([await cards(), await page.evaluate("settings.value.core['mainAgent.disabledBuiltinTools']")], [false, ["picky_device_control"]]);
  });

  // parity: P10-057, P10-089, P10-091, P10-093, P10-110
  check("settings: every plain switch and menu saves its own setting", SETTINGS, async (page) => {
    const press = async (id, index, path, value) => {
      await page.press(`$('#${id} [role=switch]', ${index})`);
      await answered(page);
      assert.deepEqual(await page.evaluate("asked('changeApp').at(-1)[0]"), [{ path, value }]);
    };
    await press("hub-settings-leaf-cursorBubbles", 3, ["overlayBubbles", "showUserSpeechRecognitionBubble"], false);
    await press("hub-settings-leaf-cursorBubbles", 4, ["overlayBubbles", "showPickyResponseBubble"], false);
    await press("hub-settings-leaf-cursorBubbles", 5, ["showOverlayInScreenRecordings"], true);
    const menus = (group) => page.evaluate(`[...document.querySelectorAll('#hub-settings-${group} [role=combobox]')].length`);
    assert.deepEqual([await menus("overlay"), await menus("advanced")], [3, 3]);
    for (const [group, index, path, value] of [["overlay", 0, "screenContextScope", "allScreens"], ["overlay", 1, "screenshotQuality", "standard"], ["advanced", 0, "deviceControlActionSpeed", "deliberate"], ["advanced", 2, "deviceControlAwayDelay", 2]]) {
      await page.press(`$('#hub-settings-${group} [role=combobox]', ${index})`);
      await page.press("$('.hb-menu-row')");
      await answered(page);
      assert.deepEqual(await page.evaluate("asked('changeApp').at(-1)[0]"), [{ path: [path], value }]);
    }
    await page.press("$('#hub-settings-overlay [role=switch]')");
    await answered(page);
    assert.equal(await page.evaluate("settings.value.app.attachScreenshotsOnlyWhenInked"), true);
    // The main agent has seven levels, a new Pickle "automatic" too.
    const levels = async (title) => {
      await page.press(`row('${title}').querySelectorAll('[role=combobox]')[1]`);
      const count = await page.evaluate("document.querySelectorAll('.hb-menu-row').length");
      await page.key("Escape");
      return count;
    };
    const pickle = await page.evaluate("[...document.querySelectorAll('.hs-pair')][1].getAttribute('aria-label')");
    assert.deepEqual([await levels("Main agent"), await levels(pickle)], [7, 8]);
  });

  // parity: P10-029, P10-044, P10-051, P10-105
  check("settings: the instructions file, a name that cannot be read, Pi's paths, a waiting sign-in", SETTINGS, async (page) => {
    await page.press("[...document.querySelectorAll('#hub-settings-agents button')].find((node) => node.textContent.includes('AGENTS.md'))");
    assert.equal(await page.evaluate("asked('openAgentsFile').length"), 1);
    await page.evaluate("change({ app: { ...settings.value.app, mainAgentCwd: '' }, identity: { ...settings.value.identity, loadFailed: true } })");
    await page.settle();
    await page.press("[...document.querySelectorAll('#hub-settings-agents button')].find((node) => node.textContent.includes('AGENTS.md'))");
    assert.equal(await page.evaluate("asked('openAgentsFile').length"), 1);
    assert.equal(await page.evaluate("$('#hub-main-agent-name')"), null);
    await page.press("$('.hs-name button')");
    assert.equal(await page.evaluate("asked('identity.reload').length"), 1);
    await page.evaluate("answers.chosenPath = '/pi'");
    await page.press(button("PI_CODING_AGENT_DIR", "Choose"));
    await answered(page);
    assert.deepEqual(await page.evaluate("[asked('choosePath'), settings.value.app.piCodingAgentDir]"), [[["piFolder", ""]], "/pi"]);
    await page.evaluate("change({ accounts: { ...settings.value.accounts, providers: { anthropic: { status: { kind: 'signingIn', method: 'browser' }, accounts: [] } } } })");
    await page.settle();
    assert.deepEqual(await page.evaluate("[...row('Anthropic / Claude').querySelectorAll('button')].map((node) => node.textContent)"), ["Cancel"]);
    await page.press(button("Anthropic / Claude", "Cancel"));
    assert.deepEqual(await page.evaluate("asked('accounts.cancelSignIn')"), [["anthropic"]]);
  });

  // parity: P10-009, P10-010, P10-066, P10-071
  check("settings: the word list grows to four lines, Groq has its languages, and dictation can look off", SETTINGS, async (page) => {
    await page.evaluate("change({ isSystemDictationOff: true })");
    await page.settle();
    await page.press("$('.hs-offer[role=alert] button')");
    assert.deepEqual(await page.evaluate("asked('openSystemSettings')"), [["dictation"]]);
    await page.evaluate("change({ app: { ...settings.value.app, sttProvider: 'groq', sttVocabulary: '' } })");
    await page.settle();
    const box = "$('#hub-settings-voice textarea')";
    const height = () => page.evaluate(`${box}.getBoundingClientRect().height`);
    const two = await height();
    await page.press(box);
    for (let line = 0; line < 6; line += 1) await page.key("Enter", { modifiers: 1 });
    const four = await height();
    assert.ok(four > two && await page.evaluate(`${box}.scrollHeight > ${box}.clientHeight`));
    await page.type("Pickle");
    await page.key("Enter", { text: "\r" });
    await answered(page);
    assert.match(await page.evaluate("settings.value.app.sttVocabulary"), /Pickle/);
    await page.press("[...document.querySelectorAll('#hub-settings-voice [role=combobox]')][1]");
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hb-menu-row')].map((node) => node.textContent).slice(1)"), ["\ud55c\uad6d\uc5b4", "English", "\u65e5\u672c\u8a9e", "\u4e2d\u6587"]);
  });

  // parity: P10-087
  check("settings: two choices stack at a large text size", { ...SETTINGS, scale: "1.3" }, async (page) => {
    const [one, other] = await page.evaluate("[box('.hs-dispatch [role=radio]'), box('.hs-dispatch [role=radio]', 1)]");
    assert.ok(other.y >= one.bottom);
  }, { size: [1020, 760] });
  for (const [width, isUnder] of [[600, false], [340, true]]) {
    // parity: P10-053
    check(`settings: the name's buttons ${isUnder ? "move under" : "stand beside"} the field at ${width}`, { scene: "name", state: "edited", lang: "en" }, async (page) => {
      const [field, buttons] = await page.evaluate("[box('.hs-name-field'), box('.hs-name-commit')]");
      assert.ok(field.width >= 160 && field.width <= 320.5, String(field.width));
      assert.equal(buttons.y >= field.bottom, isUnder);
    }, { size: [width, 240] });
  }

  // parity: P10-017
  check("settings: the login switch of a first-run list", { scene: "login", lang: "en" }, async (page) => {
    assert.deepEqual(await page.evaluate("[$('.hs-login-checklist [role=switch]').getAttribute('aria-checked'), css('.hs-login-checklist > div > span', 'font-size'), css('.hs-login-checklist .hb-caption', 'font-size'), Boolean($('.hs-inline-link'))]"), ["true", "13px", "12px", true]);
  });
};
