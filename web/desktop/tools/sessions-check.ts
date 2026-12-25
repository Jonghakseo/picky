#!/usr/bin/env tsx
/** Pickles in the dock and their card while the Host is slow, says no, or is away, in a real browser. `node tools/check-all.mjs sessions`. */
import { github, pullRequest } from "../src/testing/panels";
import { agent, answers, change, compose, has, items, open, pause, press, REFUSED, sent, site, system, text, user } from "./card-kit";
import { hubDriver } from "./hub-check-kit";
import { ok, runChecks, same, type Page } from "./checks";

const ALT = 1;
const enter = (page: Page, modifiers = 0): Promise<void> => page.key("Enter", { keyCode: 13, text: "\r", modifiers });
const row = (id: string): string => `[data-row="${id}"]`;
const HELD_SEND = { "session.send": "() => new Promise((resolve) => { (globalThis.__sends ??= []).push(resolve); })" };
const settleSend = (page: Page, outcome: string): Promise<void> => page.evaluate(`globalThis.__sends.shift()(${outcome})`);
const setTopic = (page: Page, topic: string, change_: string): Promise<void> => page.evaluate(`(() => { const { source } = __picky; let state; source.subscribe(${JSON.stringify(topic)}, (next) => { state = next; })(); source.set(${JSON.stringify(topic)}, (${change_})(state)); })()`);
const failed = (code: string, message: string): string => `{ ok: false, error: { code: ${JSON.stringify(code)}, message: ${JSON.stringify(message)}, uncertain: false } }`;

async function dock(page: Page, recording = "conversation", lang = "en"): Promise<void> {
  await page.size(1280, 860);
  await page.open(`${site.origin}/?lang=${lang}&theme=light&recording=${recording}`);
  await page.move({ x: 5, y: 5 });
}
const order = (page: Page): Promise<string[]> => page.evaluate("[...document.querySelectorAll('.dock-list [data-entry]')].map((entry) => entry.dataset.entry)");
/** Above another row, and let go there. */
async function drop(page: Page, id: string, above: string): Promise<void> {
  await page.move(await page.centre(".dock-utilities"));
  await page.until("the dock is open", "document.querySelector('.dock.is-expanded') && document.querySelector('.dock-shell').getAnimations().length === 0");
  const from = await page.centre(row(id));
  const to = { x: from.x, y: (await page.box(row(above)))!.y - 6 };
  await page.drag(from, to);
  await page.until("it floats", has(".dock-floating .dock-row"));
  await page.mouse("mouseReleased", to);
}
const toast = (page: Page): Promise<string[]> => text(page, ".hud-toast");
async function closeCard(page: Page): Promise<void> {
  await press(page, ".hud-card-close");
  await page.until("the card closed", "document.querySelector('[data-card]') === null");
}
async function openCard(page: Page): Promise<void> {
  await page.click(row("one"));
  await page.until("the card is open", "document.querySelector('[data-card=one]:not(.is-opening) .msgs')");
}

