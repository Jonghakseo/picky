#!/usr/bin/env tsx
/** The small print of the card, row by row of the parity ledger, in a real browser. `pnpm --dir web/desktop run check:parts [name part ...]`. */
import { asking, request } from "../src/testing/transcript";
import { agent, answers, change, compose, has, items, lines, media, open, pause, PICTURES, press, REFUSED, sent, site, system, TALL, text, time, user, type Item } from "./card-kit";
import { near, ok, runChecks, same } from "./checks";

try {
  await runChecks("parts", [
    ["a message of the user: its own colors, no header for a mention, the whole skill when it is opened", async (page) => {
      // parity: P01-029, P01-032, P01-121
      await open(page, items(user("Is `/deploy` a skill? See /release later."), user('<skill name="a-skill-with-a-name-that-is-much-too-long-for-the-header-of-one-bubble" location="/skills/r/SKILL.md">\nThe body\n</skill>\n\nPrepare it', { originatedBy: "pi_extension" })), TALL);
      same(await page.evaluate("[document.querySelectorAll('.msgs .bubble-chip').length, document.querySelectorAll('.bubble--user')[0].querySelector('.bubble-chip')]"), [1, null]);
      const [name, meta, chip] = await page.evaluate("['.bubble-chip-name', '.bubble-chip-meta', '.bubble-chip'].map((part) => { const node = document.querySelector(part); return { cut: node.scrollWidth > node.clientWidth, right: node.getBoundingClientRect().right }; })");
      same([name.cut, meta.cut], [true, false]);
      ok(meta.right <= chip.right + 0.5, "only the name gives way");
      await press(page, ".bubble-chip ~ .bubble-expand, .bubble--pi .bubble-expand");
      await page.until("the whole message", "document.querySelectorAll('.bubble--user')[1].innerText.includes('The body')");
    }],
    ["what belongs to a message stands around it, in the Mac's order", async (page) => {
      // parity: P01-199, P02-164, P02-165
      const screenContext = { capturedAt: time(0), screenshots: [{ path: "/tmp/a.png", label: "Main", widthInPixels: 1600, heightInPixels: 1000, isCursorScreen: true }], appName: "Safari" };
      await open(page, items(user("Look at picky://hub/usage here\nand this\npicky://hub/meetings\npicky://settings/voice", { replyTo: { role: "assistant", excerpt: "Quoted words" }, inboxItem: { id: "i1", title: "Weekly report" }, screenContext }), user("picky://hub/meetings")), { ...TALL, table: PICTURES });
      await page.until("its parts", has(".rf-line"));
      const tops = await page.evaluate("[...document.querySelectorAll('.reply-quote, .bubble--user, .screen-context, .reference-links')].slice(0, 4).map((node) => [node.className.split(' ').at(-1), node.getBoundingClientRect().top])") as Array<[string, number]>;
      same(tops.map(([name]) => name), ["reply-quote", "bubble--user", "screen-context", "reference-links"]);
      ok(tops.every(([, top], index) => index === 0 || top > tops[index - 1]![1]), "top to bottom");
      same(await page.evaluate("[document.querySelector('.bubble--user').innerText.includes('picky://hub/usage'), document.querySelector('.bubble--user').innerText.includes('picky://settings')]"), [true, false]);
      same(await page.evaluate("[document.querySelectorAll('.bubble--user').length, document.querySelectorAll('.reference-links.is-grouped').length]"), [1, 1]);
    }],
    ["a message on its way is dimmed in place, and only its strength changes when it arrives", async (page) => {
      // parity: P02-188, P21-134, P22-104
      await open(page, items(user("Before"), agent("Fine.")));
      await answers(page, { "session.send": "() => new Promise((resolve) => { globalThis.__answer = resolve; })" });
      await compose(page, "On its way");
      await page.key("Enter", { keyCode: 13, text: "\r" });
      await page.until("the bubble", has(".pending-send .bubble--user"));
      const at = "(() => { const node = [...document.querySelectorAll('.bubble--user')].at(-1); const { width, height } = node.getBoundingClientRect(); return [width, height]; })()";
      const before = await page.evaluate(at);
      ok(await page.evaluate("(() => { let strength = 1; for (let node = [...document.querySelectorAll('.bubble--user')].at(-1); node; node = node.parentElement) strength *= +getComputedStyle(node).opacity; return strength < 0.75; })()"), "dimmed");
      await change(page, items(user("Before"), agent("Fine."), user("On its way")));
      await page.evaluate("globalThis.__answer({ ok: true, value: null })");
      await page.until("it arrived", "document.querySelector('.pending-send') === null");
      same(await page.evaluate(at), before);
      // No answer: the words come back with what to do, and nothing is sent again by itself.
      await answers(page, { "session.send": "() => ({ ok: false, error: { code: 'noAnswer', message: 'm', uncertain: true } })" });
      await compose(page, "Lost");
      await page.key("Enter", { keyCode: 13, text: "\r" });
      await page.until("the text is back", "document.querySelector('.composer-editor').value === 'Lost'");
      ok(await page.evaluate("document.querySelector('.room-foot').innerText.length > 0 && /confirm|appear/i.test(document.querySelector('.hud-card').innerText)"), "it says that nobody knows");
      same((await sent(page, "session.send")).length, 2);
    }],
    ["a line of the system offers a report only when it would be cut", async (page) => {
      // parity: P01-015
      const plain = (words: string): Item => system({ text: words });
      await open(page, items(plain("Short."), plain(lines(9)), plain("x ".repeat(300)), plain(`\`\`\`\n${lines(5)}\n\`\`\``), plain(`\`\`\`\n${lines(4)}\n\`\`\``)), TALL);
      same(await page.evaluate("[...document.querySelectorAll('.row--agent')].map((node) => node.querySelector('.by-button.is-report') !== null)"), [false, true, true, true, false]);
    }],
    ["a diagram is drawn, shows its source on request, and what cannot be laid out stays code", async (page) => {
      const fence = (source: string): string => `\`\`\`mermaid\n${source}\n\`\`\``;
      await open(page, items(agent(fence("graph TD\n  A[Start] --> B[End]")), agent(fence("nonsense {{{"))), TALL);
      await page.until("the diagram", "document.querySelectorAll('.bubble--agent')[0].querySelector('svg text, svg path, .mermaid svg') && !document.querySelectorAll('.bubble--agent')[0].innerText.includes('graph TD')");
      ok(await page.evaluate("document.querySelectorAll('.bubble--agent')[1].innerText.includes('nonsense {{{')"), "the source of what the engine cannot draw");
      await page.evaluate("[...document.querySelectorAll('.bubble--agent')[0].querySelectorAll('button')].find((node) => !node.matches('.by-button.is-report')).click()");
      await page.until("its source", "document.querySelectorAll('.bubble--agent')[0].innerText.includes('graph TD')");
    }],
    ["paragraphs, lists, headings and boxes keep the Mac's distances, and plain numbers are no links", async (page) => {
      // parity: P05-202
      await open(page, items(agent("First.\n\nSecond.\n\n- one\n- two\n\n## Head\n\nAfter 010-1234-5678, 2026-05-03 and Main St. 1.\n\n```\ncode\n```\n\nEnd."), agent("```\n\n```\n\n[broken](")), TALL);
      const gaps = await page.evaluate(`(() => { const root = document.querySelector('.bubble--agent .md'); const flat = [...root.children].flatMap((node) => (node.matches('ul') ? [...node.children] : [node])); return flat.slice(1).map((node, index) => Math.round(node.getBoundingClientRect().top - flat[index].getBoundingClientRect().bottom)); })()`);
      same(gaps, [10, 7, 3, 18, 4, 8, 8]);
      same(await page.evaluate("document.querySelectorAll('.bubble--agent a').length"), 0);
      await page.click(".bubble--agent .md p");
      same(await page.evaluate("getComputedStyle(document.activeElement).outlineStyle === 'none' || document.activeElement === document.body || document.activeElement.matches('.composer-editor')"), true);
      ok(await page.evaluate("document.querySelectorAll('.bubble--agent')[1].getBoundingClientRect().height > 10"), "nothing to read is still a bubble");
    }],
    ["under Reduce Motion the working dots rest, and a reader hears the line once", async (page) => {
      // parity: P01-127
      await open(page, {}, { recording: "working" });
      await media(page, "prefers-reduced-motion", "reduce");
      same(await page.evaluate("(() => { const style = getComputedStyle(document.querySelector('.presence-dots i')); return [style.animationName, style.opacity]; })()"), ["none", "0.8"]);
      await change(page, { meta: { status: "waiting_for_input" }, presence: { writing: false, preparingTool: false, retry: null, line: { phase: "waitingForInput" } } });
      await page.until("waiting", has(".presence--waiting"));
      same(await page.evaluate("getComputedStyle(document.querySelector('.presence-dots i')).opacity"), "0.45");
      same(await page.evaluate("document.querySelector('.presence').closest('[aria-live], [role=status], [role=log]')"), null);
      await page.send("Emulation.setEmulatedMedia", { features: [] });
    }],
    ["a turn counts its plan updates but not its thoughts, and without calls it shows counts by kind", async (page) => {
      // parity: P01-130, P01-136, P02-122
      const work = (counts: object): Item => ({ kind: "agent_activity", activitySnapshot: { read: 0, bash: 0, edit: 0, write: 0, todo: 0, thinking: 0, other: 0, ...counts } });
      await open(page, items(user("Go"), work({ read: 7, bash: 3, edit: 1, todo: 1, thinking: 4 }), agent("Done"), user("Again"), work({ thinking: 3 }), agent("Nothing to do")), TALL);
      same(await page.evaluate("[...document.querySelectorAll('.activity-title')].map((node) => node.querySelector('.ac-count')?.textContent)"), [" \u00b7 12 tool calls"]);
      await press(page, ".activity-head");
      await page.until("the counts", "document.querySelector('.ac-grid, .ac-counts, .activity-grid')");
    }],
    ["errors keep the provider's words", async (page) => {
      // parity: P01-140
      const error = (more: Item): Item => ({ kind: "agent_error", text: "Runtime error", ...more });
      await open(page, { meta: { status: "failed", lastRequest: { source: "steer", text: "x" } }, ...items(user("Go"), error({ errorMessage: "529 overloaded_error" })) }, TALL);
      ok((await page.evaluate("document.querySelector('.msgs').innerText")).includes("529 overloaded_error"), "as it was received");
    }],
    ["a question locks while its answer is on its way, and says what is picked", async (page) => {
      // parity: P01-162, P01-170
      const form = asking(request({ id: "q", method: "askUserQuestion", title: "Retry", questions: [{ id: "a", type: "radio", prompt: "How often?", required: true, options: [{ value: "x", label: "Twice" }, { value: "y", label: "Never" }] }, { id: "b", type: "text", prompt: "Why?" }] }));
      await open(page, form, { recording: "waiting" });
      await answers(page, { "session.answer": "() => new Promise(() => {})" });
      ok(await page.evaluate("/2/.test(document.querySelector('.q-bubble').innerHTML)"), "where it is");
      const options = "[...document.querySelectorAll('.q-opt')].map((node) => [node.getAttribute('role'), node.getAttribute('aria-checked')])";
      same((await page.evaluate(options) as string[][]).slice(0, 2), [["radio", "false"], ["radio", "false"]]);
      await press(page, ".q-opt");
      same((await page.evaluate(options))[0], ["radio", "true"]);
      await press(page, ".q-bubble .q-btn.is-primary");
      await page.until("the second question", has(".q-bubble input.q-field, .q-bubble textarea"));
      await page.click(".q-bubble input.q-field, .q-bubble textarea");
      await page.type("because");
      await press(page, ".q-bubble .q-btn.is-primary");
      await page.until("it is locked", "document.querySelector('.q-bubble .q-spinner') && document.querySelector('.q-bubble .q-btn.is-primary').disabled");
    }],
    ["what a subagent wrote for the model has no bubble", async (page) => {
      // parity: P01-176, P02-121, P03-082, P03-216
      await open(page, items(user("Go"), { kind: "subagent_invocation", text: "worker", subagentInvocation: { launchId: "l", mode: "single", runs: [] } }, { kind: "agent_question", question: undefined, text: "Lost question" }, agent("Done")), TALL);
      ok(!(await page.evaluate("document.querySelector('.msgs').innerText")).includes("worker"), "the work shows below instead");
    }],
    ["a conversation of one day has no divider, and a turn keeps its rows together", async (page) => {
      // parity: P01-207, P03-091, P03-092
      await open(page, items(user("One"), agent("A"), agent("B"), user("Two"), agent("C")), TALL);
      same(await page.evaluate("document.querySelectorAll('.date-divider').length"), 0);
      const tops = await page.evaluate("[...document.querySelectorAll('.msgs .bubble')].map((node) => { const { top, bottom } = node.getBoundingClientRect(); return [top, bottom]; })") as number[][];
      const gaps = tops.slice(1).map(([top], index) => Math.round(top! - tops[index]![1]!));
      ok(gaps[1]! < gaps[0]! && gaps[0] === gaps[3], `a request stands apart from its answer: ${gaps}`);
    }],
    ["pictures keep their place while they load, and a screenshot names its screen", async (page) => {
      // parity: P01-184, P01-185, P01-190, P01-191, P01-192, P01-194, P01-195, P01-196, P01-197
      const shot = (path: string, more: object = {}): object => ({ path, label: "Main", widthInPixels: 1600, heightInPixels: 1000, ...more });
      await open(page, items(user("Look", { screenContext: { capturedAt: time(0), appName: "Safari", windowTitle: "Shop", url: "https://example.com", selectedText: "words", screenshots: [shot("/tmp/a.png", { isCursorScreen: true }), shot("/tmp/b.png")] } })), { ...TALL, table: { ...PICTURES, "file.read": "() => new Promise(() => {})" } });
      await page.until("its pictures", "document.querySelectorAll('.screen-context-thumb').length === 2");
      const thumb = (await page.box(".screen-context-thumb"))!;
      near(thumb.width, 103, 1, "one of several");
      near(thumb.height, 103 / 1.6, 1.5, "its shape before the picture is there");
      ok((await text(page, ".screen-context-thumb .sr-only"))[0]!.length > 3, "a name for a reader");
      await press(page, ".screen-context-info");
      await page.until("the details", has(".screen-context-details"));
      ok((await text(page, ".screen-context-details"))[0]!.includes("Safari"), "what was on the screen");
    }],
    ["unfinished work sums up its agents, its troubles and its results", async (page) => {
      // parity: P02-087, P02-089, P02-090, P02-092, P02-094, P02-096, P03-184, P23-184
      await open(page, {}, { recording: "working" });
      const at = new Date(Date.now() - 3_725_000).toISOString();
      const task = (taskId: string, more: object = {}): object => ({ sessionId: "one", piSessionId: "p", runtimeInstanceId: "r", providerId: "pi.async-tasks", providerInstanceId: "i", taskId, rootTaskId: "root", kind: "subagent", title: taskId, execution: "running", presence: "active", registration: "spawned", providerRevision: 1, controlGeneration: 1, createdAt: at, updatedAt: at, details: { startedAt: at }, ...more });
      await change(page, { presence: { writing: false, preparingTool: false, retry: null, line: null }, backgroundTasks: { older: 0, items: [task("root", { kind: "subagent-batch", title: "Launch" }), task("worker", { parentTaskId: "root" }), task("reviewer", { parentTaskId: "root", execution: "failed", presence: "settled" })] }, meta: { asyncWorkSummary: { tracking: "ready", activeRootCount: 1, pendingCompletionCount: 0, uncertainExecutionCount: 0, attentionCount: 1, workRevision: 1, canReleaseRuntime: false }, agentCycle: { cycleId: "c", runtimeInstanceId: "r", phase: "idle", controlGeneration: 1 } } });
      await page.until("the line", has(".bg-work-bar"));
      await press(page, ".bg-work-bar");
      await page.until("both agents", "document.querySelectorAll('.bg-work-row').length >= 2");
      same(await text(page, ".bg-work-counts"), ["Running 1 \u00b7 Failed 1"]);
      ok((await text(page, ".bg-work-list"))[0]!.includes("1:02:0"), "hours, minutes and seconds");
    }],
    ["the parts of the card stand in the Mac's order", async (page) => {
      // parity: P02-108, P02-229
      await open(page, {}, { recording: "panels" });
      const tops = await page.evaluate("['.room-header', '.cx-line', '.room-scroll', '.sm-line', '.composer'].map((name) => document.querySelector(name).getBoundingClientRect().top)") as number[];
      ok(tops.every((top, index) => index === 0 || top > tops[index - 1]!), `top to bottom: ${tops}`);
      const x = await page.evaluate("['.actions-leading', '.actions-tools', '.toolbar-icon.is-stop', '.send'].map((name) => document.querySelector(name).getBoundingClientRect().left)") as number[];
      ok(x.every((left, index) => index === 0 || left > x[index - 1]!), `left to right: ${x}`);
    }],
    ["a command list opens over the conversation, goes around at its ends, and closes with Esc", async (page) => {
      // parity: P02-170, P02-171, P02-172, P02-173, P02-180, P05-209, P05-210, P05-211
      await open(page, items(user("Go"), agent("Done")));
      const names = ["compact", "deploy", "deploy-all", "redeploy", "dep-plan", "other"];
      await answers(page, { "session.slashCommands": `() => ({ ok: true, value: { commands: ${JSON.stringify(names.map((name) => ({ name, source: "skill", description: `Does ${name}` })))} } })` });
      const card = await page.evaluate("document.querySelector('.room-scroll').getBoundingClientRect().height");
      await compose(page, "/dep");
      await page.until("the list", "document.querySelectorAll('.slash-row').length > 2");
      same((await text(page, ".slash-row")).map((row) => row.split(" ")[0]), ["/deploy", "/dep-plan", "/deploy-all", "/redeploy"]);
      const [panel, composer] = [(await page.box(".slash-panel"))!, (await page.box(".composer"))!];
      near(composer.y - panel.y - panel.height, 4, 1, "a gap");
      near(panel.width, composer.width, 1, "as wide as the composer");
      ok(panel.height <= 108, `four rows at most: ${panel.height}`);
      same(await page.evaluate("document.querySelector('.room-scroll').getBoundingClientRect().height"), card);
      await page.key("ArrowUp", { keyCode: 38 });
      ok((await text(page, ".slash-row.is-selected"))[0]!.startsWith("/redeploy"), "around the top");
      await page.key("ArrowDown", { keyCode: 40 });
      await page.key("Escape", { keyCode: 27 });
      await page.until("away", "document.querySelector('.slash-panel') === null && document.querySelector('[data-card]')");
      await page.type("l");
      await page.until("typing brings it back", has(".slash-panel"));
      await page.key("Enter", { keyCode: 13, text: "\r" });
      same(await page.evaluate("document.querySelector('.composer-editor').value"), "/deploy ");
      same(await sent(page, "session.send"), []);
    }],
    ["a shell command is marked as one, and says what its button does", async (page) => {
      // parity: P02-182, P02-194, P02-197
      await open(page, items(user("Go"), agent("Done")));
      same(await page.evaluate("document.querySelector('.send-chevron').disabled"), true);
      const arrow = "document.querySelector('.send-main svg').outerHTML";
      const idle = await page.evaluate(arrow);
      await compose(page, "!ls");
      await page.until("the badge", has(".bash-badge"));
      ok(await page.evaluate(arrow) !== idle, "another button");
      same(await page.evaluate("document.querySelector('.send-chevron').disabled"), false);
      await page.key("Home", { keyCode: 36 });
      await page.type("!");
      await page.until("private", has(".bash-badge.is-private"));
    }],
    ["going back in time shows what goes and what stays before it does", async (page) => {
      // parity: P03-066, P03-186, P03-187, P03-188, P03-189, P03-190, P03-191, P02-191
      await open(page, { meta: { piSessionFilePath: "/s.jsonl" }, ...items(user("Go"), agent("Done")) });
      const target = (entryId: string, role: string, words: string): object => ({ entryId, role, text: words, createdAt: time(1), detail: words });
      await answers(page, { "session.rewindTargets": `() => ({ ok: true, value: { targets: ${JSON.stringify([target("1", "user", "First"), target("2", "assistant", "Answer"), target("3", "user", "Second"), { ...target("4", "assistant", "Newest"), selectable: false }])} } })`, "session.rewind": "() => ({ ok: true, value: { removedUserMessageCount: 1 } })" });
      await press(page, ".hdr-menu");
      await page.until("the menu", "[...document.querySelectorAll('.room-menu button')].some((node) => /Rewind/.test(node.innerText))");
      await page.evaluate("[...document.querySelectorAll('.room-menu button')].find((node) => /Rewind/.test(node.innerText)).click()");
      await page.until("the list", "document.querySelectorAll('.rewind-row').length === 4");
      same(await page.evaluate("[...document.querySelectorAll('.rewind-row')].map((node) => [node.classList.contains('is-user'), node.disabled])"), [[true, false], [false, false], [true, false], [false, true]]);
      await page.click('[data-entry-id="2"]');
      await page.until("what goes", "document.querySelectorAll('.rewind-row.is-removed').length === 2");
      same(await text(page, ".rewind-actions .is-primary"), ["Keep up to here"]);
      await page.key("ArrowDown", { keyCode: 40 });
      await page.until("an own message", "document.querySelectorAll('.rewind-row')[2].classList.contains('is-chosen')");
      same(await text(page, ".rewind-actions .is-primary"), ["Edit and resend"]);
      ok((await text(page, ".rewind-footer"))[0]!.includes("You can undo right after."), "it can be undone");
      await page.key("Escape", { keyCode: 27 });
      await page.until("nothing happened", "document.querySelector('.rewind-sheet') === null");
      same(await sent(page, "session.rewind"), []);
      // Typed as a command it opens too, and the list has the keyboard: Return picks, a second one goes back.
      await compose(page, "/tree");
      await page.key("Escape", { keyCode: 27 });
      await page.key("Enter", { keyCode: 13, text: "\r" });
      await page.until("the newest row that can be chosen", "document.activeElement?.matches('[data-entry-id=\"3\"]')");
      await page.key("ArrowUp", { keyCode: 38 });
      await page.until("chosen", "document.querySelector('.rewind-row.is-chosen')");
      const chosen = await page.evaluate("document.activeElement.dataset.entryId");
      await page.key("Enter", { keyCode: 13, text: "\r" });
      await page.until("back in time", "document.querySelector('.rewind-sheet') === null");
      same([await sent(page, "session.rewind"), await sent(page, "session.send")], [[{ sessionId: "one", entryId: chosen }], []]);
    }],
    ["text beside a picture on the clipboard is pasted as text, and a wheel moves the chips sideways", async (page) => {
      // parity: P02-160, P02-157
      await open(page, items(user("Go"), agent("Done")));
      const paste = (words: string): Promise<boolean> => page.evaluate(`(() => { const data = new DataTransfer(); data.items.add(new File([new Uint8Array([1])], "a.png", { type: "image/png" })); if (${JSON.stringify(words)}) data.setData("text/plain", ${JSON.stringify(words)}); return document.querySelector(".composer-editor").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true })); })()`);
      same([await paste("words"), await page.evaluate("document.querySelectorAll('.attachment-chip').length")], [true, 0]);
      for (let count = 0; count < 5; count += 1) await paste("");
      await page.until("the pictures are chips", "document.querySelectorAll('.attachment-chip').length === 5");
      near((await page.box(".composer-attachments"))!.height, 24, 0.5, "one row");
      await page.evaluate("document.querySelector('.composer-attachments').dispatchEvent(new WheelEvent('wheel', { deltaY: 60, bubbles: true, cancelable: true }))");
      ok(await page.evaluate("document.querySelector('.composer-attachments').scrollLeft > 0"), "sideways");
    }],
    ["the pinned folders change places by their handle, once, and by the arrow keys", async (page) => {
      // parity: P05-158, P05-161, P05-169
      await open(page);
      await page.evaluate("(() => { const { source } = __picky; let state; source.subscribe('dock', (next) => { state = next; })(); source.set('dock', { ...state, folders: { pinned: ['/a/one', '/a/two', '/a/three'], recent: [], frequent: [] } }); })()");
      await press(page, ".dock-utilities .is-new");
      await page.until("the folders", "document.querySelectorAll('.hud-folder-handle').length === 3");
      const handle = await page.centre(".hud-folder-handle");
      const row = (await page.box(".hud-folder"))!.height;
      await page.move(handle);
      await page.until("its buttons are clear", "getComputedStyle(document.querySelector('.hud-folder .hud-icon-button')).opacity === '1'");
      same(await page.evaluate("[...document.querySelectorAll('.hud-folder .hud-icon-button')].at(-1) && getComputedStyle([...document.querySelectorAll('.hud-folder')].at(-1).querySelector('.hud-icon-button')).opacity"), "0.35");
      const mouse = (type: string, y: number): Promise<unknown> => page.send("Input.dispatchMouseEvent", { type, x: handle.x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
      await mouse("mousePressed", handle.y);
      await mouse("mouseMoved", handle.y + row);
      await mouse("mouseMoved", handle.y + 2 * row);
      await page.until("it moved along", "[...document.querySelectorAll('[data-pinned]')].at(-1).matches('.is-moving') && [...document.querySelectorAll('[data-pinned]')].at(-1).dataset.pinned === '/a/one'");
      same(await sent(page, "folders.reorderPinned"), []);
      await mouse("mouseReleased", handle.y + 2 * row);
      await page.until("sent", "__picky.source.sent.some(({ name }) => name === 'folders.reorderPinned')");
      same(await sent(page, "folders.reorderPinned"), [{ cwds: ["/a/two", "/a/three", "/a/one"] }]);
      await page.evaluate("document.querySelectorAll('.hud-folder-handle')[1].focus()");
      await page.key("ArrowUp", { keyCode: 38 });
      same((await sent(page, "folders.reorderPinned")).at(-1), { cwds: ["/a/two", "/a/one", "/a/three"] });
      same(await page.evaluate("document.querySelector('.hud-folder-start').getAttribute('aria-label')"), "Start Pickle in one");
    }],
    ["the dock's controls have names, states and colors, and nothing of a working Pickle redraws it", async (page) => {
      // parity: P04-004, P04-007, P04-010, P04-011, P04-012, P04-039, P04-119, P05-098, P05-099, P05-109, P05-124
      await open(page);
      await page.move(await page.centre('[data-row="one"]'));
      await page.until("the dock is open", has(".dock.is-expanded"));
      same(await page.evaluate("['.dock-ribbon', '.dock-notch', '.dock-handle'].map((name) => (document.querySelector(name).getAttribute('aria-label') ?? '').length > 0)"), [true, true, true]);
      same(await page.evaluate("[document.querySelector('.dock-ribbon').getAttribute('aria-pressed'), document.querySelector('[role=slider]').getAttribute('aria-valuetext')]"), ["false", "M"]);
      same(await page.evaluate("[getComputedStyle(document.querySelector('.dock-handle')).cursor, getComputedStyle(document.querySelector('.dock-surface')).borderRadius, document.querySelector('.dock-utilities .is-new').offsetHeight]"), ["grab", "14px", 24]);
      const colors = (name: string, part: string): Promise<string> => page.evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(name)})).${part}`);
      for (const [name, part] of [[".dock-notch", "color"], [".dock-utilities .is-archive", "backgroundColor"], ['[data-row="two"]', "backgroundColor"]] as const) {
        const before = await colors(name, part);
        await page.move(await page.centre(name));
        await page.until(`${name} answers the pointer`, `getComputedStyle(document.querySelector(${JSON.stringify(name)})).${part} !== ${JSON.stringify(before)}`);
      }
      await pause(400);
      await page.evaluate("(() => { globalThis.__changes = 0; new MutationObserver((list) => { globalThis.__changes += list.length; }).observe(document.querySelector('.dock'), { subtree: true, childList: true, attributes: true, characterData: true }); })()");
      await change(page, { tools: { older: 0, items: [{ toolCallId: "t", name: "bash", status: "running" }] }, ...items(user("Go"), agent("Writing")) });
      await pause(200);
      same(await page.evaluate("globalThis.__changes"), 0);
    }],
    ["a finished Pickle left open looks at its folder every minute, a running one does not", async (page) => {
      // parity: P03-021
      await page.size(1280, 900);
      await page.open(`${site.origin}/?lang=en&theme=light&recording=conversation`);
      await page.evaluate("(() => { const real = window.setInterval; globalThis.__minutes = []; window.setInterval = (run, wait, ...more) => { if (wait === 60000) { const held = { run, on: true }; globalThis.__minutes.push(held); return -globalThis.__minutes.length; } return real(run, wait, ...more); }; const clear = window.clearInterval; window.clearInterval = (id) => { if (id < 0) globalThis.__minutes[-id - 1].on = false; else clear(id); }; })()");
      await answers(page, {});
      await page.click('[data-row="one"]');
      await page.until("one timer", "globalThis.__minutes.filter(({ on }) => on).length === 1");
      await change(page, { meta: { status: "running" } });
      await page.until("none", "globalThis.__minutes.every(({ on }) => !on)");
    }],
    ["a chord never flashes the numbers, and keys keep their meaning in a list", async (page) => {
      // parity: P05-079, P05-082
      await open(page);
      const hint = { key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17, modifiers: 2 };
      await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...hint });
      await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "c", code: "KeyC", windowsVirtualKeyCode: 67, modifiers: 2 });
      await pause(1_300);
      same(await page.evaluate("document.querySelector('.hud-card-key.is-shown')"), null);
      await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...hint, modifiers: 0 });
      await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...hint });
      await page.until("held, they show", has(".hud-card-key.is-shown"));
      same(await page.evaluate("(() => { const node = document.querySelector('.hud-card-key'); return [node.offsetHeight, node.getAttribute('aria-hidden')]; })()"), [15, "true"]);
      await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...hint, modifiers: 0 });
    }],
    ["the tool history window opens where one was last, at its own size and no smaller", async (page) => {
      // parity: P08-077, P08-078, P08-008
      await page.size(1400, 860);
      await page.open(`${site.origin}/?lang=en&theme=light&recording=panels`);
      await answers(page, { "shell.openWindow": "() => ({ ok: false, error: { code: 'noShell', message: 'This needs the Picky app.', uncertain: false } })" });
      const show = async (): Promise<{ x: number; y: number; width: number; height: number }> => {
        if (await page.evaluate("document.querySelector('[data-card]') === null")) await page.click('[data-row="one"]');
        await page.until("the card", "document.querySelector('[data-card=one]:not(.is-opening) .presence')");
        if (await page.evaluate("document.querySelector('.hud-side-panel') === null")) await press(page, ".presence");
        await page.until("the work", has(".hud-side-panel .pn-work-list"));
        await page.evaluate("[...document.querySelectorAll('.pn-header .pn-tool')].at(-2).click()");
        await page.until("the window", has("[data-window=toolHistory]"));
        return (await page.box("[data-window=toolHistory]"))!;
      };
      const first = await show();
      same([first.width, first.height, first.x + first.width, first.y], [900, 720, 1376, 24]);
      await page.evaluate("__picky.store.update({ windows: { ...__picky.store.state.peek().windows, toolHistory: { x: 100, y: 80, width: 640, height: 430 } } })");
      await page.evaluate("[...document.querySelectorAll('[data-window=toolHistory] button')].find((node) => /close/i.test(node.title + (node.getAttribute('aria-label') ?? ''))).click()");
      await page.until("closed", "document.querySelector('[data-window=toolHistory]') === null");
      ok((await show()).width >= 620, "never under its smallest size");
    }],
    ["a link to a file opens it from the Pickle's folder, or says why it cannot", async (page) => {
      // parity: P03-079
      await open(page, items(agent("[file](docs/a.md) [gone](/tmp/gone.md)")), { table: { "shell.openFile": "({ path }) => (path.includes('gone') ? { ok: false, error: { code: 'notFound', message: 'm', uncertain: false } } : { ok: true, value: null })" } });
      const links = "[...document.querySelectorAll('.bubble--agent  .md-file-link')]";
      await page.until("both links", `${links}.length === 2`);
      await page.evaluate(`${links}[0].click()`);
      await page.until("the file", "__picky.source.sent.some(({ name }) => name === 'shell.openFile')");
      same((await sent(page, "shell.openFile"))[0], { sessionId: "one", path: "docs/a.md" });
      await page.evaluate(`${links}[1].click()`);
      await page.until("why not", "document.querySelector('.hud-dialog')?.innerText.includes('/tmp/gone.md')");
    }],
    ["typing goes on after a redraw took the field, not after a click beside it", async (page) => {
      // parity: P05-038, P05-039
      await open(page, items(user("Go"), agent("Done")));
      await page.evaluate("document.querySelector('.composer-editor').blur()");
      await page.key("a", { code: "KeyA", keyCode: 65, text: "a" });
      same(await page.evaluate("document.querySelector('.composer-editor').value"), "a");
      await page.click(".bubble--agent .md");
      same(await page.evaluate("document.activeElement === document.body"), true);
      await page.key("b", { code: "KeyB", keyCode: 66, text: "b" });
      same(await page.evaluate("document.querySelector('.composer-editor').value"), "a");
    }],
    ["an alarm says what it is, rests under Reduce Motion, and holds the name row of a horizontal dock", async (page) => {
      // parity: P04-132, P04-137, P04-142, P04-131
      await page.size(1400, 860);
      await page.open(`${site.origin}/?lang=en&theme=light&recording=notices`);
      await answers(page, {});
      await page.until("the alarm", has("[data-notice=alarm]"));
      same(await page.evaluate("[document.querySelector('[data-notice=alarm]').getAttribute('aria-label').startsWith('Alarm'), document.querySelector('[data-notice=mail]').getAttribute('aria-label').startsWith('New inbox item')]"), [true, true]);
      const pulse = "getComputedStyle(document.querySelector('.dock-alarm-glyph.is-ringing > svg')).animationName";
      same(await page.evaluate(pulse), "dock-alarm");
      await media(page, "prefers-reduced-motion", "reduce");
      same(await page.evaluate(pulse), "none");
      await page.send("Emulation.setEmulatedMedia", { features: [] });
      const rule = "document.querySelector('.dock-separator.is-notice').getBoundingClientRect().width";
      const rest = await page.evaluate(rule);
      await page.move(await page.centre(".dock-utilities"));
      await page.until("the rule grows with the dock", `${rule} > ${rest} + 40`);
      await page.evaluate("__picky.store.update({ position: { side: 'bottom', anchorPercent: 50 } })");
      await page.move({ x: 5, y: 5 });
      await page.until("message and buttons stay", "document.querySelector('.dock-name-notice')?.innerText.includes('퇴근') && document.querySelector('.dock-alarm-buttons button')");
      // The meeting shows in the name row while it is pointed at.
      await page.move(await page.centre('[data-target="meeting"]'));
      await page.until("the meeting's words", "document.querySelector('.dock-name-notice.is-meeting')?.innerText.includes('23:41')");
    }],
    ["groups say what they hold, and an empty horizontal one has a place with a plus", async (page) => {
      // parity: P04-075, P04-077, P04-081, P04-109, P05-147
      await open(page);
      await page.key("Escape", { keyCode: 27 });
      const header = "document.querySelector('[data-group=group]')";
      ok(/\d.*unread/.test(await page.evaluate(`${header}.querySelector('.dock-hit').getAttribute('aria-description')`)), "how many, and how many are unread");
      ok(await page.evaluate(`${header}.querySelector('.dock-hit').getAttribute('aria-expanded') !== null`), "open or folded");
      await page.evaluate("(() => { const { source } = __picky; let state; source.subscribe('dock', (next) => { state = next; })(); const group = state.entries.find(({ kind }) => kind === 'group').group; source.set('dock', { ...state, rows: {}, entries: [{ kind: 'group', group: { ...group, isCollapsed: false, memberIds: [] } }] }); __picky.store.update({ position: { side: 'bottom', anchorPercent: 50 } }); })()");
      await page.until("a dashed place", "getComputedStyle(document.querySelector('.dock-empty') ?? document.body, '::before').borderTopStyle === 'dashed'");
      await press(page, ".dock-utilities .is-new");
      await page.until("the popover", has(".hud-popover"));
      await page.evaluate("[...document.querySelectorAll('.hud-text-button')].at(-1).click()");
      await page.until("nobody to add yet", "document.querySelector('.hud-popover')?.innerText.includes('add')");
    }],
    ["moving the dock follows the pointer, stays inside the screen, and lets go when the pointer is taken away", async (page) => {
      // parity: P04-120, P04-122, P05-085, P05-087, P05-088
      await open(page);
      await page.key("Escape", { keyCode: 27 });
      const at = await page.centre(".dock-handle");
      const mouse = (type: string, x: number, y: number): Promise<unknown> => page.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
      const top = async (): Promise<number> => (await page.box(".dock-place"))!.y;
      const before = await top();
      await mouse("mousePressed", at.x, at.y);
      await mouse("mouseMoved", at.x, at.y + 1);
      await mouse("mouseMoved", at.x, at.y + 120);
      await page.until("it followed", `Math.abs(document.querySelector('.dock-place').getBoundingClientRect().y - ${before + 120}) < 2`);
      await mouse("mouseMoved", 200, at.y + 120);
      await page.until("across the middle it changes sides", "document.querySelector('.dock.side-left')");
      same(await page.evaluate("document.querySelector('.dock-handle').matches('.is-active')"), true);
      await mouse("mouseMoved", 200, 5_000);
      await mouse("mouseReleased", 200, 5_000);
      ok(await page.evaluate("document.querySelector('.dock-shell').getBoundingClientRect().bottom <= innerHeight"), "inside the screen");
      same(await page.evaluate("document.querySelector('.dock-handle').matches('.is-active')"), false);
      await page.evaluate("(() => { const node = document.querySelector('.dock-handle'); const send = (type) => node.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, buttons: 1 })); try { send('pointerdown'); } catch {} send('pointercancel'); })()");
      same(await page.evaluate("document.querySelector('.dock-handle').matches('.is-active')"), false);
    }],
    ["a reply that arrives at the end is followed", async (page) => {
      // parity: P03-101
      await open(page, items(user("Go"), agent(lines(30)), user("More")));
      const list = [user("Go"), agent(lines(30)), user("More")];
      const left = "(() => { const node = document.querySelector('.room-scroll'); return node.scrollHeight - node.clientHeight - node.scrollTop; })()";
      await page.until("at the end", `${left} < 28`);
      await change(page, items(...list, agent("A short reply.")));
      await pause(400);
      await page.until("still at the end", `${left} < 28`);
    }],
    ["stopping that fails says why, and archive and close say their keys", async (page) => {
      // parity: P02-217, P03-050, P03-051
      await open(page, {}, { recording: "working", table: { "session.abort": REFUSED } });
      await press(page, ".toolbar-icon.is-stop");
      await page.until("the reason", "/Could not stop/.test(document.querySelector('.hud-dialog')?.innerText ?? '') && !document.querySelector('.hud-card').innerText.includes('Couldn\\'t send')");
      same(await page.evaluate("[document.querySelector('.hdr-archive').offsetWidth, document.querySelector('.hud-card-close').offsetWidth, document.querySelector('.hud-card-close').title]"), [24, 24, "Close (Esc)"]);
    }],
    ["words from elsewhere wait until the syllable is finished", async (page) => {
      // parity: P02-139
      await open(page, items(user("Go"), agent("Done")));
      await page.click(".composer-editor");
      await page.evaluate("document.querySelector('.composer-editor').dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))");
      await page.evaluate("__picky.source.set('draft/one', { ...(() => { let state; __picky.source.subscribe('draft/one', (next) => { state = next; })(); return state; })(), text: 'from another window', revision: 99 })");
      await pause(100);
      same(await page.evaluate("document.querySelector('.composer-editor').value"), "");
      await page.evaluate("document.querySelector('.composer-editor').dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))");
      await page.until("then they come", "document.querySelector('.composer-editor').value === 'from another window'");
    }],
    ["the texts of the card have the Mac's sizes and grow together", async (page) => {
      // parity: P05-201, P05-182, P05-051
      await open(page, items(user("Go"), agent("Done")));
      const sizes = "['.hdr-title', '.bubble--agent .md p', '.composer-editor'].map((name) => parseFloat(getComputedStyle(document.querySelector(name)).fontSize))";
      same(await page.evaluate(sizes), [14, 13, 12.5]);
      same(await page.evaluate("[getComputedStyle(document.querySelector('[data-card]')).animationName, getComputedStyle(document.querySelector('[data-card]')).boxShadow !== 'none']"), ["none", true]);
      await page.evaluate("__picky.store.update({ fontScale: 1.2 })");
      await page.until("larger", `JSON.stringify(${sizes}.map((size) => Math.round(size * 10) / 10)) === '[16.8,15.6,15]'`);
    }],
    ["the newest reply is there in full, and a command is typed in the shell's font without corrections", async (page) => {
      // parity: P02-124, P02-127
      await open(page, items(user("Go"), agent(lines(40))));
      ok(await page.evaluate("document.querySelector('.bubble--agent').innerText.includes('line 40')"), "nothing left out");
      same(await page.evaluate("(() => { const style = getComputedStyle(document.querySelector('.composer-editor')); return style.fontSize; })()"), "12.5px");
      const font = "getComputedStyle(document.querySelector('.composer-editor')).fontFamily";
      const plain = await page.evaluate(font);
      await compose(page, "!ls");
      await page.until("the shell's font", `${font} !== ${JSON.stringify(plain)}`);
    }],
    ["a long message makes the card higher, not the conversation lower, and the card shrinks back", async (page) => {
      // parity: P02-107
      await open(page, items(user("Go"), agent("Done")));
      const heights = "['[data-card]', '.room-scroll'].map((name) => Math.round(document.querySelector(name).getBoundingClientRect().height))";
      const [card, room] = await page.evaluate(heights) as number[];
      await compose(page, "1\n2\n3\n4\n5\n6");
      await page.until("30 higher", `JSON.stringify(${heights}) === '[${card! + 30},${room}]'`);
      await page.evaluate("document.querySelector('.composer-editor').select()");
      await page.type("1");
      await page.until("back", `JSON.stringify(${heights}) === '[${card},${room}]'`);
    }],
    ["what went wrong with one Pickle does not follow to another", async (page) => {
      // parity: P02-190, P02-216
      await open(page, items(user("Go"), agent("Done")), { table: { "session.send": REFUSED } });
      await compose(page, "Hello");
      await page.key("Enter", { keyCode: 13, text: "\r" });
      await page.until("it failed", "document.querySelector('.room-foot').innerText.includes('Message not sent: no')");
      await page.click('[data-row="two"]');
      await page.until("the other card", "document.querySelector('[data-card=two]:not(.is-opening) .room-foot')");
      ok(!(await page.evaluate("document.querySelector('.room-foot').innerText")).includes("not sent"), "nothing to say here");
      same(await page.evaluate("document.querySelector('.composer-editor').value"), "");
    }],
    ["each state of a Pickle has its color in the dock, and a waiting schedule its clock", async (page) => {
      // parity: P04-029, P04-030, P05-121, P05-208
      await open(page);
      await page.evaluate("(() => { const { source } = __picky; let state; source.subscribe('dock', (next) => { state = next; })(); const states = ['running', 'waiting_for_input', 'blocked', 'completed', 'failed', 'cancelled', 'queued']; const one = state.rows.one; const { nextScheduledAt, ...plain } = one; source.set('dock', { ...state, rows: Object.fromEntries(states.map((status, index) => ['s' + index, { ...plain, id: 's' + index, status, ...(index === 3 ? { nextScheduledAt: '2099-01-01T00:00:00Z' } : {}) }])), entries: states.map((status, index) => ({ kind: 'session', id: 's' + index })) }); })()");
      await page.until("the rows", "document.querySelectorAll('[data-row]').length === 7");
      const colors = await page.evaluate("[...document.querySelectorAll('[data-row]')].map((node) => { const glyph = node.querySelector('.dock-lane-icon svg').closest('[class*=status], .dock-lane-icon, span'); return getComputedStyle(glyph).color; })") as string[];
      ok(new Set(colors).size >= 6, `told apart: ${colors}`);
      ok(colors[2] !== colors[4], "blocked is not a failure");
      const parts = "document.querySelectorAll('[data-row=s3] .dock-lane-icon svg *').length";
      const withClock = await page.evaluate(parts) as number;
      await page.evaluate("(() => { const { source } = __picky; let state; source.subscribe('dock', (next) => { state = next; })(); const { nextScheduledAt, ...plain } = state.rows.s3; source.set('dock', { ...state, rows: { ...state.rows, s3: plain } }); })()");
      await page.until("its clock goes with the schedule", `${parts} < ${withClock}`);
    }],
    ["the alarm's buttons shorten instead of being cut, in the narrowest dock", async (page) => {
      // parity: P04-135
      await page.size(1400, 860);
      await page.open(`${site.origin}/?lang=en&theme=light&recording=notices`);
      await answers(page, {});
      await page.evaluate("__picky.store.update({ preset: 'small', pinned: true })");
      await page.move(await page.centre(".dock-utilities"));
      await page.until("open", has(".dock.is-expanded"));
      await page.evaluate("document.querySelector('[data-corner=vault]')?.remove(); document.querySelector('[data-corner=service]')?.remove()");
      await page.move(await page.centre('[data-notice="alarm"]'));
      await page.until("its buttons", has(".dock-alarm-buttons button"));
      await page.until("they fit", "(() => { const row = document.querySelector('.dock-alarm-buttons'); return row.scrollWidth <= row.clientWidth && row.querySelectorAll('button').length === 2; })()");
      same(await page.evaluate("[...document.querySelectorAll('.dock-alarm-buttons button')].at(-1).getAttribute('aria-label')"), "OK");
    }],
    ["a horizontal dock tells the meeting under the pointer, never over the open Pickle", async (page) => {
      // parity: P04-159, P04-020
      await page.size(1400, 860);
      await page.open(`${site.origin}/?lang=en&theme=light&recording=meeting`);
      await answers(page, {});
      await page.evaluate("__picky.store.update({ position: { side: 'bottom', anchorPercent: 50 } })");
      await page.move(await page.centre('[data-target="meeting"]'));
      await page.until("its words and buttons", "document.querySelector('.dock-name-notice.is-meeting') && document.querySelectorAll('.is-meeting-buttons button').length === 3");
      await page.move({ x: 5, y: 5 });
      await page.until("the dock closed", "!document.querySelector('.dock.is-expanded')");
      await page.move(await page.centre('[data-row="one"]'));
      await page.until("the Pickle under the pointer", "document.querySelector('.dock-name-title')");
      await page.click('[data-row="one"]');
      await page.move({ x: 5, y: 5 });
      await pause(500);
      same(await page.evaluate("[document.querySelector('.dock-name-title') !== null, document.querySelector('.dock-name-notice')]"), [true, null]);
    }],
    ["beside a bubble its room is kept: the time, a report, a reply, and no jump when they show", async (page) => {
      // parity: P01-044, P01-045, P07-161
      await open(page, items(user("Ok"), agent("Fine."), agent("word ".repeat(60)), user("x ".repeat(280))), TALL);
      const widths = await page.evaluate("[...document.querySelectorAll('.by')].map((node) => Math.round(node.getBoundingClientRect().width))") as number[];
      ok(new Set(widths).size === 1 && await page.evaluate("[...document.querySelectorAll('.by-time')].every((node) => node.offsetWidth <= node.parentElement.clientWidth)"), `one gutter for all, wide enough for every time: ${widths}`);
      const heights = await page.evaluate("[...document.querySelectorAll('.bubble-unit .row')].map((node) => [node.offsetHeight, node.querySelector('.bubble').offsetHeight])") as number[][];
      ok(heights[0]![0]! > heights[0]![1]! && heights[2]![0] === heights[2]![1], `a short row keeps the room for its button: ${heights}`);
      const total = "document.querySelector('.room-scroll').scrollHeight";
      const before = await page.evaluate(total);
      const place = (index: number, name: string): Promise<{ x: number; y: number; width: number; height: number; right: number; bottom: number; shows: string }> => page.evaluate(`(() => { const node = document.querySelectorAll('.bubble-unit')[${index}].querySelector(${JSON.stringify(name)}); const { x, y, width, height, right, bottom } = node.getBoundingClientRect(); return { x, y, width, height, right, bottom, shows: getComputedStyle(node).opacity }; })()`);
      await page.move(await page.centre(".bubble--agent"));
      await page.until("the reply shows", "getComputedStyle(document.querySelectorAll('.bubble-unit')[1].querySelector('.is-reply')).opacity === '1'");
      await page.evaluate("(() => { const { x, y } = document.querySelectorAll('.bubble--agent')[1].getBoundingClientRect(); globalThis.__at = { x: x + 20, y: y + 10 }; })()");
      await page.move(await page.evaluate("globalThis.__at") as { x: number; y: number });
      await page.until("another row's", "getComputedStyle(document.querySelectorAll('.bubble-unit')[2].querySelector('.is-reply')).opacity === '1' && getComputedStyle(document.querySelectorAll('.bubble-unit')[1].querySelector('.is-reply')).opacity === '0'");
      const [reply, report, at] = [await place(2, ".is-reply"), await place(2, ".is-report"), await place(2, ".by-time")];
      same([reply.width, reply.height, report.width, report.height, report.y - reply.bottom, at.y - report.bottom, at.shows], [22, 22, 22, 22, 3, 3, "1"]);
      // At the end of the bubble: under each other beside its right edge, the time level with its last line.
      const bubble = await page.evaluate("(() => { const { right, bottom, top } = document.querySelectorAll('.bubble-unit')[2].querySelector('.bubble').getBoundingClientRect(); return { right, bottom, top }; })()") as { right: number; bottom: number; top: number };
      ok(report.x >= bubble.right && report.x - bubble.right < 12 && Math.abs(at.bottom - bubble.bottom) <= 2 && reply.y >= bubble.top, JSON.stringify({ bubble, report, at }));
      const [own, ownTime] = [await place(3, ".is-reply"), await place(3, "time")];
      near(own.right, ownTime.right, 1, "a user's is flush with the time");
      same(await page.evaluate(total), before);
      same(await page.evaluate("[...document.querySelectorAll('.bubble-unit')[2].querySelectorAll('.by button')].map((node) => node.tabIndex >= 0 && node.getAttribute('aria-label').length > 0)"), [true, true]);
      await page.evaluate("document.querySelectorAll('.bubble-unit')[1].querySelector('.is-reply').focus()");
      await page.until("the keyboard shows it as well", "getComputedStyle(document.querySelectorAll('.bubble-unit')[1].querySelector('.is-reply')).opacity === '1'");
      // The rows move under a pointer that rests.
      await page.evaluate("document.activeElement.blur(); __picky.store.update({ cardSize: { width: 446, height: 420 } })");
      await page.until("a low card scrolls", "document.querySelector('.room-scroll').scrollHeight > document.querySelector('.room-scroll').clientHeight");
    }],
    ["a reply lower than its two buttons and its time gets the room they need, and its report button can be clicked", async (page) => {
      // parity: P07-161
      await open(page, items(user("Ok"), agent("word ".repeat(31))), TALL);
      await page.evaluate("__picky.store.update({ cardSize: { width: 720, height: 640 } })");
      const unit = "document.querySelectorAll('.bubble-unit')[1]";
      await page.until("two lines in a wide card", `${unit}.querySelector('.bubble').offsetHeight < 60`);
      const boxes = await page.evaluate(`(() => { const box = (node) => { const { x, y, width, height, right, bottom } = node.getBoundingClientRect(); return { x, y, width, height, right, bottom }; }; return Object.fromEntries([['row', '.row'], ['bubble', '.bubble'], ['reply', '.is-reply'], ['report', '.is-report'], ['time', '.by-time']].map(([name, part]) => [name, box(${unit}.querySelector(part))])); })()`) as Record<"row" | "bubble" | "reply" | "report" | "time", { x: number; y: number; width: number; height: number; right: number; bottom: number }>;
      const { row, bubble, reply, report, time } = boxes;
      near(row.height, 2 * (22 + 3) + time.height, 0.5, "two buttons, a gap under each, and the time");
      ok(bubble.height < row.height && Math.abs(bubble.bottom - row.bottom) < 0.5, "the room is above the bubble");
      same([reply.y >= row.y - 0.5, report.y - reply.bottom, time.y - report.bottom, report.height], [true, 3, 3, 22]);
      ok(report.x >= bubble.right && report.x - bubble.right < 12, "at the bubble's end");
      const at = { x: report.x + 11, y: report.y + 11 };
      await page.move(at);
      same(await page.evaluate(`document.elementFromPoint(${at.x}, ${at.y}).closest('.by-button') === ${unit}.querySelector('.is-report')`), true);
      await page.click(at);
      // A card this wide leaves no room beside it.
      await page.until("the report's window is asked for", "__picky.source.sent.some(({ name, args }) => name === 'shell.openWindow' && args.window.kind === 'report')");
    }],
    ["the bubbles of a card that is resized wrap anew every eight points, and are as high when it opens again", async (page) => {
      // parity: P01-004
      await open(page, items(user("Go"), agent("word ".repeat(120))), TALL);
      const size = "(() => { const { width, height } = document.querySelector('.bubble--agent').getBoundingClientRect(); return [Math.round(width * 10) / 10, height]; })()";
      const widths = new Set<number>();
      for (let width = 446; width < 462; width += 1) {
        await page.evaluate(`__picky.store.update({ cardSize: { width: ${width}, height: 2000 } })`);
        await pause(20);
        widths.add((await page.evaluate(size) as number[])[0]!);
      }
      ok(widths.size <= 3, `steps: ${[...widths]}`);
      const before = await page.evaluate(size);
      await press(page, ".hud-card-close");
      await page.until("closed", "document.querySelector('[data-card]') === null");
      await page.click('[data-row="one"]');
      await page.until("open", "document.querySelector('[data-card=one]:not(.is-opening) .bubble--agent')");
      same(await page.evaluate(size), before);
    }],
    ["an extension's message has its report in its corner", async (page) => {
      await open(page, items(user("Go"), system({ customType: "deploy", text: lines(12) })), TALL);
      const icon = "document.querySelector('.by-corner .by-button')";
      same(await page.evaluate(`[getComputedStyle(${icon}).opacity, ${icon}.offsetWidth, ${icon}.dataset.side]`), ["0", 20, "left"]);
      await page.move(await page.centre(".xmsg"));
      await page.until("it shows", `getComputedStyle(${icon}).opacity === '1'`);
      const [corner, box] = await page.evaluate(`[${icon}, document.querySelector('.xmsg')].map((node) => { const { top, right } = node.getBoundingClientRect(); return [top, right]; })`) as number[][];
      same([Math.round(corner![0]! - box![0]!), Math.round(box![1]! - corner![1]!)], [4, 4]);
      await page.click(".by-corner .by-button");
      await page.until("the report", "document.querySelector('.hud-side-panel .pn-report')?.innerText.includes('line 12')");
    }],
    ["the menu of a message quotes what is selected in it, and only when something is", async (page) => {
      // parity: P01-065
      await open(page, items(user("Go"), agent("First words. Second words.")), TALL);
      const menu = async (): Promise<string[]> => {
        await page.evaluate("(() => { const node = document.querySelector('.bubble--agent .md p'); const { x, y } = node.getBoundingClientRect(); node.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x + 4, clientY: y + 4 })); })()");
        await page.until("the menu", has(".hud-menu-item"));
        return text(page, ".hud-menu-item");
      };
      const select = async (from: number, to: number): Promise<void> => page.until("no menu, and the keyboard is back", "document.querySelector('.hud-menu') === null && document.activeElement !== document.body").then(() => page.evaluate(`(() => { const words = document.createTreeWalker(document.querySelector('.bubble--agent .md p'), NodeFilter.SHOW_TEXT).nextNode(); getSelection().setBaseAndExtent(words, ${from}, words, ${to}); })()`));
      same(await menu(), ["Copy Text", "Reply"]);
      await page.key("Escape", { keyCode: 27 });
      await select(5, 6);
      same(await menu(), ["Copy Text", "Reply"]);
      await page.key("Escape", { keyCode: 27 });
      await select(0, 11);
      same(await menu(), ["Copy", "Copy Text", "Reply", "Reply to Selection"]);
      await page.evaluate("document.querySelectorAll('.hud-menu-item')[3].click()");
      await page.until("the quote", "document.querySelector('.composer-reply-text')?.textContent.includes('First words') && !document.querySelector('.composer-reply-text').textContent.includes('Second')");
    }],
    ["a picture can be opened, shown in its folder, and its path copied; one that was written anew is read anew", async (page) => {
      // parity: P01-186, P01-189, P01-193
      const shots = { capturedAt: time(0), appName: "Safari", screenshots: [{ path: "/tmp/a.png", widthInPixels: 1600, heightInPixels: 1000 }] };
      await open(page, items(user("Look", { screenContext: shots }), system({ toolImage: { toolName: "read", path: "/tmp/b.png", mimeType: "image/png" } })), { ...TALL, table: PICTURES });
      await page.until("both", "document.querySelector('.screen-context-thumb img') && document.querySelector('.tool-image img')");
      const menu = async (selector: string): Promise<string[]> => {
        await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 300 }))`);
        await page.until("the menu", has(".hud-menu-item"));
        return text(page, ".hud-menu-item");
      };
      const choose = (index: number): Promise<void> => page.evaluate(`document.querySelectorAll('.hud-menu-item')[${index}].click()`);
      same((await menu(".screen-context-thumb")).length, 4);
      await choose(1);
      await page.until("its details", "document.querySelector('.screen-context-details')?.innerText.includes('Safari')");
      same((await menu(".tool-image")).length, 3);
      await choose(1);
      await menu(".tool-image");
      await choose(2);
      await press(page, ".screen-context-thumb");
      same([await sent(page, "shell.openFile"), await sent(page, "shell.writeClipboard")], [[{ sessionId: "one", path: "/tmp/b.png", reveal: true }, { sessionId: "one", path: "/tmp/a.png" }], [{ text: "/tmp/b.png" }]]);
      const reads = async (): Promise<number> => (await sent(page, "file.read")).length;
      const before = await reads();
      await press(page, ".hud-card-close");
      await page.until("closed", "document.querySelector('[data-card]') === null");
      await page.click('[data-row="one"]');
      await page.until("open again", "document.querySelector('[data-card=one] .tool-image img')");
      await page.until("read again", `__picky.source.sent.filter(({ name }) => name === 'file.read').length > ${before}`);
    }],
    ["the lines under a message open what they name, and say when it is gone", async (page) => {
      // parity: P01-200, P01-201, P02-166
      await open(page, items(user("See\npicky://meeting/m1?t=1:23\npicky://meeting/gone\npicky://settings/voice")), TALL);
      await page.until("three lines", "document.querySelectorAll('.rf-line').length === 3");
      same(await page.evaluate("[...document.querySelectorAll('.rf-line')].map((node) => getComputedStyle(node).opacity)"), ["0.55", "0.55", "1"]);
      await page.evaluate("__picky.source.set('meetings', { loaded: true, meetings: { items: [{ id: 'm1', title: 'Pricing' }], more: 0, moreVersion: 0 }, settings: null, personas: [] })");
      await page.until("a title and a loss", "[...document.querySelectorAll('.rf-line')].map((node) => node.innerText.trim()).join('|').startsWith('Pricing 1:23|Meeting not found|')");
      ok(await page.evaluate("getComputedStyle(document.querySelectorAll('.rf-line')[0]).color !== getComputedStyle(document.querySelectorAll('.rf-line')[1]).color"), "a stronger line");
      await press(page, ".rf-line");
      same(await sent(page, "shell.openLink"), [{ url: "picky://meeting/m1?t=1:23" }]);
    }],
    ["a login that is missing offers the accounts first", async (page) => {
      // parity: P01-144, P03-087
      await open(page, { meta: { status: "failed", lastRequest: { source: "steer", text: "x" } }, ...items(user("Go"), { kind: "agent_error", text: "Runtime error", errorMessage: "No key", presentation: { code: "providerAuthRequired", params: { provider: "openai" } } }) }, TALL);
      await page.until("the buttons", "document.querySelectorAll('.e-bubble button').length === 2");
      same((await text(page, ".e-bubble button"))[0], "Connect account");
      await press(page, ".e-bubble button");
      same(await sent(page, "shell.openLink"), [{ url: "picky://settings/accounts" }]);
    }],
    ["the way to a waiting question is always there, and ends with the keyboard in it", async (page) => {
      // parity: P01-161, P03-110, P03-118
      const form = asking(request({ id: "q", method: "askUserQuestion", title: "Retry", questions: [{ id: "a", type: "radio", prompt: "How often?", required: true, options: [{ value: "x", label: "Twice" }] }] }));
      const [asked, question] = (form.messages as unknown as { items: Item[] }).items;
      const long = Array.from({ length: 14 }, (_, index) => [user(`Turn ${index}`, { id: `t${index}`, createdAt: time(index * 2) }), { ...agent(lines(12)), id: `r${index}`, createdAt: time(index * 2 + 1) }]).flat();
      await open(page, { question: form.question, meta: { status: "waiting_for_input" }, messages: { older: 0, items: [asked!, question!, ...long] } });
      await page.until("the line", "document.querySelector('.ab-input')?.innerText.includes('Input needed')");
      same(await page.evaluate("document.querySelector('.q-pin')"), null);
      await page.click(".ab-input > button");
      await page.until("in the middle, with the keyboard", "(() => { const node = document.querySelector('.q-bubble'); const [own, view] = [node.getBoundingClientRect(), document.querySelector('.room-scroll').getBoundingClientRect()]; return document.activeElement === node && own.top >= view.top - 1 && own.bottom <= view.bottom + 1; })()", 4_000);
      same(await page.evaluate("getComputedStyle(document.querySelector('.q-bubble')).outlineStyle"), "none");
      await change(page, { question: null });
      await page.until("the status alone shows nothing", "document.querySelector('.ab-input') === null");
    }],
    ["the credential question counts down to a no", async (page) => {
      // parity: P01-169, P03-179
      const ask = (timeoutSeconds: number | undefined, route = "http"): object => asking(request({ id: "v", method: "askUserQuestion", title: "Use GitHub?", createdAt: new Date().toISOString(), presentation: { code: "vaultUseApproval", params: { item: "GitHub", target: "api.github.com", route, requesterKind: "pickle", requesterLabel: "x", scopes: ["once", "session"], ...(timeoutSeconds === undefined ? {} : { timeoutSeconds }) } }, questions: [{ id: "scope", type: "radio", required: true, options: [{ value: "once", label: "Once" }, { value: "session", label: "Session" }] }] } as never));
      // The approval's own card counts; a use this build cannot word is a plain question, with the card's note beside its buttons.
      for (const [route, line] of [["http", ".va-deadline"], ["ssh", ".q-deadline"]] as const) {
        await open(page, ask(3, route), { recording: "waiting" });
        await page.until(`the seconds of ${route}`, `/[23] seconds/.test(document.querySelector('${line}')?.innerText ?? '')`);
        await page.until("one", `/\\b1\\b/.test(document.querySelector('${line}')?.innerText ?? '')`, 3_000);
        await page.until("and gone", `document.querySelector('.q-bubble') && document.querySelector('${line}') === null`, 3_000);
        await open(page, ask(undefined, route), { recording: "waiting" });
        same(await page.evaluate("[document.querySelector('.q-bubble') !== null, document.querySelector('.va-deadline, .q-deadline')]"), [true, null]);
      }
    }],
    ["a long reply that arrives is not followed past its first line", async (page) => {
      // parity: P03-102
      const list = [user("Go"), agent(lines(30)), user("More")];
      await open(page, items(...list));
      const left = "(() => { const node = document.querySelector('.room-scroll'); return node.scrollHeight - node.clientHeight - node.scrollTop; })()";
      await page.until("at the end", `${left} < 28`);
      const long = (count: number): Item => agent(Array.from({ length: count }, (_, index) => `Paragraph ${index}`).join("\n\n"));
      await change(page, items(...list, long(3)));
      await page.until("a short one is followed", `${left} < 28`);
      for (const count of [12, 40, 80]) { await change(page, items(...list, long(count))); await pause(120); }
      const top = "Math.round([...document.querySelectorAll('.bubble--agent')].at(-1).getBoundingClientRect().top - document.querySelector('.room-scroll').getBoundingClientRect().top)";
      await page.until("its first line stays 60 below the top", `Math.abs(${top} - 60) <= 1`);
      await page.evaluate("(() => { const node = document.querySelector('.room-scroll'); node.scrollTop = node.scrollHeight; })()");
      await pause(120);
      await change(page, items(...list, long(90)));
      await page.until("who went to the end stays there", `${left} < 28`);
    }],
    ["the list of unfinished work is as high as the card allows, and lies over a low one", async (page) => {
      // parity: P02-114, P03-181
      const at = new Date().toISOString();
      const task = (index: number): object => ({ sessionId: "one", piSessionId: "p", runtimeInstanceId: "r", providerId: "pi.async-tasks", providerInstanceId: "i", taskId: `t${index}`, rootTaskId: `t${index}`, kind: "bash", title: `Task ${index}`, execution: "running", presence: "active", registration: "spawned", providerRevision: 1, controlGeneration: 1, createdAt: at, updatedAt: at, details: { startedAt: at } });
      await open(page, { presence: { writing: false, preparingTool: false, retry: null, line: null }, backgroundTasks: { older: 0, items: Array.from({ length: 12 }, (_, index) => task(index)) }, meta: { status: "running", asyncWorkSummary: { tracking: "ready", activeRootCount: 12, pendingCompletionCount: 0, uncertainExecutionCount: 0, attentionCount: 0, workRevision: 1, canReleaseRuntime: false }, agentCycle: { cycleId: "c", runtimeInstanceId: "r", phase: "idle", controlGeneration: 1 } } }, { recording: "working" });
      await page.evaluate("__picky.store.update({ cardSize: { width: 446, height: 600 } })");
      await press(page, ".bg-work-bar");
      await page.until("the list", has(".bg-work-list"));
      near((await page.box(".bg-work-list"))!.height, 600 * 0.27 - 55, 1, "27% of the card, less 55");
      const room = "document.querySelector('.room-scroll').offsetHeight";
      await page.evaluate("__picky.store.update({ cardSize: { width: 446, height: 420 } })");
      await page.until("over the conversation", "getComputedStyle(document.querySelector('.bg-work-list')).position === 'absolute'");
      const open_ = await page.evaluate(room);
      same((await page.box(".bg-work-list"))!.width, 380);
      await press(page, ".bg-work-bar");
      await page.until("closed", "document.querySelector('.bg-work-list') === null");
      same(await page.evaluate(room), open_);
    }],
    ["a scheduled run of this Pickle is listed with its rule, and opens the calendar", async (page) => {
      // parity: P02-212, P03-168, P22-218
      const job = (id: string, more: object): object => ({ id, name: `Job ${id}`, status: "active", isEnabled: true, schedule: "0 9 * * *", nextRunAt: Date.parse("2026-12-20T04:00:00Z"), session: { sessionId: "one" }, ...more });
      await open(page, items(user("Go"), agent("Done")));
      await page.evaluate(`__picky.source.set("cronJobs", ${JSON.stringify({ snapshot: { state: "jobs", folder: "/c", jobs: [job("a", {}), job("b", { session: { sessionId: "two" } }), job("c", { isEnabled: false })] } })})`);
      await page.until("the line", has(".sm-line"));
      await press(page, ".sm-line");
      same(await text(page, ".sm-row"), ["Job a Every day at 09:00 View in Calendar"]);
      await page.click(".sm-text");
      same(await sent(page, "shell.openWindow"), [{ window: { kind: "hub", page: "calendar" } }]);
    }],
    ["a stop that failed is no news once the run ended, and the details open the folder", async (page) => {
      // parity: P02-120, P03-025, P03-052
      await open(page, {}, { recording: "working", table: { "session.abort": REFUSED } });
      await press(page, ".toolbar-icon.is-stop");
      await page.until("the reason", has(".hud-dialog"));
      await page.evaluate("(() => { const { source } = __picky; let state; source.subscribe('dock', (next) => { state = next; })(); source.set('dock', { ...state, rows: { ...state.rows, one: { ...state.rows.one, status: 'blocked' } } }); })()");
      await pause(80);
      same(await page.evaluate("document.querySelector('.hud-dialog') !== null"), true);
      await page.evaluate("(() => { const { source } = __picky; let state; source.subscribe('dock', (next) => { state = next; })(); source.set('dock', { ...state, rows: { ...state.rows, one: { ...state.rows.one, status: 'completed' } } }); })()");
      await page.until("gone", "document.querySelector('.hud-dialog') === null");
      await press(page, ".cx-chevron");
      await page.until("the details", has(".cx-cwd"));
      await press(page, ".cx-cwd");
      same(await sent(page, "shell.openFile"), [{ sessionId: "one", path: "/Users/me/shop", reveal: true }]);
      const at = await page.centre(".hud-card-close");
      await page.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button: "left", buttons: 1, clickCount: 1 });
      await page.until("a pressed button gives way", "getComputedStyle(document.querySelector('.hud-card-close')).transform.startsWith('matrix(0.97')");
      await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 5, y: 5, button: "left", clickCount: 1 });
    }],
    ["a site without a logo here shows its own icon, and the link symbol until then", async (page) => {
      // parity: P02-083
      await open(page, { artifacts: { older: 0, items: [{ id: "g", kind: "github", title: "Pull", url: "https://github.com/a/b/pull/1", updatedAt: time(1) }, { id: "s", kind: "link", title: "Guide", url: "https://example.com/guide", updatedAt: time(1) }] } }, { table: { "link.icon": "() => new Promise((resolve) => { (globalThis.__icons ??= []).push(resolve); })" } });
      await press(page, ".cx-chevron");
      await page.until("the links", has(".cx-tray"));
      await press(page, ".cx-tray");
      await page.until("the tray", "document.querySelectorAll('.pn-artifact').length === 2");
      const icons = "[...document.querySelectorAll('.pn-artifact-icon')].map((node) => node.firstElementChild.tagName)";
      same(await page.evaluate(icons), ["svg", "svg"]);
      await page.until("the details and the tray asked", "globalThis.__icons?.length === 2");
      await page.evaluate("for (const answer of globalThis.__icons) answer({ ok: true, value: { icon: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==' } })");
      await page.until("its icon", `${icons}[1].toUpperCase() === 'IMG'`);
    }],
    ["a finished Pickle that runs again shows no work until the message that set it off is here", async (page) => {
      // parity: P03-096
      await open(page, items(user("Go"), agent("Done")));
      const line = { writing: false, preparingTool: false, retry: null, line: { phase: "thinking" } };
      await change(page, { meta: { status: "running" }, presence: line });
      await pause(80);
      same(await page.evaluate("document.querySelector('.presence')"), null);
      await change(page, items(user("Go"), agent("Done"), user("And then?")));
      await page.until("now it works", has(".presence"));
    }],
  ]);
} finally {
  await site.close();
}
