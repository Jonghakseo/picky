#!/usr/bin/env node
/**
 * Works the review window as a reader would, in headless Chrome, and checks what is on screen, on the clipboard and in the
 * page's state. `node web/ui/tools/review-harness/check.mjs [part of a name ...]`
 */
import assert from "node:assert/strict";
import { openHarness, serveHarness } from "./browser.mjs";

const checks = [];
const check = (name, query, run, size = [1180, 760]) => checks.push({ name, query, run, size });

/** Helpers the page runs: the drawn row of a diff line, by file and number. */
const IN_PAGE = `
  globalThis.view = () => harness.viewport;
  globalThis.drawn = () => [...document.querySelectorAll(".rv-viewer .rv-row")].filter((row) => row.isConnected);
  globalThis.lineRow = (text, side = "") => [...document.querySelectorAll(\`.rv-viewer \${side ? ".rv-" + side + " " : ""}.rv-text\`)].find((node) => node.textContent.includes(text));
  globalThis.codeX = (text) => { const range = document.createRange(); range.selectNodeContents(lineRow(text)); return range.getBoundingClientRect().x; };
  globalThis.topOf = (text) => { const node = lineRow(text); return node ? node.getBoundingClientRect().top : null; };
  globalThis.topLines = () => { const box = document.querySelector(".rv-scroller").getBoundingClientRect(); const head = harness.viewport.topInset; return [...document.querySelectorAll(".rv-line, .rv-split, .rv-fileLine")].map((row) => ({ y: row.getBoundingClientRect().top - box.top, text: row.textContent })).filter(({ y }) => y >= head && y < box.height).sort((a, b) => a.y - b.y); };
`;
const at = (page, text, { side = "", dx = 3, dy = 10 } = {}) => page.evaluate(`(() => { const node = lineRow(${JSON.stringify(text)}, ${JSON.stringify(side)}); if (!node) return null; const { x, y } = node.getBoundingClientRect(); return { x: x + ${dx}, y: y + ${dy} }; })()`);
/** A point in the gutter of a line. */
const gutter = async (page, text, side = "") => ({ ...(await at(page, text, { side, dx: -12 })) });
const scrollTo = async (page, path, line) => {
  await page.evaluate(`view().scrollToFile(${JSON.stringify(path)}${line === undefined ? "" : `, ${line}`})`);
  await page.settle();
};
const state = (page, expression) => page.evaluate(`(() => { const { state } = harness; return ${expression}; })()`);
const type = async (page, text) => page.type(text);
const CODE = 6;

// parity: P06-034, P07-095, P06-033
check("only rows near the view exist, and the whole diff scrolls", { scene: "generated", rows: 5000 }, async (page) => {
  assert.ok(await page.evaluate("drawn().length") < 120);
  assert.equal(await page.evaluate("view().geometry.height === document.querySelector('.rv-content').offsetHeight"), true);
  await page.evaluate("view().scrollTo(1e9)");
  await page.settle();
  assert.match(await page.evaluate("topLines().at(-1).text"), /row 4999/);
});

// parity: P06-035, P06-054
check("the file header sticks, works while stuck, and is pushed out by the next", { scene: "mixed" }, async (page) => {
  await scrollTo(page, "src/more/file2.ts", 10);
  const stuck = await page.evaluate("(() => { const top = document.querySelector('.rv-scroller').getBoundingClientRect().top; return [...document.querySelectorAll('.rv-file-header')].filter((node) => node.getBoundingClientRect().top === top).map((node) => node.innerText.split('\\n')[0]); })()");
  assert.deepEqual(stuck, ["src/more/file2.ts"]);
  await page.evaluate("view().scrollTo(view().geometry.segmentTop(view().geometry.segments.findIndex((item) => item.path === 'src/more/file3.ts')) - 10)");
  await page.settle();
  const [out, next] = await page.evaluate("['src/more/file2.ts', 'src/more/file3.ts'].map((name) => [...document.querySelectorAll('.rv-file-header')].find((node) => node.textContent.includes(name)).getBoundingClientRect().top - document.querySelector('.rv-scroller').getBoundingClientRect().top)");
  assert.deepEqual([out, next], [10 - 33, 10]);
  await scrollTo(page, "src/more/file2.ts", 10);
  await page.click({ x: 700, y: 48 + 16 });
  assert.equal(await state(page, "state.collapsedPaths.has('src/more/file2.ts')"), true);
});

// parity: P06-036, P06-037, P06-043, P06-052, P06-051, P07-096, P07-119
check("rows have the Mac's sizes, numbers and marks", { scene: "mixed" }, async (page) => {
  await scrollTo(page, "src/app.ts", 30);
  const row = await page.evaluate("(() => { const node = lineRow('renamed').closest('.rv-line'); const style = getComputedStyle(node); return { height: node.offsetHeight, kind: node.dataset.kind, numbers: [...node.querySelectorAll('.rv-number')].map((item) => item.textContent), marker: node.querySelector('.rv-marker').textContent, tint: style.backgroundColor }; })()");
  assert.deepEqual([row.height, row.kind, row.numbers, row.marker], [20, "addition", ["", "30"], "+"]);
  assert.match(row.tint, /52, 211, 153, 0.16/);
  assert.equal(await page.evaluate("[...document.querySelectorAll('.rv-line[data-kind=deletion] .rv-marker')][0].textContent"), "\u2212");
  assert.deepEqual(await page.evaluate("[document.querySelector('.rv-row.rv-fileHeader').offsetHeight, document.querySelector('.rv-row.rv-hunk').offsetHeight]"), [33, 23]);
  await scrollTo(page, "src/new/name.ts");
  assert.ok(await page.evaluate("[...document.querySelectorAll('.rv-file-name')].some((node) => node.title === 'src/old/name.ts \u2192 src/new/name.ts')"));
  assert.ok(await page.evaluate("document.querySelector('.rv-status-renamed') !== null"));
});

// parity: P06-044, P06-046, P06-047, P06-072
check("notices explain files without lines, and a click on the row unfolds", { scene: "mixed", lang: "en" }, async (page) => {
  await page.evaluate("view().scrollTo(0)");
  await page.settle();
  const notices = "[...document.querySelectorAll('.rv-notice-text')].map((node) => node.textContent)";
  assert.deepEqual((await page.evaluate(notices)).slice(0, 2), ["Binary file, contents not shown", "Only the file mode changed (100644 \u2192 100755)"]);
  await scrollTo(page, "yarn.lock");
  assert.ok((await page.evaluate(notices)).includes("Generated file collapsed  \u00b7  2 lines changed"));
  await page.click(".rv-notice-row[data-expandable]");
  assert.equal(await state(page, "state.collapsedPaths.has('yarn.lock')"), false);
  assert.ok(await page.evaluate("lineRow('a@1') !== undefined"));
  await page.mouse("mouseMoved", await at(page, "a@1", { dx: 40 }));
  await page.settle();
  assert.equal(await page.evaluate("getComputedStyle(lineRow('a@1').closest('.rv-line').querySelector('.rv-marker'), '::before').width"), "16px");
});

