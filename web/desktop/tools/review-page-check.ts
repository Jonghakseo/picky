#!/usr/bin/env tsx
/**
 * The review window's page as it ships (`review.html`), with answers this file writes: what no real repository can be made to say, and what
 * depends on the moment an answer comes. `node web/desktop/tools/check-all.mjs review-page`.
 */
import { serveRecordings } from "./browser.mjs";
import { ok, runChecks, same, type Page } from "./checks";

const site = await serveRecordings();
const SHIFT = 8;

/** A repository inside the page. `answers.<kind>` replaces the answer of a kind: a document, or a function of the query. */
const REPOSITORY = `(() => {
  const { source } = __document;
  const commit = (hash, isInBase = false) => ({ hash, shortHash: hash, subject: "Commit " + hash, author: "Kim", date: Math.floor(Date.now() / 1000) - 7300, isInBase, filesChanged: 1, additions: 1, deletions: 0 });
  const text = (name, count = 200) => Array.from({ length: count }, (_, index) => "const " + name + (index + 1) + " = " + (index + 1) + ";");
  const files = { "a.ts": text("a"), "b.ts": text("b"), "untouched.ts": text("same"), "guide.md": ["# Guide", "", "Some **bold** words.", ...Array(20).fill("more")] };
  const changed = (path, at) => { const lines = files[path]; const start = Math.max(1, at - 3); return { path, status: "modified", isBinary: false, isTruncated: false, isUnreadable: false, additions: 1, deletions: 1, hunks: [{ header: "@@ -" + start + ",7 +" + start + ",7 @@", oldStart: start, newStart: start, lines: lines.slice(start - 1, start + 6).flatMap((line, index) => (start + index === at ? ["-old", "+" + line] : [" " + line])) }] }; };
  const diffs = { uncommitted: ["a.ts", "b.ts", "guide.md"], branch: ["a.ts", "b.ts"], c1: ["b.ts"], c2: ["a.ts"], c3: ["guide.md"] };
  globalThis.repository = { files, commit, changed, asked: [], fingerprint: "f", answers: {} };
  const document = (query) => {
    const other = repository.answers[query.kind];
    if (other !== undefined) return typeof other === "function" ? other(query) : other;
    switch (query.kind) {
      case "probe": return { root: "/work/shop", isGitRepository: true, branchName: "feat/x", baseRef: "origin/main", baseCommit: "b0" };
      case "commits": return { commits: [commit("c3"), commit("c2"), commit("c1"), commit("b0", true)] };
      case "commitHashes": return { hashes: ["c3", "c2", "c1", "b0"] };
      case "branches": return { branches: ["feat/x", "main", "other"].map((name) => ({ name, tipCommit: name, committerDate: 1 })) };
      case "workingTreeSummary": return { filesChanged: 3, additions: 3, deletions: 3 };
      case "files": return { paths: Object.keys(files), isTruncated: false };
      case "file": return { state: "text", lines: files[query.path], isTruncated: false };
      default: { const { scope } = query; return { oldSideCommit: "old", files: (diffs[scope.hash ?? scope.kind] ?? []).map((path) => changed(path, 100 > files[path].length ? 4 : 100)) }; }
    }
  };
  source.answer = (name, args) => {
    if (name === "repository.query") { repository.asked.push(args.query); const answer = document(args.query); return answer?.ok === false ? answer : { ok: true, value: { document: answer, fingerprint: repository.fingerprint, bytes: 1 } }; }
    if (name === "repository.fingerprint") { repository.asked.push({ kind: args.query.kind + ".fingerprint" }); return { ok: true, value: { fingerprint: repository.fingerprint } }; }
    if (name === "review.load") return { ok: true, value: repository.left ?? { saved: null, kept: null } };
    if (name === "review.pins") return { ok: true, value: { branches: [] } };
    return { ok: true, value: null };
  };
})()`;
const settings = (page: Page, values: object = {}): Promise<void> => page.evaluate(`__document.source.set("settings", { core: null, app: { revision: 1, file: "saved", values: ${JSON.stringify({ appLanguage: "en", appearance: "light", ...values })}, secrets: {} }, values: {} })`);
const connection = (page: Page, status: string): Promise<void> => page.evaluate(`__document.source.set("connection", { status: ${JSON.stringify(status)}, sessions: "complete", everLoaded: true, host: null })`);
/** The Pickle, and what the window was asked for: every call is another request. */
const pickle = (page: Page, { status = "completed", show = undefined as string | undefined, revision = 1 } = {}): Promise<void> => page.evaluate(`__document.source.set("window/review:one", { availability: "ready", pickle: { title: "One", titleOrigin: "user", status: ${JSON.stringify(status)}, cwd: "/work/shop" }, requests: [{ revision: ${revision}, window: { kind: "review", sessionId: "one"${show ? `, show: ${JSON.stringify(show)}` : ""} } }] })`);

