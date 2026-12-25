#!/usr/bin/env tsx
/** What the dock, the card and the popover say of one Pickle, word by word, in a real browser. `node tools/check-all.mjs pickles`. */
import { DETAIL, github, pullRequest } from "../src/testing/panels";
import { agent, answers, change, compose, has, items, open, pause, press, sent, site, text, user } from "./card-kit";
import { ok, runChecks, same, type Page } from "./checks";

const ALT = 1;
const AT = "2026-12-20T01:00:00Z";
const list = (...of: object[]): object => ({ older: 0, items: of });
const setTopic = (page: Page, topic: string, change_: string): Promise<void> => page.evaluate(`(() => { const { source } = __picky; let state; source.subscribe(${JSON.stringify(topic)}, (next) => { state = next; })(); source.set(${JSON.stringify(topic)}, (${change_})(state)); })()`);
const row = (id: string): string => `[data-row="${id}"]`;
async function dock(page: Page): Promise<void> {
  await page.size(1280, 860);
  await page.open(`${site.origin}/?lang=en&theme=light&recording=conversation`);
}
const setGithub = (page: Page, more: object, session: object = {}): Promise<void> => page.evaluate(`__picky.source.set("github", ${JSON.stringify(github(pullRequest(more), session))})`);
async function popover(page: Page): Promise<void> {
  await open(page, {}, { recording: "panels" });
  await page.click(".cx-pull");
  await page.until("the popover", has(".gh-popover"));
}