// parity: P06-055, P06-057, P07-073, P07-036, P07-037, P07-082, P06-107
check("Viewed folds a file, and the document button opens it at its first change", { scene: "mixed" }, async (page) => {
  await scrollTo(page, "src/app.ts");
  await page.evaluate("[...document.querySelectorAll('.rv-file-header')].find((node) => node.textContent.includes('src/app.ts')).querySelector('.rv-viewed').setAttribute('data-target', '')");
  await page.click("[data-target]");
  assert.equal(await state(page, "state.viewed.has('src/app.ts') && state.collapsedPaths.has('src/app.ts')"), true);
  await page.evaluate("[...document.querySelectorAll('.rv-file-header')].find((node) => node.textContent.includes('src/app.ts')).querySelector('.rv-open').setAttribute('data-open', '')");
  await page.click("[data-open]");
  await page.until("the file is open", "harness.state.openFile?.content && document.querySelector('.rv-fileLine')");
  await page.settle();
  assert.equal(await page.evaluate("Math.round(topOf('\"renamed\"') - document.querySelector('.rv-scroller').getBoundingClientRect().top)"), 60);
});

// parity: P06-062, P06-064, P06-068, P06-098, P07-077
check("revealed lines join the hunk without moving the line being read", { scene: "mixed" }, async (page) => {
  await scrollTo(page, "src/app.ts", 80);
  const before = await page.evaluate("topLines().slice(0, 5)");
  assert.match(before[0].text, /const app79 = /);
  // The button is right above the first line that shows.
  await page.evaluate("[...document.querySelectorAll('.rv-expand')].filter((node) => node.getAttribute('aria-label') === '위로 20줄 펼치기' && node.getBoundingClientRect().top < topOf('const app79 = ')).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).at(-1).click()");
  await page.until("the lines are there", "harness.state.revealed.size === 1");
  await page.settle();
  assert.deepEqual(await page.evaluate("topLines().slice(0, 5)"), before);
  await page.evaluate("view().scrollTo(view().top - 200)");
  await page.settle();
  assert.ok(await page.evaluate("lineRow('const app70 = ') !== undefined"));
});

// parity: P06-065, P07-078
check("a file that changed since offers no more hidden lines and marks refresh", { scene: "mixed" }, async (page) => {
  await page.evaluate("harness.scene.files.set('src/app.ts', { state: 'text', isTruncated: false, lines: ['edited'] })");
  await scrollTo(page, "src/app.ts");
  await page.evaluate("[...document.querySelectorAll('.rv-section')].find((node) => node.textContent.includes('src/app.ts')).querySelector('.rv-expand').setAttribute('data-target', '')");
  await page.click("[data-target]");
  await page.until("refresh is marked", "document.querySelector('.rv-has-changes')");
  await page.settle();
  assert.equal(await page.evaluate("[...document.querySelectorAll('.rv-section')].find((node) => node.textContent.includes('src/app.ts')).querySelector('.rv-expand')"), null);
});

// parity: P06-073, P06-078, P07-101, P07-127, P06-082
check("a gutter click opens the editor under the line, with the keyboard, and moves nothing", { scene: "mixed" }, async (page) => {
  await scrollTo(page, "src/more/file1.ts", 12);
  const before = await page.evaluate("topLines().slice(0, 4)");
  await page.click(await gutter(page, "more014 = ".replace("014", "015")));
  assert.equal(await page.evaluate("document.activeElement.tagName"), "TEXTAREA");
  assert.deepEqual(await page.evaluate("topLines().slice(0, 4)"), before);
  const [line, editor] = await page.evaluate("[lineRow('more015 = ').closest('.rv-line').getBoundingClientRect().bottom, document.querySelector('.rv-draft-slot').getBoundingClientRect().top]");
  assert.equal(line, editor);
  assert.equal(await page.evaluate("lineRow('more015 = ').closest('.rv-line').hasAttribute('data-picked')"), true);
});

// parity: P06-073, P07-101, P06-085, P06-079, P07-135
check("a drag over the gutter comments on every line passed, and the card sits under the last", { scene: "mixed" }, async (page) => {
  await scrollTo(page, "src/more/file1.ts", 1);
  await page.drag(await gutter(page, "more02 = "), await gutter(page, "more04 = "));
  await type(page, "Why three?");
  await page.key("Enter", { modifiers: 2 });
  assert.deepEqual(await state(page, "state.comments.map(({ anchor, text }) => [anchor.startLine, anchor.endLine, anchor.side, text])"), [[2, 4, "new", "Why three?"]]);
  assert.match(await state(page, "state.comments[0].excerpt"), /^const more02 = .*\nconst more03 = .*\nconst more04 = /);
  const [bottom, card] = await page.evaluate("[lineRow('more04 = ').closest('.rv-line').getBoundingClientRect().bottom, document.querySelector('.rv-viewer .rv-row.rv-comment').getBoundingClientRect().top]");
  assert.equal(bottom, card);
  const { width, x } = await page.box(".rv-card");
  assert.equal(width, 640);
  assert.ok(Math.abs(x - ((await page.box(".rv-text")).x - 8)) < 1);
  assert.equal(await page.evaluate("document.activeElement.className"), "rv-scroller");
});

// parity: P07-102, P06-075, P07-108, P06-041
check("a drag over code selects characters across lines and copies the original text", { scene: "mixed" }, async (page) => {
  await scrollTo(page, "src/more/file1.ts", 1);
  await page.drag(await at(page, "more01 = ", { dx: CODE * 6 + 1 }), await at(page, "more03 = ", { dx: CODE * 12 + 1 }));
  assert.equal(await page.copy(), 'more01 = compute("more0", 1, { depth: 0, 이름: "값 0" });\nconst more02 = compute("more0", 2, { depth: 1, 이름: "값 1" });\nconst more03');
  // A line drawn cut after 400 characters copies whole.
  await scrollTo(page, "src/wide.ts", 21);
  assert.ok(await page.evaluate("lineRow('const table = [0').textContent.endsWith(' \u2026')"));
  await page.click(await at(page, "const table = [0", { dx: 20 }), { count: 3 });
  assert.equal(await page.copy(), await page.evaluate("harness.scene.files.get('src/wide.ts').lines[20]"));
});

// parity: P07-102, P06-075, P06-087, P06-038, P07-110
check("side by side, a selection keeps to its side and passes over what is not its text", { scene: "reviewing", layout: "split" }, async (page) => {
  await scrollTo(page, "tests/e2e/login.spec.ts");
  await page.drag(await at(page, "getByRole", { side: "old", dx: 1 }), await at(page, "toHaveURL", { side: "old", dx: 400 }));
  assert.equal(await page.copy(), ['  await page.getByRole("button", { name: "Sign in" }).click();', "", '  const cookie = (await page.context().cookies()).find((c) => c.name === "sid");', "  expect(cookie?.httpOnly).toBe(true);", '  await expect(page).toHaveURL("/account");'].join("\n"));
  assert.equal(await page.evaluate("document.querySelectorAll('.rv-new .rv-selected').length"), 0);
  await page.key("a", { modifiers: 2 });
  const all = await page.copy();
  assert.ok(all.includes('"sid"') && !all.includes("shop_sid"));
});

