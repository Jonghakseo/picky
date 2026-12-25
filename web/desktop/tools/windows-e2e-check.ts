#!/usr/bin/env tsx
/** The report and tool history windows as they ship, on a real Host in mock runtime. `node web/desktop/tools/check-all.mjs windows`. */
import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { SessionView } from "../../client-core/src/page/protocol";
import { ok, runChecks, same, type Page } from "./checks";
import { reportFileName } from "@ui/hud-panels/model/report";
import { CTRL, leave, startDocuments } from "./document-kit";

const documents = await startDocuments();
const { run, settled, shell, client, work } = documents;
const texts = (page: Page, selector: string): Promise<string[]> => page.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((node) => node.innerText.replace(/\\s+/g, " ").trim())`);
const MARKDOWN = "# Totals\n\nFirst paragraph.\n\n- one item\n- two items\n\n```ts\nconst total = 7;\n```\n\n| Name | Sum |\n| --- | --- |\n| cart | 42 |\n\n## Next\n\nLast words.";
/** The window's close, noted instead of done: a tab a script did not open stays. */
const watchClose = (page: Page): Promise<void> => page.evaluate("(() => { globalThis.__closed = 0; __document.page.shell.close = () => { globalThis.__closed += 1; }; })()");

try {
  const { sessionId } = await run("pickle.create", { cwd: work, text: MARKDOWN });
  await run("session.rename", { sessionId, title: "Shop" });
  client.subscribe(`session/${sessionId}`, () => {});
  client.subscribe("dock", () => {});
  client.subscribe("ui", () => {});
  const session = (): SessionView | undefined => { const state = client.state(`session/${sessionId}`); return state?.availability === "ready" ? state.session : undefined; };
  const message = (kind: string, text = ""): string | undefined => session()?.messages?.items.find((item) => item.kind === kind && item.text?.includes(text))?.id;
  await settled("the Pickle answered", () => session()?.meta.status === "completed" && message("agent_text") !== undefined);
  await run("session.send", { sessionId, kind: "followUp", text: "please [mock:tool]" });
  await settled("it ran a tool", () => session()?.meta.status === "completed" && (session()?.tools?.items.length ?? 0) > 0);
  const [asked, answered] = [message("user_text", "# Totals")!, message("agent_text", "Totals")!];
  const report = (messageId: string, more: object = {}) => run("shell.openWindow", { window: { kind: "report", sessionId, messageId, ...more } });
  /** The window goes, and leaves nothing for the next one. */
  const closed = async (page: Page): Promise<void> => {
    await leave(page);
    await settled("a window that closed left nothing", async () => await documents.requests(`window/report:${sessionId}`) === 0);
  };
  const tab = (index: number): string => `.pn-tab:nth-child(${index + 1})`;

  await runChecks("Report and tool history windows", [
    ["one window has a tab for each message, by the Pickle's name and color of the moment it was asked", async (page) => {
      // parity: P07-180, P07-183, P07-189, P07-194
      await run("dock.createGroup", { groupId: "g1", name: "Store", memberIds: [sessionId], colorRaw: 2 });
      await settled("the group is there", () => JSON.stringify(client.state("dock")?.entries).includes("Store"));
      await report(asked);
      await report(answered);
      await documents.open(page, `report.html?sessionId=${sessionId}&messageId=${asked}`, { width: 860, height: 680 });
      await page.until("both tabs", "document.querySelectorAll('.pn-tab').length === 2");
      same([await page.evaluate("document.title"), (await texts(page, ".pn-window-title h1"))[0], (await texts(page, ".pn-pickle-group"))[0]], ["Picky Report: Shop", "Shop", "Store"]);
      ok((await texts(page, ".pn-tab"))[0]!.includes("Totals") && await page.evaluate(`document.querySelector('${tab(1)}').hasAttribute('data-selected')`), "the newest is in front");
      // parity: P07-165
      const names = await texts(page, ".pn-tab");
      ok(/^\d\d:\d\d request \u00b7 Totals$/.test(names[0]!) && /^\d\d:\d\d response \u00b7 \S/.test(names[1]!), names.join(" | "));
      same(await page.evaluate("document.querySelector('.pn-report-text').innerText.includes('Mock response')"), true);
      const color = "getComputedStyle(document.querySelector('.pn-pickle-dot')).backgroundColor";
      const before = await page.evaluate(color);
      await run("dock.renameGroup", { groupId: "g1", name: "Shop floor" });
      await run("dock.setGroupColor", { groupId: "g1", colorRaw: 5 });
      await run("session.rename", { sessionId, title: "Shop 2" });
      await settled("the dock has it", () => JSON.stringify(client.state("dock")).includes("Shop 2"));
      await new Promise((resolve) => setTimeout(resolve, 200));
      same([(await texts(page, ".pn-pickle-group"))[0], await page.evaluate(color)], ["Store", before]);
      await report(asked);
      await page.until("the next report brings the new name, group and color", `document.querySelector('.pn-pickle-group')?.innerText === 'Shop floor' && document.title === 'Picky Report: Shop 2' && ${color} !== ${JSON.stringify(before)}`);
      same(await page.evaluate("document.querySelectorAll('.pn-tab').length"), 2);
      // In no group its color is the gray of the dock's groups.
      await run("dock.removeFromGroups", { sessionIds: [sessionId] });
      await settled("it left its group", () => !JSON.stringify(client.state("dock")?.entries).includes(`"memberIds":["${sessionId}"`));
      await report(asked);
      await page.until("no group", "document.querySelector('.pn-pickle-group') === null");
      const gray = await page.evaluate("(() => { const node = document.createElement('i'); node.style.backgroundColor = 'var(--ds-group-gray)'; document.body.append(node); const found = getComputedStyle(node).backgroundColor; node.remove(); return found; })()");
      same(await page.evaluate("[getComputedStyle(document.querySelector('.pn-pickle-dot')).backgroundColor, getComputedStyle(document.querySelector('.pn-window-header'), '::before').backgroundColor, getComputedStyle(document.querySelector('.pn-tab[data-selected]'), '::after').backgroundColor]"), [gray, gray, gray]);
      await run("settings.change", { changes: [{ path: ["appLanguage"], value: "ko" }] });
      await page.until("Korean words", "/[\uac00-\ud7a3]/.test(document.querySelector('.pn-tab-close').title)");
      same(await page.evaluate("document.title"), "Picky Report: Shop 2");
      await run("settings.change", { changes: [{ path: ["appLanguage"], value: "en" }] });
      await watchClose(page);
      await page.key("w", { code: "KeyW", keyCode: 87, modifiers: CTRL });
      same(await page.evaluate("globalThis.__closed"), 1);
      await page.key("\u3148", { code: "KeyW", keyCode: 87, modifiers: CTRL });
      same(await page.evaluate("globalThis.__closed"), 2);
    }],
    ["a closed tab stays closed when the window is loaded again, and the last one closes the window", async (page) => {
      // parity: P07-191
      // The window of the check before is still there, and would take the requests.
      await closed(page);
      await report(asked);
      await report(answered);
      await documents.open(page, `report.html?sessionId=${sessionId}&messageId=${asked}`);
      await page.until("both tabs", "document.querySelectorAll('.pn-tab').length === 2");
      await watchClose(page);
      await page.evaluate(`document.querySelector('${tab(1)} .pn-tab-close').click()`);
      await page.until("one", "document.querySelectorAll('.pn-tab').length === 1");
      await settled("client-core forgot it", async () => await documents.requests(`window/report:${sessionId}`) === 1);
      await page.evaluate(`document.querySelector('${tab(0)} .pn-tab-close').click()`);
      await page.until("it closes", "globalThis.__closed === 1");
      await closed(page);
      await report(answered);
      await documents.open(page, `report.html?sessionId=${sessionId}&messageId=${asked}`);
      await page.until("the one that was asked for since", "document.querySelectorAll('.pn-tab').length === 1 && document.querySelector('.pn-report-text').innerText.includes('Mock response')");
      await closed(page);
    }],
    ["a drag selects across a heading, a list, code and a table, and leaves a diagram's drawing out", async (page) => {
      await documents.open(page, `report.html?sessionId=${sessionId}&messageId=${asked}`);
      await page.until("the report", "document.querySelector('.pn-report-text h1') && document.querySelector('.pn-report-text table')");
      const edge = (selector: string, isEnd: boolean): Promise<{ x: number; y: number }> => page.evaluate(`(() => { const node = [...document.querySelectorAll(${JSON.stringify(selector)})].at(-1); const range = document.createRange(); range.selectNodeContents(node); const boxes = [...range.getClientRects()]; const box = boxes.at(${isEnd ? -1 : 0}); return { x: ${isEnd ? "box.right - 1" : "box.left + 1"}, y: box.top + box.height / 2 }; })()`);
      const [from, to] = [await edge(".pn-report-text h1", false), await edge(".pn-report-text td", true)];
      await page.drag(from, to, 12);
      await page.mouse("mouseReleased", to);
      const selected = await page.evaluate("getSelection().toString()") as string;
      for (const part of ["otals", "First paragraph.", "one item", "two items", "const total = 7;", "cart"]) ok(selected.includes(part), `${part} is in ${JSON.stringify(selected)}`);
      ok(!selected.includes("Last words"), "and no more than that");
      // P07-197 is a proposed difference: on the Mac the selection ends at a diagram.
      const { sessionId: drawn } = await run("pickle.create", { cwd: work, text: "Before it.\n\n```mermaid\nflowchart LR\n  A[Cart] --> B[Paid]\n```\n\nAfter it." });
      let withDiagram: string | undefined;
      const stop = client.subscribe(`session/${drawn}`, (state) => { if (state.availability === "ready") withDiagram = state.session.messages?.items.find(({ kind }) => kind === "user_text")?.id; });
      await settled("its message is there", () => withDiagram !== undefined);
      await documents.open(page, `report.html?sessionId=${drawn}&messageId=${withDiagram}`);
      await page.until("the diagram", "document.querySelector('.rd-diagram svg')");
      const [first, last] = [await edge(".rd > p:first-child", false), await edge(".rd > p:last-child", true)];
      await page.drag(first, last, 12);
      await page.mouse("mouseReleased", last);
      const around = (await page.evaluate("getSelection().toString()") as string).split(/\s*\n\s*/);
      same([around.length, around[0]!.endsWith("efore it."), around[1]!.startsWith("After i")], [2, true, true]);
      stop();
    }],
    ["the reader's zoom and outline are there in the next report, also after a restart", async (page) => {
      // parity: P07-198, P07-202
      const open = () => documents.open(page, `report.html?sessionId=${sessionId}&messageId=${asked}`, { width: 1000, height: 680 });
      await open();
      await page.until("the report", "document.querySelector('.pn-report-text h1')");
      const zoom = "document.querySelector('.pn-report').style.getPropertyValue('--pn-zoom')";
      await page.key("=", { code: "Equal", keyCode: 187, modifiers: CTRL });
      await page.key("O", { code: "KeyO", keyCode: 79, modifiers: CTRL | 8 });
      await page.until("both", `${zoom} === '1.1' && document.querySelector('.pn-outline')`);
      await settled("they are settings", async () => { let values: Record<string, unknown> = {}; client.subscribe("settings", (state) => { values = state.values; })(); return values.reportViewerOutlinePresented === true && (values.fontScales as { markdownReport: number }).markdownReport === 1.1; });
      await open();
      await page.until("again", `${zoom} === '1.1' && document.querySelector('.pn-outline')`);
      // What a restart reads.
      const stored = async (): Promise<{ reportViewerOutlinePresented?: boolean; fontScales?: { markdownReport?: number } }> => JSON.parse(await readFile(join(documents.host.supportDir, "Settings", "settings.json"), "utf8")) as object;
      await settled("they are in the file", async () => { const { reportViewerOutlinePresented, fontScales } = await stored().catch(() => ({}) as Awaited<ReturnType<typeof stored>>); return reportViewerOutlinePresented === true && fontScales?.markdownReport === 1.1; });
    }],
    ["a report that opened has its file, which the menu shows in the file manager; Open Pickle opens its card", async (page) => {
      // parity: P07-167, P07-192, P07-206
      const folder = join(documents.host.supportDir, "GeneratedReports");
      await rm(folder, { recursive: true, force: true });
      await documents.open(page, `report.html?sessionId=${sessionId}&messageId=${asked}`, { width: 1000, height: 680 });
      await page.until("the report", "document.querySelector('.pn-report-text h1')");
      await settled("its Markdown is written", async () => (await readdir(folder).catch(() => [])).some((name) => /^request-.*\.md$/.test(name)));
      const [name] = await readdir(folder);
      await settled("whole", async () => await readFile(join(folder, name!), "utf8").catch(() => "") === MARKDOWN);
      shell.calls.length = 0;
      await page.evaluate("[...document.querySelectorAll('.pn-report-tools .pn-tool')].at(-1).click()");
      await page.until("the menu", "document.querySelector('.pn-menu button')");
      await page.evaluate("document.querySelector('.pn-menu button').click()");
      await settled("the shell shows it", () => shell.calls.length === 1);
      same(shell.calls, [["revealFile", join(folder, name!)]]);
      await page.evaluate("document.querySelector('.pn-window-title .pn-tool').click()");
      await settled("the Pickle's card opens", () => client.state("ui")?.cardRequest?.sessionId === sessionId);
      // The title row moves the window where a shell lets it; its buttons and the text do not.
      same(await page.evaluate("['.pn-window-title', '.pn-window-title .pn-tool', '.pn-report-text'].map((selector) => getComputedStyle(document.querySelector(selector)).getPropertyValue('app-region') || getComputedStyle(document.querySelector(selector)).getPropertyValue('-webkit-app-region'))"), ["drag", "no-drag", "none"]);
    }],
    ["the file of a report shows in the file manager after a rewind took its message", async (page) => {
      // parity: P07-206
      const { sessionId: rewound } = await run("pickle.create", { cwd: work, text: "# Kept\n\nWords of the report." });
      let messages: string[] = [];
      let status: string | undefined;
      const stop = client.subscribe(`session/${rewound}`, (state) => { if (state.availability === "ready") { messages = state.session.messages?.items.filter(({ kind }) => kind === "agent_text").map(({ id }) => id) ?? []; status = state.session.meta.status; } });
      await settled("it answered", () => messages.length > 0 && status === "completed");
      const [answer] = messages;
      await documents.open(page, `report.html?sessionId=${rewound}&messageId=${answer}`);
      await page.until("the report", "document.querySelector('.pn-report-text p')");
      const folder = join(documents.host.supportDir, "GeneratedReports");
      const file = join(folder, reportFileName({ kind: "agent_text", id: answer! }));
      await settled("its file is there", async () => (await readFile(file, "utf8").catch(() => "")) !== "");
      const before = await readFile(file, "utf8");
      const { targets } = await run("session.rewindTargets", { sessionId: rewound });
      await run("session.rewind", { sessionId: rewound, entryId: targets.find(({ role }) => role === "user")!.entryId });
      await settled("the message is gone", () => messages.length === 0);
      shell.calls.length = 0;
      await page.evaluate("[...document.querySelectorAll('.pn-report-tools .pn-tool')].at(-1).click()");
      await page.until("the menu", "document.querySelector('.pn-menu button')");
      await page.evaluate("document.querySelector('.pn-menu button').click()");
      await settled("the shell shows it", () => shell.calls.length === 1);
      same([shell.calls, await readFile(file, "utf8"), await page.evaluate("document.querySelector('#document-notice')")], [[["revealFile", file]], before, null]);
      stop();
    }],
    ["a report without room beside the card says so for a moment, and a message that is gone is said to be", async (page) => {
      // parity: P07-159, P07-193
      await closed(page);
      await report(asked, { noRoom: true });
      await documents.open(page, `report.html?sessionId=${sessionId}&messageId=${asked}`);
      await page.until("the note", "document.querySelector('.dw-toast')");
      same(await page.evaluate("document.querySelector('.dw-toast').innerText.split('\\n').filter(Boolean)"), ["No room beside the card, so it opened in a window", "Make the card narrower to open reports beside it."]);
      // At the top right, 8 below the tabs and 12 in.
      same(await page.evaluate("(() => { const [note, tabs] = ['.dw-toast .pn-toast', '.pn-tabs'].map((name) => document.querySelector(name).getBoundingClientRect()); return [note.width, innerWidth - note.right, note.y - tabs.bottom]; })()"), [308, 12, 8]);
      await page.until("it goes", "document.querySelector('.dw-toast') === null", 20_000);
      await closed(page);
      await documents.open(page, `report.html?sessionId=${sessionId}&messageId=nothing`);
      await page.until("it says so", "document.querySelector('.dw-missing')?.innerText.includes('found')");
      await watchClose(page);
      await page.key("\u3148", { code: "KeyW", keyCode: 87, modifiers: CTRL });
      same(await page.evaluate("globalThis.__closed"), 1);
    }],
    ["the tool history lists the calls of a turn or of all, reads an original, and follows the Pickle", async (page) => {
      // parity: P21-210
      await run("shell.openWindow", { window: { kind: "toolHistory", sessionId } });
      await documents.open(page, `tool-history.html?sessionId=${sessionId}`, { width: 900, height: 720 });
      await page.until("the call", "document.querySelectorAll('.pn-entry').length === 1");
      same(await page.evaluate("document.title"), "Tool History: Shop 2");
      await page.click(".pn-entry-row");
      await page.until("its original", "document.querySelector('.pn-entry-detail .pn-block') && !document.querySelector('.pn-loading')");
      await run("session.send", { sessionId, kind: "followUp", text: "again [mock:tool]" });
      await page.until("the new call", "document.querySelectorAll('.pn-entry').length === 2", 30_000);
      same(await page.evaluate("document.querySelectorAll('.pn-entry-detail').length"), 1);
      const { startedAt } = session()!.tools!.items.at(-1)!;
      await run("shell.openWindow", { window: { kind: "toolHistory", sessionId, start: startedAt! } });
      await page.until("only that turn's", "document.querySelectorAll('.pn-entry').length === 1 && document.querySelector('.pn-menu-title')");
      await watchClose(page);
      await page.key("w", { code: "KeyW", keyCode: 87, modifiers: CTRL });
      same(await page.evaluate("globalThis.__closed"), 1);
    }],
    ["the answer of a subagent's run is a tab named by the agent and its number, however old or long it is", async (page) => {
      await documents.open(page, `report.html?recording&sessionId=one`).catch(() => {});
      await page.open(`${await page.evaluate("location.origin")}/report.html?recording&sessionId=one`);
      const run = { runId: 12, agent: "reviewer", task: "x", status: "done", invocationId: "inv/1", resultText: "# Findings\\n\\nTwo of them." };
      await page.evaluate(`(() => {
        const { source } = __document;
        source.answer = (name) => (name === "session.items" ? { ok: true, value: { older: 0, items: [{ ...${JSON.stringify(run)}, resultText: "cut", cut: true, fullHash: "h" }] } } : name === "session.item" ? { ok: true, value: { item: ${JSON.stringify(run).replaceAll("\\\\n", "\\n")}, editToken: "" } } : { ok: true, value: null });
        source.set("session/one", { availability: "ready", session: { meta: { id: "one", title: "One" }, subagentRuns: { items: [], older: 1 }, messages: { items: [], older: 0 } } });
        source.set("window/report:one", { availability: "ready", pickle: { title: "One", titleOrigin: "user", status: "completed" }, requests: [{ revision: 1, window: { kind: "report", sessionId: "one", run: { invocationId: "inv/1", runId: 12 } } }] });
        source.set("settings", { core: null, app: { revision: 1, file: "saved", values: { appLanguage: "en" }, secrets: {} }, values: {} });
      })()`);
      await page.until("the tab", "document.querySelector('.pn-tab')");
      same(await texts(page, ".pn-tab"), ["reviewer #12 response \u00b7 Findings"]);
      await page.until("the whole answer", "document.querySelector('.pn-report-text').innerText.includes('Two of them.')");
      same(await page.evaluate("__document.errors"), []);
    }],
  ]);
} finally {
  await documents.stop();
}
