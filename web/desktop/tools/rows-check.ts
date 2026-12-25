#!/usr/bin/env tsx
/** The rows of the conversation between the bubbles, row by row of the parity ledger: the working line, a turn's calls, errors, a steer that
 * waits, what stands around a request, days. `pnpm --dir web/desktop exec tsx tools/rows-check.ts [name part ...]`. */
import { agent, change, compose, has, items, open, press, REFUSED, sent, site, TALL, text, time, user, type Item } from "./card-kit";
import { boxes, boxOf, card, colorOf, draws, one, styleOf, token } from "./bubble-kit";
import { near, ok, runChecks, same, type Page } from "./checks";

const AT_REST = { x: 5, y: 5 };
const presence = (line: object | null, more: object = {}): object => ({ presence: { writing: false, preparingTool: false, retry: null, line }, ...more });
const reads = (page: Page, words: string): Promise<void> => page.until(words, `document.querySelector('.presence-text')?.innerText.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(words)}`);
const hover = async (page: Page, node: string): Promise<void> => {
  const { x, y, height } = await boxOf(page, node);
  await page.move({ x: x + 6, y: y + height / 2 });
  await page.until("the pointer is on it", `${node}.matches('[data-hover]')`);
};
const call = (toolCallId: string, name: string, args: object, more: object = {}): object => ({ toolCallId, name, status: "succeeded", argsPreview: JSON.stringify(args), resultPreview: "x", startedAt: time(1), ...more });
const work = (counts: object): Item => ({ kind: "agent_activity", activitySnapshot: { read: 0, bash: 0, edit: 0, write: 0, todo: 0, thinking: 0, other: 0, ...counts } });
const failure = (more: Item): Item => ({ kind: "agent_error", text: "Runtime error", ...more });
const failed = (...list: Item[]): object => ({ meta: { status: "failed", lastRequest: { source: "steer", text: "Go" } }, ...items(user("Go"), ...list) });
const steers = (...list: object[]): object => { const none = { older: 0, items: [] }; return { queue: { steers: { older: 0, items: list.map((item, index) => ({ id: `s${index}`, enqueuedAt: time(5), ...item })) }, followUps: none, scheduled: none, held: none } }; };
const day = (daysAgo: number, hour = 12): string => { const at = new Date(); at.setDate(at.getDate() - daysAgo); at.setHours(hour, 0, 0, 0); return at.toISOString(); };
const strength = (page: Page, node: string): Promise<number> => page.evaluate(`(() => { let all = 1; for (let at = ${node}; at; at = at.parentElement) all *= +getComputedStyle(at).opacity; return Math.round(all * 100) / 100; })()`);
/** A pull request the Pickle was handed. */
const handed = (more: object = {}): Item => user("You are given new activity on a pull request.", { githubActivity: { repo: "acme/shop", number: 12, url: "https://github.com/acme/shop/pull/12", trigger: "user", ...more } });