// parity: P07-103, P07-104, P07-107, P07-111, P07-114, P06-112
check("clicks select words and lines, Shift extends, Escape clears", { scene: "mixed" }, async (page) => {
  await scrollTo(page, "src/more/file1.ts", 1);
  await page.click(await at(page, "more02 = ", { dx: CODE * 8 }), { count: 2 });
  assert.equal(await page.copy(), "more02");
  await page.key("f", { modifiers: 2 });
  assert.equal(await page.evaluate("document.querySelector('.rv-find input').value"), "more02");
  await page.key("Escape");
  await page.click(await at(page, "more02 = ", { dx: CODE * 6 + 1 }));
  assert.equal(await page.copy(), "(nothing copied)");
  await page.drag(await at(page, "more02 = ", { dx: CODE * 6 + 1 }), await at(page, "more02 = ", { dx: CODE * 9 + 1 }));
  await page.click(await at(page, "more03 = ", { dx: CODE * 5 + 1 }), { modifiers: 8 });
  assert.match(await page.copy(), /^more02 = .*\nconst$/);
  const focused = await page.evaluate("getComputedStyle(document.querySelector('.rv-selected')).backgroundImage");
  await page.evaluate("document.activeElement.blur()");
  await page.settle();
  assert.notEqual(await page.evaluate("getComputedStyle(document.querySelector('.rv-selected')).backgroundImage"), focused);
  await page.evaluate("document.querySelector('.rv-scroller').focus()");
  await page.key("Escape");
  assert.equal(await page.evaluate("document.querySelectorAll('.rv-selected').length"), 0);
});

// parity: P07-113, P06-076
check("selected text survives being scrolled away, and a comment added above it", { scene: "mixed" }, async (page) => {
  await scrollTo(page, "src/more/file1.ts", 1);
  await page.drag(await at(page, "more02 = ", { dx: 1 }), await at(page, "more04 = ", { dx: CODE * 5 + 1 }));
  const text = await page.copy();
  await page.evaluate("view().scrollTo(1e6)");
  await page.settle();
  assert.equal(await page.evaluate("document.querySelectorAll('.rv-selected').length"), 0);
  assert.equal(await page.copy(), text);
  await page.evaluate("harness.setState((state) => ({ ...state, comments: [{ id: 'c', text: 'above', excerpt: '', isSent: false, anchor: { path: 'src/more/file1.ts', side: 'new', startLine: 1, endLine: 1, revision: 'workingTree' } }] }))");
  await scrollTo(page, "src/more/file1.ts", 1);
  assert.equal(await page.copy(), text);
  assert.ok(await page.evaluate("document.querySelectorAll('.rv-selected').length") > 0);
  await page.evaluate("harness.setState((state) => ({ ...state, collapsedPaths: new Set(['src/more/file1.ts']) }))");
  await page.settle();
  assert.equal(await page.copy(), "(nothing copied)");
});

// parity: P06-084, P07-112, P07-109
check("Return and c comment on what is selected, and command keys pass through", { scene: "mixed" }, async (page) => {
  await scrollTo(page, "src/more/file1.ts", 1);
  await page.drag(await at(page, "more02 = ", { dx: 20 }), await at(page, "more04 = ", { dx: 0 }));
  await page.key("c", { modifiers: 2 });
  assert.equal(await state(page, "state.draft === undefined"), true);
  await page.key("c", { text: "c" });
  assert.deepEqual(await state(page, "[state.draft.anchor.startLine, state.draft.anchor.endLine]"), [2, 3]);
  assert.equal(await state(page, "state.draftText"), "");
  await page.key("Escape");
  assert.equal(await state(page, "state.draft === undefined"), true);
  await page.key("ArrowDown");
  await page.key("ArrowDown", { modifiers: 8 });
  assert.equal(await page.evaluate("document.querySelectorAll('.rv-line[data-picked]').length"), 2);
  assert.equal((await page.copy()).split("\n").length, 2);
  await page.key("Enter");
  assert.equal(await state(page, "state.draft.anchor.endLine - state.draft.anchor.startLine"), 1);
});

// parity: P06-073
check("a selection across hunks comments on the first one", { scene: "mixed" }, async (page) => {
  await scrollTo(page, "src/app.ts");
  await page.drag(await at(page, "const app28 = ", { dx: 2 }), await at(page, "const app79 = ", { dx: 60 }));
  await page.key("Enter");
  assert.deepEqual(await state(page, "[state.draft.anchor.startLine, state.draft.anchor.endLine]"), [28, 33]);
});

// parity: P06-087, P06-088, P06-089, P07-106, P06-090, P06-091, P06-097
check("sideways scrolling moves only code, stops at the widest line, and wrapping ends it", { scene: "mixed" }, async (page) => {
  await scrollTo(page, "src/wide.ts", 21);
  const places = "({ code: codeX('const table = [0'), number: document.querySelector('.rv-number').getBoundingClientRect().x, header: document.querySelector('.rv-file-name').getBoundingClientRect().x, hunk: lineRow('const table = [0').closest('.rv-section').querySelector('.rv-hidden').getBoundingClientRect().x })";
  const before = await page.evaluate(places);
  await page.wheel({ x: 800, y: 300 }, 90, 3);
  await page.wheel({ x: 800, y: 300 }, 10, 40);
  await page.settle();
  const after = await page.evaluate(places);
  assert.deepEqual(after, { ...before, code: before.code - 100 });
  await page.evaluate("view().setCodeX(1e9)");
  const [x, expected] = await page.evaluate("[view().codeX, Math.ceil(404 * view().code.characterWidth + 12 - view().codeAreaWidth)]");
  assert.equal(x, expected);
  const track = await page.box(".rv-code-scrollbar");
  await page.click({ x: track.x + 4, y: track.y + 6 });
  assert.equal(await page.evaluate("view().codeX"), Math.round(expected - 0.9 * await page.evaluate("view().codeAreaWidth")));
  await page.evaluate("harness.setState((state) => ({ ...state, wrapsLines: true }))");
  await page.settle();
  assert.deepEqual(await page.evaluate("[view().codeMaximum, document.querySelector('.rv-code-scrollbar').hidden]"), [0, true]);
});

// parity: P06-092, P07-105
check("dragging a selection past the code's edge scrolls the code", { scene: "mixed" }, async (page) => {
  await scrollTo(page, "src/wide.ts", 21);
  const from = await at(page, "const table = [0", { dx: 10 });
  await page.drag(from, { x: 1179, y: from.y }, { release: false });
  await page.mouse("mouseMoved", { x: 1240, y: from.y }, { buttons: 1 });
  await page.settle();
  assert.ok(await page.evaluate("view().codeX") >= 60);
  await page.mouse("mouseReleased", { x: 1240, y: from.y });
});