try {
  await runChecks("pickles", [
    ["each of the seven states has its own word in the dock", async (page) => {
      // parity: P23-021
      await dock(page);
      const states = { queued: "Queued", running: "Running", waiting_for_input: "Waiting for your input", blocked: "Blocked", completed: "Completed", failed: "Failed", cancelled: "Cancelled" };
      await setTopic(page, "dock", `(state) => { const { nextScheduledAt, ...one } = state.rows.one; const states = ${JSON.stringify(Object.keys(states))}; return { ...state, rows: Object.fromEntries(states.map((status) => [status, { ...one, id: status, status, unread: false }])), entries: states.map((id) => ({ kind: "session", id })) }; }`);
      await page.until("the rows", "document.querySelectorAll('[data-row]').length === 7");
      same(await page.evaluate("[...document.querySelectorAll('[data-row]')].map((node) => node.querySelector('.dock-hit').getAttribute('aria-description'))"), Object.values(states));
    }],
    ["a drop stays for two seconds without an answer, goes back when the connection is lost, and gives way to what the Host stored", async (page) => {
      // parity: P22-013, P22-014, P21-104
      const order = "[...document.querySelectorAll('.dock-list [data-row]')].map((node) => node.dataset.row).join()";
      const drop = async (): Promise<void> => {
        await page.move(await page.centre(".dock-utilities"));
        await page.until("the dock is open", "document.querySelector('.dock.is-expanded') && document.querySelector('.dock-shell').getAnimations().length === 0");
        const from = await page.centre(row("four"));
        const to = { x: from.x, y: (await page.box(row("one")))!.y - 6 };
        await page.drag(from, to);
        await page.until("it floats", has(".dock-floating .dock-row"));
        await page.mouse("mouseReleased", to);
        await page.until("it is first", `${order}.startsWith('four,')`);
      };
      await dock(page);
      const before = await page.evaluate(order) as string;
      // Measured in the page, so that a slow check does not count.
      await answers(page, { "dock.moveSession": `() => { const asked = performance.now(); const look = () => { if (${order} === ${JSON.stringify(before)}) globalThis.__back = performance.now() - asked; else setTimeout(look, 10); }; setTimeout(look, 500); return new Promise(() => {}); }` });
      await drop();
      await page.until("it went back", "globalThis.__back !== undefined", 20_000);
      const back = await page.evaluate("globalThis.__back") as number;
      ok(back > 1_900 && back < 3_000, `after ${Math.round(back)} ms`);
      await answers(page, { "dock.moveSession": "() => new Promise((resolve) => { globalThis.__answer = resolve; })" });
      await drop();
      await page.evaluate("globalThis.__answer({ ok: false, error: { code: 'noAnswer', message: 'lost', uncertain: true, noAnswer: 'disconnected' } })");
      await page.until("back at once", `${order} === ${JSON.stringify(before)}`);
      same(await text(page, ".hud-toast"), []);
      await drop();
      // Another client moved one meanwhile: the Host's order is not the preview's.
      await setTopic(page, "dock", "(state) => ({ ...state, entries: [...state.entries.filter((entry) => entry.kind === 'group'), { kind: 'session', id: 'four' }, { kind: 'session', id: 'one' }] })");
      await page.evaluate("globalThis.__answer({ ok: true, value: null })");
      await page.until("the Host's", `${order} === 'two,three,four,one'`);
    }],
    ["only what this page did itself shows a toast when it fails", async (page) => {
      // parity: P22-127
      await dock(page);
      await answers(page, { "session.rename": "() => ({ ok: false, error: { code: 'failed', message: 'no', uncertain: false } })" });
      // As the Hub does it; the phone does not even pass through here.
      await page.evaluate("__picky.source.command('session.rename', { sessionId: 'one', title: 'x' })");
      await pause(1_000);
      same(await text(page, ".hud-toast"), []);
    }],
    ["a folder that is not a whole path shows nothing of a repository", async (page) => {
      // parity: P22-152
      // client-core refuses the question, and the Host never hears it (web/client-core/src/commands/pickle-messages.test.ts).
      await open(page, { ...items(user("Go")), meta: { cwd: "shop" } }, { table: { "repository.query": "() => ({ ok: false, error: { code: 'invalid', message: 'no', uncertain: false } })" } });
      await pause(1_000);
      same(await page.evaluate("[document.querySelector('.cx-pull'), document.querySelector('.cx-remote'), document.querySelectorAll('.hud-toast').length]"), [null, null, 0]);
    }],
    ["a message that was sent leaves neither words nor files in the draft, and its Pickle is the selected one", async (page) => {
      // parity: P22-110
      await dock(page);
      await page.evaluate("__picky.source.set('draft/one', { text: '', attachments: ['picky://hub/usage'], replyTo: null, editorRevision: 1 })");
      await answers(page, {});
      await change(page, items(user("Go"), agent("Done")));
      await page.click(row("one"));
      await page.until("the card is open", "document.querySelector('[data-card=one]:not(.is-opening) .msgs')");
      same(((await sent(page, "ui.openCard")).at(-1) as { sessionId: string }).sessionId, "one");
      await compose(page, "And now");
      await page.key("Enter", { keyCode: 13, text: "\r" });
      await page.until("it was sent", "__picky.source.sent.some(({ name }) => name === 'session.send')");
      await page.until("the draft is empty", "(() => { const last = __picky.source.sent.filter(({ name }) => name === 'draft.set' || name === 'draft.clear').at(-1); return last?.args.text === ''; })()");
      same((await sent(page, "session.send")).map((args) => (args as { attachments?: string[] }).attachments), [["picky://hub/usage"]]);
      // The files were taken out by name, not left out.
      await page.until("no files", "__picky.source.sent.filter(({ name, args }) => name === 'draft.set' && args.attachments !== undefined).at(-1)?.args.attachments.length === 0");
      same(await page.evaluate("document.querySelector('.composer-editor').value"), "");
    }],
    ["a reply makes its Pickle the selected one, however long its card has been open", async (page) => {
      // parity: P21-141
      await open(page, items(user("Go"), agent("Shall I deploy?")));
      same(await sent(page, "ui.select"), []);
      await page.click(await page.centre('[data-message-id="m1"] .bubble'), { button: "right" });
      await page.until("its menu", has(".hud-menu"));
      await page.evaluate("[...document.querySelectorAll('.hud-menu-item')].find((node) => node.innerText === 'Reply').click()");
      await page.until("the quote", has(".composer-reply-text"));
      same(await sent(page, "ui.select"), [{ sessionId: "one" }]);
      // The button beside the bubble does the same, also for the message that is quoted already.
      await press(page, '[data-message-id="m1"] [aria-label="Reply"]');
      await page.until("selected again", "__picky.source.sent.filter(({ name }) => name === 'ui.select').length === 2");
      await press(page, '[data-message-id="m0"] [aria-label="Reply"]');
      await page.until("the other quote", "document.querySelector('.composer-reply-text')?.textContent.includes('Go')");
      same(await sent(page, "ui.select"), [{ sessionId: "one" }, { sessionId: "one" }, { sessionId: "one" }]);
    }],
    ["what was done on another display shows in this card too", async (page) => {
      // parity: P21-194, P22-103, P22-170, P22-176
      const plan = { todo: { updatedAt: AT, tasks: [{ id: "1", content: "Step 1", status: "completed" }, { id: "2", content: "Step 2", status: "in_progress" }] } };
      await open(page, plan, { recording: "panels" });
      const cards = (memory: object): Promise<void> => page.evaluate(`__picky.source.set("cards", ${JSON.stringify({ one: memory })})`);
      same(await page.evaluate("[document.querySelector('.todo-list'), document.querySelector('.todo-line') !== null]"), [null, true]);
      await cards({ planOpen: true });
      await page.until("the plan is open", has(".todo-list"));
      await compose(page, "hello");
      await page.until("it can be sent", "document.querySelector('.send-main').disabled === false");
      await cards({ planOpen: true, sending: true });
      await page.until("a message is on its way there", "document.querySelector('.send-main').disabled === true");
      await cards({ planOpen: true, sending: false });
      await page.until("over", "document.querySelector('.send-main').disabled === false");
      await page.click(".cx-pull");
      await page.until("the news", has('.gh-event[data-mode="manual"]'));
      await cards({ laterAt: pullRequest().activity!.at });
      await page.until("put off there", has('.gh-event[data-mode="collapsed"]'));
    }],
    ["a message before setup is done comes back without a line in the card", async (page) => {
      // parity: P21-116
      await open(page, items(user("Go"), agent("Done")), { table: { "session.send": "() => ({ ok: false, error: { code: 'setupNeeded', message: 'Finish connecting Picky first.', uncertain: false } })" } });
      await compose(page, "hello");
      await page.key("Enter", { keyCode: 13, text: "\r" });
      await page.until("it was asked", "__picky.source.sent.some(({ name }) => name === 'session.send')");
      await page.until("the words are back", "document.querySelector('.composer-editor').value === 'hello'");
      await pause(500);
      same(await page.evaluate("[document.querySelector('.composer-note'), document.querySelector('.hud-toast')]"), [null, null]);
    }],
    ["an empty group that cannot be deleted says why: the dock cannot be changed, or the Host's own words", async (page) => {
      // parity: P22-023, P22-127, P21-154
      const away = "The Pickle dock cannot be changed right now. Try again in a moment.";
      const cases: Array<[why: string, canEdit: boolean, error: object, reason: string]> = [
        ["no connection or no layout", false, {}, away],
        ["the connection went meanwhile", true, { code: "notConnected", message: "Picky's background process is not connected.", uncertain: false }, away],
        ["no answer", true, { code: "noAnswer", message: "silence", uncertain: true, noAnswer: "timeout" }, away],
        ["a Host that lost its layout", true, { code: "dockLayoutNotSeeded", message: "The dock layout has not been handed over yet.", uncertain: false }, away],
        ["a refusal", true, { code: "dockGroupNotFound", message: "Dock group group does not exist.", uncertain: false }, "Dock group group does not exist."],
      ];
      for (const [why, canEdit, error, reason] of cases) {
        await dock(page);
        await setTopic(page, "dock", `(state) => ({ ...state, canEdit: ${canEdit}, entries: state.entries.map((entry) => (entry.kind === 'group' ? { ...entry, group: { ...entry.group, memberIds: [] } } : entry)) })`);
        await answers(page, { "dock.removeGroup": `() => ({ ok: false, error: ${JSON.stringify(error)} })` });
        await page.click('[data-group="group"]', { button: "right" });
        await page.until("its menu", has(".hud-menu .hud-menu-item"));
        await page.evaluate("[...document.querySelectorAll('.hud-menu-item')].at(-1).click()");
        await page.until(`${why}: ${reason}`, `document.querySelector('.hud-toast')?.innerText.includes(${JSON.stringify(reason)})`);
        ok((await text(page, ".hud-toast"))[0]!.includes("Couldn't delete the group and archive its Pickles"), "names the action");
        same((await sent(page, "dock.removeGroup")).length, canEdit ? 1 : 0);
      }
    }],
    ["the working line counts the seconds of the current request", async (page) => {
      // parity: P22-050
      await open(page, {}, { recording: "working" });
      const at = new Date(Date.now() - 65_000).toISOString();
      await change(page, { presence: { writing: false, preparingTool: false, retry: null, line: { phase: "thinking", startedAt: at } } });
      const seconds = "(() => { const [, minutes, rest] = /(\\d+)\\D+(\\d+)/.exec(document.querySelector('.presence-elapsed')?.textContent ?? '') ?? []; return Number(minutes) * 60 + Number(rest); })()";
      await page.until("over a minute", `${seconds} >= 65 && ${seconds} < 90`);
      const before = await page.evaluate(seconds) as number;
      await page.until("it goes on", `${seconds} > ${before}`);
      await change(page, { presence: { writing: false, preparingTool: false, retry: null, line: null }, meta: { status: "completed" } });
      await page.until("gone with the request", "document.querySelector('.presence-elapsed') === null || document.querySelector('.presence').getClientRects().length === 0");
    }],
    ["sending goes back to the end of the conversation, also from far above", async (page) => {
      // parity: P21-133
      const long = Array.from({ length: 24 }, (_, index) => (index % 2 === 0 ? user(`Question ${index}`) : agent(`Answer ${index}. ${"word ".repeat(80)}`)));
      await open(page, items(...long));
      const left = "(() => { const node = document.querySelector('.room-scroll'); return node.scrollHeight - node.clientHeight - node.scrollTop; })()";
      await page.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...(await page.centre(".room-scroll")), deltaX: 0, deltaY: -5_000 });
      await page.until("far above", `${left} > 200`);
      await pause(1_000);
      await compose(page, "One more");
      await page.key("Enter", { keyCode: 13, text: "\r" });
      await page.until("at the end, with the message", `${left} < 3 && document.querySelector('.msgs').innerText.includes('One more')`);
    }],
    ["messages set aside by a stop keep their order and pictures, and each is edited or deleted by itself", async (page) => {
      // parity: P22-119, P23-040, P23-037
      const held = (id: string, more: object = {}): object => ({ id, kind: "followUp", text: `words of ${id}`, enqueuedAt: AT, heldAt: AT, ...more });
      await open(page, { ...items(user("Go"), agent("Done")), queue: { steers: list(), followUps: list(), scheduled: list(), held: list(held("h1", { attachedImagesCount: 2 }), held("h2", { attachedImagesCount: 1 }), held("h3")) } });
      await page.until("they are listed", "document.querySelectorAll('.sm-row').length === 3");
      const rows = await text(page, ".sm-row");
      same([rows[0]!.includes("words of h1") && rows[0]!.includes("2 images"), rows[1]!.includes("words of h2") && rows[1]!.includes("1 image"), rows[2]!.includes("words of h3") && !rows[2]!.includes("image")], [true, true, true]);
      await press(page, '[data-scheduled="h3"] [aria-label="Delete"]');
      await page.until("it asks", has(".sm-confirm"));
      await press(page, ".sm-confirm .is-danger");
      await press(page, '[data-scheduled="h1"] [aria-label="Edit"]');
      await page.until("its words are in the composer", "document.querySelector('.composer-editor').value.includes('words of h1')");
      await page.evaluate("document.querySelector('.composer-editor').select()");
      await page.type("better words");
      await page.key("Enter", { keyCode: 13, text: "\r" });
      await page.until("the edit was saved", "__picky.source.sent.some(({ name }) => name === 'session.queue.edit')");
      same(await page.evaluate("__picky.source.sent.filter(({ name }) => name.startsWith('session.queue.')).map(({ name, args }) => [name, args.itemId, args.text ?? null])"), [["session.queue.remove", "h3", null], ["session.queue.edit", "h1", "better words"]]);
    }],
    ["a Pickle that restarts says so and takes no message; afterwards it says what was lost, or that it cannot go on", async (page) => {
      // parity: P23-027
      await open(page, { ...items(user("Go"), agent("Done")), meta: { piSessionFilePath: "/s.jsonl" } });
      const phase = async (name: string, minute: number): Promise<string> => {
        await change(page, { meta: { runtimeRecovery: { phase: name, updatedAt: `2026-12-20T03:0${minute}:00Z` } } });
        await pause(100);
        await page.until(name, has(".recovery-banner"));
        return (await text(page, ".recovery-banner"))[0]!;
      };
      ok((await phase("restarting", 1)).includes("Restarting this Pickle"), "restarting");
      await answers(page, { "session.send": "() => ({ ok: false, error: { code: 'runtimeRestarting', message: 'x', uncertain: false } })" });
      await compose(page, "hello");
      await page.key("Enter", { keyCode: 13, text: "\r" });
      await pause(500);
      same(await page.evaluate("document.querySelector('.composer-editor').value"), "hello");
      const restarted = await phase("restarted", 2);
      ok(restarted.includes("Pickle restarted") && restarted.includes("Work that was in progress won't continue."), restarted);
      const gone = await phase("failed", 3);
      ok(gone.includes("This Pickle can't continue") && gone.includes("Duplicate and continue"), gone);
    }],
    ["a stop with work in the background asks, and each answer stops that; without any it stops everything", async (page) => {
      // parity: P23-030
      const work = (count: number): object => ({ meta: { status: "running", agentCycle: { cycleId: "c", runtimeInstanceId: "r", phase: "responding", controlGeneration: 1 }, asyncWorkSummary: { tracking: "ready", activeRootCount: count, pendingCompletionCount: 0, uncertainExecutionCount: 0, attentionCount: 0, workRevision: 1, canReleaseRuntime: count === 0 } } });
      await open(page, work(1), { recording: "working" });
      for (const words of ["Stop response only", "Also stop background tasks"]) {
        await page.click(".toolbar-icon.is-stop");
        await page.until("it asks", has(".stop-alert-action"));
        await page.evaluate(`[...document.querySelectorAll('.stop-alert-action')].find((node) => node.innerText.trim() === ${JSON.stringify(words)}).click()`);
        await page.until("answered", "document.querySelector('.stop-alert-action') === null");
      }
      await change(page, work(0));
      await page.click(".toolbar-icon.is-stop");
      await page.until("stopped without a question", "__picky.source.sent.filter(({ name }) => name === 'session.abort').length === 3");
      same(((await sent(page, "session.abort")) as Array<{ scope?: string }>).map(({ scope }) => scope ?? "all"), ["response", "all", "all"]);
    }],
    ["suggestions are for the place in the draft and the Pickle they were asked for", async (page) => {
      // parity: P23-072
      const ask = async (words: string): Promise<void> => {
        await open(page, items(user("Go"), agent("Done")), { table: {
          "session.autocomplete.capabilities": "() => ({ ok: true, value: { triggerCharacters: ['#'] } })",
          "session.autocomplete.query": "() => new Promise((resolve) => { (globalThis.__asked ??= []).push((label) => resolve({ ok: true, value: { generation: 1, prefix: '#1', items: [{ value: label, label }] } })); })",
        } });
        await compose(page, words);
        await page.until("it was asked", "globalThis.__asked?.length === 1");
      };
      const nothing = async (what: string): Promise<void> => {
        await page.evaluate("globalThis.__asked[0]('late')");
        await pause(400);
        same([what, await page.evaluate("document.querySelector('.slash-panel')")], [what, null]);
      };
      await ask("see #1");
      await page.evaluate("(() => { const node = document.querySelector('.composer-editor'); node.setSelectionRange(1, 1); document.dispatchEvent(new Event('selectionchange')); node.dispatchEvent(new Event('select', { bubbles: true })); })()");
      await pause(200);
      await nothing("the cursor went elsewhere");
      await ask("see #1");
      await page.click(row("two"));
      await page.until("another Pickle", "document.querySelector('[data-card=two]:not(.is-opening) .composer-editor')");
      await nothing("another card");
      // A newer question: the older answer is not taken for it.
      await ask("see #1");
      await page.type("2");
      await page.until("asked again", "globalThis.__asked.length === 2");
      await nothing("an older question");
      await page.evaluate("globalThis.__asked[1]('new')");
      await page.until("the newer one", "document.querySelector('.slash-row')?.innerText.includes('new')");
    }],
    ["the rewind list has each message's words, pictures and time", async (page) => {
      // parity: P23-073
      const ago = (hours: number): string => new Date(Date.now() - hours * 3_600_000 - 60_000).toISOString();
      const targets = [{ entryId: "e1", role: "user", preview: "Look at this", detail: "Look at this, all of it", imageCount: 2, createdAt: ago(2) }, { entryId: "e2", role: "assistant", preview: "a | b", previewKind: "table", createdAt: ago(1) }, { entryId: "e3", role: "assistant", preview: "End", createdAt: ago(0), selectable: false }];
      await open(page, { ...items(user("Go"), agent("Done")), meta: { piSessionFilePath: "/s.jsonl" } }, { table: { "session.rewindTargets": `() => ({ ok: true, value: { targets: ${JSON.stringify(targets)} } })` } });
      await press(page, ".hdr-menu");
      await page.until("the menu", has(".menu-action"));
      await page.evaluate("[...document.querySelectorAll('.menu-action')].find((node) => node.innerText.startsWith('Rewind')).click()");
      await page.until("the list", "document.querySelectorAll('.rewind-row').length === 3");
      const rows = await text(page, ".rewind-row");
      ok(rows[0]!.includes("Look at this") && rows[0]!.includes("2 images") && rows[0]!.includes("2h ago"), rows[0]!);
      ok(/table/i.test(rows[1]!) && rows[1]!.includes("1h ago"), rows[1]!);
      same(await page.evaluate("document.querySelector('.rewind-row').title"), "Look at this, all of it");
    }],
    ["the popover names the pull request, its branches, what the merge waits for and when it was read", async (page) => {
      // parity: P23-217
      await popover(page);
      await setGithub(page, { mergeStateStatus: "CLEAN", activity: null, checkedAt: "2026-12-20T02:59:00Z" });
      await page.until("ready", "document.querySelector('.gh-status')?.innerText.includes('Ready to merge.')");
      same([await text(page, ".gh-title"), (await page.evaluate("document.querySelector('.gh-branch').textContent"))], [["#482 Fix the total of a cart with a discount"], "acme/shop \u00b7 feat/totals \u2192 main"]);
      const checked = (await text(page, ".gh-checked"))[0]!;
      await setGithub(page, { mergeStateStatus: "CLEAN", activity: null, checkedAt: new Date().toISOString() });
      await page.until("read just now", `document.querySelector('.gh-checked').innerText !== ${JSON.stringify(checked)}`);
      ok(checked.length > 5, checked);
      await setGithub(page, { mergeStateStatus: "DIRTY", activity: null });
      await page.until("a conflict", "document.querySelector('.gh-status')?.innerText.includes('It has merge conflicts.')");
      await setGithub(page, { state: "merged", activity: null });
      await page.until("merged", "document.querySelector('.gh-branch .gh-state')?.innerText === 'Merged'");
    }],
    ["news says who, how much, which job and how often, and what the Pickle does with it by the style's name", async (page) => {
      // parity: P23-221, P23-222
      await popover(page);
      const none = { reviews: 0, comments: 0, ciFailures: 0, approvals: 0, ciPasses: 0, conflicts: 0 };
      const event = async (activity: object, title: string): Promise<string> => {
        await setGithub(page, { reviewers: [], activity: { counts: none, at: "2026-12-20T02:58:00Z", handling: "none", ...activity } });
        await page.until(title, `document.querySelector('.gh-event')?.innerText.includes(${JSON.stringify(title)})`);
        return (await text(page, ".gh-event"))[0]!;
      };
      ok((await event({ kind: "review", actor: "kim", counts: { ...none, reviews: 2 } }, "@kim left a review")).includes("2"), "how many reviews");
      await event({ kind: "comment", actor: "bob", counts: { ...none, comments: 1 } }, "@bob commented");
      await event({ kind: "approval", actor: "dave", counts: { ...none, approvals: 1 } }, "@dave approved");
      await event({ kind: "conflict", counts: { ...none, conflicts: 1 } }, "Conflicts with the base branch");
      await event({ kind: "ciPassed", counts: { ...none, ciPasses: 1 } }, "Every CI check passed");
      ok((await event({ kind: "ci", failingJob: "lint", counts: { ...none, ciFailures: 1 } }, "CI failed")).includes("lint"), "the job");
      await event({ kind: "ci", failingJob: "lint", ciAttempts: 5, counts: { ...none, ciFailures: 5 } }, "The same CI job failed 5 times in a row");
      await event({ kind: "comment", actor: "bob", handling: "asking" }, "The Pickle is looking into it and will ask you how to respond in its card.");
      await event({ kind: "comment", actor: "bob", handling: "acting" }, "The Pickle is responding. It will fix, push, and request review again.");
      await event({ kind: "comment", actor: "bob", handling: "handed", styleName: "Careful" }, "The Pickle is responding with the \u201cCareful\u201d response style.");
      await setGithub(page, { activity: null }, { detail: DETAIL });
      await page.until("the conversations", "document.querySelectorAll('.gh-thread').length === 3");
      // parity: P23-223
      const threads = await text(page, ".gh-thread");
      ok(threads[0]!.includes("2 replies") && threads[1]!.includes("Outdated"), threads.join(" / "));
      same([(await text(page, ".gh-popover"))[0]!.includes("9 CI passing"), (await text(page, ".gh-popover"))[0]!.includes("Show 2 more on GitHub")], [true, true]);
    }],
    ["without the right to write there is no merge, no update, no auto-merge and nobody to ask again", async (page) => {
      // parity: P23-226
      await popover(page);
      for (const more of [{ mergeStateStatus: "CLEAN" }, { mergeStateStatus: "BEHIND" }, { mergeStateStatus: "BLOCKED" }]) {
        await setGithub(page, { ...more, activity: null });
        await page.until(`${more.mergeStateStatus}: a button`, has(".gh-status .gh-split-main"));
        await setGithub(page, { ...more, activity: null, viewerCanWrite: false });
        await page.until(`${more.mergeStateStatus}: none`, "document.querySelector('.gh-status') !== null && document.querySelector('.gh-status button') === null");
      }
      await press(page, ".gh-row-head");
      await page.until("the reviewers", "document.querySelectorAll('.gh-reviewer').length === 3");
      same(await page.evaluate("document.querySelector('.gh-compact')"), null);
    }],
    ["asked again stays asked with the card closed in between, until they answer", async (page) => {
      // parity: P22-176
      await popover(page);
      await answers(page, { "github.action": "() => ({ ok: true, value: { ok: true } })" });
      const asked = { requestedReviewers: ["lee-lead", "park"], activity: null };
      await setGithub(page, { activity: null });
      const reviewers = async (): Promise<string> => {
        if (await page.evaluate("document.querySelector('.gh-reviewer') === null")) await press(page, ".gh-row-head");
        await page.until("the reviewers", has(".gh-reviewer"));
        return (await text(page, ".gh-reviewer"))[0]!;
      };
      await reviewers();
      await press(page, ".gh-compact");
      await setGithub(page, asked);
      await page.until("asked again", "document.querySelector('.gh-reviewer').innerText.includes('Requested again')");
      await press(page, ".hud-card-close");
      await page.until("the card closed", "document.querySelector('[data-card]') === null");
      await page.click(row("one"));
      await page.until("open again", "document.querySelector('[data-card=one]:not(.is-opening) .cx-pull')");
      await page.click(".cx-pull");
      await page.until("the popover", has(".gh-popover"));
      ok((await reviewers()).includes("Requested again"), "still asked");
      await setGithub(page, { ...asked, requestedReviewers: ["park"], reviewers: [{ login: "lee-lead", verdict: "approved", reviewedBeforeHead: false, isBot: false }] });
      await page.until("they answered", "document.querySelector('.gh-reviewer').innerText.includes('Approved')");
    }],
    ["a follow-up is dimmed and listed until the Host answers", async (page) => {
      // parity: P21-134
      await open(page, items(user("Go")), { recording: "working", table: { "session.send": "() => new Promise((resolve) => { globalThis.__done = resolve; })" } });
      await compose(page, "Then deploy");
      await page.key("Enter", { keyCode: 13, text: "\r", modifiers: ALT });
      await page.until("it waits", "document.querySelector('.sm-line')?.innerText.includes('1')");
      await page.evaluate("globalThis.__done({ ok: true, value: null })");
      const queue = (...followUps: object[]): object => ({ queue: { steers: list(), followUps: list(...followUps), scheduled: list(), held: list() } });
      await change(page, queue({ id: "q", text: "Then deploy", enqueuedAt: new Date().toISOString() }));
      await page.until("the Host's row", "document.querySelectorAll('.sm-line').length === 1");
      // Taken back from the queue, elsewhere: it is neither listed nor in the conversation again.
      await change(page, queue());
      await page.until("nothing waits", "document.querySelector('.sm-line') === null");
      await pause(1_000);
      same([await page.evaluate("document.querySelector('.sm-line, .pending-send')"), (await text(page, ".msgs"))[0]!.includes("Then deploy")], [null, false]);
    }],
  ]);
} finally {
  await site.close();
}
