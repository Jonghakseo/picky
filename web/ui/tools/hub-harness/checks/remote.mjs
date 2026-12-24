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

  // parity: P10-134, P10-135, P10-136, P10-137, P10-141, P10-143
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
    await page.pick(control("How your phone connects", "combobox"), "Tailscale Serve");
    await page.settle();
    assert.deepEqual(await page.evaluate(`[row('Tunnel address'), ${control("Connect on trusted networks without confirming", "switch")}.disabled]`), [null, false]);
    await set(page, "{ tailscale: { setup: 'connected', name: 'mac.tail.ts.net', isServing: false, isBusy: false, canOpenApp: true, error: 'serve: not allowed' } }");
    assert.ok(await page.evaluate("document.body.textContent.includes('serve: not allowed')"));
    await page.press("row('Share on your tailnet').querySelector('button')");
    assert.deepEqual(await page.evaluate("asked('tailscale.serve')"), [[true]]);
  });

  // parity: P10-148, P10-149, P10-150, P10-151, P10-153, P10-154, P10-155
  check("remote access: pairing goes from the code to the question in one sheet", REMOTE, async (page) => {
    await page.press("$('#hub-remote-pair')");
    await page.until("the sheet stands still", "document.querySelector('.hr-qr')?.getBoundingClientRect().width === 176");
    assert.deepEqual(await page.evaluate("[asked('pairing.start').length, $('.hr-code strong').textContent, box('.hr-qr').width, css('.hr-qr', 'background-color'), $('.hr-countdown time').textContent.length]"), [1, "ABCD-2345", 176, "rgb(255, 255, 255)", 4]);
    await set(page, "{ pairing: { kind: 'approval', request: { deviceName: 'Phone', browser: 'Safari', ip: '100.1.2.3', ingress: 'cloudflare', confirmCode: '42', isContested: true } } }");
    assert.deepEqual(await page.evaluate("[$('.hr-question').textContent, $('.hr-number strong').textContent, Boolean($('.hb-dialog .hb-inline'))]"), ["Connect this device?", "42", true]);
    // A Return pressed by habit lets nobody in.
    await page.evaluate("$('.hb-dialog').focus()");
    await page.key("Enter", { text: "\r" });
    assert.deepEqual(await page.evaluate("asked('pairing.decide')"), []);
    await page.press(dialogButton("Connect"));
    await page.settle();
    assert.deepEqual(await page.evaluate("[asked('pairing.decide'), remote.value.pairing.kind]"), [[[true]], "connecting"]);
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

  // parity: P10-160, P10-161, P10-164, P10-167, P10-168
  check("remote access: Telegram is asked about each time, and its token is not shown again", REMOTE, async (page) => {
    const isOn = () => page.evaluate("settings.value.app.remoteAccess.telegram.enabled");
    assert.equal(await page.evaluate("row('Where Pickle notifications go')"), null);
    await page.press(control("Telegram", "switch"));
    assert.deepEqual([await isOn(), await page.evaluate("$('.hb-dialog').offsetWidth")], [false, 460]);
    await page.press(dialogButton("Turn on"));
    await gone(page);
    assert.equal(await isOn(), true);
    assert.equal(await page.evaluate("Boolean(row('Where Pickle notifications go'))"), true);
    await page.press("row('Bot token').querySelector('input')");
    await page.type("nonsense");
    await page.key("Enter", { text: "\r" });
    await page.settle();
    assert.deepEqual(await page.evaluate("[asked('telegram.saveToken').length, document.body.textContent.includes(\"That isn't a bot token.\")]"), [0, true]);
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
};