for (const layout of ["unified", "split"]) {
  // parity: P06-094, P06-095, P06-096, P07-118
  check(`wrapped lines keep one number, grow their row and select from the line under the pointer (${layout})`, { scene: "mixed", layout, wrap: "" }, async (page) => {
    await scrollTo(page, "src/wide.ts", 21);
    const row = "lineRow('const table = [0').closest('.rv-line, .rv-split')";
    const [height, pieces, numbers] = await page.evaluate(`[${row}.offsetHeight, ${row}.querySelectorAll('${layout === "split" ? ".rv-new " : ""}.rv-piece').length, ${row}.querySelectorAll('.rv-number').length]`);
    assert.ok(pieces > 1);
    assert.deepEqual([height, numbers], [pieces * 20, 2]);
    // No piece runs past the code area.
    assert.equal(await page.evaluate(`[...${row}.querySelectorAll('.rv-piece')].every((node) => node.scrollWidth <= node.clientWidth)`), true);
    const start = await at(page, "const table = [0", { dx: 1, dy: 30 });
    await page.click(start, { count: 2 });
    const second = await page.evaluate(`${row}.querySelectorAll('${layout === "split" ? ".rv-new " : ""}.rv-piece')[1].textContent`);
    assert.ok(second.startsWith(await page.copy()), second);
    const top = await page.evaluate("topLines()[0].text");
    await page.size(980, 760);
    await page.settle();
    assert.ok(await page.evaluate(`${row}.offsetHeight`) > height);
    assert.equal(await page.evaluate("topLines()[0].text"), top);
  });
}

// parity: P06-098, P06-099, P07-113
check("the line being read stays when rows above it change", { scene: "mixed" }, async (page) => {
  await scrollTo(page, "src/more/file5.ts", 12);
  const read = () => page.evaluate("topLines().slice(0, 5)");
  const before = await read();
  const change = async (what, expression) => {
    await page.evaluate(`harness.setState((state) => (${expression}))`);
    await page.settle();
    assert.deepEqual(await read(), before, what);
  };
  await change("a file above folded", "{ ...state, collapsedPaths: new Set([...state.collapsedPaths, 'src/more/file2.ts']) }");
  await change("it opened again", "{ ...state, collapsedPaths: new Set() }");
  await change("a comment above", "{ ...state, comments: [{ id: 'c', text: 'long '.repeat(80), excerpt: '', isSent: false, anchor: { path: 'src/more/file1.ts', side: 'new', startLine: 3, endLine: 3, revision: 'workingTree' } }] }");
  await change("a comment in this file, above", "{ ...state, comments: [...state.comments, { id: 'd', text: 'x', excerpt: '', isSent: false, anchor: { path: 'src/more/file5.ts', side: 'new', startLine: 2, endLine: 2, revision: 'workingTree' } }] }");
  await change("a preview above", "{ ...state, previewPaths: new Set(['README.md']), newSides: new Map([['README.md', { state: 'text', lines: ['# A', '', 'b'] }]]) }");
  await page.evaluate("harness.setState((state) => ({ ...state, collapsedPaths: new Set(['src/more/file5.ts']) }))");
  await page.settle();
  assert.equal(await page.evaluate("[...document.querySelectorAll('.rv-file-header')].find((node) => node.textContent.includes('file5.ts')).getBoundingClientRect().top - document.querySelector('.rv-scroller').getBoundingClientRect().top"), 0);
});

// parity: P07-128, P06-082, P07-130, P06-084
check("an editor opened below the view waits there until the first key", { scene: "mixed" }, async (page) => {
  await scrollTo(page, "src/more/file1.ts", 1);
  const last = await page.evaluate("topLines().at(-2).y");
  const box = await page.box(".rv-scroller");
  await page.click({ x: box.x + 60, y: box.y + last + 10 });
  const before = await page.evaluate("view().top");
  assert.equal(await page.evaluate("document.activeElement.tagName"), "TEXTAREA");
  assert.ok((await page.box(".rv-draft-slot")).y >= box.y + box.height - 40);
  await type(page, "a");
  assert.ok(await page.evaluate("view().top") > before);
  const input = await page.box(".rv-draft-slot textarea");
  assert.ok(input.y + input.height <= box.y + box.height + 1);
  assert.equal(await state(page, "state.draftText"), "a");
});

// parity: P07-130, P07-131
check("keys an input method is using neither save nor cancel", { scene: "mixed" }, async (page) => {
  await scrollTo(page, "src/more/file1.ts", 1);
  await page.click(await gutter(page, "more02 = "));
  await page.send("Input.imeSetComposition", { text: "한", selectionStart: 1, selectionEnd: 1 });
  await page.key("Escape", { keyCode: 229 });
  await page.key("Enter", { modifiers: 2, keyCode: 229 });
  assert.equal(await state(page, "state.draft !== undefined && state.comments.length === 0"), true);
  await type(page, "한글");
  await page.key("Enter", { modifiers: 2 });
  assert.deepEqual(await state(page, "state.comments.map((comment) => comment.text)"), ["한글"]);
});

// parity: P06-034, P06-083
check("the editor keeps its text box, words and focus however far the diff scrolls", { scene: "generated", rows: 20000 }, async (page) => {
  await page.click(await gutter(page, "row 5\""));
  await type(page, "half a thought");
  await page.evaluate("globalThis.box = document.activeElement");
  for (const top of [200000, 0, 1e9, 0]) {
    await page.evaluate(`view().scrollTo(${top})`);
    await page.settle();
  }
  await type(page, "!");
  assert.deepEqual(await page.evaluate("[document.activeElement === box, box.isConnected, box.value]"), [true, true, "half a thought!"]);
  await page.evaluate("document.querySelector('.rv-sidebar input').focus()");
  await page.evaluate("harness.setState((state) => ({ ...state, collapsedPaths: new Set(['src/part00003.ts']) }))");
  await page.settle();
  assert.equal(await page.evaluate("document.activeElement.closest('.rv-field') !== null"), true);
});

// parity: P06-081, P07-132
check("another comment while the editor holds text beeps and goes back to it", { scene: "mixed" }, async (page) => {
  await scrollTo(page, "src/more/file1.ts", 1);
  await page.click(await gutter(page, "more02 = "));
  await type(page, "first");
  await page.evaluate("view().scrollTo(view().top + 900)");
  await page.settle();
  const [line] = await page.evaluate("topLines().filter((item) => item.text.includes('compute')).slice(3, 4)");
  const box = await page.box(".rv-scroller");
  await page.click({ x: box.x + 60, y: box.y + line.y + 10 });
  assert.deepEqual(await page.evaluate("harness.calls.map(([name]) => name).filter((name) => name === 'beep')"), ["beep"]);
  assert.deepEqual(await page.evaluate("[document.activeElement.value, harness.state.draft.anchor.endLine]"), ["first", 2]);
  const slot = await page.box(".rv-draft-slot");
  assert.ok(slot.y >= box.y && slot.y + slot.height <= box.y + box.height);
});

// parity: P06-080, P07-136, P07-137, P07-138
check("a card edits on a double click, deletes at once, and is fixed once sent", { scene: "reviewing" }, async (page) => {
  await page.click(".rv-comment-text", { count: 2, index: 1 });
  assert.deepEqual(await page.evaluate("[document.activeElement.value, document.querySelectorAll('.rv-card').length]"), ["여기도 문자열 대신 SESSION_COOKIE 상수를 써 주세요.", 1]);
  await page.key("Escape");
  await page.click(".rv-card-action", { index: 1 });
  assert.equal(await state(page, "state.comments.length"), 1);
  await page.evaluate("harness.setState((state) => ({ ...state, comments: state.comments.map((comment) => ({ ...comment, isSent: true })) }))");
  await page.settle();
  assert.deepEqual(await page.evaluate("[document.querySelectorAll('.rv-card-action').length, document.querySelector('.rv-sent').textContent]"), [0, "✓ 보냄"]);
});