async function start(page: Page, { before = "", show = "uncommitted" } = {}): Promise<void> {
  await page.size(1180, 700);
  await page.send("Page.navigate", { url: "about:blank" });
  await page.open(`${site.origin}/review.html?recording&sessionId=one`);
  await page.evaluate(REPOSITORY);
  if (before) await page.evaluate(before);
  await connection(page, "connected");
  await settings(page);
  await pickle(page, { show });
  await page.until("the window", "document.querySelector('#document[data-ready] .rv-window')");
}
const DRAWN = "document.querySelector('.rv-scroller .rv-line')";
const asked = (page: Page, kind: string): Promise<number> => page.evaluate(`repository.asked.filter((query) => query.kind === ${JSON.stringify(kind)}).length`);
const words = (page: Page, selector: string): Promise<string | null> => page.evaluate(`document.querySelector(${JSON.stringify(selector)})?.innerText.trim() ?? null`);
const firstLine = "(() => { const box = document.querySelector('.rv-scroller').getBoundingClientRect(); return [...document.querySelectorAll('.rv-line, .rv-fileLine')].map((node) => [node.getBoundingClientRect().top - box.top, node.querySelector('.rv-text').innerText.trim()]).filter(([y]) => y >= 40).sort(([a], [b]) => a - b)[0][1]; })()";
const settle = (page: Page): Promise<void> => page.evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))");
const picked = "[...document.querySelectorAll('.rv-timeline-row[data-picked]')].map((node) => Number(node.dataset.row))";

