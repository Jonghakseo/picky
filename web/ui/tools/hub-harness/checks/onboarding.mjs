/** First-run setup in the window. Which step comes when is client-core's (`fold/onboarding-steps.test.ts`); the words behind it are in src/hub/onboarding/onboarding.test.ts. */
import assert from "node:assert/strict";

const at = (stage, more = {}) => ({ scene: "hub", lang: "en", platform: "windows", stage, ...more });
const button = (text) => `[...document.querySelectorAll('.ob button')].find((node) => node.textContent === ${JSON.stringify(text)})`;
const change = async (page, code) => {
  await page.evaluate(code);
  await page.settle();
};
const text = (page) => page.evaluate("$('.ob').innerText");
const has = async (page, ...words) => { const said = await text(page); for (const word of words) assert.ok(said.includes(word), `"${word}" in:\n${said}`); };
const lacks = async (page, ...words) => { const said = await text(page); for (const word of words) assert.ok(!said.includes(word), `no "${word}" in:\n${said}`); };

export default (check) => {
  // parity: P26-050
  check("onboarding: steps on top, a short step centered in its column, the foot below", at("account"), async (page) => {
    const boxes = await page.evaluate("[box('.ob-stepper').y, parseFloat(css('.ob-stepper', 'padding-top')), box('.ob-column').width, css('.ob-column', 'row-gap'), box('.ob-footer').bottom, innerHeight]");
    assert.deepEqual(boxes, [0, 28, 560, "20px", 760, 760]);
    const off = await page.evaluate("(() => { const area = box('.ob-scroll'); const column = box('.ob-column'); return Math.abs(column.y - area.y - (area.bottom - column.bottom)); })()");
    assert.ok(off <= 1, `${off} points off the middle`);
    await page.size(760, 560);
    await page.settle();
    assert.equal(await page.evaluate("box('.ob-column').width"), 560);
    await change(page, "$('.ob').style.width = '300px'");
    assert.equal(await page.evaluate("box('.ob-column').width"), 280);
  });
  check("onboarding: large text widens the column by a quarter at most, and a long step scrolls from its top", at("practice", { scale: "1.4" }), async (page) => {
    await page.size(1400, 400);
    await page.settle();
    assert.deepEqual(await page.evaluate("[box('.ob-column').width, $('.ob-scroll').scrollHeight > $('.ob-scroll').clientHeight, box('.ob-column').y >= box('.ob-scroll').y, box('.ob-marker').width.toFixed(1)]"), [1100, true, true, "33.6"]);
  });

  // parity: P26-051
  check("onboarding: the marks of the steps", at("failed"), async (page) => {
    const marks = "[...document.querySelectorAll('.ob-stepper > li')].map((node) => [node.dataset.state, node.querySelector('.ob-marker').textContent, Boolean(node.querySelector('.ob-marker svg')), node.lastChild.textContent])";
    assert.deepEqual(await page.evaluate(marks), [["done", "", true, "Connect AI"], ["done", "", true, "Windows permissions"], ["attention", "", true, "First request"]]);
    assert.deepEqual(await page.evaluate("[box('.ob-marker').width, box('.ob-marker').height, css('.ob-marker', 'background-color', 2), css('.ob-marker', 'border-color', 2) === css('.ob [data-tone=danger]', 'color'), getComputedStyle($('.ob-stepper > li'), '::after').width]"), [24, 24, "rgba(0, 0, 0, 0)", true, "28px"]);
    await change(page, "onboarding.set(onboarding.stages.permissions)");
    assert.deepEqual(await page.evaluate(marks), [["done", "", true, "Connect AI"], ["active", "2", false, "Windows permissions"], ["pending", "3", false, "First request"]]);
    assert.deepEqual(await page.evaluate("[css('.ob-marker', 'background-color', 1) !== 'rgba(0, 0, 0, 0)', css('.ob-marker', 'background-color', 2), css('.ob-marker', 'border-width', 2)]"), [true, "rgba(0, 0, 0, 0)", "1px"]);
  });

  // parity: P26-052
  check("onboarding: a screen reader hears the steps, the headings, and not the drawing", at("practice"), async (page) => {
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.ob-stepper > li')].map((node) => node.getAttribute('aria-label'))"), ["Step 1, Connect AI, done", "Step 2, Windows permissions, done", "Step 3, First request, in progress"]);
    assert.deepEqual(await page.evaluate("[[...document.querySelectorAll('.ob :is(h1, h2)')].map((node) => node.textContent), $('.ob-sample').getAttribute('aria-hidden'), [...document.querySelectorAll('.ob svg')].filter((node) => !node.closest('[aria-hidden=true]')).length]"), [["Make a request with Quick Input"], "true", 0]);
  });

  // parity: P26-053
  check("onboarding: help and settings stay reachable from every step", at("account"), async (page) => {
    for (const stage of ["account", "permissions", "ready", "practice", "failed", "reply", "unsaved"]) {
      await change(page, `onboarding.set(onboarding.stages.${stage})`);
      await page.press(button("Help"));
      await page.press(`[...document.querySelectorAll('.ob-footer button')].find((node) => node.textContent === 'Settings')`);
    }
    assert.deepEqual(await page.evaluate("[asked('openHelp').length, asked('openSettings').length]"), [7, 7]);
  });

  // parity: P26-054, P26-056
  check("onboarding: the foot says whether the progress is saved", at("ready"), async (page) => {
    await has(page, "Your setup progress is saved.");
    await change(page, "onboarding.set({ saveFailed: true })");
    await has(page, "Couldn't save your setup progress.");
    await lacks(page, "Your setup progress is saved.");
    await page.press("$('.ob-footer .ob-saved button')");
    await change(page, "onboarding.set(onboarding.stages.unsaved)");
    await has(page, "Couldn't save your setup\n");
    await page.press("$('.ob-column button')");
    await page.press(button("Continue without saving"));
    assert.deepEqual(await page.evaluate("[asked('retrySave').length, asked('continueUnsaved').length]"), [2, 1]);
  });

  // parity: P26-058
  check("onboarding: only a repair can be put off from the foot", at("permissions"), async (page) => {
    assert.equal(await page.evaluate(`${button("Continue later")} ?? null`), null);
    await change(page, "onboarding.set({ isRepairing: true })");
    assert.equal(await page.evaluate("$('.ob-stepper > li:last-child').dataset.state"), "done");
    await page.press(button("Continue later"));
    assert.equal(await page.evaluate("asked('continueLater').length"), 1);
  });

  // parity: P26-060
  check("onboarding: every text can be selected and grows with the app's", at("account"), async (page) => {
    const unselectable = "[...document.querySelectorAll('.ob *')].filter((node) => !node.closest('button, svg, [aria-hidden=true]') && [...node.childNodes].some((child) => child.nodeType === 3 && child.data.trim() !== '') && getComputedStyle(node).userSelect !== 'text').map((node) => node.textContent)";
    const sizes = "[...document.querySelectorAll('.ob :is(h1, p, strong, button, li > span)')].map((node) => parseFloat(getComputedStyle(node).fontSize))";
    for (const stage of ["account", "permissions", "ready", "practice", "failed", "reply", "unsaved"]) {
      await change(page, `onboarding.set(onboarding.stages.${stage})`);
      assert.deepEqual(await page.evaluate(unselectable), [], stage);
      const before = await page.evaluate(sizes);
      await change(page, "document.documentElement.style.setProperty('--hud-font-scale', '1.5')");
      const after = await page.evaluate(sizes);
      assert.deepEqual(after.map((size, index) => Math.round(100 * size / before[index])), before.map(() => 150), stage);
      await change(page, "document.documentElement.style.setProperty('--hud-font-scale', '1')");
    }
  });

  // parity: P26-061, P26-062, P26-064
  check("onboarding: two accounts, each connected, at work, or with its button", at("account"), async (page) => {
    await has(page, "Start your first task with Picky", "You sign in to that service in your browser. Your requests and any screen you include are sent to the AI service you connect.");
    await lacks(page, "Google AI Ultra");
    const rows = "[...document.querySelectorAll('.ob-provider')].map((node) => [node.querySelector('button')?.textContent ?? null, Boolean(node.querySelector('.hb-spinner')), node.querySelector('.ob-status')?.textContent ?? null, node.querySelector('.ob-failure')?.textContent ?? null])";
    assert.deepEqual(await page.evaluate(rows), [["Connect", false, null, null], ["Connect", false, null, null]]);
    assert.equal(await page.evaluate("box('.ob-provider button').width"), 88);
    await change(page, "onboarding.account('openai-codex', { status: { kind: 'configured' } }); onboarding.account('anthropic', { status: { kind: 'failed', message: 'Sign-in timed out.' } })");
    assert.deepEqual(await page.evaluate(rows), [[null, false, "Connected", null], ["Connect", false, null, "Sign-in timed out."]]);
    assert.deepEqual(await page.evaluate("[css('.ob-status', 'color') === css('.ob-marker', 'color'), css('.ob-failure', 'color')]"), [false, "rgb(204, 35, 41)"]);
    await page.press("$('.ob-provider button')");
    assert.deepEqual(await page.evaluate("asked('signIn')"), [["anthropic", "browser"]]);
    for (const kind of ["checking", "signingOut"]) {
      await change(page, `onboarding.account('anthropic', { status: { kind: '${kind}' } })`);
      assert.deepEqual((await page.evaluate(rows))[1], [null, true, null, null]);
    }
  });

  // parity: P26-063
  check("onboarding: no account and an account without a model never look the same", at("account"), async (page) => {
    const line = "[$('.ob-column .ob-progress, .ob-column .hb-inline')?.textContent ?? null, Boolean($('.ob-progress .hb-spinner')), $('.hb-inline')?.className ?? null]";
    assert.deepEqual(await page.evaluate(line), [null, false, null]);
    await change(page, "onboarding.set({ model: { kind: 'checking' } })");
    assert.deepEqual(await page.evaluate(line), ["Checking your connection.", true, null]);
    await change(page, "onboarding.set({ model: { kind: 'missing' } }); onboarding.account('anthropic', { status: { kind: 'configured' } })");
    assert.deepEqual(await page.evaluate(line), ["Your account is connected, but no usable model was found.Check again", false, "hb-inline hb-inline-warning"]);
    await page.press(button("Check again"));
    await change(page, "onboarding.set({ model: { kind: 'failed', message: 'Pi did not start.' } })");
    assert.deepEqual(await page.evaluate(line), ["Couldn't check the available models. Pi did not start.Check again", false, "hb-inline hb-inline-error"]);
    await page.press(button("Check again"));
    await change(page, "onboarding.set({ model: { kind: 'ready' } })");
    assert.deepEqual(await page.evaluate(line), [null, false, null]);
    assert.equal(await page.evaluate("asked('checkModels').length"), 2);
  });

  // parity: P26-065, P26-066, P26-069
  check("onboarding: while the browser signs in, the other account waits", at("account"), async (page) => {
    await change(page, "onboarding.account('anthropic', { status: { kind: 'signingIn', method: 'browser' } })");
    await has(page, "Finish sign-in in your browser", "Signing in", "You can choose this after you finish or cancel the Claude account connection.");
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.ob-row')].map((node) => [getComputedStyle(node).opacity, node.querySelector('button')?.disabled ?? null])"), [["0.55", true], ["1", null]]);
    await page.press(button("Reopen sign-in page"));
    await page.press(button("Cancel"));
    assert.deepEqual(await page.evaluate("[asked('reopenSignIn'), asked('cancelSignIn')]"), [[["anthropic"]], [["anthropic"]]]);
    await change(page, "onboarding.account('anthropic', {}); onboarding.account('google-ai-ultra', { status: { kind: 'signingIn', method: 'browser' } })");
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.ob-row strong')].map((node) => node.textContent)"), ["ChatGPT account", "Claude account", "Google AI Ultra"]);
  });

  // parity: P26-067, P26-068
  check("onboarding: a sign-in with a code shows it, and opens its page only when asked", at("account"), async (page) => {
    await page.press(button("Sign in to ChatGPT with a code"));
    await change(page, "onboarding.account('openai-codex', { status: { kind: 'signingIn', method: 'deviceCode' } })");
    assert.deepEqual(await page.evaluate(`[$('.ob-code'), ${button("Open sign-in page")}.disabled]`), [null, true]);
    await change(page, "onboarding.account('openai-codex', { status: { kind: 'signingIn', method: 'deviceCode', code: { userCode: 'ABCD-1234', url: 'https://auth.openai.com/codex/device' } } })");
    await has(page, "Enter the code to sign in", "https://auth.openai.com/codex/device");
    assert.deepEqual(await page.evaluate("[$('.ob-code strong').textContent, $('.ob-code strong').getAttribute('aria-label'), css('.ob-code strong', 'font-size'), css('.ob-code strong', 'font-weight'), css('.ob-code strong', 'font-family').includes('D2Coding')]"), ["ABCD-1234", "Sign-in code ABCD-1234", "20px", "600", true]);
    assert.deepEqual(await page.evaluate("asked('openUrl')"), []);
    await page.press(button("Copy code"));
    await page.settle();
    await has(page, "Copied");
    await page.press(button("Open sign-in page"));
    await page.press(button("Cancel"));
    assert.deepEqual(await page.evaluate("[asked('signIn'), asked('copyCode'), asked('openUrl'), asked('cancelSignIn')]"), [[["openai-codex", "deviceCode"]], [["ABCD-1234"]], [["https://auth.openai.com/codex/device"]], [["openai-codex"]]]);
    await change(page, "onboarding.account('openai-codex', { status: { kind: 'configured' } })");
    await lacks(page, "Sign in to ChatGPT with a code");
  });

  // parity: P26-070
  check("onboarding: without an account there are two offers to read and a way back", at("account"), async (page) => {
    await page.press(button("I don't have a supported account"));
    await page.settle();
    await has(page, "You need an account to connect", "return to this step from Picky in the notification area of the taskbar");
    await page.evaluate("document.querySelectorAll('.ob-row button').forEach((node) => node.click())");
    await page.press(button("Continue later"));
    await page.press(button("Back to account connection"));
    await page.settle();
    await has(page, "Start your first task with Picky");
    assert.deepEqual(await page.evaluate("[asked('openUrl'), asked('continueLater').length]"), [[["https://chatgpt.com/pricing"], ["https://claude.com/pricing"]], 1]);
  });

  // parity: P26-073, P26-074
  check("onboarding: permissions are counted, and one button leads", at("permissions"), async (page) => {
    const rows = (...granted) => `onboarding.set({ permissions: ["microphone", "accessibility", "screenRecording", "browserContent"].map((target, index) => ({ target, isGranted: ${JSON.stringify(granted)}[index] })) })`;
    const faces = "[...document.querySelectorAll('.ob-row')].map((node) => node.querySelector('button') ? /primary|secondary/.exec(node.querySelector('button').className)[0] : node.querySelector('.ob-status').textContent)";
    await change(page, rows(true, false, true, false));
    await has(page, "2 of 4 permissions allowed", "Allow 2 more to continue.");
    assert.deepEqual(await page.evaluate(faces), ["Granted", "primary", "Granted", "secondary"]);
    assert.deepEqual(await page.evaluate(`[${button("Continue")}.disabled, ${button("Continue")}.getBoundingClientRect().width, parseFloat(getComputedStyle($('.ob-row button')).minWidth)]`), [true, 88, 112]);
    await page.press("$('.ob-row button')");
    await change(page, rows(true, true, true, true));
    await has(page, "4 of 4 permissions allowed", "All required permissions are allowed.");
    await page.press(button("Continue"));
    assert.deepEqual(await page.evaluate("[asked('requestPermission'), asked('confirmPermissions').length]"), [[["accessibility"]], 1]);
  });
  check("onboarding: Windows asks for the microphone alone and names its own settings", at("permissions"), async (page) => {
    await has(page, "Allow the microphone", "0 of 1 permissions allowed", "Open Windows Settings");
    await change(page, "onboarding.set({ permissions: [{ target: 'microphone', isGranted: false, isBusy: true }] })");
    assert.deepEqual(await page.evaluate("[$('.ob-row button').disabled, Boolean($('.ob-row button .hb-spinner'))]"), [true, true]);
  });

  // parity: P26-078
  check("onboarding: ready names what is there and offers the first request", at("ready"), async (page) => {
    await has(page, "You're all set", "Claude connected. The model to use is confirmed.", "Everything Picky needs is allowed (1).");
    await change(page, "onboarding.account('anthropic', { status: { kind: 'configured' }, accounts: [{ id: 'a', isActive: true, isImportedFromPi: true }] })");
    await has(page, "Claude (sign-in taken from Pi CLI) connected.");
    assert.equal(await page.evaluate("$('.hs-login-checklist')"), null);
    await change(page, "onboarding.set({ loginItem: { isOn: false, needsApproval: false } })");
    await page.press("$('.hs-login-checklist [role=switch]')");
    await page.press(button("Open sample page"));
    await page.press(button("Start using Picky"));
    assert.deepEqual(await page.evaluate("[asked('setLoginItem'), asked('openSample'), asked('finish').length]"), [[[true]], [[false]], 1]);
    await change(page, "onboarding.set({ sampleFailed: true })");
    assert.equal(await page.evaluate("$('.ob [role=alert]').textContent"), "Couldn't open the sample page. Check your default browser and try again.");
  });

  // parity: P26-081
  check("onboarding: the practice takes two columns where they fit", at("practice"), async (page) => {
    const columns = "[box('.ob-practice-steps'), box('.ob-practice-page')].map(({ x, y, width }) => [Math.round(x), Math.round(y), width])";
    const [left, right] = await page.evaluate(columns);
    assert.deepEqual([left[2], right[2], right[0] - left[0] - left[2], right[1] - left[1]], [290, 480, 40, 0]);
    await page.size(860, 760);
    await page.settle();
    const [above, below] = await page.evaluate(columns);
    // Under each other they are taller than the window: a scroll bar that takes room, as on Windows, takes it from them.
    const bar = await page.evaluate("$('.ob-scroll').offsetWidth - $('.ob-scroll').clientWidth");
    assert.deepEqual([above[2], below[2], below[0] - above[0], below[1] > above[1]], [800 - bar, 800 - bar, 0, true]);
  });

  // parity: P19-095, P26-082
  check("onboarding: the steps name the user's shortcut and follow a change", at("practice"), async (page) => {
    const steps = "[...document.querySelectorAll('.ob-practice ol > li')].map((node) => node.textContent)";
    assert.deepEqual(await page.evaluate(steps), ["1Use the Ctrl twice shortcut to open Quick Input. You can change the shortcut in Settings.", "2The screen outlined in blue will be included with this request.", "3Check the request, then press Enter to send."]);
    await change(page, "onboarding.quickInput.value = { kind: 'modifierCombo', modifiers: 262144 + 524288, keyCode: 49 }");
    assert.equal((await page.evaluate(steps))[0], "1Use the Ctrl + Alt + Space shortcut to open Quick Input. You can change the shortcut in Settings.");
  });

  // parity: P19-094, P26-083, P26-084
  check("onboarding: the example can be copied, the page is only a drawing", at("practice"), async (page) => {
    await has(page, "Summarize this page in three lines.");
    await page.press(button("Copy example"));
    await page.settle();
    assert.equal(await page.evaluate(`Boolean(${button("Copied")})`), true);
    assert.deepEqual(await page.evaluate("harness.calls.map(([name]) => name).filter((name) => !name.startsWith('limits.'))"), ["copyExample"]);
    assert.deepEqual(await page.evaluate("[asked('copyExample'), document.querySelectorAll('.ob-sample i').length, $('.ob-sample header span').textContent, $('.ob-sample strong').textContent, document.querySelectorAll('.ob-sample p').length, document.querySelectorAll('.ob-sample :is(button, a, input)').length]"), [[["Summarize this page in three lines."]], 3, "Sample page", "Seoul 4-day trip notes", 4, 0]);
    // One point on each side of the edge.
    assert.equal((await page.evaluate("css('.ob-sample', 'box-shadow')")).match(/0px 0px 0px 1px/g).length, 2);
  });

  // parity: P26-085
  check("onboarding: the request's way is told line by line", at("practice"), async (page) => {
    const line = "$('.ob-practice .ob-progress')?.textContent ?? null";
    assert.equal(await page.evaluate(line), null);
    for (const [kind, said] of [["preparing", "Preparing your request."], ["sending", "Sending your request."], ["waitingForReply", "Waiting for the reply. It's saved to the conversation when it arrives."]]) {
      await change(page, `onboarding.set({ request: { kind: '${kind}' } })`);
      assert.equal(await page.evaluate(line), said);
    }
  });

  // parity: P26-087
  check("onboarding: a request that failed says why and how to go on", at("failed"), async (page) => {
    await has(page, "Couldn't confirm the first reply", "What we found", "Sign in to Claude again.", "Nothing is resent automatically.");
    await page.press(button("Try again"));
    await page.press(button("Check account status"));
    await page.press(button("Skip practice and start using Picky"));
    assert.deepEqual(await page.evaluate("[asked('openSample'), asked('openSettings').length, asked('finish').length]"), [[[true]], 1, 1]);
    await change(page, "onboarding.set({ request: { kind: 'failed', message: ' ' } })");
    await has(page, "The cause couldn't be determined.");
    await lacks(page, "What we found");
  });

  // parity: P26-090, P26-091
  check("onboarding: the first reply, twelve lines of it", at("reply"), async (page) => {
    await has(page, "Your first reply is here", "Day 1 is Seongsu");
    await change(page, "onboarding.set({ firstReply: Array.from({ length: 30 }, (_, index) => 'Line ' + index).join('\\n') })");
    assert.equal(await page.evaluate("Math.round($('.ob-reply-text').clientHeight / parseFloat(css('.ob-reply-text', 'line-height')))"), 12);
    assert.equal(await page.evaluate("css('.ob-reply-text', 'user-select')"), "text");
    await page.press(button("View in conversation"));
    await page.press(button("Finish setup"));
    assert.deepEqual(await page.evaluate("[asked('openConversation').length, asked('finish').length]"), [1, 1]);
    await change(page, "onboarding.set({ firstReply: undefined })");
    await has(page, "You can see the first reply again in the conversation.");
  });
};