// parity: P06-111, P06-113, P06-115, P06-116, P06-117, P06-118, P06-120, P07-115, P07-116
check("find counts folded files, opens the one its match is in, and steps with Return", { scene: "mixed", lang: "en" }, async (page) => {
  await page.key("f", { modifiers: 2 });
  await type(page, "B@2");
  await page.until("the match is shown", "document.querySelector('.rv-current')");
  assert.equal(await page.evaluate("document.querySelector('.rv-find-count').textContent"), "1 / 1");
  assert.equal(await state(page, "state.collapsedPaths.has('yarn.lock')"), false);
  assert.equal(await page.evaluate("document.querySelector('.rv-current').textContent"), "b@2");
  await page.evaluate("(() => { const input = document.querySelector('.rv-find input'); input.value = 'more1'; input.dispatchEvent(new Event('input', { bubbles: true })); })()");
  await page.settle();
  const total = await page.evaluate("Number(document.querySelector('.rv-find-count').textContent.split(' / ')[1])");
  await page.key("Enter", { modifiers: 8 });
  assert.equal(await page.evaluate("document.querySelector('.rv-find-count').textContent"), `${total} / ${total}`);
  await page.key("Enter");
  await page.key("g", { modifiers: 2 });
  assert.match(await page.evaluate("document.querySelector('.rv-find-count').textContent"), /^2 \/ /);
  assert.equal(await page.evaluate("document.querySelectorAll('.rv-current').length"), 1);
  await page.key("Escape");
  assert.deepEqual(await page.evaluate("[document.querySelector('.rv-find'), document.querySelectorAll('.rv-match').length]"), [null, 0]);
});

// parity: P06-118, P07-117
check("a match far to the side scrolls the code to it", { scene: "mixed" }, async (page) => {
  await page.key("f", { modifiers: 2 });
  await type(page, "1110");
  await page.until("the match is shown", "document.querySelector('.rv-current')");
  await page.settle();
  const [code, match] = [{ x: (await page.box('.rv-scroller')).x + await page.evaluate('view().input.metrics.unifiedText') }, await page.box(".rv-current")];
  assert.ok(Math.abs(match.x - code.x - CODE * 4) < 0.1);
});

// parity: P06-101, P06-100, P07-038, P07-036, P07-081
check("each viewer keeps its place, and another layout keeps the file", { scene: "mixed" }, async (page) => {
  await scrollTo(page, "src/more/file3.ts", 9);
  await page.evaluate("view().setCodeX(37)");
  const place = await page.evaluate("[view().top, view().codeX]");
  await page.click(".rv-toolbar .rv-segment", { index: 1 });
  await page.until("the file is open", "document.querySelector('.rv-open-file')");
  await page.click(".rv-toolbar .rv-segment", { index: 0 });
  assert.deepEqual(await page.evaluate("[view().top, view().codeX]"), place);
  await page.click(".rv-toolbar .rv-segment", { index: 3 });
  assert.equal(await page.evaluate("document.querySelector('.rv-tree-row[aria-selected=true]').getAttribute('aria-label')"), "src/more/file3.ts");
  assert.equal(await page.evaluate("[...document.querySelectorAll('.rv-file-header')].find((node) => node.textContent.includes('file3.ts')).getBoundingClientRect().top - document.querySelector('.rv-scroller').getBoundingClientRect().top"), 0);
});

// parity: P06-104, P06-105, P06-108, P07-089, P07-091, P07-087
check("the Files viewer marks changes, steps between them, takes comments and goes back to the diff", { scene: "mixed" }, async (page) => {
  await page.evaluate("[...document.querySelectorAll('.rv-toolbar .rv-segment')][1].click()");
  await page.settle();
  await page.click(".rv-sidebar .rv-field input");
  await type(page, "app.ts");
  await page.evaluate("[...document.querySelectorAll('.rv-tree-name')].at(-1).click()");
  await page.until("the file is open at its first change", "view().top > 0 && document.querySelector('.rv-fileLine[data-mark]')");
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.rv-fileLine[data-mark]')].map((node) => [node.dataset.mark, node.querySelector('.rv-number').textContent])"), [["modified", "30"]]);
  await page.click(".rv-open-file .rv-icon-button", { index: 1 });
  await page.until("the next change is shown", "topOf('const app80 = ') !== null");
  assert.equal(await page.evaluate("Math.round(topOf('const app80 = ') - document.querySelector('.rv-scroller').getBoundingClientRect().top)"), 60);
  await page.click(await gutter(page, "const app82 = "));
  await type(page, "from files");
  await page.key("Enter", { modifiers: 2 });
  assert.deepEqual(await state(page, "state.comments.map(({ anchor }) => [anchor.path, anchor.side, anchor.startLine])"), [["src/app.ts", "new", 83]]);
  await page.click(".rv-open-file .rv-text-button");
  await page.settle();
  assert.equal(await state(page, "state.mode"), "changes");
  assert.ok(await page.evaluate("document.querySelector('.rv-card') !== null"));
});

// parity: P06-109, P07-085, P07-084, P07-070
check("files without lines say what they are", { scene: "mixed", lang: "en" }, async (page) => {
  await page.evaluate("[...document.querySelectorAll('.rv-toolbar .rv-segment')][1].click()");
  await page.settle();
  const open = async (path) => {
    await page.evaluate(`harness.setState((state) => ({ ...state, openFile: { path: ${JSON.stringify(path)}, revision: "workingTree", content: harness.scene.files.get(${JSON.stringify(path)}) ?? { state: "missing" } } }))`);
    await page.settle();
    return page.evaluate("document.querySelector('.rv-file-pane').innerText.split('\\n').slice(1).filter(Boolean)");
  };
  assert.ok((await open("assets/logo.png")).includes("Binary file, not shown"));
  assert.ok((await open("src/untouched/a.ts")).includes("This file is empty"));
  assert.ok((await open("src/untouched/b.ts")).includes("Large file: showing the first 2.1 MB"));
  const gone = await open("docs/old.md");
  assert.ok(gone.includes("This file was deleted") && gone.includes("Show in Changes"), gone.join("|"));
  await page.evaluate("(harness.set({ repository: { state: 'loaded', value: { root: '/work/plain', isGitRepository: false } } }), harness.setState((state) => ({ ...state, mode: 'changes' })))");
  await page.settle();
  assert.match(await page.evaluate("document.querySelector('.rv-state').innerText"), /This folder is not a Git repository[^]*Files/);
  assert.equal(await page.evaluate("document.querySelector('.rv-git')"), null);
});

