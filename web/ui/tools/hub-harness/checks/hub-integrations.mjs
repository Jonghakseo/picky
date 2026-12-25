/** The Integrations page on the full fixture (hub-plugins-fixture.ts). */
import assert from "node:assert/strict";

const INTEGRATIONS = { scene: "hub", page: "integrations", state: "full", lang: "en" };
const DIALOG = "document.querySelector('.hb-dialog')";
const button = (text, within = "document") => `[...${within}.querySelectorAll('button')].find((node) => node.textContent === ${JSON.stringify(text)})`;
const dialogButton = (text) => button(text, DIALOG);
const card = (id) => `document.querySelector('[data-connector="${id}"]')`;
const server = (name) => `document.querySelector('[data-server="${name}"]')`;
const text = (page, expression) => page.evaluate(`(${expression})?.textContent ?? null`);
const gone = (page) => page.until("the dialog has left", "!document.querySelector('.hb-dialog')");
const ready = (page) => page.until("both lists are there", `${server("sentry")} && ${card("gmail")}`);
const field = (label) => `[...${DIALOG}.querySelectorAll('input, textarea')].find((node) => node.getAttribute('aria-label') === ${JSON.stringify(label)})`;
const typeInto = async (page, label, value) => { await page.press(field(label)); await page.evaluate("document.activeElement.select()"); await page.type(value); };
const menu = async (page, name, title) => { await still(page, server(name)); await page.press(`${server(name)}.querySelector('.hb-ellipsis button')`); await page.press(`[...document.querySelectorAll('.hb-menu-row')].find((node) => node.textContent === ${JSON.stringify(title)})`); await page.settle(); };
/** Scrolls there first: a scroll that comes after the click closes the menu. */
const still = async (page, expression) => { await page.evaluate(`${expression}.scrollIntoView({ block: 'center' })`); await page.settle(); };
const dialogText = (page, part) => page.until(`the dialog says ${part}`, `${DIALOG}?.textContent.includes(${JSON.stringify(part)})`);

