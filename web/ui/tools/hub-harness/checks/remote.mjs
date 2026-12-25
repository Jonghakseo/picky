/** The Remote access page. */
import assert from "node:assert/strict";

const REMOTE = { scene: "hub", page: "remote", lang: "en" };
const control = (title, role) => `row(${JSON.stringify(title)}).querySelector('[role=${role}]')`;
const button = (title, text) => `[...row(${JSON.stringify(title)}).querySelectorAll('button')].find((node) => node.textContent === ${JSON.stringify(text)})`;
const dialogButton = (text) => `[...document.querySelectorAll('.hb-dialog button')].find((node) => node.textContent === ${JSON.stringify(text)})`;
const gone = (page) => page.until("the dialog has left", "!document.querySelector('.hb-dialog')");
const set = (page, part) => page.evaluate(`changeRemote(${part})`).then(() => page.settle());
const setTelegram = (page, part) => set(page, `{ telegram: { ...remote.value.telegram, ...${part} } }`);

export default (check) => {
  // parity: P10-124, P10-126, P10-128, P10-131, P10-133
  check("remote access: order, the web switch dims what needs it, and tools are looked for again", REMOTE, async (page) => {
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hb-subsection-title')].map((node) => node.textContent)"), ["Web", "This Mac", "From other devices", "Paired devices", "Messengers", "Recent activity"]);
    await page.evaluate("dispatchEvent(new Event('focus'))");
    assert.equal(await page.evaluate("asked('recheckTools').length"), 2);
    await page.press("[...document.querySelectorAll('button')].find((node) => node.textContent === 'Open in browser')");
    assert.equal(await page.evaluate("asked('openInBrowser').length"), 1);
    await page.press(control("Use the web app", "switch"));
    await page.settle();
    assert.deepEqual(await page.evaluate("[document.querySelectorAll('.hr-off[inert]').length, css('.hr-off', 'opacity'), Boolean(row('How your phone connects').closest('[inert]'))]"), [2, "0.45", false]);
  });

  // parity: P10-134, P10-135, P10-136, P10-137, P10-141, P10-143, P19-218, P19-219, P19-226
  check("remote access: the entrance decides the rows, and a bad address stays to be corrected", REMOTE, async (page) => {
    const field = "row('Tunnel address').querySelector('input')";
    await page.press(field);
    await page.evaluate("document.activeElement.select()");
    await page.type("http://x.example.com");
    await page.key("Enter", { text: "\r" });
    assert.deepEqual(await page.evaluate(`[asked('change').length, ${field}.getAttribute('aria-invalid'), document.body.textContent.includes('Enter an address that starts with https.')]`), [0, "true", true]);
    await page.evaluate("document.activeElement.select()");
    await page.type("https://x.example.com");
    await page.evaluate("document.activeElement.blur()");
    await page.settle();
    assert.deepEqual(await page.evaluate("[asked('change'), document.body.textContent.includes('Saved the address.')]"), [[[[{ path: ["cloudflareURL"], value: "https://x.example.com" }]]], true]);
    assert.equal(await page.evaluate(`${control("Connect on trusted networks without confirming", "switch")}.disabled`), true);
    await page.press(control("How your phone connects", "combobox"));
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hb-menu-row')].map((node) => node.textContent).sort()"), ["Cloudflare Tunnel", "Off", "Tailscale Serve"]);
    await page.key("Escape");
    const mode = "[...document.querySelectorAll('#hub-page-remote [role=combobox]')].find((node) => ['Temporary address', 'My domain'].includes(node.textContent))";
    await page.press(mode);
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hb-menu-row')].map((node) => [node.textContent, node.getAttribute('aria-selected')])"), [["Temporary address", "false"], ["My domain", "true"]]);
    await page.key("Escape");
    await page.pick(control("How your phone connects", "combobox"), "Tailscale Serve");
    await page.settle();
    assert.deepEqual(await page.evaluate(`[row('Tunnel address'), ${control("Connect on trusted networks without confirming", "switch")}.disabled]`), [null, false]);
    await set(page, "{ tailscale: { setup: 'connected', name: 'mac.tail.ts.net', isServing: false, isBusy: false, canOpenApp: true, error: 'serve: not allowed' } }");
    assert.ok(await page.evaluate("document.body.textContent.includes('serve: not allowed')"));
    await page.press("row('Share on your tailnet').querySelector('button')");
    assert.deepEqual(await page.evaluate("asked('tailscale.serve')"), [[true]]);
  });

  // parity: P10-148, P10-149, P10-150, P10-151, P10-153, P10-154, P10-155, P24-068, P24-070
  check("remote access: pairing goes from the code to the question in one sheet", REMOTE, async (page) => {
    await page.press("$('#hub-remote-pair')");
    await page.until("the sheet stands still", "document.querySelector('.hr-qr')?.getBoundingClientRect().width === 176");
    assert.deepEqual(await page.evaluate("[asked('pairing.start').length, $('.hr-code strong').textContent, box('.hr-qr').width, css('.hr-qr', 'background-color'), $('.hr-countdown time').textContent.length]"), [1, "ABCD-2345", 176, "rgb(255, 255, 255)", 4]);
    const drawn = await page.evaluate("(() => { const code = $('.hr-qr'); return { crisp: code.getAttribute('shape-rendering'), isVector: code.tagName, cells: code.viewBox.baseVal.width === code.viewBox.baseVal.height, quiet: code.viewBox.baseVal.x }; })()");
    assert.deepEqual(drawn, { crisp: "crispEdges", isVector: "svg", cells: true, quiet: -1 });
    await set(page, "{ pairing: { kind: 'approval', request: { requestId: 'request-1', deviceName: 'Phone', browser: 'Safari', ip: '100.1.2.3', ingress: 'cloudflare', confirmCode: '42', isContested: true } } }");
    assert.deepEqual(await page.evaluate("[$('.hr-question').textContent, $('.hr-number strong').textContent, Boolean($('.hb-dialog .hb-inline'))]"), ["Connect this device?", "42", true]);
    // A Return pressed by habit lets nobody in.
    await page.evaluate("$('.hb-dialog').focus()");
    await page.key("Enter", { text: "\r" });
    assert.deepEqual(await page.evaluate("asked('pairing.decide')"), []);
    await page.press(dialogButton("Connect"));
    await page.settle();
    assert.deepEqual(await page.evaluate("[asked('pairing.decide'), remote.value.pairing.kind]"), [[["request-1", true]], "connecting"]);
    await set(page, "{ pairing: { kind: 'waiting', session: { code: 'WXYZ6789', expiresAt: Date.now() + 1000 } }, pairingNotice: 'rejected' }");
    assert.deepEqual(await page.evaluate("[$('.hr-code strong').textContent, document.querySelectorAll('.hb-dialog .hb-inline').length]"), ["WXYZ-6789", 2]);
    await page.key("Escape");
    await gone(page);
    assert.equal(await page.evaluate("asked('pairing.close').length"), 1);
  });

  // parity: P10-145, P10-147, P10-156, P10-157
  check("remote access: a device is removed after a question, and a lock is lifted without one", REMOTE, async (page) => {
    await page.press("$('.hb-device button')");
    assert.match(await page.evaluate("$('.hb-dialog h2').textContent"), /iPhone/);
    await page.press(dialogButton("Revoke"));
    await page.settle();
    assert.deepEqual(await page.evaluate("[asked('revokeDevice'), document.querySelectorAll('.hb-device').length]"), [[["device-1"]], 1]);
    await gone(page);
    await set(page, "{ lock: { isLocked: true, at: Date.now(), by: 'iPad', isUnsaved: false } }");
    const release = "[...document.querySelectorAll('.hr-lock button')].find((node) => node.textContent === 'Turn back on')";
    assert.ok(await page.evaluate("box('.hr-lock').y < box('.hb-settings-card').y"));
    await page.press(release);
    await page.settle();
    assert.deepEqual(await page.evaluate("[asked('releaseLock').length, Boolean($('.hr-lock .hb-spinner')), $('.hb-dialog')]"), [1, true, null]);
  });

  // parity: P10-160, P10-161, P10-164, P10-167, P10-168, P19-224
  check("remote access: Telegram is asked about each time, and its token is not shown again", REMOTE, async (page) => {
    const isOn = () => page.evaluate("settings.value.app.remoteAccess.telegram.enabled");
    assert.equal(await page.evaluate("row('Where Pickle notifications go')"), null);
    await page.press(control("Telegram", "switch"));
    assert.deepEqual([await isOn(), await page.evaluate("$('.hb-dialog').offsetWidth")], [false, 460]);
    await page.press(dialogButton("Turn on"));
    await gone(page);
    assert.equal(await isOn(), true);
    assert.equal(await page.evaluate("Boolean(row('Where Pickle notifications go'))"), true);
    await page.press(control("Where Pickle notifications go", "combobox"));
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hb-menu-row')].map((node) => node.textContent)"), ["Both", "Phone app", "Telegram"]);
    await page.key("Escape");
    await page.press("row('Bot token').querySelector('input')");
    await page.type("nonsense");
    await page.key("Enter", { text: "\r" });
    await page.settle();
    assert.deepEqual(await page.evaluate("[asked('telegram.saveToken').length, document.body.textContent.includes(\"That isn't a bot token.\")]"), [1, true]);
    await page.evaluate("document.activeElement.select()");
    await page.type(`123456789:${"A".repeat(35)}`);
    await page.press(button("Bot token", "Save"));
    await page.settle();
    assert.equal(await page.evaluate("row('Bot token').querySelector('input')"), null);
    await page.press(control("Telegram notifications", "switch"));
    await page.settle();
    assert.equal(await page.evaluate(`${control("Also while using the Mac", "switch")}.disabled`), true);
    await page.press(control("Telegram", "switch"));
    assert.deepEqual([await isOn(), await page.evaluate("$('.hb-dialog')")], [false, null]);
  });

  // parity: P10-169
  check("remote access: a command's question waits for the open dialog and is answered once", REMOTE, async (page) => {
    await page.press("$('.hb-device button')");
    await setTelegram(page, "{ confirmation: { id: 7, kind: 'replaceBot' } }");
    assert.deepEqual(await page.evaluate("[$('.hb-dialog h2').textContent.includes('iPhone'), document.body.textContent.includes('Picky is waiting for you to confirm Telegram.')]"), [true, true]);
    await page.key("Escape");
    await page.until("the question is up", "document.querySelector('.hb-dialog h2')?.textContent === 'Replace the Telegram bot?'");
    await page.key("Escape");
    await gone(page);
    await page.settle();
    assert.deepEqual(await page.evaluate("[asked('telegram.answerConfirmation'), $('.hb-dialog')]"), [[[7, false]], null]);
    await setTelegram(page, "{ confirmation: { id: 8, kind: 'turnOn' } }");
    await setTelegram(page, "{ confirmation: undefined }");
    await gone(page);
    assert.equal(await page.evaluate("asked('telegram.answerConfirmation').length"), 1);
  });

  // parity: P10-170, P10-171, P10-172, P10-176
  check("remote access: the log pages back, filters by device, and reloads with a lock", REMOTE, async (page) => {
    await set(page, "{ activity: { entries: entries(0, 40), hasMore: true, isLoading: false } }");
    assert.equal(await page.evaluate("document.querySelectorAll('.hr-activity').length"), 40);
    await page.press("[...document.querySelectorAll('button')].find((node) => node.textContent === 'Show more')");
    assert.equal(await page.evaluate("asked('activity.loadMore').length"), 1);
    await page.pick("$('[role=combobox][aria-label=Device]')", "iPhone");
    await page.settle();
    const before = await page.evaluate("asked('activity.reload').length");
    await set(page, "{ devices: [], lock: { isLocked: true, at: Date.now(), by: 'iPad', isUnsaved: false } }");
    assert.deepEqual(await page.evaluate("[asked('activity.filter'), asked('activity.reload').length]"), [[["device-1"], [null]], before + 1]);
  });

  // parity: P10-127, P10-144, P10-130, P10-132, P10-158, P19-227
  check("remote access: plain switches, speech permission, the local address, a lock not written down", REMOTE, async (page) => {
    await page.press(control("Prevent sleep", "switch"));
    await page.settle();
    await page.press("[...document.querySelectorAll('.hb-row [role=switch]')].find((node) => node.getAttribute('aria-label').includes('Vault'))");
    await page.settle();
    assert.deepEqual(await page.evaluate("asked('change').map(([changes]) => changes[0])"), [{ path: ["keepAwake"], value: false }, { path: ["webVaultAlwaysAllow"], value: true }]);
    assert.deepEqual(await page.evaluate("[$('.hr-address').title, css('.hr-address', 'user-select')]"), ["http://127.0.0.1:17640", "text"]);
    const speech = "row('Dictation permission').querySelector('button')";
    await set(page, "{ speechPermission: 'ask' }");
    await page.press(speech);
    await set(page, "{ speechPermission: 'blocked' }");
    await page.press(speech);
    assert.deepEqual(await page.evaluate("[asked('requestSpeech').length, asked('openSpeechSettings').length]"), [1, 1]);
    const lines = await page.evaluate("document.querySelectorAll('.hb-inline').length");
    await set(page, "{ releaseUnsaved: true }");
    assert.equal(await page.evaluate("document.querySelectorAll('.hb-inline').length"), lines + 1);
  });

  // parity: P10-138, P10-139, P10-140
  check("remote access: a temporary address is hidden once it leads elsewhere", REMOTE, async (page) => {
    await page.evaluate("change({ app: { ...settings.value.app, remoteAccess: { ...settings.value.app.remoteAccess, cloudflareMode: 'quick' } } })");
    const tunnel = (part) => set(page, `{ quickTunnel: { state: { kind: 'running', url: 'https://a.trycloudflare.com' }, isRechecking: false, addressChanged: false, ...${part} } }`);
    const shows = () => page.evaluate("[...document.querySelectorAll('.hr-address')].some((node) => node.textContent.includes('trycloudflare'))");
    await tunnel("{}");
    assert.equal(await shows(), true);
    await tunnel("{ strangerStatus: 530 }");
    assert.equal(await shows(), false);
    assert.ok(await page.evaluate("document.body.textContent.includes('530')"));
    await page.press("[...document.querySelectorAll('button')].find((node) => node.textContent === 'Get a new address')");
    assert.equal(await page.evaluate("asked('quickTunnel.restart').length"), 1);
    await tunnel("{ state: { kind: 'failed', reason: 'no route' } }");
    assert.ok(await page.evaluate("document.body.textContent.includes('no route')"));
    await tunnel("{ addressChanged: true }");
    await page.press("[...document.querySelectorAll('.hb-inline button')].find((node) => node.textContent === 'Close')");
    assert.equal(await page.evaluate("asked('quickTunnel.dismissChange').length"), 1);
  });

  // parity: P10-166
  check("remote access: the Telegram owner is disconnected after a question", REMOTE, async (page) => {
    await page.evaluate("change({ app: { ...settings.value.app, remoteAccess: { ...settings.value.app.remoteAccess, telegram: { ...settings.value.app.remoteAccess.telegram, enabled: true } } } })");
    await setTelegram(page, "{ hasToken: true, status: { state: 'connected', account: { name: 'Picky', username: 'picky_bot' }, owner: { name: 'Minji', username: 'minji' }, candidates: [] } }");
    const disconnect = "row('Connected account').querySelector('button')";
    await page.press(disconnect);
    assert.match(await page.evaluate("$('.hb-dialog h2').textContent"), /@minji/);
    await page.press(dialogButton("Disconnect"));
    assert.equal(await page.evaluate("asked('telegram.disconnectOwner').length"), 1);
    await gone(page);
    await set(page, "{ isHubConnected: false }");
    assert.equal(await page.evaluate(`${disconnect}.disabled`), true);
  });
};