// parity: P07-067, P07-068, P07-069, P06-138, P06-163, P07-066
check("loading, failed and empty diffs each say so, with the next step", { scene: "mixed", lang: "en" }, async (page) => {
  const pane = () => page.evaluate("document.querySelector('.rv-main .rv-state').innerText");
  await page.evaluate("harness.setState(({ diff, ...state }) => state)");
  await page.settle();
  assert.match(await pane(), /Loading/);
  await page.evaluate("harness.set({ diffState: { state: 'failed', failure: 'hostUnavailable' }, commits: { state: 'failed', failure: 'gitFailed' } })");
  await page.settle();
  assert.match(await pane(), /Couldn't load changes[^]*Picky didn't answer[^]*Refresh/);
  assert.match(await page.evaluate("document.querySelector('.rv-tree-empty').textContent"), /Picky didn't answer/);
  assert.match(await page.evaluate("document.querySelector('.rv-git-error').textContent"), /Could not load changes/);
  await page.evaluate("(harness.set({ diffState: { state: 'loaded' } }), harness.setState((state) => review.receiveDiff(state, review.reviewDiff({ kind: 'uncommitted' }, []))))");
  await page.settle();
  assert.match(await pane(), /No uncommitted changes[^]*Show Whole Branch/);
  await page.click(".rv-main .rv-state .rv-text-button");
  assert.deepEqual(await page.evaluate("harness.calls.at(-1)"), ["selectScope", { kind: "branch" }, false]);
});

// parity: P06-146, P06-150, P06-154, P06-158, P06-159, P07-075, P06-148, P06-155, P06-156, P06-164
check("the tree folds, filters, opens files and keeps its edge in view", { scene: "mixed", lang: "en" }, async (page) => {
  const names = "[...document.querySelectorAll('.rv-tree-row')].map((node) => node.getAttribute('aria-label'))";
  await page.evaluate("[...document.querySelectorAll('.rv-tree-name')].find((node) => node.title === 'more').click()");
  await page.settle();
  assert.match(await page.evaluate("[...document.querySelectorAll('.rv-tree-row')].find((node) => node.getAttribute('aria-label') === 'more').innerText"), /0\/8 viewed/);
  await page.click(".rv-sidebar .rv-field input");
  await type(page, "FILE7");
  assert.deepEqual(await page.evaluate(names), ["src/more", "src/more/file7.ts"]);
  await page.evaluate("[...document.querySelectorAll('.rv-tree-name')].at(-1).click()");
  await page.settle();
  assert.equal(await page.evaluate("[...document.querySelectorAll('.rv-file-header')].find((node) => node.textContent.includes('file7.ts')).getBoundingClientRect().top - document.querySelector('.rv-scroller').getBoundingClientRect().top"), 0);
  await page.click(".rv-tree-viewed");
  assert.equal(await state(page, "state.viewed.has('src/more/file7.ts')"), true);
  await page.evaluate("(harness.set({ sidebarWidth: 200 }), document.querySelector('.rv-tree').scrollLeft = 1e6)");
  await page.settle();
  const [edge, box] = await page.evaluate("[document.querySelector('.rv-tree').getBoundingClientRect().right, document.querySelector('.rv-tree-viewed').getBoundingClientRect().right]");
  assert.ok(edge - box >= 0 && edge - box < 20);
  assert.deepEqual(await page.evaluate("[document.querySelector('.rv-tree-row').offsetHeight, document.querySelectorAll('.rv-tree-row')[1].offsetTop]"), [26, 27]);
});

// parity: P06-053, P06-059, P06-160
check("paths keep their end, tooltips have all of it, and controls light up under the pointer", { scene: "mixed", lang: "en", scale: 1.5 }, async (page) => {
  await page.evaluate("harness.set({ sidebarWidth: 640 })");
  await page.size(760, 760);
  await scrollTo(page, "src/new/name.ts");
  const [path, box] = await page.evaluate("(() => { const node = [...document.querySelectorAll('.rv-file-header .rv-path')].find((item) => item.textContent.includes('src/new')); const text = node.firstElementChild.getBoundingClientRect(); const own = node.getBoundingClientRect(); return [[Math.round(text.right - own.right), text.left < own.left], [node.scrollWidth > node.clientWidth]]; })()");
  assert.deepEqual([path, box], [[0, true], [true]]);
  await page.evaluate("[...document.querySelectorAll('.rv-file-header')].find((node) => node.textContent.includes('src/new')).querySelector('.rv-viewed').setAttribute('data-target', '')");
  await page.mouse("mouseMoved", await page.centre("[data-target]"));
  await page.settle();
  assert.deepEqual(await page.evaluate("(() => { const style = getComputedStyle(document.querySelector('[data-target]')); return [style.backgroundColor, style.borderRadius]; })()"), ["rgb(229, 231, 230)", "6px"]);
  assert.ok(await page.evaluate("[...document.querySelectorAll('.rv-tree-name')].some((node) => node.title === 'docs/old.md  +0 \u22122' && node.querySelector('.rv-status-deleted'))"));
});

// parity: P06-162
check("a cut listing says how much it shows", { scene: "mixed", lang: "en" }, async (page) => {
  await page.click(".rv-toolbar .rv-segment", { index: 1 });
  await page.evaluate("harness.set({ listing: { state: 'loaded', value: { paths: ['a.ts'], isTruncated: true } } })");
  await page.settle();
  assert.equal(await page.evaluate("(document.querySelector('.rv-tree').scrollTop = 1e6, document.querySelector('.rv-tree-cut').textContent)"), "Showing the first 50000 files");
});

// parity: P06-157, P07-076, P06-103
check("the tree follows the diff up and down, never sideways", { scene: "mixed" }, async (page) => {
  await page.evaluate("harness.set({ sidebarWidth: 200, timelineHeight: 400 })");
  await page.settle();
  await scrollTo(page, "src/more/file8.ts");
  await page.settle();
  const [row, tree, left] = await page.evaluate("[document.querySelector('.rv-tree-row[aria-selected=true]').getBoundingClientRect().toJSON(), document.querySelector('.rv-tree').getBoundingClientRect().toJSON(), document.querySelector('.rv-tree').scrollLeft]");
  assert.ok(row.top >= tree.top - 1 && row.bottom <= tree.bottom + 1);
  assert.equal(left, 0);
});

// parity: P06-132, P06-133, P06-134, P07-050, P07-051, P07-054, P06-130, P19-155
check("the timeline picks rows, stretches with its handles, and follows the arrow keys", { scene: "mixed" }, async (page) => {
  const scopes = "harness.calls.filter(([name]) => name === 'selectScope').map(([, scope, settles]) => [scope, settles])";
  await page.click(".rv-timeline-row", { index: 2 });
  assert.deepEqual(await page.evaluate(scopes), [[{ kind: "commit", hash: "aaaaaaa111" }, false]]);
  await page.mouse("mouseMoved", await page.centre(".rv-timeline-row", 3));
  await page.settle();
  await page.click(".rv-from-here", { index: 2 });
  assert.deepEqual(await page.evaluate(`${scopes}.at(-1)`), [{ kind: "branch" }, false]);
  const bottom = await page.centre(".rv-handle[data-edge=bottom]");
  await page.drag(bottom, { x: bottom.x, y: (await page.centre(".rv-timeline-row", 1)).y }, { release: false });
  assert.equal(await page.evaluate("document.querySelector('.rv-run').textContent"), "커밋 1개 + 커밋 안 된 변경");
  await page.mouse("mouseReleased", await page.centre(".rv-timeline-row", 1));
  await page.settle();
  assert.deepEqual(await page.evaluate(`${scopes}.slice(-2)`), [[{ kind: "range", from: "9d2e7f1c0ffee" }, true], [{ kind: "range", from: "9d2e7f1c0ffee" }, false]]);
  await page.click(".rv-timeline-row", { index: 1 });
  await page.key("ArrowDown", { modifiers: 8 });
  assert.deepEqual(await page.evaluate(`${scopes}.at(-1)`), [{ kind: "range", from: "aaaaaaa111", to: "9d2e7f1c0ffee" }, true]);
});

// parity: P06-136, P07-059
check("in Files the timeline shows one point in time without handles", { scene: "mixed" }, async (page) => {
  await page.click(".rv-toolbar .rv-segment", { index: 1 });
  assert.deepEqual(await page.evaluate("[document.querySelectorAll('.rv-handle').length, document.querySelectorAll('.rv-from-here').length, document.querySelectorAll('.rv-eye').length]"), [0, 0, 1]);
  await page.click(".rv-timeline-row", { index: 2 });
  assert.deepEqual(await page.evaluate("harness.calls.filter(([name]) => name === 'selectFilesRevision').at(-1)"), ["selectFilesRevision", { commit: "aaaaaaa111" }]);
  assert.equal(await state(page, "state.scope.kind"), "uncommitted");
  assert.equal(await page.evaluate("document.querySelector('.rv-timeline-row[aria-selected=true]').dataset.row"), "2");
});

// parity: P06-121, P06-122, P06-124, P06-126, P06-125
check("the branch picker opens on its search, moves with the arrows and picks with Return", { scene: "mixed" }, async (page) => {
  await page.click(".rv-branch");
  assert.equal(await page.evaluate("document.activeElement.closest('.rv-branches') !== null"), true);
  assert.equal((await page.box(".rv-branches")).width, 380);
  await page.mouse("mouseMoved", await page.centre(".rv-branch-row", 1));
  await page.settle();
  await page.click(".rv-pin", { index: 1 });
  assert.deepEqual(await page.evaluate("harness.calls.at(-1)"), ["togglePin", "feat/other"]);
  await page.evaluate("document.querySelector('.rv-branches input').focus()");
  await type(page, "branch-1");
  assert.equal(await page.evaluate("document.querySelector('.rv-branch-name b').textContent"), "branch-1");
  await page.key("ArrowDown");
  await page.key("Enter");
  assert.deepEqual(await page.evaluate("[harness.calls.at(-1), document.querySelector('.rv-branches')]"), [["selectBranch", "old/branch-10"], null]);
});

// parity: P06-060, P06-135, P06-161, P07-088, P06-143
check("right clicks offer the file and commit actions", { scene: "mixed", lang: "en" }, async (page) => {
  const menu = "[...document.querySelectorAll('.rv-menu button')].map((node) => [node.textContent, node.disabled])";
  const open = async (selector, index = 0) => {
    const point = await page.centre(selector, index);
    for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, ...point, button: "right", clickCount: 1 });
    await page.settle();
  };
  await open(".rv-timeline-row", 1);
  assert.deepEqual((await page.evaluate(menu)).map(([title]) => title), ["Show Only This Commit", "Show From This Commit to Now", "Copy Commit Hash"]);
  await page.key("Escape");
  await open(".rv-tree-row", 3);
  assert.deepEqual(await page.evaluate(menu), [["Open in Default App", true], ["Show Folder in Finder", false], ["Copy Path", false]]);
  await page.click(".rv-menu button", { index: 2 });
  assert.deepEqual(await page.evaluate("harness.calls.at(-1)"), ["fileAction", "copyPath", "docs/old.md"]);
  await open(".rv-tree-row", 0);
  assert.equal((await page.evaluate(menu)).length, 2);
});