try {
  await runChecks("rows", [
    ["a step that ended is said to be done, and a retry counts down on the screen alone", async (page) => {
      await open(page, {}, { recording: "working" });
      // parity: P01-117
      await change(page, presence({ phase: "workCompleted", detail: "Run the tests" }));
      await reads(page, "Step done · Run the tests");
      await change(page, presence({ phase: "workFailed", detail: "Run the tests" }));
      await reads(page, "Step failed · Run the tests");
      const spoken = async (): Promise<string[]> => {
        const { nodes } = await page.send("Accessibility.getFullAXTree") as { nodes: Array<{ role?: { value: string }; name?: { value: string } }> };
        return nodes.filter(({ role, name }) => role?.value === "button" && /^(Step|Retrying|Reading|Waiting)/.test(name?.value ?? "")).map(({ name }) => name!.value);
      };
      // parity: P01-127
      same(await spoken(), ["Step failed, Run the tests"]);
      // parity: P01-126
      same(await page.evaluate("document.querySelector('.presence').title"), "Shows the call beside the card");
      // parity: P01-119
      const retryAt = await page.evaluate("new Date(Date.now() + 3400).toISOString()") as string;
      await page.evaluate("(() => { globalThis.__said = []; const look = () => { const words = document.querySelector('.presence-text')?.innerText.replace(/\\s+/g, ' ').trim(); if (globalThis.__said.at(-1) !== words) globalThis.__said.push(words); }; new MutationObserver(look).observe(document.body, { childList: true, characterData: true, subtree: true }); look(); })()");
      const retry = { attempt: 2, maxAttempts: 5, retryAt, errorCode: "429", errorMessage: "Slow down" };
      await change(page, { presence: { writing: false, preparingTool: false, retry, line: { phase: "retrying", attempt: 2, maxAttempts: 5, detail: "429 · Slow down", retryAt } } });
      await page.until("it counts", "document.querySelector('.presence-text').innerText.includes('in 3s')");
      // parity: P01-127
      same(await spoken(), ["Retrying 2/5, 429 · Slow down"]);
      same(await page.evaluate("document.querySelector('.presence').closest('[aria-live], [role=status], [role=log]')"), null);
      // parity: P01-119
      await reads(page, "Retrying 2/5 · 429 · Slow down");
      const said = await page.evaluate("globalThis.__said.filter((words) => words.startsWith('Retrying'))") as string[];
      same(said.filter((words) => !words.includes("in 4s")), ["in 3s", "in 2s", "in 1s", ""].map((left) => `Retrying 2/5${left && ` ${left}`} · 429 · Slow down`));
    }],
    ["the time since the request shows under the pointer, after the words, in room it always has", async (page) => {
      await open(page, {}, { recording: "working" });
      const ago = (seconds: number): Promise<string> => page.evaluate(`new Date(Date.now() - ${seconds} * 1000).toISOString()`);
      const [elapsed, words] = [one(".presence-elapsed"), one(".presence-text")];
      // parity: P01-125
      await change(page, presence({ phase: "readingFile", detail: "cart.ts", path: "/cart.ts", startedAt: await ago(3_725) }));
      await reads(page, "Reading file · cart.ts");
      await page.move(AT_REST);
      await page.until("no time at rest", `getComputedStyle(${elapsed}).opacity === '0'`);
      const [rest, slot] = [await boxOf(page, words), await boxOf(page, elapsed)];
      ok(slot.width > 30 && slot.x >= rest.right, "its room, after the words");
      await hover(page, one(".presence"));
      await page.until("the time", `getComputedStyle(${elapsed}).opacity === '1'`);
      ok(/^1:02:(0[4-9]|1\d)$/.test(await page.evaluate(`${elapsed}.innerText`)), "hours, minutes and seconds");
      same(await boxOf(page, words), rest);
      await change(page, presence({ phase: "thinking", startedAt: await ago(65) }));
      await page.until("minutes and seconds", `/^1:(0[4-9]|1\\d)$/.test(${elapsed}.innerText)`);
      // parity: P01-126
      await page.click(".presence");
      await page.until("the work process", has(".hud-side-panel [data-page=workProcess]"));
      const [beside, own] = [await boxOf(page, one(".hud-side-panel")), await boxOf(page, one("[data-card]"))];
      ok(beside.right <= own.x || beside.x >= own.right, "beside the card");
      await page.key("Escape", { keyCode: 27 });
      await page.until("closed", "document.querySelector('.hud-side-panel') === null");
      // parity: P01-121
      await change(page, presence({ phase: "waitingForInput" }, { meta: { status: "waiting_for_input" } }));
      await reads(page, "Waiting");
      same(await page.evaluate("[document.querySelector('.presence-elapsed'), ...[...document.querySelectorAll('.presence-dots i')].flatMap((node) => [node.getAnimations().length, getComputedStyle(node).opacity])]"), [null, 0, "0.45", 0, "0.45", 0, "0.45"]);
      // parity: P01-126
      await page.click(".presence");
      await page.until("also while it waits", has(".hud-side-panel [data-page=workProcess]"));
    }],
    ["a finished turn is one closed line, unless it only kept its plan", async (page) => {
      const turn = (from: number, counts: object): Item[] => [user("Go", { id: `u${from}`, createdAt: time(from) }), { ...work(counts), id: `w${from}`, createdAt: new Date(Date.parse(time(from)) + 3_605_000).toISOString() }, { ...agent("Done"), id: `a${from}`, createdAt: new Date(Date.parse(time(from)) + 3_606_000).toISOString() }];
      await open(page, items(...turn(0, { read: 7, bash: 3, edit: 1, todo: 1, thinking: 4 }), ...turn(100, { todo: 2, thinking: 3 }), ...turn(200, { bash: 1 })), TALL);
      // parity: P01-128
      same(await text(page, ".activity-head"), ["Completed in 1h 5s · 12 tool calls", "Completed in 1h 5s · 1 tool call"]);
      ok(await draws(page, one(".activity-head"), "chevron.right"), "a chevron");
      same(await page.evaluate("[document.querySelector('.activity-head').getAttribute('aria-expanded'), document.querySelectorAll('.ac-list, .ac-counts').length]"), ["false", 0]);
      const chevron = `${one(".activity-head")}.querySelector('svg')`;
      same(await styleOf(page, chevron, "transform", "transition-duration"), ["matrix(1, 0, 0, 1, 0, 0)", "0.15s"]);
      // parity: P01-131
      await press(page, ".activity-head");
      await page.until("open", has(".ac-counts"));
      await page.until("a quarter turn", `getComputedStyle(${chevron}).transform === 'matrix(0, 1, -1, 0, 0, 0)'`);
    }],
    ["without its calls a turn shows how many of each kind, three in a row, and leads to the history", async (page) => {
      await open(page, items(user("Go"), work({ read: 7, bash: 3, edit: 1, write: 2, todo: 5, subagent: 4, other: 6, thinking: 9 }), agent("Done")), TALL);
      await press(page, ".activity-head");
      await page.until("the counts", has(".ac-counts"));
      // parity: P01-130
      same(await text(page, ".ac-count"), ["· 28 tool calls"]);
      const kinds = await text(page, ".ac-counts > span");
      same(kinds.map((words) => words.replace(/^.* /, "")), ["7", "3", "1", "2", "4", "6"]);
      ok(!kinds.some((words) => /todo|plan/i.test(words)), kinds.join());
      // parity: P01-136
      const cells = await boxes(page, ".ac-counts > span");
      same([cells[0]!.y === cells[2]!.y, cells[3]!.y > cells[0]!.y, cells[3]!.x === cells[0]!.x, cells[5]!.y === cells[3]!.y], [true, true, true, true]);
      same(await styleOf(page, one(".ac-counts"), "background-color", "border-radius", "padding"), [await token(page, "surface2"), "8px", "8px 12px"]);
      await page.click(".ac-counts");
      const [opened] = await sent(page, "shell.openWindow") as Array<{ window: { kind: string; sessionId: string } }>;
      same([opened?.window.kind, opened?.window.sessionId], ["toolHistory", "one"]);
    }],
    ["each call has its mark, what it was about, and how it ended", async (page) => {
      const tools = [
        call("a", "read", { path: "/Users/me/shop/src/checkout/cart/with/a/rather/long/way/down/that/no/card/of/this/width/shows/whole/totals/discount.ts" }, { durationMs: 999 }), call("b", "bash", { title: "Run the tests", command: "pnpm test" }, { durationMs: 1_000 }),
        call("c", "bash", { title: "Build", command: "pnpm build" }, { status: "failed", durationMs: 4_200 }), call("d", "bash", { title: "Wait", command: "sleep 9" }, { status: "running" }),
      ];
      await open(page, { ...items(user("Go"), { ...work({ read: 1, bash: 3 }), createdAt: time(9) }, { ...agent("Done"), createdAt: time(9) }), tools: { older: 0, items: tools } }, TALL);
      await press(page, ".activity-head");
      await page.until("its calls", "document.querySelectorAll('.ac-row').length === 4");
      // parity: P01-131
      same(await styleOf(page, one(".ac-list"), "animation-name", "animation-duration"), ["hud-card-fade", "0.15s"]);
      same(await page.evaluate("document.querySelector('.ac-list').getAnimations()[0].effect.getKeyframes()[0].opacity"), "0");
      const row = (index: number): string => one(".ac-row", index);
      const symbol = (index: number, name: Parameters<typeof draws>[2]): Promise<boolean> => draws(page, `${row(index)}.querySelector('.ac-icon')`, name);
      // parity: P01-133
      same([await symbol(0, "doc.text"), await symbol(1, "terminal")], [true, true]);
      const context = `${row(0)}.querySelector('.ac-context')`;
      same(await page.evaluate(`[${context}.scrollWidth > ${context}.clientWidth, getComputedStyle(${context}).direction, getComputedStyle(${context}).textOverflow, ${context}.innerText.endsWith('totals')]`), [true, "rtl", "ellipsis", true]);
      same([await page.evaluate(`${row(0)}.querySelector('.ac-time')`), await text(page, ".ac-time")], [null, ["1.0s"]]);
      const [line, end] = [await boxOf(page, row(1)), await boxOf(page, one(".ac-time"))];
      near(line.right - end.right, 8, 0.5, "at the end of the row");
      // parity: P01-134
      const [red, blue] = [await token(page, "destructive-text"), await token(page, "info")];
      same([await symbol(2, "xmark.circle"), await symbol(3, "ellipsis.circle"), await text(page, ".ac-state")], [true, true, ["Failed", "Running"]]);
      for (const [index, color] of [[2, red], [3, blue]] as const) for (const part of [".ac-icon", ".ac-state"]) same(await styleOf(page, `${row(index)}.querySelector('${part}')`, "color"), [color]);
      // parity: P01-137
      const heard = async (): Promise<unknown[]> => {
        const { nodes } = await page.send("Accessibility.getFullAXTree") as { nodes: Array<{ role?: { value: string }; name?: { value: string }; description?: { value: string } }> };
        return nodes.filter(({ role, description }) => role?.value === "button" && description?.value === "Shows the call beside the card").map(({ name }) => name?.value);
      };
      same(await heard(), ["discount.ts", "Run the tests", "Build, Failed", "Wait, Running"]);
      // parity: P01-135
      await page.move(AT_REST);
      same(await styleOf(page, row(1), "background-color"), ["rgba(0, 0, 0, 0)"]);
      await page.evaluate(`${row(1)}.click()`);
      await page.until("beside the card", has(".hud-side-panel .pn-call"));
      same([await styleOf(page, row(1), "background-color"), await styleOf(page, row(0), "background-color")], [[await token(page, "accent-subtle")], ["rgba(0, 0, 0, 0)"]]);
      // parity: P01-137
      same(await page.evaluate("[...document.querySelectorAll('.ac-row')].map((node) => node.getAttribute('aria-current'))"), [null, "true", null, null]);
    }],
    ["a request that failed is a red bubble with what is known of it", async (page) => {
      // parity: P01-138
      await open(page, failed(failure({ text: "Model refused", errorMessage: "529 overloaded_error", errorContext: "mock/gpt-5.5" })), TALL);
      const mixed = (share: number): Promise<string> => colorOf(page, `color-mix(in srgb, var(--ds-color-destructive-text) ${share}%, transparent)`);
      same([await text(page, ".e-header"), await text(page, ".e-title"), await text(page, ".e-message"), await text(page, ".e-context")], [["Request failed"], ["Model refused"], ["529 overloaded_error"], ["mock/gpt-5.5"]]);
      same(await styleOf(page, one(".e-bubble"), "background-color", "border-top-color", "border-top-width", "border-radius"), [await mixed(7), await mixed(58), "1px", "12px 12px 12px 4px"]);
      const [family, background] = await styleOf(page, one(".e-message"), "font-family", "background-color") as [string, string];
      ok(family.includes("D2Coding"), family);
      same(background, await colorOf(page, "color-mix(in srgb, var(--ds-color-surface2) 86%, transparent)"));
      const [box, inner] = [await boxOf(page, one(".e-bubble")), await boxOf(page, one(".e-message"))];
      near(inner.width, box.width - 22, 0.5, "the box of the message fills it");
      for (const [width, expected] of [[446, 368], [646, 544], [1_000, 720]] as const) {
        await card(page, width);
        await page.until(`${expected} on a card of ${width}`, `document.querySelector('.hud-card').offsetWidth === ${width} && ${one(".e-bubble")}.offsetWidth === ${expected}`);
      }
      await open(page, failed(failure({ errorMessage: "x" })), TALL);
      same(await page.evaluate("document.querySelector('.e-title, .e-context')"), null);
    }],
    ["Picky's own failures are worded in the user's language, others are quoted", async (page) => {
      // parity: P01-140
      const list = [failure({ errorMessage: "No API key found for openai", presentation: { code: "providerAuthRequired" } }), failure({ errorMessage: "zsh: command not found: pnpm" })];
      await open(page, failed(...list), TALL);
      const [english, quoted] = await text(page, ".e-message");
      await open(page, failed(...list), { ...TALL, lang: "ko" });
      const [korean, same_] = await text(page, ".e-message");
      same([quoted, same_], Array(2).fill("zsh: command not found: pnpm"));
      ok(/account/i.test(english!) && !english!.includes("API key found") && /[가-힣]/.test(korean!), `${english} / ${korean}`);
    }],
    ["going on after a failure sends the short prompt, and an account can be connected first", async (page) => {
      // parity: P01-142
      await open(page, failed(failure({ errorMessage: "503" })), TALL);
      same(await text(page, ".e-chip"), ["Continue"]);
      await page.click(".e-chip");
      same(await sent(page, "session.send"), [{ sessionId: "one", text: "Continue.", kind: "steer" }]);
      await open(page, failed(failure({ errorMessage: "503" })), { ...TALL, lang: "ko" });
      await page.click(".e-chip");
      same((await sent(page, "session.send") as Array<{ text: string }>).map(({ text: words }) => words), ["계속해줘."]);
      // parity: P01-144
      for (const [code, second] of [["providerAuthRequired", "Retry"], ["googleAiUltraSignInRequired", "Continue"], ["googleAiUltraNotEligible", "Continue"]] as const) {
        await open(page, failed(failure({ errorMessage: "x", presentation: { code, params: { provider: "x", detail: "" } } })), TALL);
        same(await text(page, ".e-chip"), ["Connect account", second]);
        ok(await draws(page, one(".e-chip"), "person.crop.circle.badge.plus"), "its mark");
        const [first, next] = await boxes(page, ".e-chip");
        same([next!.y, next!.x], [first!.y, first!.right + 6]);
        await page.click(".e-chip");
        same(await sent(page, "shell.openLink"), [{ url: "picky://settings/accounts" }]);
      }
      for (const code of ["googleAiUltraUnavailable", "googleAiUltraAllowanceReached"]) {
        await open(page, failed(failure({ errorMessage: "x", presentation: { code, params: { detail: "" } } })), TALL);
        same(await text(page, ".e-chip"), ["Continue"]);
      }
    }],
    ["a steer that waits is the message it will be, dimmed, with its two links", async (page) => {
      const long = `**Use euros** in \`cart.ts\`\n${"line\n".repeat(10)}`;
      await open(page, { ...items(user("Go"), user(long)), meta: { status: "running" }, ...steers({ text: "raw", displayText: long }, { text: "Look", attachedImagesCount: 1 }) }, TALL);
      // parity: P01-171
      const [taken, waits] = ["document.querySelectorAll('.bubble--user')[1]", "document.querySelector('.steer .bubble--user')"];
      const look = (node: string): Promise<unknown> => page.evaluate(`(() => { const box = ${node}.getBoundingClientRect(); return [box.width, box.height, ${node}.innerText, ${node}.querySelector('strong').innerText, ${node}.querySelector('code').innerText, getComputedStyle(${node}).backgroundColor]; })()`);
      same(await look(waits), await look(taken));
      same([await strength(page, taken), await strength(page, waits)], [1, 0.6]);
      await page.move(AT_REST);
      same(await text(page, ".steer-links"), ["Edit · Cancel send", "Cancel send"]);
      const [bubble, links] = [await boxOf(page, waits), await boxOf(page, one(".steer-links"))];
      near(links.y - bubble.bottom, 2, 0.5, "right under it");
      same([links.right, await strength(page, one(".steer-links"))], [bubble.right, 1]);
      await press(page, ".steer .bubble-expand");
      await page.until("whole", `${waits}.querySelector('.bubble-expand').innerText.trim() === 'Show less'`);
      // parity: P01-172
      same(await page.evaluate("document.querySelectorAll('.steer')[1].querySelectorAll('.steer-links button').length"), 1);
      // parity: P01-173
      const cancel = "[...document.querySelectorAll('.steer-links')[0].querySelectorAll('button')].at(-1)";
      await page.evaluate(`${cancel}.click()`);
      await page.until("it asks", `document.querySelector('.steer-links').innerText.replace(/\\s+/g, ' ').trim() === 'Cancel this message? · Keep · Cancel send'`);
      same([await sent(page, "session.queue.remove"), await styleOf(page, cancel, "color")], [[], [await token(page, "destructive-text")]]);
      await page.evaluate("document.querySelector('.steer-links button').click()");
      await page.until("kept", "document.querySelector('.steer-links').innerText.replace(/\\s+/g, ' ').trim() === 'Edit · Cancel send'");
      await page.evaluate(`${cancel}.click()`);
      await page.until("it asks again", has(".steer-confirm"));
      await page.evaluate(`${cancel}.click()`);
      await page.until("removed", "__picky.source.sent.some(({ name }) => name === 'session.queue.remove')");
      same(await sent(page, "session.queue.remove"), [{ sessionId: "one", itemId: "s0" }]);
    }],
    ["editing a steer takes it back first, and a failure says so for four seconds", async (page) => {
      await open(page, { ...items(user("Go")), meta: { status: "running" }, ...steers({ text: "raw", displayText: "Use euros" }) }, { table: { "session.queue.remove": "() => new Promise((resolve) => { globalThis.__answer = resolve; })" } });
      const draft = "document.querySelector('.composer-editor').value";
      // parity: P01-174
      await compose(page, "My draft");
      await press(page, ".steer-links button");
      await page.until("asked for", "globalThis.__answer");
      same(await page.evaluate(draft), "My draft");
      await page.evaluate("globalThis.__answer({ ok: true, value: null })");
      await page.until("its words follow the draft", `${draft}.includes('Use euros')`);
      ok(/^My draft\s+Use euros$/.test(await page.evaluate(draft)), await page.evaluate(draft));
      // The Pickle was faster: nothing comes back.
      await open(page, { ...items(user("Go")), meta: { status: "running" }, ...steers({ text: "Use euros" }) }, { table: { "session.queue.remove": REFUSED } });
      await page.evaluate("(() => { globalThis.__seen = []; const look = () => { const isThere = document.querySelector('.steer-failed') !== null; if (globalThis.__seen.at(-1)?.[1] !== isThere) globalThis.__seen.push([performance.now(), isThere]); }; new MutationObserver(look).observe(document.body, { childList: true, subtree: true }); look(); })()");
      await press(page, ".steer-links button");
      // parity: P01-175
      await page.until("it says so", has(".steer-failed"));
      same([await text(page, ".steer-links"), await styleOf(page, one(".steer-failed"), "color")], [["Couldn't cancel this message"], [await token(page, "destructive-text")]]);
      // parity: P01-174
      same(await page.evaluate(draft), "");
      // parity: P01-175
      await page.until("the links are back", "document.querySelectorAll('.steer-links button').length === 2");
      const seen = await page.evaluate("globalThis.__seen.slice(-2).map(([at]) => at)") as [number, number];
      ok(seen[1] - seen[0] > 3_900 && seen[1] - seen[0] < 6_000, `${seen[1] - seen[0]} ms`);
    }],
    ["what a subagent does stands in the footer, not in the conversation", async (page) => {
      // parity: P01-176
      const at = new Date().toISOString();
      const task = (taskId: string, more: object): object => ({ sessionId: "one", piSessionId: "p", runtimeInstanceId: "r", providerId: "pi.async-tasks", providerInstanceId: "i", taskId, rootTaskId: "root", execution: "running", presence: "active", registration: "spawned", providerRevision: 1, controlGeneration: 1, createdAt: at, updatedAt: at, details: { startedAt: at }, ...more });
      await open(page, { ...items(user("Go"), { kind: "subagent_invocation", text: "worker", subagentInvocation: { launchId: "l", mode: "single", runs: [] } }, agent("Done")), backgroundTasks: { older: 0, items: [task("root", { kind: "subagent-batch", title: "Launch" }), task("worker", { kind: "subagent", title: "worker", parentTaskId: "root" })] }, meta: { status: "running", asyncWorkSummary: { tracking: "ready", activeRootCount: 1, pendingCompletionCount: 0, uncertainExecutionCount: 0, attentionCount: 0, workRevision: 1, canReleaseRuntime: false }, agentCycle: { cycleId: "c", runtimeInstanceId: "r", phase: "idle", controlGeneration: 1 } } }, { recording: "working" });
      await press(page, ".bg-work-bar");
      await page.until("the footer's list", "document.querySelector('.bg-work-row')?.innerText.includes('worker')");
      same(await page.evaluate("document.querySelector('.msgs').innerText.includes('worker')"), false);
    }],
    ["the words a message answers are one quiet line over it", async (page) => {
      // parity: P01-198
      const excerpt = `First line\n${"and many more words ".repeat(12)}`.trim();
      await open(page, items(agent("Before"), user("Yes", { replyTo: { role: "assistant", excerpt } })), TALL);
      const [quote, line, bubble] = [await boxOf(page, one(".reply-quote-body")), await boxOf(page, one(".reply-quote-text")), await boxOf(page, `${one(".bubble--user")}.closest(".bubble-unit")`)];
      near(bubble.y - quote.bottom, 4, 0.5, "right over the message");
      same([quote.right, quote.width <= 400], [bubble.right, true]);
      same(await styleOf(page, one(".reply-quote-body"), "border-left-width", "border-left-color", "font-size", "color"), ["2px", await token(page, "border-strong"), "11px", await token(page, "text-tertiary")]);
      same(await page.evaluate(`(() => { const node = ${one(".reply-quote-text")}; return [node.scrollWidth > node.clientWidth, getComputedStyle(node).textOverflow, node.innerText.startsWith('First line and many')]; })()`), [true, "ellipsis", true]);
      ok(line.height < 16, `one line: ${line.height}`);
      same(await page.evaluate("[document.querySelector('.reply-quote-body').title, document.querySelector('.reply-quote').closest('button, a'), document.querySelector('.reply-quote :is(button, a, [tabindex])')]"), [excerpt, null, null]);
    }],
    ["the inbox item a message is about is a line that opens it", async (page) => {
      // parity: P01-199
      await open(page, items(user("Why?", { inboxItem: { id: "i 1", title: "Weekly report" } })), TALL);
      const line = one(".rf-line");
      same([await text(page, ".rf-line"), await draws(page, line, "envelope")], [["Weekly report"], true]);
      same(await page.evaluate(`[${line}.title, ${line}.getAttribute('aria-label')]`), ["Open in Inbox", "Open in Inbox: Weekly report"]);
      const [bubble, at] = [await boxOf(page, one(".bubble--user")), await boxOf(page, line)];
      near(at.y - bubble.bottom, 4, 0.5, "right under the message");
      same(at.right, bubble.right);
      const look = async (): Promise<string[]> => [...await styleOf(page, line, "color", "font-size"), ...await styleOf(page, `${line}.querySelector('.inbox-reference-title')`, "text-decoration-line")];
      await page.move(AT_REST);
      same(await look(), [await token(page, "text-tertiary"), "11px", "none"]);
      await hover(page, line);
      same(await look(), [await token(page, "text-secondary"), "11px", "underline"]);
      await page.click(".rf-line");
      same(await sent(page, "shell.openLink"), [{ url: "picky://inbox/i%201" }]);
    }],
    ["a link whose title is not known yet is faint, and one that leads nowhere is stronger", async (page) => {
      // parity: P01-201
      await open(page, items(user("See\npicky://meeting/m1\npicky://meeting/gone")), TALL);
      await page.until("two lines", "document.querySelectorAll('.rf-line').length === 2");
      const look = (): Promise<unknown> => page.evaluate("[...document.querySelectorAll('.rf-line')].map((node) => [getComputedStyle(node).opacity, getComputedStyle(node).color])");
      const [quiet, stronger] = [await token(page, "text-tertiary"), await token(page, "text-secondary")];
      await page.move(AT_REST);
      same(await look(), [["0.55", quiet], ["0.55", quiet]]);
      await page.evaluate("__picky.source.set('meetings', { loaded: true, meetings: { items: [{ id: 'm1', title: 'Pricing' }], more: 0, moreVersion: 0 }, settings: null, personas: [] })");
      await page.until("a title and a loss", "[...document.querySelectorAll('.rf-line')].map((node) => node.innerText.trim()).join('|') === 'Pricing|Meeting not found'");
      same(await look(), [["1", quiet], ["1", stronger]]);
    }],
    ["a pull request that was handed over is one line in place of the instruction, and opens it", async (page) => {
      // parity: P01-202
      await open(page, items(user("Before"), handed({ reviews: 2, comments: 1, ciFailed: {} })), TALL);
      same(await text(page, ".github-activity-line"), ["Handed new activity on PR #12 to the Pickle · 2 reviews · 1 comment · CI failed"]);
      same(await page.evaluate("[document.querySelectorAll('.bubble--user').length, document.querySelector('.msgs').innerText.includes('You are given')]"), [1, false]);
      ok(await page.evaluate("document.querySelector('.github-activity-line svg').dataset.sfSymbol === 'arrow.triangle.pull'"), "its mark");
      // parity: P01-204
      const line = one(".github-activity-line");
      const look = async (): Promise<string[]> => [...await styleOf(page, line, "color", "font-size"), ...await styleOf(page, `${line}.querySelector('span')`, "text-decoration-line")];
      await page.move(AT_REST);
      same(await look(), [await token(page, "text-tertiary"), "11px", "none"]);
      await hover(page, line);
      same(await look(), [await token(page, "text-secondary"), "11px", "underline"]);
      await page.evaluate("(() => { __picky.shell.openExternal = (url) => (globalThis.__opened ??= []).push(url); })()");
      await page.click(".github-activity-line");
      same(await page.evaluate("globalThis.__opened"), ["https://github.com/acme/shop/pull/12"]);
      await open(page, items(user("Before"), handed({ url: "http://github.com/acme/shop/pull/12" })), TALL);
      same(await page.evaluate(`${line}.disabled`), true);
      await hover(page, one(".github-activity"));
      const at = await boxOf(page, line);
      await page.move({ x: at.x + 20, y: at.y + 6 });
      await page.evaluate("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
      same(await look(), [await token(page, "text-tertiary"), "11px", "none"]);
      // parity: P01-203
      await open(page, items(user("Before"), handed({ approvedBy: Array.from({ length: 30 }, (_, index) => `reviewer-${index}`) })), TALL);
      const words = `${line}.querySelector('span')`;
      same(await page.evaluate(`[${words}.scrollHeight > ${words}.clientHeight, Math.round(${words}.clientHeight / parseFloat(getComputedStyle(${words}).lineHeight) || ${words}.clientHeight / 14)]`), [true, 2]);
    }],
    ["days are divided between turns, by a heading between two lines", async (page) => {
      const list = [user("Old", { createdAt: "2025-11-20T12:00:00" }), user("Week", { createdAt: "2026-05-03T12:00:00" }), user("Then", { createdAt: day(1, 23) }), { ...agent("Still that night"), createdAt: day(1, 23) }, { ...agent("After midnight"), createdAt: day(0, 0) }, user("Now", { createdAt: day(0, 0) }), user("Later", { createdAt: day(0, 1) })];
      await open(page, items(...list), TALL);
      const spoken = async (): Promise<unknown> => {
        const { nodes } = await page.send("Accessibility.getFullAXTree") as { nodes: Array<{ role?: { value: string }; name?: { value: string } }> };
        return nodes.filter(({ role, name }) => role?.value === "heading" && /day|\d/.test(name?.value ?? "")).map(({ name }) => name?.value);
      };
      // parity: P01-206
      const words = ["Thu, November 20, 2025", "Sun, May 3", "Yesterday"];
      same(await text(page, ".date-divider"), words);
      // parity: P01-205
      same(await spoken(), words);
      const [label, whole, column] = [await boxOf(page, `${one(".date-divider")}.firstElementChild`), await boxOf(page, one(".date-divider")), await boxOf(page, one(".msgs"))];
      near(label.x + label.width / 2, column.x + column.width / 2, 0.5, "in the middle");
      same(whole.width, 422);
      for (const side of ["::before", "::after"]) same(await page.evaluate(`(() => { const style = getComputedStyle(${one(".date-divider")}, '${side}'); return [style.height, style.backgroundColor, style.flexGrow]; })()`), ["1px", await token(page, "border-subtle"), "1"]);
      // The turn that ran past midnight is whole; the next one began on the day it ended.
      const next = [...list.slice(0, 5), user("Tomorrow's", { createdAt: day(-1, 1) })];
      await open(page, items(...next), TALL);
      same((await text(page, ".date-divider")).length, 4);
      await open(page, items(user("Yesterday's", { createdAt: day(1) }), user("Today's", { createdAt: day(0, 1) })), { ...TALL, lang: "ko" });
      same(await text(page, ".date-divider"), ["어제", "오늘"]);
    }],
    ["one day needs no divider, unless the beginning of the conversation is marked", async (page) => {
      // parity: P01-207
      const turns = (count: number): Item[] => Array.from({ length: count }, (_, index) => [user(`Turn ${index}`, { id: `u${index}`, createdAt: day(1, 9 + index) }), { ...agent("Done"), id: `a${index}`, createdAt: day(1, 9 + index) }]).flat();
      await open(page, items(...turns(2)), TALL);
      same(await page.evaluate("document.querySelectorAll('.date-divider, .history-pill').length"), 0);
      await open(page, items(...turns(8)), TALL);
      ok(await page.evaluate("document.querySelector('.history-pill.is-action') !== null"), "earlier turns are hidden");
      same(await text(page, ".date-divider"), ["Yesterday"]);
      await press(page, ".history-pill.is-action");
      await page.until("the beginning", has(".history-pill:not(.is-action)"));
      same(await text(page, ".date-divider"), ["Yesterday"]);
    }],
  ]);
} finally {
  await site.close();
}
