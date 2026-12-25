/** The Settings page on client-core's topics (../../src/hub/pages/settings.tsx). What it draws is checked in web/ui. */
import { ok, same, type HubCheck, type HubPageDriver } from "../hub-check-kit";
import type { Page } from "../checks";

const HOST = { status: "connected", sessions: "complete", everLoaded: true, host: { lifetime: "app" } };
const dock = (version: number): unknown => ({ entries: [], rows: {}, canEdit: true, archived: { count: 2, version }, folders: { pinned: ["/work/pinned"], recent: ["/work/recent"], frequent: [] }, canEditFolders: true });

async function openSettings(page: Page, hub: HubPageDriver): Promise<void> {
  await hub.open();
  await hub.set("connection", HOST);
  await hub.settings();
  await page.click("#hub-nav-settings");
  await page.until("the settings", "document.querySelectorAll('.hs-group').length === 7");
}
const sent = (page: Page, name: string): Promise<unknown[]> => page.evaluate(`__hub.source.sent.filter((command) => command.name === ${JSON.stringify(name)}).map(({ args }) => args)`);

export const checks: HubCheck[] = [
  ["settings: nothing is asked of the user and nothing is said when the page opens", async (page, hub) => {
    await openSettings(page, hub);
    await page.evaluate("new Promise((resolve) => setTimeout(resolve, 200))");
    same(await page.evaluate("document.querySelector('#hub-notice')"), null);
  }],
  ["settings: the archive is read page after page, and again when it changed", async (page, hub) => {
    // parity: P10-096
    await hub.open();
    await hub.set("connection", HOST);
    await hub.settings();
    await page.evaluate(`__hub.source.answer = (name, args) => name !== "archive.list" ? undefined : { ok: true, value: args.after ? { rows: [{ id: "b", title: "Second" }], version: 1, next: null } : { rows: [{ id: "a", title: "First" }], version: 1, next: "a" } }`);
    await page.click("#hub-nav-settings");
    await hub.set("dock", dock(1));
    await page.until("both pages were read", "__hub.source.sent.filter(({ name }) => name === 'archive.list').length === 2");
    same(await sent(page, "archive.list"), [{}, { after: "a" }]);
    await page.until("two are listed", "/\\b2\\b/.test([...document.querySelectorAll('#hub-settings-workspace button')].map((node) => node.textContent).join(' '))");
    await hub.set("dock", dock(2));
    await page.until("read again", "__hub.source.sent.filter(({ name }) => name === 'archive.list').length === 4");
  }],
  ["settings: a change that waits for a restart is said above every group, and there and in the sidebar Picky restarts", async (page, hub) => {
    // parity: P11-293
    await openSettings(page, hub);
    same(await page.evaluate("[document.querySelector('.hs-restart'), document.querySelector('#hub-quit').textContent]"), [null, "Quit"]);
    await page.evaluate("__hub.quits = []; __hub.host.shell.quit = (choice) => { __hub.quits.push(choice); }");
    await page.evaluate("(() => { let state; __hub.source.subscribe('settings', (next) => { state = next; })(); __hub.source.set('settings', { ...state, requiresRestart: true }); })()");
    await page.until("the warning", "document.querySelector('.hs-restart')");
    const warning = await page.evaluate("(() => { const node = document.querySelector('.hs-restart'); const status = node.firstElementChild; return { text: status.textContent, isAbove: node.getBoundingClientRect().bottom <= document.querySelector('.hs-group').getBoundingClientRect().top, button: node.querySelector('button').textContent }; })()");
    same(warning, { text: "Restart Picky to apply these changes.Restart", isAbove: true, button: "Restart" });
    await page.click(".hs-restart button");
    same(await page.evaluate("__hub.quits"), ["restart"]);
    same(await page.evaluate("document.querySelector('#hub-quit').textContent"), "Restart");
  }],
  ["settings: changes that waited and were then refused are each told once, over the word that the connection is back", async (page, hub) => {
    await openSettings(page, hub);
    const folder = { id: 1, code: "appSettingsInvalidPiFolder", message: "Not a folder", value: "/gone" };
    const program = { id: 2, code: "appSettingsInvalidPiExecutable", message: "Not a program", value: "/gone/pi" };
    const model = { id: 3, code: "bad_message", message: "no such model", value: "x/y" };
    const set = (refused: object[], more = ""): Promise<void> => page.evaluate(`(() => { ${more} let state; __hub.source.subscribe('settings', (next) => { state = next; })(); __hub.source.set('settings', { ...state, refused: ${JSON.stringify(refused)} }); })()`);
    const back = `__hub.source.set('connection', ${JSON.stringify(HOST)});`;
    const gone = async (): Promise<void> => {
      await hub.set("connection", { ...HOST, status: "connecting" });
      await page.until("it says that the Host is gone", "document.querySelector('#hub-connection')");
    };
    const lines = "(document.querySelector('#hub-notice')?.textContent.split('\\n') ?? [])";
    // Once with the connection, once before it and once after it.
    await gone();
    await set([folder], back);
    await page.until("the first", `${lines}.length === 1 && ${lines}[0].includes('/gone')`);
    await page.until("connected", "!document.querySelector('#hub-connection')");
    await page.evaluate("new Promise((resolve) => setTimeout(resolve, 1_000))");
    const [told] = await page.evaluate(lines) as string[];
    ok(told!.includes("/gone") && !told!.includes("Not a folder"), `the page's own sentence stays: ${told}`);
    await set([folder, program]);
    await page.until("the other one comes to it", `${lines}.length === 2`);
    same((await page.evaluate(lines) as string[])[0], told);
    ok((await page.evaluate(lines) as string[])[1]!.includes("/gone/pi"), "and names the program");
    await page.until("they go after a while", `${lines}.length === 0`, 30_000);
    await gone();
    await set([folder, program, model]);
    await hub.set("connection", HOST);
    await page.until("connected again", "!document.querySelector('#hub-connection')");
    await page.evaluate("new Promise((resolve) => setTimeout(resolve, 1_000))");
    const last = await page.evaluate(lines) as string[];
    same([last.length, last[0]?.includes("no such model")], [1, true]);
    await page.until("it goes too", `${lines}.length === 0`, 30_000);
    await gone();
    await hub.set("connection", HOST);
    await page.until("without news it says that it is back", "document.querySelector('#hub-notice')?.textContent === 'Connected to the Picky service again'");
  }],
  ["settings: the shortcuts go back to the product's own defaults", async (page, hub) => {
    // parity: P20-047
    await hub.open();
    await hub.set("connection", HOST);
    await hub.settings({ pushToTalkShortcut: { kind: "modifierCombo", modifiers: 131_072 + 524_288, keyCode: 49 } });
    await page.click("#hub-nav-settings");
    await page.until("the settings", "document.querySelectorAll('.hs-group').length === 7");
    await page.evaluate("[...document.querySelectorAll('.hb-row')].find((node) => node.querySelector('.hb-row-title')?.textContent.startsWith('Restore all defaults')).querySelector('button').click()");
    await page.until("it was sent", "__hub.source.sent.some(({ name }) => name === 'settings.change')");
    same(await sent(page, "settings.change"), [{ changes: [
      { path: ["pushToTalkShortcut"], value: { kind: "modifierCombo", modifiers: 786_432 } }, { path: ["quickInputShortcut"], value: { kind: "doubleTapModifier", modifiers: 262_144 } },
      { path: ["focusPickleShortcut"], value: { kind: "physicalModifierChord", physicalKeys: ["leftCommand", "rightCommand"] } },
    ] }]);
  }],
  ["settings: Pi's program is chosen in the system's dialog, and a closed dialog changes nothing", async (page, hub) => {
    // parity: P20-035
    await openSettings(page, hub);
    await page.evaluate("__hub.path = null; __hub.source.answer = (name) => name === 'shell.chooseProgram' ? { ok: true, value: { path: __hub.path } } : undefined");
    const row = "[...document.querySelectorAll('#hub-settings-advanced .hb-row')].filter((node) => node.querySelector('input'))[0]";
    const choose = `[...${row}.querySelectorAll('button')].find((node) => /Choose/.test(node.textContent + node.getAttribute('aria-label')))`;
    await page.evaluate(`${choose}.click()`);
    await page.until("it was asked", "__hub.source.sent.some(({ name }) => name === 'shell.chooseProgram')");
    same(await page.evaluate(`${row}.querySelector('input').value`), "");
    await page.evaluate("__hub.path = 'C:\\\\Tools\\\\pi.cmd'");
    await page.evaluate(`${choose}.click()`);
    await page.until("the field has it", `${row}.querySelector('input').value === 'C:\\\\Tools\\\\pi.cmd'`);
    same(await page.evaluate("document.querySelector('#hub-notice')"), null);
    // The dialog starts where the field points, else in Pi's folder.
    await openSettings(page, hub);
    await page.evaluate("__hub.source.answer = (name) => name === 'shell.chooseProgram' ? { ok: true, value: { path: null } } : undefined");
    await hub.settings({ piCodingAgentDir: "/pi/saved" });
    // Typed and not saved yet.
    await page.evaluate("(() => { const [, input] = [...document.querySelectorAll('#hub-settings-advanced .hb-row input')]; input.focus(); input.value = '/pi/agent'; input.dispatchEvent(new Event('input', { bubbles: true })); })()");
    await page.evaluate(`${choose}.click()`);
    await page.until("it was asked", "__hub.source.sent.some(({ name }) => name === 'shell.chooseProgram')");
    await hub.settings({ piCodingAgentDir: "/pi/agent", piBinaryPath: "/tools/pi" });
    await page.until("the saved one", `${row}.querySelector('input').value === '/tools/pi'`);
    await page.evaluate(`${choose}.click()`);
    await page.until("and once more", "__hub.source.sent.filter(({ name }) => name === 'shell.chooseProgram').length === 2");
    same((await sent(page, "shell.chooseProgram")), [{ startIn: "/pi/agent" }, { startIn: "/tools/pi" }]);
  }],
  ["settings: a refusal of the Host is shown in the card and the control goes back", async (page, hub) => {
    // parity: P10-002
    await openSettings(page, hub);
    await page.evaluate("__hub.source.answer = (name) => name === 'settings.change' ? { ok: false, error: { code: 'appSettingsWriteFailed', message: 'The disk is full.', uncertain: false } } : undefined");
    const toggle = "[...document.querySelectorAll('.hb-row')].find((node) => node.textContent.includes('Show Picky Cursor')).querySelector('[role=switch]')";
    await page.evaluate(`${toggle}.click()`);
    await page.until("the reason", "document.querySelector('.hs-page').textContent.includes('The disk is full.')");
    same(await page.evaluate(`${toggle}.getAttribute('aria-checked')`), "true");
    ok((await sent(page, "settings.change")).length === 1, "it is not sent again");
  }],
  ["settings: an API key is stored and checked, and the page then only says that there is one", async (page, hub) => {
    // parity: P10-067, P20-016
    await openSettings(page, hub);
    const settings = (key: string): Promise<void> => hub.settings({ sttProvider: "groq" }, {}, { GROQ_STT_API_KEY: key });
    await settings("notSet");
    const field = "document.querySelector('.hs-key input')";
    const button = "document.querySelector('.hs-key .hb-button')";
    await page.until("the key field", `${field} !== null`);
    ok(await page.evaluate(`${button}.disabled`), "nothing to check without a key");
    await page.evaluate(`__hub.source.answer = (name) => name === "settings.storeKey" ? { ok: false, error: { code: "appSecretUnavailable", message: "The key could not be saved.", uncertain: false } } : undefined`);
    await page.evaluate(`(() => { const input = ${field}; input.focus(); input.value = " gsk_typed "; input.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await page.click(".hs-key .hb-button");
    await page.until("the refusal is said", "document.querySelector('#hub-notice')?.textContent.includes('The key could not be saved.')");
    same(await sent(page, "voice.checkKey"), []);
    await page.evaluate(`__hub.source.answer = (name) => name === "settings.storeKey" ? { ok: true, value: null } : name === "voice.checkKey" ? { ok: true, value: { result: "connected", milliseconds: 800 } } : undefined`);
    await page.click(".hs-key .hb-button");
    await settings("set");
    await page.until("the answer", "document.querySelector('.hs-check')?.textContent.includes('0.8')");
    same((await sent(page, "settings.storeKey")).at(-1), { account: "GROQ_STT_API_KEY", key: "gsk_typed" });
    same(await sent(page, "voice.checkKey"), [{ provider: "groq", model: "whisper-large-v3", baseUrl: "" }]);
    same(await page.evaluate(`${field}.value.includes("gsk")`), false);
  }],
  ["settings and dashboard: the `picky` command is installed, replaced, and removed from its dialog, and each says how it went", async (page, hub) => {
    // parity: P20-114, P20-115, P20-116, P20-117, P20-118, P20-119, P26-176
    await openSettings(page, hub);
    const at = "C:\\\\Tools\\\\picky.cmd";
    const command = (state: object): Promise<void> => hub.set("shellCommand", { path: "C:\\Tools\\picky.cmd", ...state });
    const dialog = `document.querySelector("#hub-shell-command-dialog")`;
    const buttons = (): Promise<string[]> => page.evaluate(`[...${dialog}.querySelectorAll("button")].map((node) => node.textContent)`);
    const press = (title: string): Promise<unknown> => page.evaluate(`[...${dialog}.querySelectorAll("button")].find((node) => node.textContent === ${JSON.stringify(title)}).click()`);
    const opens = async (words: string): Promise<void> => {
      await page.until("the last dialog is gone", `${dialog} === null`);
      await page.evaluate(`document.querySelector("#hub-shell-command").click()`);
      await page.until(words, `${dialog}?.textContent.includes(${JSON.stringify(words)})`);
    };
    const answers = (outcome: string): Promise<unknown> => page.evaluate(`__hub.source.answer = (name) => name.startsWith("shellCommand.") ? ${outcome} : undefined`);
    await answers(`{ ok: true, value: { path: "${at}" } }`);
    await command({ status: "notInstalled" });
    await opens("Install picky Shell Command");
    ok(await page.evaluate(`${dialog}.textContent.includes("C:\\\\Tools\\\\picky.cmd")`), "the path");
    same(await buttons(), ["Cancel", "Install"]);
    await press("Install");
    await page.until("it says where it is and what to do when it is not found", `${dialog}?.textContent.includes("Installed picky at") && ${dialog}.textContent.includes("open a new terminal")`);
    same(await sent(page, "shellCommand.install"), [{}]);
    await press("OK");
    await command({ status: "current" });
    await opens("and uses this");
    same(await buttons(), ["Uninstall", "Done", "Reinstall"]);
    await press("Uninstall");
    await page.until("it is gone", `${dialog}?.textContent.includes("Removed picky from")`);
    await press("OK");
    await command({ status: "stale", app: "D:\\Other Picky" });
    await opens("D:\\Other Picky");
    same(await buttons(), ["Uninstall", "Cancel", "Reinstall"]);
    await answers(`{ ok: false, error: { code: "shellCommandWrite", message: "Access is denied.", uncertain: false } }`);
    await press("Reinstall");
    await page.until("the reason", `${dialog}?.textContent.includes("Installation failed") && ${dialog}.textContent.includes("Access is denied.")`);
    await press("OK");
    await command({ status: "foreign" });
    await opens("Picky will not overwrite it");
    same(await buttons(), ["OK"]);
    await press("OK");
    await page.until("the last dialog is gone", `${dialog} === null`);
    await page.click("#hub-nav-dashboard");
    await command({ status: "stale", app: "D:\\Other Picky" });
    await page.until("the dashboard warns", `document.querySelector("#hub-page-dashboard .hd-setup")?.textContent.includes("points at a different")`);
    same(await page.evaluate(`document.querySelector("#hub-page-dashboard .hd-stale strong code")?.textContent`), "picky");
    await command({ status: "current" });
    await page.until("and stops at once", `!document.querySelector("#hub-page-dashboard .hd-setup")`);
  }],
];