// parity: P07-040, P07-031, P07-039, P07-041, P07-033
check("the toolbar names the place, marks new changes and wraps", { scene: "mixed", lang: "en" }, async (page) => {
  assert.equal(await page.evaluate("document.querySelector('.rv-location-title').textContent"), "shop · fix/login-tests");
  const before = await page.evaluate("topLines()");
  await page.evaluate("harness.set({ hasNewChanges: true })");
  await page.settle();
  assert.deepEqual(await page.evaluate("[document.querySelector('.rv-refresh').title, getComputedStyle(document.querySelector('.rv-refresh'), '::after').width, document.querySelector('.rv-refresh').offsetWidth]"), ["There are new changes. Refresh to show them.", "7px", 28]);
  assert.deepEqual(await page.evaluate("topLines()"), before);
  await page.click(".rv-refresh");
  assert.deepEqual(await page.evaluate("harness.calls.at(-1)"), ["refresh"]);
  assert.deepEqual(await page.evaluate("topLines()"), before);
  await page.click(".rv-toolbar .rv-segment", { index: 4 });
  assert.equal(await state(page, "state.wrapsLines"), true);
});

// parity: P07-042, P07-043, P07-044, P07-045
check("dividers drag, step with the keys and reset on a double click", { scene: "mixed" }, async (page) => {
  const divider = await page.centre(".rv-resize-x");
  await page.drag(divider, { x: divider.x + 1000, y: divider.y });
  assert.equal((await page.box(".rv-side")).width, 640);
  await page.evaluate("document.querySelector('.rv-resize-x').focus()");
  await page.key("ArrowLeft", { keyCode: 37 });
  assert.equal((await page.box(".rv-side")).width, 616);
  await page.click(".rv-resize-x", { count: 2 });
  assert.equal((await page.box(".rv-side")).width, 300);
  const lower = await page.centre(".rv-resize-y");
  await page.drag(lower, { x: lower.x, y: 0 });
  assert.equal((await page.box(".rv-git")).height, 120);
});

// parity: P07-146, P07-147, P07-149, P07-150, P07-151, P07-152, P07-153, P07-154
check("the sheet shows everything that is sent, sends with Ctrl+Return and closes", { scene: "reviewing", lang: "en" }, async (page) => {
  await page.key("Enter", { modifiers: 10 });
  assert.equal(await page.evaluate("document.querySelector('dialog').open && document.querySelector('dialog').matches(':modal')"), true);
  assert.equal((await page.box("dialog")).width, 560);
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.rv-sheet-comments strong')].map((node) => node.textContent)"), ["tests/e2e/login.spec.ts", "tests/fixtures/session.ts"]);
  await page.evaluate("Promise.all(document.querySelector('dialog').getAnimations().map((animation) => animation.finished)).then(() => true)");
  await page.click(".rv-sheet summary");
  await page.click(".rv-sheet textarea");
  await page.evaluate("document.activeElement.setSelectionRange(1e6, 1e6)");
  await page.key("Enter", { text: "\r" });
  await type(page, "Thanks");
  await page.until("the message is shown", "document.querySelector('.rv-sheet pre')");
  assert.match(await page.evaluate("document.querySelector('.rv-sheet pre').textContent"), /Thanks/);
  await page.key("Enter", { modifiers: 2 });
  assert.equal(await page.evaluate("document.querySelector('.rv-sheet textarea').disabled"), true);
  await page.until("the sheet closed", "document.querySelector('dialog') === null");
  assert.match(await page.evaluate("harness.calls.find(([name]) => name === 'send')[1]"), /Thanks$/);
  assert.deepEqual(await page.evaluate("[document.querySelectorAll('.rv-card[data-sent]').length, document.querySelector('.rv-send-status').dataset.status]"), [2, "hint"]);
});