try {
  await runChecks("Review page", [
    ["opened before there is a connection it says that Picky did not answer, and an answer after that takes its place", async (page) => {
      // parity: P06-032
      await page.size(1180, 700);
      await page.open(`${site.origin}/review.html?recording&sessionId=one`);
      await page.evaluate(REPOSITORY);
      await connection(page, "connecting");
      await settings(page);
      await page.evaluate("__document.source.set('window/review:one', { availability: 'loading', pickle: null, requests: [] })");
      await page.until("the reason", "document.querySelector('.rv-main .rv-state p')");
      const reason = "Picky didn't answer, so this couldn't be loaded. Refresh to try again.";
      same([await words(page, ".rv-main .rv-state strong"), await words(page, ".rv-main .rv-state p"), await words(page, ".rv-tree-empty")], ["Couldn't load changes", reason, reason]);
      same(await page.evaluate("repository.asked"), []);
      await connection(page, "connected");
      await pickle(page, { show: "uncommitted" });
      await page.until("the changes", DRAWN);
    }],
    ["an answer that is no document says so and leaves nothing loading", async (page) => {
      // parity: P06-023
      const sentence = "Could not load changes: the answer from Picky's background service could not be read";
      for (const broken of ["{ files: 'none' }", "{ oldSideCommit: 'x', files: [{ path: 'a.ts', status: 'odd', isBinary: false, isTruncated: false, isUnreadable: false, hunks: [] }] }", "{ ok: false, error: { code: 'unreadable', message: 'x', uncertain: false } }"]) {
        await start(page, { before: `repository.answers.diff = (${broken})` });
        await page.until("the reason", "document.querySelector('.rv-main .rv-state p')");
        same([await words(page, ".rv-main .rv-state p"), await words(page, ".rv-tree-empty")], [sentence, sentence]);
        same(await page.evaluate("document.querySelectorAll('.rv-timeline-row').length"), 4);
      }
      await start(page, { before: "repository.answers.commits = { commits: [{ hash: 1 }] }" });
      await page.until("the reason in place of the commits", "document.querySelector('.rv-git-error')");
      same(await words(page, ".rv-git-error"), sentence);
      await page.until("the changes all the same", DRAWN);
      await start(page, { before: "repository.answers.probe = {}" });
      await page.until("the reason", "document.querySelector('.rv-main .rv-state p')");
      same(await words(page, ".rv-main .rv-state p"), sentence);
      same(await page.evaluate("__document.errors"), []);
    }],
    ["what cannot be read beside the changes leaves its own place empty and no error", async (page) => {
      // parity: P06-025
      await start(page, { before: "for (const kind of ['branches', 'workingTreeSummary', 'files', 'file']) repository.answers[kind] = { error: { code: 'gitFailed' } }" });
      await page.until("the changes", DRAWN);
      same(await page.evaluate("[...document.querySelectorAll('.rv-timeline-row')].slice(0, 2).map((node) => [node.querySelector('.rv-timeline-title').textContent, node.querySelector('.rv-timeline-meta').textContent.trim() === '', node.querySelector('.rv-timeline-meta').getBoundingClientRect().height])"), [["Uncommitted changes", true, 13], ["Commit c3", false, 13]]);
      same(await page.evaluate("document.querySelector('.rv-git-error')"), null);
      await page.click(".rv-branch");
      await page.until("the picker", "document.querySelector('.rv-branches-list, .rv-branches-none')");
      // The branch that is checked out is known without the list.
      same(await page.evaluate("[...document.querySelectorAll('.rv-branch-row')].map((node) => node.title)"), ["feat/x"]);
      await page.key("Escape", { keyCode: 27 });
      await page.click('.rv-toolbar [title="Files"]');
      // Only the files that the diff knows: the list of the others did not come.
      await page.until("the file that cannot be read", "document.querySelector('.rv-file-pane .rv-state strong')");
      same([await words(page, ".rv-file-pane .rv-state strong"), await words(page, ".rv-open-file .rv-path")], ["Couldn't read this file", "a.ts"]);
      same(await page.evaluate("[...document.querySelectorAll('.rv-tree-row')].map((node) => node.getAttribute('aria-label')).sort()"), ["a.ts", "b.ts", "guide.md"]);
      // Without a change there is nothing the window knows by itself.
      await start(page, { before: "repository.answers.files = { error: { code: 'gitFailed' } }; repository.answers.diff = { oldSideCommit: 'old', files: [] }" });
      await page.until("nothing changed", "document.querySelector('.rv-main .rv-state strong')?.innerText === 'No uncommitted changes'");
      await page.click('.rv-toolbar [title="Files"]');
      await page.until("an empty list and no error", "document.querySelector('.rv-tree-empty')?.innerText === 'No files to show'");
      same(await page.evaluate("document.querySelectorAll('.rv-tree-row').length"), 0);
    }],
    ["the sheet says when the review starts by what the Pickle does at that moment, and sends one follow-up", async (page) => {
      // parity: P06-005
      await start(page);
      await page.until("the changes", DRAWN);
      await page.click(".rv-send-bar .rv-text-button");
      // It slides in for a quarter of a second, and a press goes where a button was.
      await page.until("the sheet at rest", "document.querySelector('dialog[open]')?.getAnimations().length === 0");
      const [idle, running] = ["The Pickle starts working on this right away.", "The Pickle is working. This is sent as a follow-up after its current response."];
      same(await words(page, ".rv-sheet > p"), idle);
      for (const [status, sentence] of [["running", running], ["waiting_for_input", idle], ["queued", running]] as const) {
        await pickle(page, { status, show: "uncommitted" });
        await page.until(`it knows that the Pickle is ${status}`, `document.querySelector('.rv-sheet > p').innerText.trim() === ${JSON.stringify(sentence)}`);
      }
      await page.click(".rv-sheet textarea");
      await page.type("Looks good");
      await page.click(".rv-sheet-button[data-primary]");
      await page.until("it was sent", "document.querySelector('dialog') === null");
      const sent = await page.evaluate("__document.source.sent.filter(({ name }) => name === 'session.send').map(({ args }) => args)") as Array<Record<string, unknown>>;
      same(sent.map(({ sessionId, kind }) => [sessionId, kind]), [["one", "followUp"]]);
      ok((sent[0]!.text as string).endsWith("Overall: Looks good"), "with the words");
    }],
    ["the pick moves at once, and its diff is read once it rests", async (page) => {
      // parity: P07-054
      await start(page);
      await page.until("the changes", DRAWN);
      const before = await asked(page, "diff");
      await page.click('[data-row="0"] .rv-timeline-text');
      // Faster than anybody holds a key: all of them within the 150 ms that a pick has to rest.
      const seen = await page.evaluate(`(async () => {
        const seen = [];
        for (let step = 1; step <= 3; step += 1) {
          document.querySelector('.rv-timeline').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
          await Promise.resolve();
          await new Promise((resolve) => queueMicrotask(resolve));
          await new Promise((done) => requestAnimationFrame(() => done()));
          seen.push([${picked}, repository.asked.filter(({ kind }) => kind === 'diff').length]);
        }
        return seen;
      })()`);
      same(seen, [[[1], before], [[2], before], [[3], before]]);
      await page.until("the last one's diff", "document.querySelector('.rv-file-name')?.getAttribute('aria-label') === 'b.ts' && document.querySelectorAll('.rv-file-name').length === 1");
      same([await asked(page, "diff"), await page.evaluate("repository.asked.filter(({ kind }) => kind === 'diff').at(-1).scope")], [before + 1, { kind: "commit", hash: "c1" }]);
      // A drag: the run follows the pointer, and one diff is read for where it ends.
      const handle = await page.centre(".rv-handle[data-edge=top]");
      const target = await page.centre('[data-row="1"]');
      await page.drag(handle, { x: handle.x, y: target.y });
      same(await page.evaluate(picked), [1, 2, 3]);
      await page.mouse("mouseReleased", { x: handle.x, y: target.y });
      await page.until("the diff of the run", "repository.asked.filter(({ kind }) => kind === 'diff').at(-1).scope.kind === 'range'");
      same(await page.evaluate("repository.asked.filter(({ kind }) => kind === 'diff').at(-1).scope"), { kind: "range", from: "c1", to: "c3" });
    }],
    ["a file that changed since the diff reveals nothing, loses its buttons and marks the refresh button", async (page) => {
      // parity: P07-078
      await start(page, { before: "repository.answers.file = { state: 'text', lines: ['edited'], isTruncated: false }" });
      await page.until("the changes", "document.querySelector('.rv-expand')");
      const section = "[...document.querySelectorAll('.rv-section')].find((node) => node.querySelector('[aria-label=\"a.ts\"]'))";
      const lines = await page.evaluate(`${section}.querySelectorAll('.rv-line').length`);
      same(await page.evaluate("document.querySelector('.rv-has-changes')"), null);
      await page.evaluate(`${section}.querySelector('.rv-expand').click()`);
      await page.until("the mark", "document.querySelector('.rv-has-changes')");
      same(await page.evaluate(`[${section}.querySelectorAll('.rv-expand').length, ${section}.querySelectorAll('.rv-line').length]`), [0, lines]);
      ok(await page.evaluate("document.querySelectorAll('.rv-expand').length > 0"), "the other files keep theirs");
    }],
    ["a preview reads the whole file after the change once, and says when it cannot", async (page) => {
      // parity: P07-080
      await start(page);
      await page.until("the changes", DRAWN);
      await page.evaluate("document.querySelector('.rv-tree-row[aria-label=\"guide.md\"] .rv-tree-name').click()");
      const [code, preview] = ["Code", "Preview"].map((name) => `document.querySelector('.rv-preview-switch [aria-label="${name}"]').click()`);
      await page.until("the switch", "document.querySelector('.rv-preview-switch')");
      await page.evaluate(preview!);
      await page.until("the whole file", "document.querySelector('.rv-row.rv-preview h1')?.innerText === 'Guide'");
      same(await page.evaluate("[document.querySelector('.rv-row.rv-preview strong').innerText, document.querySelector('.rv-row.rv-preview').closest('.rv-section').querySelectorAll('.rv-line').length]"), ["bold", 0]);
      await page.evaluate(code!);
      await page.until("the lines", "[...document.querySelectorAll('.rv-section')].find((node) => node.querySelector('[aria-label=\"guide.md\"]')).querySelector('.rv-line')");
      await page.evaluate(preview!);
      await page.until("rendered again", "document.querySelector('.rv-row.rv-preview h1')");
      same(await page.evaluate("repository.asked.filter(({ kind }) => kind === 'file').map(({ path, revision }) => [path, revision ?? null])"), [["guide.md", null]]);
      await start(page, { before: "repository.answers.file = { state: 'missing' }" });
      await page.until("the changes", DRAWN);
      await page.evaluate("document.querySelector('.rv-tree-row[aria-label=\"guide.md\"] .rv-tree-name').click()");
      await page.until("the switch", "document.querySelector('.rv-preview-switch')");
      await page.evaluate(preview!);
      await page.until("why not", "document.querySelector('.rv-row.rv-preview')?.innerText.includes(\"Couldn't show a preview. Refresh to read the file again.\")");
    }],
    ["a refresh reads Git and the open file again and moves neither a row nor the selection", async (page) => {
      // parity: P07-029, P07-031
      await start(page);
      await page.until("the changes", DRAWN);
      await page.evaluate("document.querySelector('.rv-scroller').scrollTop = 120");
      await settle(page);
      const line = await page.evaluate("(() => { const { x, y } = [...document.querySelectorAll('.rv-text')].find((node) => node.textContent.includes('const b100')).getBoundingClientRect(); return { x: x + 40, y: y + 10 }; })()") as { x: number; y: number };
      await page.click(line, { clickCount: 1 });
      for (const type of ["mousePressed", "mouseReleased"]) await page.mouse(type, line, { clickCount: 2 });
      await settle(page);
      const look = "[document.querySelector('.rv-scroller').scrollTop, [...document.querySelectorAll('.rv-selected')].map((node) => node.textContent).join(''), [...document.querySelectorAll('.rv-line')].map((node) => node.textContent).sort()]";
      const before = await page.evaluate(look) as [number, string, string[]];
      same(before.slice(0, 2), [120, "b100"]);
      const counts = async () => Promise.all(["probe", "commits", "branches", "workingTreeSummary", "diff", "files"].map((kind) => asked(page, kind)));
      const first = await counts();
      await page.click(".rv-refresh");
      await page.until("all of it was asked again", `repository.asked.filter(({ kind }) => kind === 'files').length === ${first[5]! + 1}`);
      await settle(page);
      same([await counts(), await page.evaluate(look)], [first.map((count) => count + 1), before]);
      // In Files, with the open file.
      await page.click('.rv-toolbar [title="Files"]');
      await page.until("the file at its first change", "document.querySelector('.rv-fileLine') && document.querySelector('.rv-scroller').scrollTop > 0");
      await page.evaluate("document.querySelector('.rv-scroller').scrollTop = 1500");
      await settle(page);
      const [line2, reads] = [await page.evaluate(firstLine), await asked(page, "file")];
      await page.click(".rv-refresh");
      await page.until("the file was read again", `repository.asked.filter(({ kind }) => kind === 'file').length === ${reads + 1}`);
      await settle(page);
      same([await page.evaluate(firstLine), await page.evaluate("document.querySelector('.rv-scroller').scrollTop")], [line2, 1500]);
      // A failure's own button.
      await start(page, { before: "repository.answers.diff = { error: { code: 'gitFailed' } }" });
      await page.until("why not", "document.querySelector('.rv-main .rv-state .rv-text-button')");
      await page.evaluate("delete repository.answers.diff");
      await page.click(".rv-main .rv-state .rv-text-button");
      await page.until("the changes", DRAWN);
    }],
    ["another size, language and theme redraw the open window and leave the reader at the same line", async (page) => {
      // parity: P06-049, P07-015
      await start(page);
      await page.until("the changes", DRAWN);
      await page.evaluate("document.querySelector('.rv-scroller').scrollTop = 330");
      await settle(page);
      const line = await page.evaluate(firstLine);
      const look = "(() => { const row = document.querySelector('.rv-line'); return { height: row.getBoundingClientRect().height, tint: getComputedStyle(document.querySelector('.rv-line[data-kind=addition]')).backgroundColor, surface: getComputedStyle(document.querySelector('.rv-scroller')).backgroundColor, hidden: document.querySelector('.rv-hidden').innerText }; })()";
      type Look = { height: number; tint: string; surface: string; hidden: string };
      const light = await page.evaluate(look) as Look;
      same([light.height, /hidden lines|More lines below/.test(light.hidden)], [20, true]);
      const read = async (what: string) => { await settle(page); same(await page.evaluate(firstLine), line, what); };
      await settings(page, { fontScales: { app: 1.2 } });
      await page.until("taller lines", "document.querySelector('.rv-line').getBoundingClientRect().height === 22");
      await read("another size");
      await settings(page, { fontScales: { app: 1.2 }, appLanguage: "ko" });
      await page.until("Korean rows", "/[\\uac00-\\ud7a3]/.test(document.querySelector('.rv-hidden').innerText)");
      await read("another language");
      await settings(page, { fontScales: { app: 1.2 }, appLanguage: "ko", appearance: "dark" });
      await page.until("a dark window", `getComputedStyle(document.querySelector('.rv-scroller')).backgroundColor !== ${JSON.stringify(light.surface)}`);
      await read("another theme");
      ok((await page.evaluate(look) as Look).surface !== light.surface, "dark");
      await settings(page);
      await page.until("as it was", `JSON.stringify(${look}) === ${JSON.stringify(JSON.stringify(light))}`);
      await read("and back");
    }],
    ["the next window starts both viewers at the top, without the find and the previews, with the marks and the pick of the last", async (page) => {
      // parity: P07-011, P07-012
      // What each window asks its worker to color, by the first line.
      const { identifier } = await page.send("Page.addScriptToEvaluateOnNewDocument", {
        source: "globalThis.__colored = []; globalThis.Worker = class extends Worker { postMessage(message) { __colored.push(message.lines[0]); super.postMessage(message); } };",
      }) as { identifier: string };
      const isColored = "document.querySelector('.rv-fileLine .rv-keyword') && __colored.includes('const b1 = 1;')";
      await start(page);
      await page.until("the changes", DRAWN);
      await page.click('[data-row="0"] .rv-timeline-text', { modifiers: 0 });
      await page.key("ArrowDown", { keyCode: 40 });
      await page.key("ArrowDown", { keyCode: 40, modifiers: SHIFT });
      await page.until("the run's diff", "repository.asked.at(-1) && __document.review.state.peek().review.scope.kind === 'range' && __document.review.state.peek().review.diff");
      const scope = await page.evaluate("__document.review.state.peek().review.scope");
      await page.click('[data-row="0"] .rv-timeline-text');
      await page.until("the changes again", "document.querySelector('.rv-tree-row[aria-label=\"guide.md\"]')");
      await page.evaluate("document.querySelector('.rv-tree-row[aria-label=\"guide.md\"] .rv-tree-viewed').click()");
      await page.evaluate("document.querySelector('.rv-file-name[aria-label=\"a.ts\"]').click()");
      await page.evaluate("__document.review.actions.setState({ ...__document.review.state.peek().review, previewPaths: new Set(['guide.md']) })");
      await page.evaluate("__document.review.actions.setOverallNote('Nearly')");
      await page.evaluate("__document.review.actions.openFile('b.ts')");
      await page.until("the file", "document.querySelector('.rv-fileLine')");
      await page.key("f", { keyCode: 70, modifiers: 2 });
      await page.until("find", "document.querySelector('.rv-find')");
      await page.evaluate(`__document.review.actions.selectScope(${JSON.stringify(scope)}, false)`);
      await page.until("its file", "__document.review.state.peek().review.openFile?.content");
      await page.until("its colors", isColored);
      await page.evaluate("document.querySelector('.rv-scroller').scrollTop = 900");
      await page.evaluate("window.dispatchEvent(new Event('pagehide'))");
      const left = await page.evaluate("({ kept: __document.source.sent.filter(({ name }) => name === 'review.keep').at(-1).args.view, saved: (({ comments, overallNote }) => ({ comments, overallNote }))(__document.source.sent.filter(({ name }) => name === 'review.save').at(-1).args) })");
      // Asked for as the address says it: no kind of changes in particular, for a window whose request is gone.
      await start(page, { before: `repository.left = ${JSON.stringify(left)}`, show: "uncommitted" });
      await page.until("the changes", "document.querySelector('.rv-scroller')");
      const state = "(() => { const { review, overallNote } = __document.review.state.peek(); return { viewed: [...review.viewed.keys()], collapsed: [...review.collapsedPaths].sort(), previews: review.previewPaths.size, overallNote, open: review.openFile?.path }; })()";
      same(await page.evaluate(state), { viewed: ["guide.md"], collapsed: ["a.ts", "guide.md"], previews: 0, overallNote: "Nearly", open: "b.ts" });
      same([await page.evaluate("document.querySelector('.rv-scroller').scrollTop"), await page.evaluate("document.querySelector('.rv-find')"), await words(page, ".rv-send-status")], [0, null, "Overall comment only"]);
      await page.click('.rv-toolbar [title="Files"]');
      await page.until("the file is there again", "document.querySelector('.rv-fileLine')");
      await settle(page);
      await page.until("its colors, which this window had to ask for as well", isColored);
      same([await words(page, ".rv-open-file .rv-path"), await page.evaluate("document.querySelector('.rv-scroller').scrollTop")], ["b.ts", 0]);
      // The pick itself is what a window has before the first answer.
      await start(page, { before: `repository.left = ${JSON.stringify(left)}; repository.answers.probe = { ok: false, error: { code: 'noAnswer', message: '', uncertain: true } }` });
      await page.until("it is asked for", "document.querySelector('.rv-main .rv-state')");
      same(await page.evaluate("__document.review.state.peek().review.scope"), scope);
      await page.send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
    }],
    ["a preview that is open shows the new text after a refresh, and is read once for each diff", async (page) => {
      // parity: P07-080, P06-070
      await start(page);
      await page.until("the changes", DRAWN);
      await page.evaluate("document.querySelector('.rv-tree-row[aria-label=\"guide.md\"] .rv-tree-name').click()");
      await page.until("the switch", "document.querySelector('.rv-preview-switch')");
      await page.evaluate("document.querySelector('.rv-preview-switch [aria-label=\"Preview\"]').click()");
      const heading = "document.querySelector('.rv-row.rv-preview h1')?.innerText";
      await page.until("the preview", `${heading} === 'Guide'`);
      const reads = "repository.asked.filter(({ kind, path }) => kind === 'file' && path === 'guide.md').length";
      const lists = await asked(page, "files");
      // The same diff again keeps what was read for it.
      await page.click(".rv-refresh");
      await page.until("the refresh is over", `repository.asked.filter(({ kind }) => kind === 'files').length === ${lists + 1}`);
      await settle(page);
      same([await page.evaluate(heading), await page.evaluate(reads)], ["Guide", 1]);
      await page.evaluate("repository.files['guide.md'].splice(0, 1, '# Another guide')");
      await page.click(".rv-refresh");
      await page.until("the new text without another press", `${heading} === 'Another guide'`);
      await page.until("the refresh is over", `repository.asked.filter(({ kind }) => kind === 'files').length === ${lists + 2}`);
      await settle(page);
      same(await page.evaluate(reads), 2);
      // One that is not in the new diff is not asked for, and comes back with its file.
      await page.click('[data-row="3"] .rv-timeline-text');
      await page.until("a commit without it", "document.querySelectorAll('.rv-file-name').length === 1 && document.querySelector('.rv-file-name[aria-label=\"b.ts\"]')");
      same(await page.evaluate(reads), 2);
      await page.click('[data-row="1"] .rv-timeline-text');
      await page.until("a commit with it, still as a preview", `${heading} === 'Another guide'`);
      same(await page.evaluate("[repository.asked.filter(({ kind, path }) => kind === 'file' && path === 'guide.md').at(-1).revision, document.querySelectorAll('.rv-spinner').length]"), [{ kind: "commit", hash: "c3" }, 0]);
      same(await page.evaluate("__document.errors"), []);
    }],
    ["a commit picked in the very moment something was drawn stays picked", async (page) => {
      // Clicks the commit c1 in the same turn in which `sign` first appears, before the browser painted it.
      const pickAt = (sign: string): Promise<void> => page.evaluate(`new Promise((done) => {
        const look = () => { if (!(${sign})) return; observer.disconnect(); document.querySelector('[data-row="3"] .rv-timeline-text').click(); done(true); };
        const observer = new MutationObserver(look);
        observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
      })`);
      const staysPicked = async (what: string): Promise<void> => {
        await page.until(`${what}: the commit's own diff`, "document.querySelectorAll('.rv-file-name').length === 1 && document.querySelector('.rv-file-name[aria-label=\"b.ts\"]')");
        await settle(page);
        same(await page.evaluate(`[${picked}, __document.review.state.peek().review.scope]`), [[3], { kind: "commit", hash: "c1" }], what);
      };
      const open = async (): Promise<void> => {
        await start(page);
        await page.until("the changes", DRAWN);
        await page.evaluate("document.querySelector('.rv-tree-row[aria-label=\"guide.md\"] .rv-tree-name').click()");
        await page.until("the switch", "document.querySelector('.rv-preview-switch')");
      };
      // Another diff under an open preview, whose text has to be read.
      await open();
      await page.evaluate("document.querySelector('.rv-preview-switch [aria-label=\"Preview\"]').click()");
      await page.until("the preview", "document.querySelector('.rv-row.rv-preview h1')");
      await page.evaluate("repository.files['guide.md'].splice(0, 1, '# Another guide')");
      const first = pickAt("document.querySelector('.rv-row.rv-preview') && !document.querySelector('.rv-row.rv-preview h1')");
      await page.click(".rv-refresh");
      await first;
      await staysPicked("a new diff");
      // Hidden lines whose file was just read: they open by themselves once it is there.
      await open();
      await page.evaluate("document.querySelector('.rv-tree-row[aria-label=\"a.ts\"] .rv-tree-name').click()");
      await page.until("its hidden lines", "[...document.querySelectorAll('.rv-hidden')].some((node) => node.innerText === 'More lines below')");
      const second = pickAt("[...document.querySelectorAll('.rv-hidden')].some((node) => node.innerText === '97 hidden lines')");
      await page.evaluate("[...document.querySelectorAll('.rv-section')].find((node) => node.querySelector('[aria-label=\"a.ts\"]')).querySelector('.rv-expand').click()");
      await second;
      await staysPicked("a file that was read");
      same(await page.evaluate("__document.errors"), []);
    }],
    ["a preview that could not be read is read again by a refresh, also when the diff is the same", async (page) => {
      await start(page, { before: "repository.answers.file = { error: { code: 'gitFailed' } }" });
      await page.until("the changes", DRAWN);
      await page.evaluate("document.querySelector('.rv-tree-row[aria-label=\"guide.md\"] .rv-tree-name').click()");
      await page.until("the switch", "document.querySelector('.rv-preview-switch')");
      const press = (name: string) => page.evaluate(`document.querySelector('.rv-preview-switch [aria-label="${name}"]').click()`);
      const refused = "document.querySelector('.rv-row.rv-preview')?.innerText.includes('Refresh to read the file again.')";
      await press("Preview");
      await page.until("why not", refused);
      const refresh = async (): Promise<void> => {
        const lists = await asked(page, "files");
        await page.click(".rv-refresh");
        await page.until("the refresh is over", `repository.asked.filter(({ kind }) => kind === 'files').length === ${lists + 1}`);
      };
      const reads = "repository.asked.filter(({ kind, path }) => kind === 'file' && path === 'guide.md').length";
      await refresh();
      await page.until("it was tried again and says why not again", `${reads} === 2 && ${refused}`);
      await page.evaluate("delete repository.answers.file");
      await refresh();
      await page.until("the text", "document.querySelector('.rv-row.rv-preview h1')?.innerText === 'Guide'");
      // Refreshed while the code was showing: the next press reads.
      await start(page, { before: "repository.answers.file = { error: { code: 'gitFailed' } }" });
      await page.until("the changes", DRAWN);
      await page.evaluate("document.querySelector('.rv-tree-row[aria-label=\"guide.md\"] .rv-tree-name').click()");
      await page.until("the switch", "document.querySelector('.rv-preview-switch')");
      await press("Preview");
      await page.until("why not", refused);
      await press("Code");
      await page.evaluate("delete repository.answers.file");
      await refresh();
      await press("Preview");
      await page.until("the text after a press", "document.querySelector('.rv-row.rv-preview h1')?.innerText === 'Guide'");
      same(await page.evaluate(reads), 2);
    }],
  ]);
} finally {
  await site.close();
}