export default (check) => {
  // parity: P11-259, P09-089, P09-110, P09-146, P09-149
  check("integrations: services with their count in two columns, then the servers without Notion's", INTEGRATIONS, async (page) => {
    await ready(page);
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hp-heading')].map((node) => node.textContent)"), ["Services3 connected", "MCP servers3"]);
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[data-connector]')].map((node) => [node.dataset.connector, node.getBoundingClientRect().x])"), [["notion", 220], ["google", 613], ["gmail", 220], ["github", 613]]);
    assert.deepEqual(await page.evaluate("[css('.hi-logo', 'background-color'), document.querySelectorAll('.hi-unlisted button').length, css('.hi-unlisted', 'border-top-style'), [...document.querySelectorAll('[data-server]')].map((node) => node.dataset.server)]"), ["rgb(255, 255, 255)", 0, "dashed", ["github", "linear", "sentry"]]);
    await page.press(button("Open Config File"));
    await page.press(button("Refresh"));
    assert.deepEqual(await page.evaluate("[asked('mcp.openFile'), asked('mcp.list').length]"), [[["/Users/gallery/.pi/agent/mcp.json"]], 2]);
  });

  // parity: P09-089, P09-221
  check("integrations: larger text and a narrow window put the cards in one column", { ...INTEGRATIONS, scale: "1.3" }, async (page) => {
    await ready(page);
    assert.equal(await page.evaluate("new Set([...document.querySelectorAll('[data-connector]')].map((node) => node.getBoundingClientRect().x)).size"), 1);
  }, { size: [760, 700] });

  // parity: P09-088, P09-147
  check("integrations: the last cards show at once while the servers are still starting", { ...INTEGRATIONS, state: "gallery" }, async (page) => {
    assert.deepEqual(await page.evaluate("[document.querySelectorAll('[data-connector]').length, [...document.querySelectorAll('.hb-loading')].map((node) => node.textContent)]"), [4, ["Connecting to MCP servers\u2026"]]);
  });

  // parity: P09-100
  check("integrations: when the services cannot be read the known cards and GitHub's stay", INTEGRATIONS, async (page) => {
    await ready(page);
    await page.evaluate("host.failures['connectors.list'] = { kind: 'failed', detail: 'No daemon.' }; host.connectorsModel.refresh()");
    await page.until("it says so", "document.querySelector('.hi-section > .hb-inline-error')");
    assert.deepEqual(await page.evaluate("[document.querySelector('.hi-section > .hb-inline-error').textContent, document.querySelectorAll('[data-connector]').length]"), ["Couldn't load service status. No daemon.Try again", 4]);
    await page.evaluate("delete host.failures['connectors.list']");
    await page.press(button("Try again"));
    await page.until("it is read", "!document.querySelector('.hi-section > .hb-inline-error')");
  });

  // parity: P09-107, P09-108
  check("integrations: an example fills the conversation's field only once connected", INTEGRATIONS, async (page) => {
    await ready(page);
    assert.deepEqual(await page.evaluate(`[${card("gmail")}.querySelectorAll('button.hi-example').length, getComputedStyle(${card("gmail")}.querySelector('.hi-example')).borderTopStyle, ${card("gmail")}.querySelector('h4').textContent]`), [0, "dashed", "Once connected, you can ask"]);
    await page.press(`${card("notion")}.querySelector('button.hi-example')`);
    assert.deepEqual(await page.evaluate("[asked('integrations.useExample'), harness.navigator.state.value.page]"), [[["Pull out only my action items from last week's meeting notes"]], "conversation"]);
  });

  // parity: P09-101, P09-102, P09-103
  check("integrations: Google asks what to use and says how the data is used before the browser opens", INTEGRATIONS, async (page) => {
    await ready(page);
    await page.press(button("Request access again"));
    const boxes = `[...${DIALOG}.querySelectorAll('[role=checkbox]')].map((node) => node.ariaChecked)`;
    assert.deepEqual(await page.evaluate(`[${DIALOG}.offsetWidth, ${boxes}, asked('connectors.connect').length, ${DIALOG}.querySelector('.hi-box h3').textContent]`), [480, ["true", "true", "false"], 0, "Data use"]);
    await page.press("$('.hb-dialog [role=link]')");
    assert.match(await page.evaluate("asked('connectors.openUrl')[0][0]"), /^https:\/\/developers\.google\.com\/terms/);
    await page.press("document.querySelectorAll('.hb-dialog [role=checkbox]')[0]");
    await page.settle();
    assert.equal(await text(page, "$('.hb-dialog .hp-small')"), "Removing items disconnects Google first, then you sign in again.");
    await page.press("document.querySelectorAll('.hb-dialog [role=checkbox]')[1]");
    await page.settle();
    assert.equal(await page.evaluate(`${dialogButton("Continue in browser")}.disabled`), true);
    await page.press("document.querySelectorAll('.hb-dialog [role=checkbox]')[2]");
    await page.press(dialogButton("Continue in browser"));
    await gone(page);
    assert.deepEqual(await page.evaluate("asked('connectors.connect')"), [["google", ["drive"]]]);
  });

  // parity: P09-094, P09-096
  check("integrations: connecting waits for the browser and can be cancelled without an error", INTEGRATIONS, async (page) => {
    await ready(page);
    await page.evaluate("host.integrations.connectors = host.integrations.connectors.map((status) => status.id === 'notion' ? { id: 'notion', state: 'disconnected' } : status); host.connectorsModel.refresh()");
    await page.until("it can be connected", button("Connect", card("notion")));
    await page.evaluate("host.hold.isOn = true");
    await page.press(button("Connect", card("notion")));
    await page.settle();
    assert.match(await text(page, `${card("notion")}.querySelector('.hb-inline')`), /^Approve access in your browser\. Sign-in is cancelled if it isn't finished within 5 minutes\.$/);
    assert.deepEqual(await page.evaluate(`[...${card("notion")}.querySelectorAll('.hi-card-buttons button')].map((node) => [node.textContent, node.disabled])`), [["Connect", true], ["Cancel", false]]);
    await page.press(button("Cancel", card("notion")));
    await page.until("it can be connected again", `!${button("Cancel", card("notion"))}`);
    assert.equal(await page.evaluate(`${card("notion")}.querySelector('.hb-inline')`), null);
  });

  // parity: P09-098
  check("integrations: disconnecting is asked about with the service's own words", INTEGRATIONS, async (page) => {
    await ready(page);
    await page.press(button("Disconnect", card("notion")));
    assert.deepEqual(await page.evaluate(`[${DIALOG}.offsetWidth, $('.hb-dialog h2').textContent, $('.hb-confirm p').textContent]`), [390, "Disconnect Notion?", "This signs out of Notion on this Mac. Agents can no longer use it until you connect again."]);
    await page.press(dialogButton("Disconnect"));
    assert.deepEqual(await page.evaluate("asked('connectors.disconnect')"), [["notion"]]);
  });

  // parity: P09-106, P09-162
  check("integrations: tools are listed by item for Google and by server for the rest", INTEGRATIONS, async (page) => {
    await ready(page);
    await page.press(button("View tools", card("notion")));
    await dialogText(page, "notion-search");
    assert.equal(await page.evaluate(`${DIALOG}.offsetWidth`), 480);
    await page.key("Escape");
    await gone(page);
    await page.evaluate("host.integrations.connectors = host.integrations.connectors.map((status) => status.id === 'google' ? { ...status, state: 'connected' } : status); host.connectorsModel.refresh()");
    await page.until("Google is connected", button("View tools", card("google")));
    await page.press(button("View tools", card("google")));
    assert.deepEqual(await page.evaluate("[$('.hi-tools h3').textContent, document.querySelectorAll('.hi-tools code').length]"), ["Calendar", 4]);
    await page.key("Escape");
    await gone(page);
    await menu(page, "github", "View tools");
    assert.deepEqual(await page.evaluate("[[...document.querySelectorAll('.hi-tools code')].map((node) => node.textContent), css('.hi-tools', 'max-height')]"), [["search_code", "get_issue"], "320px"]);
  });

  // parity: P09-113, P09-115
  check("integrations: Gmail's setup can be handed to a Pickle, which the card then points to", INTEGRATIONS, async (page) => {
    await ready(page);
    await page.press(button("Set Up"));
    assert.deepEqual(await page.evaluate(`[${DIALOG}.offsetWidth, $('.hi-box h3').textContent, [...document.querySelectorAll('.hi-method')].map((node) => node.ariaChecked), $('.hi-method .hb-badge').textContent]`), [500, "Why a separate setup?", ["true", "false"], "Recommended"]);
    await page.press("$('.hb-dialog .hp-end .hb-button-primary')");
    await gone(page);
    await page.until("the card points to it", button("Open Pickle", card("gmail")));
    await page.press(button("Open Pickle", card("gmail")));
    assert.deepEqual(await page.evaluate(`[asked('connectors.startGmailPickle').length, asked('connectors.openPickle'), ${card("gmail")}.querySelectorAll('.hi-card-buttons button').length]`), [1, [["pickle-1"]], 1]);
  });

  // parity: P09-116, P09-117, P09-118, P09-119, P09-121
  check("integrations: Gmail by hand has four steps and takes the client's file by drop or choice", INTEGRATIONS, async (page) => {
    await ready(page);
    await page.press(button("Set Up"));
    await page.press("document.querySelectorAll('.hi-method')[1]");
    await page.press("$('.hb-dialog .hp-end .hb-button-primary')");
    await page.settle();
    assert.equal(await page.evaluate("document.querySelectorAll('.hi-steps li').length"), 4);
    await page.press("document.querySelectorAll('.hi-steps [role=link]')[3]");
    assert.deepEqual(await page.evaluate("asked('connectors.openUrl')"), [["https://console.cloud.google.com/auth/clients/create"]]);
    const drop = (files) => page.evaluate(`(() => { const data = new DataTransfer(); ${files} const zone = $('.hi-drop'); zone.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data })); globalThis.lit = null; requestAnimationFrame(() => { globalThis.lit = zone.dataset.over !== undefined; zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data })); }); })()`);
    await drop("data.setData('text/uri-list', 'https://example.com/client.json');");
    await page.until("a link is refused", "document.querySelector('.hi-drop-rejected')");
    assert.deepEqual(await page.evaluate("[globalThis.lit, asked('connectors.setGmailClient').length]"), [true, 0]);
    await drop("data.items.add(new File(['x'.repeat(20001)], 'big.json'));");
    await page.settle();
    assert.deepEqual(await page.evaluate(`[asked('connectors.setGmailClient').length, ${dialogButton("Connect in Browser")}.disabled]`), [0, true]);
    await drop("data.items.add(new File(['{}'], 'client.json'));");
    await page.until("it is saved", "document.querySelector('.hi-drop-saved')");
    assert.match(await text(page, "$('.hi-drop')"), /picky-gmail/);
    await page.press(dialogButton("Connect in Browser"));
    await gone(page);
    assert.deepEqual(await page.evaluate("[asked('connectors.setGmailClient'), asked('connectors.connect')]"), [[["{}"]], [["gmail"]]]);
    await page.evaluate("host.integrations.connectors = host.integrations.connectors.map((status) => status.id === 'gmail' ? { ...status, clientConfigured: true } : status); host.connectorsModel.refresh()");
    await page.until("the app can be changed", button("Change App", card("gmail")));
    await page.press(button("Change App", card("gmail")));
    assert.equal(await page.evaluate("document.querySelectorAll('.hi-steps li').length"), 4);
    await page.press(dialogButton("Or choose a file"));
    await page.until("the chosen file is saved", "document.querySelector('.hi-drop-saved')");
  });

  // parity: P09-127, P09-128, P09-129
  check("integrations: GitHub's download has a bar and its code a countdown", INTEGRATIONS, async (page) => {
    await ready(page);
    await page.evaluate("host.giveGithub({ state: 'installing', install: { phase: 'downloading', receivedBytes: 7e6, totalBytes: 14e6 } })");
    await page.settle();
    assert.equal(await page.evaluate("$('progress').value"), 0.5);
    await page.evaluate("host.giveGithub({ state: 'installing', install: { phase: 'verifying', receivedBytes: 0 } })");
    await page.settle();
    assert.equal(await page.evaluate("$('progress').matches(':indeterminate')"), true);
    await page.evaluate("host.giveGithub({ state: 'signingIn', loginSession: { purpose: 'login', expiresAt: new Date(Date.now() + 252000).toISOString() } })");
    await page.settle();
    assert.match(await text(page, "$('.hi-code')"), /Getting your code\u20264:1[12] left/);
    await page.evaluate("host.giveGithub({ state: 'signingIn', loginSession: { purpose: 'login', code: 'AB12-CD34', url: 'https://github.com/login/device', expiresAt: new Date(Date.now() + 252000).toISOString() } })");
    await page.settle();
    const left = await text(page, "$('.hi-code small')");
    assert.deepEqual(await page.evaluate("[$('.hi-code strong').textContent, css('.hi-code strong', 'font-size'), css('.hi-code strong', 'user-select')]"), ["AB12-CD34", "26px", "text"]);
    await page.until("a second went by", `$('.hi-code small').textContent !== ${JSON.stringify(left)}`);
    await page.press(button("Copy code and open GitHub"));
    assert.deepEqual(await page.evaluate("[asked('github.copy'), asked('github.openUrl')]"), [[["AB12-CD34"]], [["https://github.com/login/device"]]]);
  });

  // parity: P09-126, P09-132, P09-136
  check("integrations: watching pull requests is a switch, and the styles show while it is on", INTEGRATIONS, async (page) => {
    await ready(page);
    assert.equal(await page.evaluate("asked('github.refresh').length"), 1);
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.hi-style')].map((node) => node.textContent)"), ["Ask firstDefaultTell me what you would do. Then wait.", "Handle itFix it and push.", "WeekendOnly collect."]);
    await page.press(`${card("github")}.querySelector('[role=switch]')`);
    await page.until("the styles are gone", "!document.querySelector('.hi-style')");
    assert.deepEqual(await page.evaluate("asked('github.setWatching')"), [[false]]);
    await page.evaluate("host.giveGithub({ state: 'signedOut' })");
    await page.settle();
    assert.deepEqual(await page.evaluate(`[${card("github")}.querySelector('[role=switch]'), ${card("github")}.querySelector('.hi-card-buttons').textContent]`), [null, "Sign in to GitHub"]);
  });

  // parity: P09-138, P09-139, P09-140, P09-145
  check("integrations: a new response style is checked while it is typed and shown as the Pickle gets it", INTEGRATIONS, async (page) => {
    await ready(page);
    await page.press(button("Add response style"));
    await page.until("the header is there", "document.querySelector('.hi-preview-context')");
    assert.deepEqual(await page.evaluate(`[${DIALOG}.offsetWidth, focused(), $('.hi-preview h3 span').textContent, document.querySelector('.hp-field-note[role=alert]'), ${field("Instruction")}.offsetHeight]`), [540, "Name", "Example PR", null, 96]);
    await page.type("ask FIRST");
    await page.settle();
    assert.equal(await text(page, "$('.hp-field-note[role=alert]')"), "A response style with this name already exists.");
    await typeInto(page, "Name", "Mine");
    await typeInto(page, "Instruction", "Line one");
    await page.key("Enter", { text: "\r" });
    await page.type("two");
    await page.until("the preview follows", "asked('github.previewStyle').at(-1)[0] === 'Line one\\ntwo'");
    assert.deepEqual(await page.evaluate("[asked('github.previewStyle').length < 6, $('.hi-preview-text').textContent, asked('github.saveStyle').length]"), [true, "Line one\ntwo", 0]);
    await page.press(field("Name"));
    await page.key("Enter", { text: "\r" });
    await gone(page);
    assert.deepEqual(await page.evaluate("[asked('github.saveStyle'), document.querySelectorAll('.hi-style').length]"), [[[{ name: "Mine", instruction: "Line one\ntwo", makeDefault: false }]], 4]);
  });

  // parity: P09-141, P09-143, P09-144
  check("integrations: an edited built-in goes back to its text, and unsaved text is asked about once", INTEGRATIONS, async (page) => {
    await ready(page);
    await page.press("document.querySelector('.hi-style')");
    assert.deepEqual(await page.evaluate("[focused(), $('.hi-default button').disabled, /^This is the default response style now\\./.test($('.hi-default').title)]"), ["Instruction", true, true]);
    await page.press(button("Reset to default"));
    await page.until("Picky's text is back", `${field("Instruction")}.value === 'Shipped text.'`);
    await typeInto(page, "Name", "Other");
    await page.key("Escape");
    await page.settle();
    assert.equal(await text(page, "$('.hp-question strong')"), "Discard your changes?");
    await page.key("Escape");
    await page.settle();
    assert.equal(await page.evaluate("$('.hp-question')"), null);
    await page.click({ x: 5, y: 5 });
    await page.settle();
    await page.evaluate("document.activeElement.blur()");
    await page.key("Enter", { text: "\r" });
    await page.settle();
    assert.deepEqual(await page.evaluate(`[$('.hp-question'), ${field("Name")}.value]`), [null, "Other"]);
    await page.press("$('.hb-modal-header button')");
    await page.press(dialogButton("Discard"));
    await gone(page);
    assert.equal(await page.evaluate("asked('github.saveStyle').length"), 0);
  });

  // parity: P09-142
  check("integrations: only the user's own style can be deleted, after a question", INTEGRATIONS, async (page) => {
    await ready(page);
    await page.press("document.querySelectorAll('.hi-style')[1]");
    assert.equal(await page.evaluate(`${dialogButton("Delete")} === undefined`), true);
    await page.key("Escape");
    await gone(page);
    await page.press("document.querySelectorAll('.hi-style')[2]");
    await page.press(dialogButton("Delete"));
    assert.match(await text(page, "$('.hp-question')"), /^Delete the \u201cWeekend\u201d response style\?PRs that chose it follow the default response style\./);
    await page.press(button("Delete", "document.querySelector('.hp-question')"));
    await gone(page);
    assert.deepEqual(await page.evaluate("asked('github.deleteStyle')"), [["own"]]);
  });

  // parity: P22-188
  check("integrations: GitHub is looked at when the card appears and when the window is worked in again", { ...INTEGRATIONS, page: "memory" }, async (page) => {
    const looks = () => page.evaluate("asked('github.refresh').length");
    const later = () => page.evaluate("new Promise((done) => setTimeout(done, 5_100))");
    assert.equal(await looks(), 0);
    await page.evaluate("harness.navigator.send({ type: 'select', page: 'integrations' })");
    await page.until("the card", card("github"));
    await page.settle();
    assert.equal(await looks(), 1);
    await page.evaluate("dispatchEvent(new Event('focus'))");
    assert.equal(await looks(), 1);
    await later();
    await page.evaluate("dispatchEvent(new Event('focus'))");
    assert.equal(await looks(), 2);
    await later();
    await page.evaluate("harness.navigator.send({ type: 'select', page: 'memory' })");
    await page.settle();
    await page.evaluate("dispatchEvent(new Event('focus'))");
    assert.equal(await looks(), 2);
  });

  // parity: P09-137
  check("integrations: an editor asked for elsewhere opens once with the page", { ...INTEGRATIONS, page: "memory" }, async (page) => {
    await page.evaluate("host.githubModel.requestEditor('act'); harness.navigator.send({ type: 'select', page: 'integrations' })");
    await page.until("the editor is open", `${DIALOG} && ${field("Name")}.value === 'Handle it'`);
    await page.settle();
    await page.key("Escape");
    await gone(page);
    await page.evaluate("harness.navigator.send({ type: 'select', page: 'memory' })");
    await page.settle();
    await page.evaluate("harness.navigator.send({ type: 'select', page: 'integrations' })");
    await page.settle();
    assert.equal(await page.evaluate("$('.hb-dialog')"), null);
  });

  // parity: P09-148
  check("integrations: no servers at all shows how to add one", INTEGRATIONS, async (page) => {
    await ready(page);
    await page.evaluate("host.integrations.servers = host.integrations.servers.slice(0, 1); host.mcpModel.refresh()");
    await page.until("it is empty", "document.querySelector('.hb-empty')");
    await page.press(button("Add server", "document.querySelector('.hb-empty')"));
    assert.equal(await page.evaluate(`${DIALOG}.offsetWidth`), 560);
    await page.key("Escape");
    await gone(page);
    await page.evaluate("host.propose({ name: 'x', configJson: '{}' })");
    await page.settle();
    assert.equal(await page.evaluate("$('.hb-empty')"), null);
  });

  // parity: P09-150, P09-153, P09-154, P09-155
  check("integrations: a server is switched and given to the main agent only, by pointer or keys", INTEGRATIONS, async (page) => {
    await ready(page);
    await page.press(`${server("github")}.querySelector('[role=switch]')`);
    await page.until("it is off", `${server("github")}.classList.contains('hi-server-off')`);
    assert.equal(await page.evaluate(`${server("github")}.querySelector('.hp-state')`), null);
    await still(page, server("sentry"));
    await page.press(`${server("sentry")}.querySelector('.hb-ellipsis button')`);
    await page.settle();
    assert.deepEqual(await page.evaluate("[[...document.querySelectorAll('.hb-menu-row')].map((node) => node.textContent), Boolean($('.hb-menu-divider')), $('.hb-menu-destructive').textContent]"), [["Available to", "Edit\u2026", "Remove\u2026"], true, "Remove\u2026"]);
    await page.key("ArrowDown");
    await page.key("ArrowRight");
    await page.settle();
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[role=menuitemradio]')].map((node) => [node.textContent, node.ariaChecked])"), [["Main agent and Pickles", "true"], ["Main agent only", "false"]]);
    await page.key("ArrowDown");
    await page.key("Enter", { text: "\r" });
    await page.until("it says so", `${server("sentry")}.querySelector('.hi-server-run').textContent.endsWith('Main agent only')`);
    assert.deepEqual(await page.evaluate("[asked('mcp.update'), $('.hb-menu')]"), [[["github", { enabled: false }], ["sentry", { pickyScope: "main" }]], null]);
  });

  // parity: P09-156, P09-158
  check("integrations: a server that waits for its sign-in has the button, and Cancel while it runs", INTEGRATIONS, async (page) => {
    await ready(page);
    assert.equal(await page.evaluate("[...document.querySelectorAll('[data-server] button')].filter((node) => node.textContent === 'Sign in').length"), 1);
    await page.evaluate("host.hold.isOn = true");
    await page.press(button("Sign in"));
    await page.settle();
    assert.match(await text(page, server("linear")), /Cancel.*within 5 minutes\.$/);
    await page.press(button("Cancel", server("linear")));
    await page.until("it can sign in again", button("Sign in"));
    assert.equal(await page.evaluate("$('.hi-section > .hb-inline')"), null);
    await page.evaluate("delete host.failures['mcp.signIn']");
    await page.press(button("Sign in"));
    await page.until("it is signed in", "document.querySelector('.hi-section > .hb-inline-success')");
    assert.equal(await text(page, "document.querySelector('.hi-section > .hb-inline-success')"), "Signed in to linear. It applies from the next request.");
  });

  // parity: P09-157
  check("integrations: removing a server is asked about and names Pi", INTEGRATIONS, async (page) => {
    await ready(page);
    await menu(page, "sentry", "Remove\u2026");
    assert.deepEqual(await page.evaluate(`[${DIALOG}.offsetWidth, $('.hb-confirm p').textContent]`), [390, "This removes the sentry server. Pi can't use it anymore either."]);
    await page.press(dialogButton("Remove"));
    await page.until("it is gone", `!${server("sentry")}`);
  });

  // parity: P09-159, P09-160
  check("integrations: errors read plainly, with the original behind Details", INTEGRATIONS, async (page) => {
    await ready(page);
    assert.match(await text(page, `${server("sentry")}.querySelector('.hi-error')`), /^Couldn't find npx\. Make sure Node\.js is installed\.Details$/);
    await page.press(button("Details", server("sentry")));
    await page.settle();
    assert.equal(await text(page, `${server("sentry")}.querySelector('pre')`), "spawn npx ENOENT");
    await page.evaluate("host.integrations.configErrors = ['Unexpected token at position 42']; host.mcpModel.refresh()");
    await page.until("the file's error shows", "document.querySelector('.hi-section > .hi-error')");
    assert.match(await text(page, "document.querySelector('.hi-section > .hi-error')"), /character 42\.Open FileDetails$/);
    await page.press(button("Open File"));
    assert.equal(await page.evaluate("asked('mcp.openFile').length"), 1);
  });

  // parity: P09-163, P09-164, P09-165, P09-166, P09-167, P09-169, P09-172, P09-173
  check("integrations: asking Picky goes from the request over the review to the connected server", INTEGRATIONS, async (page) => {
    await ready(page);
    await page.press(button("Add server"));
    assert.deepEqual(await page.evaluate(`[[...${DIALOG}.querySelectorAll('.hb-segment')].map((node) => [node.textContent, node.ariaChecked]), ${dialogButton("Ask")}.disabled]`), [[["Ask Picky", "true"], ["Enter JSON", "false"]], true]);
    await page.press(dialogButton("Sentry"));
    await page.settle();
    assert.equal(await page.evaluate(`${field("What do you want to connect?")}.value`), "Connect Sentry");
    await page.press(dialogButton("Ask"));
    await dialogText(page, "Draft settings");
    assert.deepEqual(await page.evaluate("[asked('mcp.ask'), [...document.querySelectorAll('.hi-flow-steps li')].map((node) => node.dataset.state), Boolean(document.querySelector('.hi-waiting'))]"), [[["Propose an MCP server for me to review in Hub: Connect Sentry"]], ["running", "pending", "pending"], true]);
    await page.evaluate("host.propose({ name: 'tracker', configJson: JSON.stringify({ command: 'npx', args: ['tracker'], env: { TOKEN: '' } }), secrets: [{ path: 'env.TOKEN', hint: 'From your account page.' }], summary: 'Reads issues.', source: 'docs.example.com' })");
    await dialogText(page, "Nothing is saved yet.");
    assert.deepEqual(await page.evaluate("[[...document.querySelectorAll('.hi-summary-row')].map((node) => node.textContent), document.querySelector('.hi-waiting'), $('.hi-secret input').type, document.querySelector('.hi-secret > small').textContent]"), [["Nametracker", "TypeRuns on this Mac (stdio)", "Commandnpx tracker", "Sourcedocs.example.com"], null, "password", "From your account page. Saved only in the settings file, never sent to the conversation."]);
    assert.equal(await page.evaluate(`${dialogButton("Connect")}.disabled`), true);
    await page.press("$('.hi-secret input')");
    await page.type("s3cret");
    await page.evaluate("host.hold.isOn = true");
    await page.press(dialogButton("Connect"));
    await dialogText(page, "Connecting to tracker.");
    await page.evaluate("host.hold.release()");
    await dialogText(page, "tracker connected");
    assert.deepEqual(await page.evaluate("[asked('mcp.apply').map(([, ...rest]) => rest), $('.hi-connected small').textContent, $('.hi-tool-names').textContent]"), [[[{ "env.TOKEN": "s3cret" }, "all"]], "Tools: 2 \u00b7 Main agent and Pickles", "alpha \u00b7 beta"]);
    await page.press(dialogButton("Done"));
    await gone(page);
  });

  // parity: P09-174, P09-176
  check("integrations: what does not connect is given back to the agent once, then to the user", INTEGRATIONS, async (page) => {
    await ready(page);
    await page.evaluate("host.failures['mcp.apply'] = { kind: 'rejected', detail: 'HTTP 401' }; host.propose({ name: 'tracker', configJson: JSON.stringify({ command: 'npx', env: { TOKEN: '\\u2022'.repeat(8) } }), secrets: [{ path: 'env.TOKEN' }] })");
    await page.press(button("Review"));
    const enter = async () => { await page.press("$('.hi-secret input')"); await page.type("abc"); await page.press(dialogButton("Connect")); };
    await enter();
    await dialogText(page, "It didn't connect, so Picky is fixing the settings.");
    assert.match(await page.evaluate("asked('mcp.ask').at(-1)[0]"), /tracker did not connect[\s\S]*HTTP 401$/);
    await page.evaluate("host.integrations.proposals = []; host.propose({ name: 'tracker', configJson: JSON.stringify({ command: 'uvx', env: { TOKEN: '\\u2022'.repeat(8) } }), secrets: [{ path: 'env.TOKEN' }] })");
    await dialogText(page, "The first settings didn't connect, so Picky fixed them.");
    await enter();
    await dialogText(page, "Authentication was rejected. Enter the token again.");
    assert.equal(await page.evaluate("asked('mcp.ask').length"), 1);
    await page.press(dialogButton("Open as JSON"));
    await page.settle();
    assert.deepEqual(await page.evaluate(`[${field("Name")}.value, JSON.parse(${field("Configuration (JSON)")}.value)]`), ["tracker", { command: "uvx", env: { TOKEN: "abc" } }]);
  });

  // parity: P09-175
  check("integrations: a sign-in that was not finished keeps the server and offers it again", INTEGRATIONS, async (page) => {
    await ready(page);
    await page.evaluate("host.integrations.applied = { needsSignIn: true, toolCount: 0 }; host.failures['mcp.signIn'] = { kind: 'rejected', detail: 'Denied.' }; host.propose({ name: 'cloud', configJson: '{\"url\":\"https://cloud.example.com\"}' })");
    await page.press(button("Review"));
    await dialogText(page, "Connecting opens your browser once to sign in.");
    await page.press(dialogButton("Connect"));
    await dialogText(page, "Saved cloud. Finish signing in and it's ready to use.");
    await page.press(dialogButton("Sign In Again"));
    await dialogText(page, "Denied.");
    await page.evaluate("delete host.failures['mcp.signIn']");
    await page.press(dialogButton("Sign In Again"));
    await dialogText(page, "cloud connected");
  });

  // parity: P09-168, P09-177
  check("integrations: a proposal is a card on top, is discarded after a question, and may be gone", INTEGRATIONS, async (page) => {
    await ready(page);
    await page.evaluate("host.propose({ name: 'tracker', configJson: '{\"command\":\"npx\",\"args\":[\"tracker\"]}', error: 'spawn npx ENOENT' })");
    await page.settle();
    assert.match(await text(page, "document.querySelector('[data-proposal]')"), /^trackerCouldn't ApplyDiscardReviewnpx trackerCouldn't find npx\./);
    assert.equal(await page.evaluate(`document.querySelector('[data-proposal]').getBoundingClientRect().bottom < ${server("github")}.getBoundingClientRect().top`), true);
    await page.press(button("Review"));
    await dialogText(page, "The last attempt didn't connect.");
    await page.press(dialogButton("Discard"));
    await dialogText(page, "Discard this proposal?");
    await page.press("$('.hb-dialog .hb-button-danger')");
    await gone(page);
    assert.equal(await page.evaluate("asked('mcp.dismiss').length"), 1);
    await page.evaluate("host.propose({ name: 'other', configJson: '{}' })");
    await page.press(button("Review"));
    await page.evaluate("host.mcpModel.receiveProposals([])");
    await dialogText(page, "This proposal was already handled or is no longer available.");
  });

  // parity: P09-170, P09-171
  check("integrations: a change is reviewed line by line, with the entry behind Show JSON", INTEGRATIONS, async (page) => {
    await ready(page);
    await page.evaluate("host.propose({ name: 'sentry', kind: 'update', previousConfigJson: '{\"command\":\"npx\",\"args\":[\"a\"]}', configJson: '{\"command\":\"npx\",\"args\":[\"b\"]}' })");
    await page.press(button("Review"));
    assert.deepEqual(await page.evaluate("[$('.hb-dialog h2').textContent, $('.hi-lines').textContent, document.querySelector('.hi-change')]"), ["Edit sentry", "What changesCommand: npx a \u2192 npx b", null]);
    await page.press(dialogButton("Show JSON"));
    await page.settle();
    assert.equal(await text(page, "$('.hi-change')"), "args\u2212a+b");
  });

  // parity: P09-163, P09-178, P09-179, P09-180
  check("integrations: pasted settings are added for whom the user chooses", INTEGRATIONS, async (page) => {
    await ready(page);
    await page.press(button("Add server"));
    await page.press(dialogButton("Enter JSON"));
    await page.press(dialogButton("Add"));
    await dialogText(page, "Enter a configuration.");
    await typeInto(page, "Configuration (JSON)", '{"mcpServers":{"one":{"command":"a"},"two":{"url":"https://b"}}}');
    await page.pick(`${DIALOG}.querySelector('[role=combobox]')`, "Main agent only");
    await page.press(dialogButton("Add"));
    await gone(page);
    assert.deepEqual(await page.evaluate("asked('mcp.add').map(([one, scope]) => [one.name, scope])"), [["one", "main"], ["two", "main"]]);
    await page.until("they are listed", `${server("one")} && ${server("two")}`);
  });

  // parity: P09-181, P09-182, P09-183, P09-185
  check("integrations: a server is edited as a form or as text, and stored secrets stay", INTEGRATIONS, async (page) => {
    await ready(page);
    await menu(page, "sentry", "Edit\u2026");
    assert.deepEqual(await page.evaluate(`[${DIALOG}.offsetWidth, ${field("Arguments")}.value, ${field("Arguments")}.offsetHeight, ${field("Arguments")}.spellcheck, ${field("Value of SENTRY_TOKEN")}.value, ${field("Value of SENTRY_TOKEN")}.placeholder]`), [560, "-y\n@sentry/mcp@1.2.0", 72, false, "", "Keep saved value"]);
    await typeInto(page, "Command", "uvx");
    await page.press(`[...${DIALOG}.querySelectorAll('.hi-remove')][0]`);
    await page.press(dialogButton("Add variable"));
    await page.settle();
    await page.press(`[...${DIALOG}.querySelectorAll('.hi-pairs input')].at(-2)`);
    await page.type("NEW");
    await page.press(dialogButton("Show JSON"));
    await page.settle();
    const json = field("Configuration (JSON)");
    assert.deepEqual(await page.evaluate(`JSON.parse(${json}.value)`), { command: "uvx", args: ["-y", "@sentry/mcp@1.2.0"], env: { NEW: "", SENTRY_TOKEN: "\u2022".repeat(8) }, timeout: 5 });
    await typeInto(page, "Configuration (JSON)", "{");
    await page.press(dialogButton("Show form"));
    await dialogText(page, "This isn't valid JSON.");
    await typeInto(page, "Configuration (JSON)", '{"command":"x"}');
    await page.press(dialogButton("Show form"));
    await page.settle();
    assert.equal(await page.evaluate(`${field("Command")}.value`), "x");
    await page.press(dialogButton("Save"));
    await gone(page);
    assert.deepEqual(await page.evaluate("asked('mcp.update').map(([name, { configJson, pickyScope }]) => [name, JSON.parse(configJson), pickyScope])"), [["sentry", { command: "x" }, "all"]]);
  });

  // parity: P09-183
  check("integrations: an entry that is no JSON object opens as text with a note", INTEGRATIONS, async (page) => {
    await ready(page);
    await page.evaluate("host.integrations.servers = host.integrations.servers.map((one) => one.name === 'sentry' ? { ...one, configJson: '[1]' } : one); host.mcpModel.refresh()");
    await page.until("it is read", "host.mcpModel.state.value.servers.some((one) => one.configJson === '[1]')");
    await page.settle();
    await menu(page, "sentry", "Edit\u2026");
    await dialogText(page, "This entry doesn't fit the form.");
    assert.equal(await page.evaluate(`${field("Configuration (JSON)")}.value`), "[1]");
  });

  // parity: P09-184
  check("integrations: a change can be described to Picky from the editor", INTEGRATIONS, async (page) => {
    await ready(page);
    await menu(page, "sentry", "Edit\u2026");
    await typeInto(page, "Or describe the change for Picky", "Use the EU region");
    await page.key("Enter", { text: "\r" });
    await dialogText(page, "Draft settings");
    assert.deepEqual(await page.evaluate("asked('mcp.ask')"), [["Propose a change to the MCP server sentry for me to review in Hub: Use the EU region"]]);
    await page.press(dialogButton("Close"));
    await gone(page);
    await page.press(button("Stop Waiting"));
    await page.until("the row is gone", "!document.querySelector('.hi-waiting')");
  });
};