// parity: P07-155, P06-170, P06-171, P06-172, P07-144, P07-147
check("a failed send keeps its reason, and the note reaches the page 300 ms after typing rests", { scene: "fresh", lang: "en", offline: "" }, async (page) => {
  await page.click(".rv-send-bar .rv-text-button");
  assert.equal(await page.evaluate("document.activeElement.tagName"), "TEXTAREA");
  await type(page, "Ship it");
  assert.equal(await page.evaluate("harness.calls.length"), 0);
  await page.until("the note arrived", "harness.calls.some(([name, note]) => name === 'setOverallNote' && note === 'Ship it')");
  await page.key("Enter", { modifiers: 2 });
  await page.until("the failure shows", "document.querySelector('.rv-sheet-error')");
  await page.key("Escape");
  assert.equal(await page.evaluate("document.querySelector('dialog')"), null);
  assert.equal(await page.evaluate("document.querySelector('.rv-send-status').innerText"), "Couldn't send: offline");
  await page.click(".rv-send");
  await type(page, " newer");
  await page.evaluate("harness.set({ overallNote: '' })");
  await page.settle();
  assert.match(await page.evaluate("document.querySelector('.rv-sheet textarea').value"), /newer/);
});

// parity: P06-058, P06-069, P06-071, P07-080
check("a Markdown file previews in place and its row takes the height it needs", { scene: "mixed", lang: "en" }, async (page) => {
  await scrollTo(page, "README.md");
  await page.click(".rv-preview-switch .rv-segment", { index: 1 });
  await page.until("the preview is drawn", "document.querySelector('.rv-preview-body table')");
  await page.settle();
  const [cell, row] = await page.evaluate("(() => { const node = document.querySelector('.rv-row.rv-preview'); const at = view().geometry; let index = 0; while (at.row(index).type !== 'preview') index += 1; return [node.firstElementChild.offsetHeight, at.heightOf(index)]; })()");
  assert.ok(Math.abs(cell - row) <= 1, `${cell} ${row}`);
});

// parity: P06-049, P07-097, P07-015
check("a larger font grows rows and code and keeps the line being read", { scene: "mixed" }, async (page) => {
  await scrollTo(page, "src/more/file2.ts", 8);
  const before = await page.evaluate("topLines()[0].text");
  await page.evaluate("(document.documentElement.style.setProperty('--hud-font-scale', '1.5'), harness.set({ fontScale: 1.5 }))");
  await page.settle();
  assert.deepEqual(await page.evaluate("[lineRow('compute').closest('.rv-line').offsetHeight, view().code.characterWidth]"), [27, 9]);
  assert.equal(await page.evaluate("topLines()[0].text"), before);
});

// parity: P06-050, P06-061, P06-140
check("a screen reader gets the rows in order, with what each line is", { scene: "reviewing", lang: "en", layout: "split" }, async (page) => {
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(await page.evaluate("[document.querySelector('.rv-scroller').getAttribute('aria-label'), document.querySelector('.rv-timeline').getAttribute('aria-label')]"), ["Changes", "Commit timeline"]);
  const labels = await page.evaluate("[...document.querySelectorAll('.rv-split')].map((node) => node.getAttribute('aria-label'))");
  assert.ok(labels.includes('Line 3 removed: export const SESSION_COOKIE = "sid";; Line 3 added: export const SESSION_COOKIE = "shop_sid";'), labels.join("\n"));
  const tops = await page.evaluate("[...document.querySelectorAll('.rv-section .rv-row')].map((node) => node.getBoundingClientRect().top)");
  assert.deepEqual(tops, [...tops].sort((a, b) => a - b));
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.rv-file-name')].map((node) => [node.getAttribute('aria-label'), node.getAttribute('aria-expanded')])[0]"), ["src/auth/session.ts", "false"]);
});

// parity: P06-042, P07-121, P07-122
check("colors arrive after the lines, on both sides, and move nothing", { scene: "reviewing" }, async (page) => {
  await page.until("the colors are there", "document.querySelector('.rv-viewer .rv-keyword')");
  const colored = "[...lineRow('shop_sid\"').querySelectorAll('span')].map((node) => [node.className.split(' ')[0], node.textContent])";
  assert.deepEqual((await page.evaluate(colored)).slice(0, 4), [["rv-keyword", "const"], ["rv-keyword", "await"], ["rv-function", "context"], ["rv-function", "cookies"]]);
  const widths = await page.evaluate("(() => { const node = lineRow('getByRole'); const colored = node.getBoundingClientRect().width; const range = document.createRange(); range.selectNodeContents(node); const width = range.getBoundingClientRect().width; node.textContent = node.textContent; range.selectNodeContents(node); return [width, range.getBoundingClientRect().width]; })()");
  assert.equal(widths[0], widths[1]);
  await page.evaluate("document.documentElement.dataset.theme = 'dark'");
  assert.equal(await page.evaluate("getComputedStyle(document.querySelector('.rv-viewer .rv-keyword')).color"), "rgb(255, 123, 114)");
});

// parity: P07-029
check("every recorded answer of the Host draws, in both layouts", { scene: "mixed" }, async (page) => {
  const count = await page.evaluate("review.recordedCount");
  assert.ok(count > 25);
  for (let index = 0; index < count; index += 1) {
    for (const layout of ["unified", "split"]) {
      await page.evaluate(`harness.setState((state) => ({ ...review.receiveDiff(state, review.recorded(${index})), collapsedPaths: new Set(), layout: "${layout}" }))`);
      await page.settle();
      const [files, total, drawn] = await page.evaluate("[harness.state.diff.files.map((file) => file.path), view().geometry.segments.length, document.querySelectorAll('.rv-file-header').length]");
      assert.equal(total, files.length);
      assert.ok(drawn > 0, `${index} ${layout}`);
    }
  }
});

const wanted = process.argv.slice(2);
const site = await serveHarness();
const page = await openHarness(site.origin);
let failed = 0;
try {
  for (const { name, query, run, size } of checks) {
    if (wanted.length > 0 && !wanted.some((part) => name.includes(part))) continue;
    try {
      await page.size(...size);
      await page.open(query);
      await page.evaluate(IN_PAGE);
      await run(page, site.origin);
      console.log(`ok   ${name}`);
    } catch (error) {
      failed += 1;
      console.log(`FAIL ${name}\n     ${String(error.message).split("\n").slice(0, 14).join("\n     ")}\n     ${error.stack?.split("\n").find((line) => line.includes("check.mjs")) ?? ""}`);
    }
  }
} finally {
  await page.close();
  await site.close();
}
if (failed > 0) process.exitCode = 1;
console.log(failed === 0 ? "review window: all checks passed" : `review window: ${failed} failed`);
