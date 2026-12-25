/** The Hub's window around its pages, on recorded topics. A page brings a file like this one. */
import { type HubCheck, same } from "../hub-check-kit";

const HOST = { status: "connected", sessions: "complete", everLoaded: true, host: { lifetime: "app" } };

export const checks: HubCheck[] = [
  ["every page opens and says that it is not connected instead of failing", async (page, hub) => {
    await hub.open();
    const pages = ["dashboard", "inbox", "meetings", "guides", "statistics", "plugins", "integrations", "vault", "memory", "calendar", "remote", "settings", "conversation"];
    for (const name of pages) {
      await page.evaluate(`__hub.host.navigator.send({ type: "show", page: "${name}" })`);
      await page.until(`${name} is drawn`, `document.querySelector("#hub-page-${name}:not([data-hidden]) h1")?.textContent`);
    }
    same(await page.evaluate("document.querySelectorAll('.hb-page').length"), pages.length);
    same(await page.evaluate("document.querySelector('#hub-notice')"), null);
  }],
  // parity: P10-191, P10-201
  ["a page takes its topic from the first visit on, and not while the window is hidden", async (page, hub) => {
    await hub.open();
    await hub.set("connection", HOST);
    await hub.settings();
    const follows = "(__hub.source.listeners.get('dock')?.size ?? 0)";
    same(await page.evaluate(follows), 0);
    await page.click("#hub-nav-settings");
    await page.until("the settings follow the dock", `${follows} === 1`);
    await page.click("#hub-nav-guides");
    await page.until("they stopped", `${follows} === 0`);
    await page.click("#hub-nav-settings");
    await page.until("and go on", `${follows} === 1`);
    await page.evaluate("__hub.host.shell.isVisible.value = false");
    await page.until("not in a hidden window", `${follows} === 0`);
  }],
  // Not as on the Mac (contracts/windows-parity/differences.jsonl): P24-076, P24-084
  ["client-core hears when the Hub is the window the user works in, and when it is not any more", async (page, hub) => {
    await hub.open();
    const told = "__hub.source.sent.filter(({ name }) => name === 'hub.noteFront').map(({ args }) => args.isFront)";
    await page.evaluate("(window.dispatchEvent(new Event('focus')), 0)");
    await page.until("it is in front", `${told}.at(-1) === true`);
    await page.evaluate("(window.dispatchEvent(new Event('blur')), 0)");
    await page.until("another window is", `${told}.at(-1) === false`);
    await page.evaluate("(window.dispatchEvent(new Event('focus')), 0)");
    await page.evaluate("(__hub.host.shell.isVisible.value = false, 0)");
    await page.until("a closed one is not in front", `${told}.at(-1) === false`);
    // The client-core that comes after a restart has to hear it too.
    await page.evaluate("(__hub.host.shell.isVisible.value = true, __hub.source.linked.value = false, 0)");
    const before = await page.evaluate(`${told}.length`) as number;
    await page.evaluate("(__hub.source.linked.value = true, 0)");
    await page.until("told again", `${told}.length === ${before + 1} && ${told}.at(-1) === true`);
  }],
  // parity: P10-185, P10-191
  ["Ctrl+W asks the shell to close; a window shown again is on the page it was on, without its dialog", async (page, hub) => {
    await hub.open();
    await page.evaluate("__hub.closed = 0; __hub.host.shell.close = () => { __hub.closed += 1; __hub.host.shell.isVisible.value = false; }");
    await page.click("#hub-nav-memory");
    await page.click("#hub-quit");
    await page.until("the question", "document.querySelector('.hb-dialog')");
    await page.key("w", { code: "KeyW", modifiers: 2, keyCode: 87 });
    await page.until("closed once, its dialog gone", "__hub.closed === 1 && !document.querySelector('.hb-dialog')");
    await page.evaluate("__hub.host.shell.isVisible.value = true");
    same(await page.evaluate("[document.querySelector('.hb-page:not([data-hidden])').id, __hub.host.navigator.state.value.isWindowVisible]"), ["hub-page-memory", true]);
  }],
  // parity: P10-196, P10-197, P10-199, P19-061, P19-070
  ["a link of an agent, of the shell and of a window request opens its page; another one says so", async (page, hub) => {
    await hub.open();
    const at = (): Promise<string> => page.evaluate("document.querySelector('.hb-page:not([data-hidden])').id");
    await page.evaluate("location.hash = 'picky://hub/vault'");
    await page.until("the Vault", "document.querySelector('#hub-page-vault:not([data-hidden])')");
    same(await page.evaluate("location.hash"), "");
    await page.evaluate("__hub.host.openLink('picky://hub/stats')");
    await page.until("the statistics", "document.querySelector('#hub-page-statistics:not([data-hidden])')");
    await page.evaluate("__hub.openHub(__hub.host, { kind: 'hub', page: 'meetings', itemId: 'm1', atMs: 5000 })");
    await page.until("the meetings", "document.querySelector('#hub-page-meetings:not([data-hidden])')");
    same(await page.evaluate("__hub.host.navigator.state.value.requests.meetings.target"), { meetingId: "m1", atMs: 5000 });
    await page.evaluate("__hub.host.openLink('picky://nowhere/at-all')");
    await page.until("it says so", "document.querySelector('#hub-notice')");
    same(await at(), "hub-page-meetings");
  }],
  // parity: P10-204, P23-127
  ["opening a Pickle brings an archived one back first, and says when it is gone", async (page, hub) => {
    await hub.open();
    await hub.set("dock", { entries: [], rows: { here: {} }, canEdit: true, archived: { count: 1, version: 1 }, folders: { pinned: [], recent: [], frequent: [] }, canEditFolders: true });
    await page.evaluate("__hub.source.answer = (name, { sessionId }) => sessionId === 'gone' ? { ok: false, error: { code: 'notFound', message: 'gone', uncertain: false } } : { ok: true, value: null }");
    same(await page.evaluate("Promise.all(['here', 'archived', 'gone'].map((id) => __hub.host.openPickle(id)))"), [true, true, false]);
    const sent = await page.evaluate("__hub.source.sent.map(({ name, args }) => name + ' ' + args.sessionId)") as string[];
    same(sent.filter((line) => line.endsWith("here")), ["ui.openCard here"]);
    same(sent.filter((line) => line.endsWith("archived")), ["session.restore archived", "ui.openCard archived"]);
    same(sent.filter((line) => line.endsWith("gone")), ["session.restore gone"]);
    await page.until("it says so", "document.querySelector('#hub-notice')");
  }],
  // parity: P10-209, P10-212, P10-216
  ["the sidebar shows new mail, and its buttons change the dock and the appearance on the Host", async (page, hub) => {
    await hub.open();
    await hub.set("connection", HOST);
    await hub.settings();
    await hub.set("inbox", { loaded: true, newCount: 2, arrivals: [], otherArrivals: 0 });
    await page.until("two new", "document.querySelector('#hub-nav-inbox .hb-nav-count')?.textContent === '2'");
    await page.evaluate("__hub.source.answer = () => ({ ok: true, value: null })");
    await page.click("#hub-dock");
    await page.click("#hub-appearance-light");
    same(await page.evaluate("__hub.source.sent.filter(({ name }) => name === 'settings.change').map(({ args }) => args.changes)"), [
      [{ path: ["hudDockVisibilityByDisplayID", "browser"], value: false }], [{ path: ["appearance"], value: "light" }],
    ]);
  }],
  // parity: P17-167, P11-016
  ["the sidebar counts the meetings with new notes", async (page, hub) => {
    await hub.open();
    await hub.set("connection", HOST);
    await hub.settings();
    const count = "document.querySelector('#hub-nav-meetings .hb-nav-count')?.textContent";
    const meetings = (unreadNotes: number): Promise<void> => hub.set("meetings", { loaded: true, meetings: { items: [], more: 0, moreVersion: 0 }, unreadNotes, settings: null, personas: [] });
    await meetings(2);
    await page.until("two", `${count} === '2'`);
    await meetings(0);
    await page.until("none", `${count} === undefined`);
  }],
  ["a refused change says why and leaves the control as the Host has it", async (page, hub) => {
    await hub.open();
    await hub.set("connection", HOST);
    await hub.settings();
    await page.click("#hub-appearance-light");
    await page.until("it says so", "document.querySelector('#hub-notice')");
    same(await page.evaluate("[document.documentElement.dataset.theme, document.querySelector('#hub-appearance-dark').getAttribute('aria-pressed')]"), ["dark", "true"]);
  }],
  // parity: P10-217, P10-218, P26-036, P11-297
  ["theme colors, appearance and text size follow the settings, and go back", async (page, hub) => {
    await hub.open();
    await hub.settings({ appearance: "light", fontScales: { app: 1.2, markdownReport: 1, terminal: 1 }, uiTheme: { schemaVersion: 1, name: "Paper", colors: { "hub.canvas": "#112233" }, images: {} } });
    const look = "[document.documentElement.dataset.theme, getComputedStyle(document.querySelector('.hb')).backgroundColor, getComputedStyle(document.querySelector('.hb-nav-title')).fontSize]";
    await page.until("the theme", `${look}[1] === 'rgb(17, 34, 51)'`);
    const [appearance, , size] = await page.evaluate(look) as string[];
    same([appearance, Math.round(parseFloat(size!) * 10) / 10], ["light", 15.6]);
    await hub.settings();
    await page.until("back", `${look}[0] === 'dark' && ${look}[1] !== 'rgb(17, 34, 51)' && ${look}[2] === '13px'`);
  }],
  // parity: P21-004, P10-218, P26-171, P11-295
  ["another language changes every word of the window, and neither the place nor what is typed", async (page, hub) => {
    const pages = ["dashboard", "inbox", "meetings", "guides", "statistics", "plugins", "integrations", "vault", "memory", "calendar", "remote", "conversation", "settings"];
    const visit = async (): Promise<void> => {
      for (const name of pages) {
        await page.evaluate(`__hub.host.navigator.send({ type: "show", page: "${name}" })`);
        await page.until(`${name} is drawn`, `document.querySelector("#hub-page-${name}:not([data-hidden]) h1")?.textContent`);
      }
    };
    const words = "[...document.querySelectorAll('.hb-nav-title, .hb-page')].map((node) => node.id + ': ' + node.innerText)";
    const start = async (appLanguage: string): Promise<void> => {
      await hub.open();
      // An error is kept in the words it came in, here as on the Mac.
      await page.evaluate("__hub.source.answer = (name) => name === 'statistics.read' ? { ok: true, value: { generatedAt: '2026-12-01T00:00:00.000Z', records: [], usageSamples: [], pendingClassificationCount: 0, classificationEnabled: true } } : undefined");
      await hub.set("connection", HOST);
      await hub.settings({ appLanguage, sttProvider: "groq" });
      await visit();
    };
    await start("ko");
    await page.until("Korean", "document.documentElement.lang === 'ko'");
    const korean = await page.evaluate(words);
    await start("en");
    const field = "document.querySelector('.hs-key input')";
    const place = "(() => { let node = document.querySelector('.hs-key'); while (node && node.scrollHeight <= node.clientHeight + 1) node = node.parentElement; return node; })()";
    await page.evaluate(`(() => { const input = ${field}; input.focus(); globalThis.__type = (text) => { input.value = text; input.dispatchEvent(new Event("input", { bubbles: true })); }; __type("gsk_half"); ${place}.scrollTop = 200; globalThis.__field = input; })()`);
    const top = await page.evaluate(`${place}.scrollTop`);
    await hub.settings({ appLanguage: "ko", sttProvider: "groq" });
    await page.until("Korean", "document.documentElement.lang === 'ko'");
    same(await page.evaluate(`[${field} === __field, document.activeElement === __field, __field.value, ${place}.scrollTop]`), [true, true, "gsk_half", top]);
    await page.evaluate("__type('')");
    same(await page.evaluate(words), korean);
  }],
];