try {
  await runChecks("sessions", [
    ["dropped rows stay where they were dropped from the first frame on, one move on top of the other, and go back after two silent seconds", async (page) => {
      // parity: P22-013, P22-014, P22-015, P22-016
      await dock(page);
      const before = await order(page);
      await answers(page, { "dock.moveSession": "() => new Promise(() => {})" });
      await page.evaluate("(() => { globalThis.__frames = []; const look = () => { globalThis.__frames.push([document.querySelector('.dock-floating .dock-row') !== null, document.querySelector('.dock-list [data-entry]').dataset.entry]); requestAnimationFrame(look); }; requestAnimationFrame(look); })()");
      await drop(page, "four", "one");
      await pause(150);
      const frames = await page.evaluate("globalThis.__frames") as Array<[boolean, string]>;
      const released = frames.map(([isFloating]) => isFloating).lastIndexOf(true) + 1;
      ok(released > 0 && released < frames.length, "it was let go");
      same(frames.slice(released).filter(([, first]) => first !== "session:four"), []);
      await drop(page, "two", "four");
      await page.until("both show", "[...document.querySelectorAll('.dock-list [data-row]')].map((node) => node.dataset.row).join() === 'two,four,one,three'");
      // Each names the neighbour it was dropped beside on the dock as it was drawn then.
      same(await sent(page, "dock.moveSession"), [{ sessionId: "four", placement: { kind: "before", anchorId: "one" } }, { sessionId: "two", placement: { kind: "before", anchorId: "four" } }]);
      await page.until("nobody answered", `JSON.stringify([...document.querySelectorAll('.dock-list [data-entry]')].map((entry) => entry.dataset.entry)) === ${JSON.stringify(JSON.stringify(before))}`, 8_000);
      same(await toast(page), []);
    }],
    ["without a layout to change nothing moves and nothing is asked", async (page) => {
      // parity: P22-019
      await dock(page);
      await answers(page, {});
      await setTopic(page, "dock", "(state) => ({ ...state, canEdit: false })");
      const before = await order(page);
      const [from, to] = [await page.centre(row("four")), await page.centre(row("one"))];
      await page.drag(from, to);
      same(await page.evaluate("document.querySelector('.dock-floating .dock-row')"), null);
      await page.mouse("mouseReleased", { x: to.x, y: to.y });
      await page.click(row("two"), { button: "right" });
      await page.until("the menu", has(".hud-menu"));
      await page.evaluate("[...document.querySelectorAll('.hud-menu-item')].find((item) => item.textContent === 'Remove from Group').click()");
      const group = async (item: string): Promise<void> => {
        await page.click('[data-group="group"]', { button: "right" });
        await page.until("the group's menu", has(".hud-menu .hud-menu-item"));
        await page.evaluate(`[...document.querySelectorAll('.hud-menu-item')].find((node) => node.textContent.startsWith(${JSON.stringify(item)})).click()`);
      };
      await group("Ungroup");
      await group("Rename");
      await page.until("the field has the keyboard", "document.activeElement?.matches('.hud-field')");
      await page.type("Release");
      await page.key("Enter", { keyCode: 13 });
      await page.until("the field is gone", "document.querySelector('.hud-field') === null");
      await page.move(await page.centre(".dock-utilities"));
      await page.until("the dock is open", "document.querySelector('.dock.is-expanded') && document.querySelector('.dock-shell').getAnimations().length === 0");
      await page.click('[data-group="group"] .dock-swatch');
      await page.until("the colors", "document.querySelectorAll('.hud-menu-swatch').length === 7");
      await page.evaluate("document.querySelectorAll('.hud-menu-item')[3].click()");
      await pause(1_000);
      same(await page.evaluate("__picky.source.sent.filter(({ name }) => name.startsWith('dock.')).map(({ name }) => name)"), []);
      same([await order(page), await toast(page)], [before, []]);
    }],
    ["a follow-up sent during a reply waits in the list above the composer, not in the conversation, and is there once", async (page) => {
      // parity: P22-104, P22-105
      await open(page, items(user("Go")), { recording: "working", table: HELD_SEND });
      await compose(page, "Then deploy");
      await enter(page, ALT);
      await page.until("it waits", "document.querySelector('.sm-line')?.innerText.includes('1')");
      await press(page, ".sm-line");
      await page.until("its row", has(".sm-row.is-sending"));
      same([await text(page, ".sm-row"), await page.evaluate("document.querySelector('.pending-send')"), await page.evaluate("document.querySelector('.sm-row .sm-tools')")], [["Then deploy"], null, null]);
      same(((await sent(page, "session.send")) as Array<{ kind: string }>).map(({ kind }) => kind), ["followUp"]);
      const list = (...queued: object[]): object => ({ items: queued, older: 0 });
      await change(page, { queue: { steers: list(), followUps: list({ id: "q1", text: "Then deploy", enqueuedAt: new Date().toISOString() }), scheduled: list(), held: list() } });
      await settleSend(page, "{ ok: true, value: null }");
      await page.until("the daemon's own row", has('[data-scheduled="q1"] .sm-tools'));
      same((await text(page, ".sm-row .sm-text")), ["Then deploy"]);
      // The conversation has it: a queue that still names it without an id is out of date.
      await change(page, { ...items(user("Go"), user("Then deploy")), queue: { steers: list(), followUps: list({ text: "Then deploy", enqueuedAt: "2026-12-20T01:01:30Z" }), scheduled: list(), held: list() } });
      await page.until("nothing waits", "document.querySelector('.sm') === null");
    }],
    ["a card that was closed and opened again cannot send a second time, and gets a refused message back ahead of what was typed since", async (page) => {
      // parity: P21-136, P22-103, P22-107
      await open(page, items(user("Go"), agent("Done")), { table: HELD_SEND });
      await compose(page, "First try");
      await enter(page);
      await page.until("it left", "globalThis.__sends?.length === 1");
      await closeCard(page);
      await openCard(page);
      await compose(page, "and more");
      await enter(page);
      await pause(200);
      same([(await sent(page, "session.send")).length, await page.evaluate("document.querySelector('.send-main').disabled")], [1, true]);
      await settleSend(page, failed("runtimeRestarting", "x"));
      await page.until("both are there", "document.querySelector('.composer-editor').value === 'First try\\n\\nand more'");
      ok((await text(page, ".hud-card-above .composer-note.is-error"))[0]!.length > 5, "it says why");
      await enter(page);
      await page.until("it goes out again", "globalThis.__sends.length === 1");
      same([await page.evaluate("document.querySelector('.hud-card-above .composer-note')"), ((await sent(page, "session.send")) as Array<{ text: string }>).at(-1)!.text], [null, "First try\n\nand more"]);
      await page.until("it left", "document.querySelector('.composer-editor').value === ''");
      // A reason that has no words of its own is the Host's.
      await settleSend(page, failed("sessionBusy", "The disk is full."));
      await page.until("the Host's words", "document.querySelector('.room')?.innerText.includes('Message not sent: The disk is full.') || document.querySelector('[data-card]').innerText.includes('Message not sent: The disk is full.')");
    }],
    ["a message sent while its folder is gone offers another folder in the card that is open then", async (page) => {
      // parity: P22-108, P23-029
      await open(page, items(user("Go"), agent("Done")), { table: HELD_SEND });
      await compose(page, "go on");
      await enter(page);
      await page.until("it left", "globalThis.__sends?.length === 1");
      await closeCard(page);
      await settleSend(page, failed("workingDirectoryMissing", "gone"));
      await openCard(page);
      await page.until("the way out", has(".ab-notice.is-folder .ab-buttons"));
      await answers(page, { "session.recoverFolder": "() => ({ ok: true, value: null })" });
      await page.click(".ab-notice .q-btn:last-child");
      await page.until("it is over", "document.querySelector('.ab-notice') === null");
      same(await sent(page, "session.recoverFolder"), [{ sessionId: "one" }]);
    }],
    ["a reply that was begun is still one when the card opens again, until it was sent", async (page) => {
      // parity: P21-141
      await open(page, items(user("Go"), agent("Shall I deploy?")));
      await page.evaluate(`(() => { const { source } = __picky; let draft = { text: "", attachments: [], replyTo: null, editorRevision: 0 }; source.answer = (name, args) => { if (name !== "draft.set") return { ok: true, value: null }; const { draftId, ...next } = args; draft = { ...draft, ...next, editorRevision: draft.editorRevision + 1 }; source.set("draft/one", draft); return { ok: true, value: { editorRevision: draft.editorRevision } }; }; })()`);
      const at = await page.centre('[data-message-id="m1"] .bubble');
      await page.click(at, { button: "right" });
      await page.until("its menu", has(".hud-menu"));
      await page.evaluate("[...document.querySelectorAll('.hud-menu-item')].find((node) => /Reply/.test(node.innerText)).click()");
      await page.until("the quote", "document.querySelector('.composer-reply-text')?.textContent.includes('Shall I deploy?')");
      await closeCard(page);
      await openCard(page);
      await page.until("still there", "document.querySelector('.composer-reply-text')?.textContent.includes('Shall I deploy?')");
      await compose(page, "Yes");
      await enter(page);
      await page.until("it left with the message", "document.querySelector('.composer-reply-text') === null");
      same((await sent(page, "session.send")).at(-1), { sessionId: "one", text: "Yes", kind: "followUp", replyTo: { role: "assistant", excerpt: "Shall I deploy?" } });
      await closeCard(page);
      await openCard(page);
      same(await page.evaluate("document.querySelector('.composer-reply-text')"), null);
    }],
    ["a plan stays open or folded with the card closed, and folds once when it is done", async (page) => {
      // parity: P21-194
      const plan = (...states: string[]): object => ({ todo: { updatedAt: "2026-12-20T01:00:00Z", tasks: states.map((status, index) => ({ id: `${index}`, content: `Step ${index + 1}`, status })) } });
      /** What a client is sent: the card's plan and the dock's count of it. */
      const show = async (...states: string[]): Promise<void> => {
        await change(page, plan(...states));
        await setTopic(page, "dock", `(state) => ({ ...state, rows: { ...state.rows, one: { ...state.rows.one, todo: { done: ${states.filter((state) => state === "completed").length}, total: ${states.length} } } } })`);
      };
      await open(page, plan("completed", "in_progress"), { recording: "working" });
      await show("completed", "in_progress");
      await press(page, ".todo-line");
      await page.until("the list", has(".todo-list"));
      await closeCard(page);
      await openCard(page);
      await page.until("still open", has(".todo-list"));
      await closeCard(page);
      await show("completed", "completed");
      await openCard(page);
      await page.until("the plan", has(".todo-line"));
      same(await page.evaluate("document.querySelector('.todo-list')"), null);
      await press(page, ".todo-line");
      await page.until("open again", has(".todo-list"));
      await closeCard(page);
      await openCard(page);
      await page.until("as the user left it", has(".todo-list"));
      // The agent goes on with another plan while the list is open: it starts folded, here and in the next card.
      await show("completed", "in_progress");
      await page.until("folded", "document.querySelector('.todo-list') === null");
      await closeCard(page);
      await openCard(page);
      await page.until("the plan", has(".todo-line"));
      same(await page.evaluate("document.querySelector('.todo-list')"), null);
    }],
    ["a name, a copy, a folder list and a group that did not change say so in one toast with the reason", async (page) => {
      // parity: P22-033, P22-125, P22-126, P22-127
      await open(page, { ...items(user("Go"), agent("Done")), meta: { piSessionFilePath: "/s.jsonl" } });
      const rename = async (name: string): Promise<void> => {
        const { x, y } = await page.centre(".hdr-title");
        await page.click({ x, y });
        await page.mouse("mousePressed", { x, y }, { clickCount: 2 });
        await page.mouse("mouseReleased", { x, y }, { clickCount: 2 });
        await page.until("the field", "document.activeElement?.matches('.hud-card-title-field')");
        await page.evaluate("document.activeElement.select()");
        await page.type(name);
        await page.key("Enter", { keyCode: 13 });
      };
      const said = (title: string, reason: string): Promise<void> => page.until(title, `(() => { const toasts = [...document.querySelectorAll('.hud-toast')]; return toasts.length === 1 && toasts[0].innerText.includes(${JSON.stringify(title)}) && toasts[0].innerText.includes(${JSON.stringify(reason)}); })()`);
      await answers(page, { "session.rename": `() => (${failed("ownerUnavailable", "x")})` });
      await rename("x".repeat(201));
      await said("Couldn't rename the Pickle", "200");
      same(await sent(page, "session.rename"), []);
      await rename("Release");
      await said("Couldn't rename the Pickle", "This Pickle is starting or stopping. Try renaming it again in a moment.");
      const menu = async (name: string): Promise<void> => {
        await press(page, ".hdr-menu");
        await page.until("the menu", has(".room-menu"));
        await page.evaluate(`[...document.querySelectorAll('.menu-action')].find((node) => node.innerText.startsWith(${JSON.stringify(name)})).click()`);
      };
      await answers(page, { "pickle.duplicate": `() => (${failed("failed", "The copy did not start.")})`, "folders.pin": `() => (${failed("failed", "The list is locked.")})`, "session.archive": `() => (${failed("failed", "It still works.")})` });
      await menu("Duplicate");
      await said("Couldn't duplicate the Pickle", "The copy did not start.");
      same(await page.evaluate("document.querySelector('.room-foot > .composer-note')"), null);
      await closeCard(page);
      await page.click(".dock-utilities .is-new");
      await page.until("a folder", has('.hud-folder [title="Pin folder"]'));
      await press(page, '.hud-folder [title="Pin folder"]');
      await said("Couldn't update the folder list", "The list is locked.");
      // Lists the Host did not send yet: the buttons stay and say so.
      await setTopic(page, "dock", "(state) => ({ ...state, canEditFolders: false })");
      await press(page, '.hud-folder [title="Pin folder"]');
      await said("Couldn't update the folder list", "The Pickle folder lists are not ready to change yet.");
      same((await sent(page, "folders.pin")).length, 1);
      await page.key("Escape", { keyCode: 27 });
      await page.click('[data-group="group"]', { button: "right" });
      await page.until("the group's menu", has(".hud-menu .hud-menu-item"));
      await page.evaluate("[...document.querySelectorAll('.hud-menu-item')].at(-1).click()");
      await page.until("it asks", has(".hud-dialog .is-danger"));
      await press(page, ".hud-dialog .is-danger");
      await said("Couldn't delete the group and archive its Pickles", "It still works.");
      same([await sent(page, "dock.removeGroup"), await page.evaluate("document.querySelector('.hud-dialog')")], [[], null]);
    }],
    ["a branch's pull request is there when its card opens for the first time, and is asked for again after five minutes", async (page) => {
      // parity: P22-161, P22-162, P22-151
      const summary = { kind: "summary", repositoryName: "shop", branchName: "main", hasUncommittedChanges: false, insertions: 0, deletions: 0, aheadCount: 0, behindCount: 0, remoteWebURL: "https://github.com/acme/shop" };
      const found = { kind: "pullRequest", pullRequest: { number: 7, title: "Found", url: "https://github.com/acme/shop/pull/7", state: "open" } };
      await dock(page);
      await page.evaluate(`(() => { globalThis.__pull = ${JSON.stringify(found)}; __picky.source.answer = (name, args) => (name !== "repository.query" ? { ok: true, value: null } : globalThis.__lostAll || (globalThis.__lost && args.query.kind === "pullRequest") ? { ok: false, error: { code: "noAnswer", message: "", uncertain: true } } : { ok: true, value: { document: args.query.kind === "summary" ? { ...${JSON.stringify(summary)} } : globalThis.__pull, fingerprint: "f" } }); })()`);
      await setTopic(page, "dock", "(state) => ({ ...state, rows: { ...state.rows, one: { ...state.rows.one, cwd: '/Users/me/shop' } } })");
      // The connection comes: now the folders can be asked about.
      await setTopic(page, "connection", "(state) => ({ ...state, status: 'connecting' })");
      await pause(50);
      await setTopic(page, "connection", "(state) => ({ ...state, status: 'connected' })");
      const asked = "__picky.source.sent.filter(({ name, args }) => name === 'repository.query' && args.query.kind === 'pullRequest').length";
      await page.until("the folder was looked up", `${asked} >= 1`);
      await pause(50);
      const before = await page.evaluate(asked) as number;
      await page.evaluate("(() => { globalThis.__first = null; const look = () => { const node = document.querySelector('[data-card] .cx-line'); if (node) globalThis.__first = node.innerText; else requestAnimationFrame(look); }; requestAnimationFrame(look); })()");
      await openCard(page);
      ok((await page.evaluate("globalThis.__first") as string).includes("#7"), "in its first frame");
      same(await page.evaluate(asked), before);
      const move = async (minutes: number): Promise<void> => {
        await page.evaluate(`(() => { const now = Date.now.bind(Date); Date.now = () => now() + ${minutes * 60_000}; })()`);
        await setTopic(page, "session/one", `(state) => ({ ...state, session: { ...state.session, meta: { ...state.session.meta, updatedAt: new Date(Date.now()).toISOString() } } })`);
      };
      // Not before 300 seconds are over.
      await move(4.8);
      await pause(1_000);
      same(await page.evaluate(asked), before);
      await page.evaluate("globalThis.__lost = true");
      await move(0.3);
      await page.until("asked again", `${asked} === ${before + 1}`);
      await pause(200);
      ok((await text(page, ".cx-line"))[0]!.includes("#7"), "no answer leaves it as it was");
      // The folder's own values stay too when nothing about it is answered.
      const line = (await text(page, ".cx-line"))[0]!;
      ok(line.includes("main"), line);
      await page.evaluate("globalThis.__lostAll = true");
      await move(2);
      await pause(1_000);
      same((await text(page, ".cx-line"))[0], line);
      await page.evaluate("globalThis.__lostAll = false");
      await page.evaluate("globalThis.__lost = false; globalThis.__pull = { kind: 'pullRequest' };");
      await move(1);
      await page.until("none is left", "!document.querySelector('.cx-line').innerText.includes('#7')");
      same(await page.evaluate(asked), before + 2);
    }],
    ["an action whose connection was lost ends without a word, and Edit opens the style itself", async (page) => {
      // parity: P22-182, P23-225
      await open(page, {}, { recording: "panels", table: { "github.action": "() => new Promise((resolve) => { globalThis.__done = resolve; })" } });
      const set = (more: object): Promise<void> => page.evaluate(`__picky.source.set("github", ${JSON.stringify(github(pullRequest(more)))})`);
      await set({ mergeStateStatus: "BEHIND", activity: null });
      await page.click(".cx-pull");
      await page.until("the button", has(".gh-status .gh-split-main"));
      await press(page, ".gh-status .gh-split-main");
      await page.until("under way", has(".gh-working"));
      await page.evaluate("globalThis.__done({ ok: false, error: { code: 'noAnswer', message: 'lost', uncertain: true, noAnswer: 'disconnected' } })");
      await page.until("it stopped waiting", `${has(".gh-working")} === null && ${has(".gh-status .gh-split-main")}`);
      same(await page.evaluate("document.querySelector('.gh-failure')"), null);
      await press(page, ".gh-status .gh-split-main");
      await page.until("under way", has(".gh-working"));
      await page.evaluate("globalThis.__done({ ok: true, value: { ok: false, message: 'gh: Resource not accessible' } })");
      await page.until("gh's own reason", "document.querySelector('.gh-failure')?.innerText.includes('gh: Resource not accessible')");
      await press(page, ".gh-settings");
      await page.until("the style", has(".gh-preview .gh-link"));
      await press(page, ".gh-preview .gh-link");
      same((await sent(page, "shell.openWindow")).at(-1), { window: { kind: "hub", page: "integrations", itemId: "ask" } });
    }],
    ["news put off comes back with the next activity, and a style that is paused is taken up again", async (page) => {
      // parity: P22-170, P23-230, P23-226, P23-227
      await open(page, {}, { recording: "panels" });
      const activity = pullRequest().activity!;
      const set = (more: object): Promise<void> => page.evaluate(`__picky.source.set("github", ${JSON.stringify(github(pullRequest(more)))})`);
      await page.click(".cx-pull");
      await page.until("what is new", has('.gh-event[data-mode="manual"]'));
      await page.evaluate("[...document.querySelectorAll('.gh-event .gh-pill')].find((node) => node.innerText === 'Later').click()");
      await page.until("folded", has('.gh-event[data-mode="collapsed"]'));
      await set({ checkedAt: "2026-12-20T03:10:00Z" });
      await pause(50);
      same(await page.evaluate("document.querySelector('.gh-event').dataset.mode"), "collapsed");
      // Put off for the Pickle, not for this card.
      await closeCard(page);
      await openCard(page);
      await page.click(".cx-pull");
      await page.until("still folded", has('.gh-event[data-mode="collapsed"]'));
      await set({ activity: { ...activity, at: "2026-12-20T03:11:00Z" } });
      await page.until("another one", has('.gh-event[data-mode="manual"]'));
      await set({ autoManage: true, autoManagePaused: true });
      await page.until("paused", has(".gh-paused .gh-link"));
      await press(page, ".gh-paused .gh-link");
      same((await sent(page, "github.setAutoManage")).at(-1), { sessionId: "one", repo: "acme/shop", number: 482, on: true });
      await set({ viewerCanWrite: false, mergeStateStatus: "CLEAN", activity: null });
      await page.until("nothing to press", `${has(".gh-status")} !== null && ${has(".gh-status-button")} === null`);
      await press(page, ".gh-row-head");
      await page.until("the reviewers", has(".gh-reviewer"));
      same(await page.evaluate("document.querySelector('.gh-compact')"), null);
      await set({ unreadable: true });
      await page.until("it says that it cannot be read", "document.querySelector('.gh-popover').innerText.includes(\"can't see this PR\")");
      ok((await text(page, ".cx-pull"))[0]!.includes("482"), "the last values stay on the line");
    }],
    ["the service's card says what the dashboard says, and leads to it and to the download page", async (page) => {
      // parity: P21-074
      await dock(page, "notices");
      await answers(page, {});
      await page.evaluate("__picky.shell.openExternal = (url) => (globalThis.__opened ??= []).push(url)");
      const failure = (more: string): Promise<void> => setTopic(page, "connection", `(state) => ({ ...state, service: { status: 'failed', failure: { message: '', restartAttempts: 3, ${more} } } })`);
      const button = (name: string): Promise<void> => page.evaluate(`[...document.querySelectorAll('[data-corner=service] button')].find((node) => node.innerText.trim() === ${JSON.stringify(name)}).click()`);
      await failure("cause: 'filesMissing'");
      await page.until("a broken install", "[...document.querySelectorAll('[data-corner=service] button')].some((node) => node.innerText.trim() === 'Open Download Page' || /download/i.test(node.innerText))");
      await page.evaluate("[...document.querySelectorAll('[data-corner=service] button')].find((node) => /download/i.test(node.innerText)).click()");
      same(await page.evaluate("globalThis.__opened"), ["https://picky.day"]);
      await button("Details");
      same((await sent(page, "shell.openWindow")).at(-1), { window: { kind: "hub", page: "dashboard" } });
      await failure("cause: 'launchFailed'");
      await page.until("another failure", "!/download/i.test(document.querySelector('[data-corner=service]').innerText)");
      const [said] = (await page.evaluate("document.querySelector('[data-corner=service]').innerText") as string).split("\n").map((line) => line.trim()).filter(Boolean);
      const hub = hubDriver(page, site.origin);
      await hub.open();
      await hub.settings();
      const lost = (cause: string): Promise<void> => hub.set("connection", { status: "hostMissing", sessions: "pending", everLoaded: false, host: null, service: { status: "failed", failure: { cause, message: "", restartAttempts: 3 } } });
      await page.click("#hub-nav-dashboard");
      await lost("launchFailed");
      await page.until("the same on the dashboard", `document.querySelector("#hub-page-dashboard .hd-health")?.innerText.includes(${JSON.stringify(said)})`);
      await lost("filesMissing");
      await page.until("the broken install", "/download/i.test(document.querySelector('#hub-page-dashboard .hd-health').innerText)");
      await page.evaluate("__hub.host.shell.openExternal = (url) => { globalThis.__opened = url; }");
      await page.evaluate("[...document.querySelectorAll('#hub-page-dashboard .hd-health-buttons button')].find((node) => /download/i.test(node.innerText)).click()");
      same(await page.evaluate("globalThis.__opened"), "https://picky.day");
    }],
    ["a Pickle that is gone, a group without a name and a Pickle without one are said in words", async (page) => {
      // parity: P21-102, P22-002, P22-060
      await dock(page, "conversation", "ko");
      await setTopic(page, "dock", "(state) => ({ ...state, rows: { ...state.rows, four: { ...state.rows.four, title: 'New Pickle \u00b7 shop', titleOrigin: undefined }, one: { ...state.rows.one, title: 'New Pickle' } }, entries: state.entries.map((entry) => entry.kind === 'group' ? { ...entry, group: { ...entry.group, name: '  ' } } : entry) })");
      const label = (selector: string): Promise<string> => page.evaluate(`document.querySelector('${selector} .dock-hit').getAttribute('aria-label')`);
      await page.until("the names", "document.querySelector('[data-row=four] .dock-title').textContent === '\uc0c8 \ud53c\ud074 \u00b7 shop'");
      ok((await label(row("one"))).includes("New Pickle"), "a name the user typed is as they typed it");
      ok((await text(page, '[data-group="group"] .dock-title'))[0]! !== "" && (await label('[data-group="group"]')).includes("\uadf8\ub8f9"), "a group without a name has one");
      await answers(page, {});
      await openCard(page);
      await setTopic(page, "session/one", "() => ({ availability: 'missing' })");
      await page.until("a sentence, not a blank card", "document.querySelector('.hud-card-missing')?.innerText.length > 5");
      ok(await page.evaluate("document.querySelector('.dock') !== null"), "the dock goes on");
    }],
    ["group colors are the Mac's in light and dark, in its order, on swatches of ten points", async (page) => {
      // parity: P22-003, P22-004, P22-005, P22-006
      const COLORS = { light: ["#71717a", "#d97706", "#059669", "#2563eb", "#7c3aed", "#db2777", "#dc2626"], dark: ["#8c8c92", "#f1a10d", "#34d399", "#70b8ff", "#a78bfa", "#ec4899", "#ff6369"] };
      const hex = (color: string): string => `#${color.match(/\d+/g)!.slice(0, 3).map((part) => Number(part).toString(16).padStart(2, "0")).join("")}`;
      for (const theme of ["light", "dark"] as const) {
        await page.size(1280, 860);
        await page.open(`${site.origin}/?lang=en&theme=${theme}&recording=conversation`);
        await setTopic(page, "dock", "(state) => ({ ...state, entries: state.entries.map((entry) => entry.kind === 'group' ? { ...entry, group: { ...entry.group, colorRaw: 42 } } : entry) })");
        await page.move(await page.centre(".dock-utilities"));
        await page.until("the dock is open", "document.querySelector('.dock.is-expanded') && document.querySelector('.dock-shell').getAnimations().length === 0");
        await page.click('[data-group="group"] .dock-swatch');
        await page.until("the colors", "document.querySelectorAll('.hud-menu-swatch').length === 7");
        const swatches = await page.evaluate("[...document.querySelectorAll('.hud-menu-swatch')].map((node) => { const { backgroundColor, borderRadius, width, height } = getComputedStyle(node); return [backgroundColor, borderRadius, width, height]; })") as string[][];
        same(swatches.map(([color]) => hex(color!)), COLORS[theme]);
        same([...new Set(swatches.map(([, ...shape]) => shape.join()))], ["2.5px,10px,10px"]);
        // A number this build does not know.
        same(await page.evaluate("getComputedStyle(document.querySelector('[data-group=group] .dock-swatch'), '::before').backgroundColor"), swatches[2]![0]);
      }
    }],
    ["a message of a kind this build does not know is a line of the system, and a broken link takes nothing with it", async (page) => {
      // parity: P23-019, P23-020
      const link = (id: string, kind: string, url: string): object => ({ id, kind, title: id, url, updatedAt: "2026-12-20T03:00:00Z" });
      await open(page, { ...items(user("Go"), { kind: "agent_hologram", text: "From a newer Picky" }, system({ text: "A known line" })), artifacts: { older: 0, items: [link("broken", "github", "http://[oops"), link("odd", "link", "https://example.com/\ubcf4\uace0\uc11c 1")] } });
      await page.until("the unknown one", "document.querySelector('.msgs').innerText.includes('From a newer Picky')");
      const kinds = await page.evaluate("['From a newer Picky', 'A known line'].map((words) => [...document.querySelectorAll('.msg')].find((node) => node.innerText.includes(words)).firstElementChild.className)") as string[];
      same(kinds[0], kinds[1]);
      await page.evaluate("__picky.shell.openExternal = (url) => (globalThis.__opened ??= []).push(url)");
      await press(page, ".cx-chevron");
      await page.until("the details", has(".cx-badge.cx-tray"));
      same(await page.evaluate("[...document.querySelectorAll('.cx-badge:not(.cx-tray)')].map((node) => node.dataset.kind)"), ["generic"]);
      await press(page, ".cx-badge:not(.cx-tray)");
      same(await page.evaluate("globalThis.__opened"), ["https://example.com/%EB%B3%B4%EA%B3%A0%EC%84%9C%201"]);
      ok((await text(page, ".cx-tray"))[0]!.includes("2"), "both are in the list");
    }],
    ["a push that lost its connection claims nothing, and the counts are read again", async (page) => {
      // parity: P22-156
      await open(page, {}, { table: { "repository.query": "() => ({ ok: true, value: { document: { kind: 'summary', repositoryName: 'shop', branchName: 'main', hasUncommittedChanges: false, insertions: 0, deletions: 0, aheadCount: globalThis.__ahead ?? 2, behindCount: 0 }, fingerprint: 'f' } })", "repository.remote": "() => { globalThis.__ahead = 0; return { ok: false, error: { code: 'noAnswer', message: 'lost', uncertain: true, noAnswer: 'disconnected' } }; }" } });
      await page.until("two commits wait", "document.querySelector('.cx-remote.is-push')?.innerText.includes('2')");
      await page.click(".cx-remote.is-push");
      await page.until("they are gone", "document.querySelector('.cx-line') !== null && document.querySelector('.cx-remote') === null");
      same(await toast(page), []);
      // The Host's worker died under it: git may be done.
      await open(page, {}, { table: { "repository.query": "() => ({ ok: true, value: { document: { kind: 'summary', repositoryName: 'shop', branchName: 'main', hasUncommittedChanges: false, insertions: 0, deletions: 0, aheadCount: globalThis.__ahead ?? 3, behindCount: 0 }, fingerprint: 'f' } })", "repository.remote": `() => { globalThis.__ahead = 0; return ${failed("repositoryUnavailable", "The worker ended.")}; }` } });
      await page.until("three commits wait", "document.querySelector('.cx-remote.is-push')?.innerText.includes('3')");
      await page.click(".cx-remote.is-push");
      await page.until("they are gone", "document.querySelector('.cx-line') !== null && document.querySelector('.cx-remote') === null");
      same(await toast(page), []);
    }],
    ["archiving a Pickle that still works asks what happens to the work, and keeping it is an answer", async (page) => {
      // parity: P22-086, P23-185
      await dock(page);
      await answers(page, { "session.archive": `({ mode }) => (mode ? { ok: true, value: null } : ${failed("archive_mode_required", "x")})` });
      const archive = async (): Promise<void> => {
        await page.click(row("two"), { button: "right" });
        await page.until("the menu", has(".hud-menu"));
        await page.evaluate("[...document.querySelectorAll('.hud-menu-item')].find((item) => item.textContent === 'Archive').click()");
        await page.until("it asks", "document.querySelectorAll('.hud-dialog button').length === 3");
      };
      const answer = async (index: number): Promise<void> => {
        await page.evaluate(`document.querySelectorAll('.hud-dialog button')[${index}].click()`);
        await page.until("answered", "document.querySelector('.hud-dialog') === null");
      };
      for (const index of [0, 1, 2]) {
        await archive();
        await answer(index);
      }
      await pause(50);
      same(((await sent(page, "session.archive")) as Array<{ mode?: string }>).map(({ mode }) => mode ?? null), [null, null, "stopThenArchive", null, "continue"]);
      await answers(page, { "session.archive": `() => (${failed("failed", "The process does not end.")})` });
      await page.click(row("two"), { button: "right" });
      await page.until("the menu", has(".hud-menu"));
      await page.evaluate("[...document.querySelectorAll('.hud-menu-item')].find((item) => item.textContent === 'Archive').click()");
      await page.until("why not", "document.querySelector('.hud-dialog')?.innerText.includes('Picky could not finish the request. Try again in a moment.')");
      // The Host's own words are there to copy.
      await page.evaluate("[...document.querySelectorAll('.hud-dialog button')].find((node) => node.innerText === 'Copy Error Details').click()");
      await page.until("copied", "__picky.source.sent.some(({ name, args }) => name === 'shell.writeClipboard' && args.text === 'The process does not end.')");
      ok(await page.evaluate(`document.querySelector('${row("two")}') !== null`), "it is still in the dock");
    }],
    ["a Pickle that arrives finished does not flash", async (page) => {
      // parity: P21-192
      await dock(page);
      await setTopic(page, "dock", "(state) => ({ ...state, rows: { ...state.rows, fresh: { ...state.rows.one, id: 'fresh', status: 'completed' }, two: { ...state.rows.two, status: 'completed' } }, entries: [...state.entries, { kind: 'session', id: 'fresh' }] })");
      const flashes = (id: string): string => `document.querySelector('${row(id)} .dock-row-flash').getAnimations().length`;
      await page.until("the one that was watched flashes", `${flashes("two")} === 1`);
      same(await page.evaluate(flashes("fresh")), 0);
    }],
    ["a message opens as a report beside the card, and the same one again closes it", async (page) => {
      // parity: P21-208
      await open(page, items(user("Go"), agent(`First. ${"word ".repeat(60)}`), user("And?"), agent(`Second. ${"word ".repeat(60)}`)));
      const button = `[data-message-id="m3"] .by-button.is-report`;
      await press(page, button);
      await page.until("that one", "document.querySelector('.hud-side-panel .pn-report')?.innerText.includes('Second.')");
      await press(page, '[data-message-id="m1"] .by-button.is-report');
      await page.until("the other in its place", "document.querySelector('.hud-side-panel .pn-report')?.innerText.includes('First.')");
      await press(page, '[data-message-id="m1"] .by-button.is-report');
      await page.until("closed", "document.querySelector('.hud-side-panel') === null");
    }],
    ["the use of the context is shown in tokens and percent, or as not known", async (page) => {
      // parity: P23-022
      await open(page, items(user("Go"), agent("Done")));
      ok((await text(page, ".ctx"))[0]!.includes("42%"), "the percent");
      await press(page, ".ctx");
      await page.until("the numbers", "document.querySelector('.usage-detail')?.innerText.includes('84,000') && document.querySelector('.usage-detail').innerText.includes('200,000')");
      await page.key("Escape", { keyCode: 27 });
      await change(page, { meta: { contextUsage: { tokens: null, contextWindow: 200_000, percent: null } } });
      await page.until("not known", "document.querySelector('.ctx').innerText.includes('?')");
    }],
    ["suggestions come for the characters the Pickle named, and a late one does not touch what was typed since", async (page) => {
      // parity: P23-071, P23-072
      await open(page, items(user("Go"), agent("Done")), { table: {
        "session.autocomplete.capabilities": "() => ({ ok: true, value: { triggerCharacters: ['#'] } })",
        "session.autocomplete.query": "() => new Promise((resolve) => { (globalThis.__asked ??= []).push(() => resolve({ ok: true, value: { generation: 1, prefix: '#1', items: [{ value: '#12', label: 'Issue 12' }] } })); })",
      } });
      await compose(page, "see #1");
      await page.until("it was asked", "globalThis.__asked?.length === 1");
      await page.type("3 now");
      await page.evaluate("globalThis.__asked.shift()()");
      await pause(300);
      same([await page.evaluate("document.querySelector('.slash-panel')"), await page.evaluate("document.querySelector('.composer-editor').value")], [null, "see #13 now"]);
      await page.type(" #1");
      await page.until("it was asked again", "globalThis.__asked.length >= 1");
      await page.evaluate("globalThis.__asked.forEach((answer) => answer())");
      await page.until("the suggestion", "document.querySelector('.slash-row')?.innerText.includes('Issue 12')");
    }],
    ["the commands say where they come from, and going back is one of them where there is something to go back in", async (page) => {
      // parity: P21-144, P23-070
      const commands = ["extension", "prompt", "skill", "builtin"].map((source) => ({ name: `t-${source}`, description: `Does ${source}`, source }));
      const table = { "session.slashCommands": `() => ({ ok: true, value: { commands: ${JSON.stringify(commands)} } })` };
      await open(page, { ...items(user("Go"), agent("Done")), meta: { piSessionFilePath: "/s.jsonl" } }, { table });
      await compose(page, "/");
      await page.until("the list", "document.querySelectorAll('.slash-row').length === 5");
      const rows = await text(page, ".slash-row");
      ok(rows[0]!.startsWith("/tree") && rows[0]!.includes("Rewind to an earlier message") && rows[0]!.includes("Built-in"), rows[0]!);
      same(["Extension", "Prompt", "Skill", "Built-in"].map((badge, index) => rows[index + 1]!.includes(badge) && rows[index + 1]!.includes("Does ")), [true, true, true, true]);
      await open(page, items(user("Go"), agent("Done")), { table });
      await compose(page, "/");
      await page.until("the list", "document.querySelectorAll('.slash-row').length === 4");
    }],
  ]);
} finally {
  await site.close();
}
