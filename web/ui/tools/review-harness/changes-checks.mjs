/** The Changes viewer as the reader sees it, row kind by row kind: sizes, colors, words, and what a press does and does not do. */
import assert from "node:assert/strict";

/** What `check.mjs` hands over: its helpers, and `check`, which adds one. */
export function changesChecks({ check, at, gutter, scrollTo, state, type, CODE }) {
  /** The computed color of a palette entry, such as `surface-control`. */
  const palette = (page, name) => page.evaluate(`(() => { const node = document.querySelector('.rv-window').appendChild(document.createElement('i')); node.style.color = 'var(--picky-hud-review-palette-${name})'; const { color } = getComputedStyle(node); node.remove(); return color; })()`);
  const header = (path) => `[...document.querySelectorAll('.rv-file-header')].find((node) => node.querySelector('.rv-file-name').getAttribute('aria-label') === ${JSON.stringify(path)})`;
  const section = (path) => `${header(path)}.closest('.rv-section')`;
  /** Presses a node that an expression finds. */
  const press = async (page, expression, options) => {
    const box = await page.evaluate(`(() => { const { x, y, width, height } = (${expression}).getBoundingClientRect(); return { x: x + width / 2, y: y + height / 2 }; })()`);
    await page.click(box, options);
  };
  const isOpen = async (page, path) => !(await state(page, `state.collapsedPaths.has(${JSON.stringify(path)})`));
  const shows = (page, diff) => page.evaluate(`harness.setState((state) => review.receiveDiff({ ...state, diff: undefined }, review.diffFromDocument({ kind: 'diff', oldSideCommit: 'old', files: ${JSON.stringify(diff)} }, { kind: 'uncommitted' }, 'en')))`).then(() => page.settle());
  const file = (path, hunks, more = {}) => ({ path, status: "modified", isBinary: false, isTruncated: false, isUnreadable: false, additions: 0, deletions: 0, hunks, ...more });
  const many = (count, mark = "+") => [{ header: `@@ -0,0 +1,${count} @@`, oldStart: 0, newStart: 1, lines: Array.from({ length: count }, (_, index) => `${mark}line ${index + 1}`) }];
  const comment = (id, path, line, side = "new", revision = "'workingTree'") => `{ id: '${id}', text: '${id}', excerpt: '', isSent: false, anchor: { path: '${path}', side: '${side}', startLine: ${line}, endLine: ${line}, revision: ${revision} } }`;

  // parity: P06-033
  check("files follow each other as one stream of rows with 12 points between them", { scene: "mixed", lang: "en" }, async (page) => {
    await page.evaluate(`harness.setState((state) => ({ ...state, comments: [${comment("why", "src/new/name.ts", 2)}] }))`);
    await scrollTo(page, "src/new/name.ts");
    const rows = await page.evaluate("drawn().map((row) => ({ kind: [...row.classList].at(-1), path: row.closest('.rv-section').querySelector('.rv-file-name').getAttribute('aria-label'), top: row.getBoundingClientRect().top, bottom: row.getBoundingClientRect().bottom })).sort((a, b) => a.top - b.top)");
    const [own, next] = ["src/new/name.ts", "src/app.ts"].map((path) => rows.filter((row) => row.path === path));
    assert.deepEqual(own.map(({ kind }) => kind), ["rv-fileHeader", "rv-hunk", "rv-line", "rv-line", "rv-line", "rv-comment", "rv-line"]);
    own.slice(1).forEach((row, index) => assert.equal(row.top, own[index].bottom));
    assert.equal(next[0].kind, "rv-fileHeader");
    assert.equal(next[0].top - own.at(-1).bottom, 12);
    await scrollTo(page, "yarn.lock");
    assert.ok(await page.evaluate("document.querySelector('.rv-notice-row') !== null"));
  });

  // parity: P06-035
  check("every control of a header works while it sticks", { scene: "mixed", lang: "en" }, async (page) => {
    const stick = async (path) => {
      await page.evaluate(`view().scrollTo(view().geometry.segmentTop(view().geometry.segments.findIndex((item) => item.path === '${path}')) + 40)`);
      await page.settle();
      assert.equal(await page.evaluate(`${header(path)}.getBoundingClientRect().top - document.querySelector('.rv-scroller').getBoundingClientRect().top`), 0);
    };
    await stick("README.md");
    await press(page, `${header("README.md")}.querySelectorAll('.rv-segment')[1]`);
    assert.equal(await state(page, "state.previewPaths.has('README.md')"), true);
    await stick("src/more/file2.ts");
    await press(page, `${header("src/more/file2.ts")}.querySelector('.rv-viewed')`);
    assert.equal(await state(page, "state.viewed.has('src/more/file2.ts')"), true);
    await stick("src/more/file3.ts");
    await press(page, `${header("src/more/file3.ts")}.querySelector('.rv-open')`);
    await page.until("the file is open", "harness.state.mode === 'files' && harness.state.openFile?.path === 'src/more/file3.ts'");
  }, [1180, 320]);

  // parity: P06-036
  check("a line has its old number, its new number, its marker and its code, each in its column", { scene: "mixed" }, async (page) => {
    await scrollTo(page, "src/new/name.ts");
    const rows = await page.evaluate(`[...${section("src/new/name.ts")}.querySelectorAll('.rv-line')].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((row) => [...row.children].map((node) => node.textContent))`);
    assert.deepEqual(rows, [["1", "1", "", "one"], ["2", "", "\u2212", "two"], ["", "2", "+", "TWO"], ["3", "3", "", "three"]]);
    const places = await page.evaluate(`[...${section("src/new/name.ts")}.querySelector('.rv-line').children].map((node) => { const range = document.createRange(); range.selectNodeContents(node); const [box, text] = [node.getBoundingClientRect(), range.getBoundingClientRect()]; return { left: box.left - node.parentElement.getBoundingClientRect().left, width: box.width, toTheRight: box.right - text.right }; })`);
    // Five digits of 10.5 pt SF Mono and 8.
    const column = 5 * 10.5 * 0.6181640625 + 8;
    for (const [index, { left, width, toTheRight }] of places.slice(0, 2).entries()) {
      assert.ok(Math.abs(width - column) < 0.05, `${width}`);
      assert.ok(Math.abs(left - index * column) < 0.05);
      assert.ok(Math.abs(toTheRight - 4) < 0.05);
    }
    assert.ok(Math.abs(places[3].left - (column * 2 + 4 + 16)) < 0.05);
  });

  // parity: P06-037, P06-039
  for (const layout of ["unified", "split"]) {
    check(`added lines are green, removed ones red, unchanged ones plain, and changed words stronger (${layout})`, { scene: "reviewing", layout }, async (page) => {
      await scrollTo(page, "tests/fixtures/session.ts");
      const look = await page.evaluate(`(() => {
        const cells = [...${section("tests/fixtures/session.ts")}.querySelectorAll('.rv-line, .rv-half')];
        const of = (kind) => { const cell = cells.find((node) => node.dataset.kind === kind); const { width, height } = cell.getBoundingClientRect(); return { color: getComputedStyle(cell).backgroundColor, width, height, words: [...cell.querySelectorAll('.rv-changed')].map((node) => [node.textContent, getComputedStyle(node).backgroundImage.match(/rgba?\\([^)]*\\)/g).at(-1)]) }; };
        return { addition: of('addition'), deletion: of('deletion'), context: of('context'), whole: document.querySelector('.rv-scroller').clientWidth };
      })()`);
      const colors = await Promise.all(["addition-background", "deletion-background", "addition-emphasis", "deletion-emphasis"].map((name) => palette(page, name)));
      assert.equal(new Set(colors).size, 4);
      assert.deepEqual([look.addition.color, look.deletion.color, look.context.color], [colors[0], colors[1], "rgba(0, 0, 0, 0)"]);
      // The left half ends at the middle, in whole points.
      const half = Math.floor(look.whole / 2);
      const widths = layout === "split" ? { addition: look.whole - half, deletion: half, context: half } : { addition: look.whole, deletion: look.whole, context: look.whole };
      for (const [kind, width] of Object.entries(widths)) assert.deepEqual([look[kind].width, look[kind].height], [width, 20]);
      assert.deepEqual([look.addition.words, look.deletion.words, look.context.words], [[["shop_sid", colors[2]]], [["sid", colors[3]]], []]);
    });
  }

  // parity: P06-038
  check("side by side, each half has one number, a line divides them at the middle, and a half without a line is shaded", { scene: "reviewing", layout: "split" }, async (page) => {
    await scrollTo(page, "src/auth/session.ts");
    await page.evaluate("harness.setState((state) => ({ ...state, collapsedPaths: new Set() }))");
    await page.settle();
    const rows = await page.evaluate(`[...${section("src/auth/session.ts")}.querySelectorAll('.rv-split')].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((row) => [...row.children].map((half) => [half.dataset.kind, [...half.querySelectorAll('.rv-number')].map((node) => node.textContent).join('|')]))`);
    // One removed line meets the first of two added ones; the second has nobody beside it.
    assert.deepEqual(rows.slice(3, 6), [[["deletion", "5"], ["addition", "5"]], [["empty", ""], ["addition", "6"]], [["context", "6"], ["context", "7"]]]);
    const [left, right, empty, divider, whole] = await page.evaluate("(() => { const row = document.querySelector('.rv-split:has([data-kind=empty])'); const [old, fresh] = [...row.children].map((node) => node.getBoundingClientRect()); const start = row.getBoundingClientRect().left; return [[old.left - start, old.right - start], [fresh.left - start, fresh.right - start], getComputedStyle(row.children[0]).backgroundColor, getComputedStyle(row.children[1]).boxShadow, row.getBoundingClientRect().width]; })()");
    assert.deepEqual([left, right, empty], [[0, Math.floor(whole / 2)], [Math.floor(whole / 2), whole], await palette(page, "surface-control")]);
    assert.equal(divider, `${await palette(page, "separator")} 1px 0px 0px 0px inset`);
  });

  // parity: P06-042
  check("when a hunk's colors arrive only its lines on screen are drawn again, where they are", { scene: "mixed", plain: "" }, async (page) => {
    await page.evaluate(`(() => {
      globalThis.listeners = new Set(); globalThis.ready = new Set();
      const syntax = { hunkSpans: (hunk) => ready.has(hunk.contentId) ? new Map(hunk.lines.map((_, index) => [index, [0, 5, 0]])) : undefined, fileSpans: () => undefined, onReady: (listener) => { listeners.add(listener); return () => listeners.delete(listener); } };
      harness.set({ syntax });
    })()`);
    await page.settle();
    await scrollTo(page, "src/more/file2.ts", 25);
    const colored = "[...document.querySelectorAll('.rv-line:has(.rv-keyword)')].map((row) => row.closest('.rv-section').querySelector('.rv-file-name').getAttribute('aria-label'))";
    assert.deepEqual(await page.evaluate(colored), []);
    const before = await page.evaluate("topLines()");
    await page.evaluate(`(() => {
      globalThis.touched = new Set();
      const observer = new MutationObserver((changes) => { for (const { target } of changes) { const row = (target.closest ? target : target.parentElement)?.closest('.rv-line'); if (row) touched.add(row); } });
      observer.observe(document.querySelector('.rv-content'), { childList: true, subtree: true, characterData: true });
      const id = harness.state.diff.files.find(({ path }) => path === 'src/more/file3.ts').hunks[0].contentId;
      ready.add(id);
      for (const listener of listeners) listener(id);
    })()`);
    const own = "[...document.querySelectorAll('.rv-line')].filter((row) => row.closest('.rv-section').querySelector('.rv-file-name')?.getAttribute('aria-label') === 'src/more/file3.ts')";
    // An empty line has nothing to color.
    await page.until("all its lines on screen have them", `${own}.length > 5 && ${own}.every((row) => row.querySelector('.rv-text').textContent === '' || row.querySelector('.rv-keyword'))`);
    await page.settle();
    assert.deepEqual([...new Set(await page.evaluate(colored))], ["src/more/file3.ts"]);
    assert.deepEqual(await page.evaluate("[...new Set([...touched].map((row) => row.closest('.rv-section').querySelector('.rv-file-name').getAttribute('aria-label')))]"), ["src/more/file3.ts"]);
    assert.ok(await page.evaluate(`${own}.length`) < 31, "only the lines near the view");
    assert.deepEqual(await page.evaluate("topLines()"), before);
  });

  // parity: P06-043
  check("a hunk row that hides nothing has an ellipsis and Git's whole header", { scene: "mixed" }, async (page) => {
    await page.evaluate("harness.setState((state) => ({ ...state, collapsedPaths: new Set() }))");
    await scrollTo(page, "docs/old.md");
    const row = `${section("docs/old.md")}.querySelector('.rv-hunk-row')`;
    assert.deepEqual(await page.evaluate(`(() => { const row = ${row}; const text = row.querySelector('.rv-hunk-header'); return [text.textContent, getComputedStyle(text).color, getComputedStyle(row).backgroundColor, row.querySelectorAll('button').length, row.querySelector('.rv-hidden'), row.offsetHeight]; })()`),
      ["@@ -1,2 +0,0 @@", await palette(page, "text-tertiary"), await palette(page, "surface-control"), 0, null, 23]);
    const [mark, column, code] = await page.evaluate(`(() => { const row = ${row}; const left = row.getBoundingClientRect().left; const mark = row.querySelector('.rv-ellipsis svg').getBoundingClientRect(); return [mark.left + mark.width / 2 - left, view().input.metrics.numberColumn, row.querySelector('.rv-hunk-header').getBoundingClientRect().left - left - view().input.metrics.unifiedText]; })()`);
    // `NSRect(x: numberWidth - 8, width: 16)`: around the edge between the two numbers.
    assert.ok(Math.abs(mark - column) <= 0.5, `${mark} ${column}`);
    assert.ok(Math.abs(code) < 0.05, `${code}`);
  });

  // parity: P06-044, P06-046
  check("a folded large or generated file says why and unfolds from anywhere on its row; a binary one offers nothing", { scene: "mixed", lang: "en" }, async (page) => {
    await shows(page, [file("big.ts", many(801), { status: "added" }), file("go.sum", many(1), { status: "added" }), file("logo.png", [], { isBinary: true }), file("plain.ts", many(3), { status: "added" })]);
    const notice = (path) => page.evaluate(`(() => { const row = ${section(path)}.querySelector('.rv-notice-row'); return row && [row.querySelector('.rv-notice-text').textContent, row.querySelector('button')?.textContent ?? null]; })()`);
    assert.deepEqual(await notice("big.ts"), ["Large diff collapsed  \u00b7  801 lines changed", "Expand"]);
    assert.deepEqual(await notice("go.sum"), ["Generated file collapsed  \u00b7  1 line changed", "Expand"]);
    assert.deepEqual(await notice("logo.png"), ["Binary file, contents not shown", null]);
    const folded = (path) => page.evaluate(`[${header(path)}.querySelector('.rv-file-name').getAttribute('aria-expanded'), ${header(path)}.querySelector('.rv-chevron use, .rv-chevron path') !== null]`);
    assert.deepEqual([await folded("logo.png"), await folded("plain.ts")], [["false", true], ["true", true]]);
    const chevron = (path) => page.evaluate(`${header(path)}.querySelector('.rv-chevron').innerHTML`);
    assert.equal(await chevron("logo.png"), await chevron("big.ts"));
    assert.notEqual(await chevron("logo.png"), await chevron("plain.ts"));
    const height = await page.evaluate("view().geometry.height");
    await press(page, `${section("logo.png")}.querySelector('.rv-notice-row')`);
    assert.equal(await page.evaluate("view().geometry.height"), height);
    // The words of the row, not its button.
    await press(page, `${section("go.sum")}.querySelector('.rv-notice-text')`);
    assert.deepEqual([await isOpen(page, "go.sum"), await notice("go.sum")], [true, null]);
    await press(page, `${section("big.ts")}.querySelector('.rv-expand-file')`);
    assert.deepEqual([await isOpen(page, "big.ts"), await notice("big.ts")], [true, null]);
    // One the reader folds has its header and nothing else.
    await scrollTo(page, "plain.ts");
    await press(page, `${header("plain.ts")}.querySelector('.rv-path')`);
    assert.deepEqual(await page.evaluate("(() => { const { segments } = harness.viewport.geometry; return segments.find(({ path }) => path === 'plain.ts').rows.map(({ type }) => type); })()"), ["fileHeader", "gap"]);
  });

  // parity: P06-051
  check("a header has its parts in the Mac's order, with the Mac's room between them", { scene: "mixed", lang: "en" }, async (page) => {
    const hunks = [{ header: "@@ -1,1 +1,2 @@", oldStart: 1, newStart: 1, lines: ["-a", "+b", "+c"] }];
    await shows(page, [file("dist/guide.md", hunks), file("plain.ts", hunks)]);
    await page.evaluate(`harness.setState((state) => ({ ...state, collapsedPaths: new Set(), comments: [${comment("one", "dist/guide.md", 1)}] }))`);
    await page.settle();
    const parts = (path) => page.evaluate(`(() => {
      const header = ${header(path)};
      const named = { chevron: '.rv-chevron', status: '.rv-status', path: '.rv-path', generated: '.rv-generated', comments: '.rv-comment-count', counts: '.rv-counts', preview: '.rv-preview-switch', open: '.rv-open', viewed: '.rv-viewed' };
      const { right } = header.getBoundingClientRect();
      return Object.entries(named).flatMap(([name, selector]) => { const node = header.querySelector(selector); if (!node) return []; const box = node.getBoundingClientRect(); return [{ name, left: box.left, right: box.right, toEdge: right - box.right, text: node.textContent }]; }).sort((a, b) => a.left - b.left);
    })()`);
    const all = await parts("dist/guide.md");
    assert.deepEqual(all.map(({ name }) => name), ["chevron", "status", "path", "generated", "comments", "counts", "preview", "open", "viewed"]);
    assert.deepEqual(all.slice(3).map(({ text }) => text), ["Generated", "1", "+2 \u22121", "CodePreview", "", "Viewed"]);
    const between = (list, from) => { const index = list.findIndex(({ name }) => name === from); return Math.round((list[index + 1].left - list[index].right) * 100) / 100; };
    assert.deepEqual(["generated", "comments", "counts", "preview", "open"].map((name) => between(all, name)), [12, 12, 12, 8, 8]);
    assert.equal(all.at(-1).toEdge, 12);
    const plain = await parts("plain.ts");
    assert.deepEqual(plain.map(({ name }) => name), ["chevron", "status", "path", "counts", "open", "viewed"]);
    assert.equal(between(plain, "counts"), 8);
  });

  // parity: P06-052
  check("the four kinds of change have their own mark and color", { scene: "mixed", lang: "en" }, async (page) => {
    const one = many(1);
    await shows(page, ["added", "deleted", "modified", "renamed"].map((status) => file(`${status}.ts`, one, { status, ...(status === "renamed" ? { previousPath: "before.ts" } : {}) })));
    const look = Object.fromEntries(await Promise.all(["added", "deleted", "modified", "renamed"].map(async (status) => [status, await page.evaluate(`(() => { const node = ${header(`${status}.ts`)}.querySelector('.rv-status'); const svg = node.querySelector('svg'); return { color: getComputedStyle(svg).color, label: (node.querySelector('[aria-label]') ?? node).getAttribute('aria-label'), symbol: svg.innerHTML, size: svg.getBoundingClientRect().width }; })()`)])));
    assert.deepEqual(Object.fromEntries(Object.entries(look).map(([status, { color, label, size }]) => [status, [color, label, size]])), {
      added: [await palette(page, "success-text"), "Added", 14], deleted: [await palette(page, "destructive-text"), "Deleted", 14], modified: [await palette(page, "warning-text"), "Modified", 14], renamed: [await palette(page, "info-text"), "Renamed", 14],
    });
    // The same symbols as the tree's, whose names the Mac has: plus, minus, plus-minus and arrow in a circle.
    const drawn = await page.evaluate("Object.fromEntries(Object.entries(review.STATUS_SYMBOLS).map(([status, name]) => [status, [name, review.symbol(name)]]))");
    assert.deepEqual(Object.fromEntries(Object.entries(drawn).map(([status, [name]]) => [status, name])), { added: "plus.circle", deleted: "minus.circle", renamed: "arrow.right.circle", modified: "plusminus.circle" });
    for (const [status, [, markup]] of Object.entries(drawn)) assert.equal(look[status].symbol, markup, status);
  });

  // parity: P06-053
  check("a path is semibold code, cut at its front, and a rename shows both names", { scene: "mixed", lang: "en" }, async (page) => {
    await scrollTo(page, "src/new/name.ts");
    const name = `${header("src/new/name.ts")}.querySelector('.rv-file-name')`;
    assert.deepEqual(await page.evaluate(`[${name}.querySelector('.rv-path').textContent, ${name}.title]`), ["src/old/name.ts \u2192 src/new/name.ts", "src/old/name.ts \u2192 src/new/name.ts"]);
    const font = await page.evaluate(`(() => { const { fontWeight, fontFamily, fontSize, textOverflow, direction } = getComputedStyle(${name}.querySelector('.rv-path')); return [fontWeight, fontFamily === getComputedStyle(lineRow('TWO')).fontFamily, fontSize, textOverflow, direction]; })()`);
    assert.deepEqual(font, ["600", true, "12px", "ellipsis", "rtl"]);
    assert.equal(await page.evaluate("document.querySelector('.rv-file-name[aria-label=\"src/app.ts\"]').title"), "src/app.ts");
    // The end of a long one is at the end of its box, and its front runs out of it.
    const long = `${"folder/".repeat(24)}name.ts`;
    await shows(page, [file(long, many(1))]);
    const [atEnd, isCut] = await page.evaluate(`(() => { const path = ${header(long)}.querySelector('.rv-path'); const [box, text] = [path.getBoundingClientRect(), path.firstElementChild.getBoundingClientRect()]; return [Math.abs(text.right - box.right) < 1, text.left < box.left]; })()`);
    assert.deepEqual([atEnd, isCut], [true, true]);
    assert.equal(await page.evaluate(`${header(long)}.querySelector('.rv-file-name').title`), long);
  });

  // parity: P06-054
  check("a press anywhere on a header folds and unfolds; one on its controls does not", { scene: "mixed", lang: "en" }, async (page) => {
    await scrollTo(page, "README.md");
    for (const part of [".rv-counts", ".rv-chevron", ".rv-path", ".rv-status"]) {
      await press(page, `${header("README.md")}.querySelector('${part}')`);
      assert.equal(await isOpen(page, "README.md"), false, part);
      await press(page, `${header("README.md")}.querySelector('${part}')`);
      assert.equal(await isOpen(page, "README.md"), true, part);
    }
    const [code, preview] = [0, 1].map((index) => `${header("README.md")}.querySelectorAll('.rv-segment')[${index}]`);
    for (const control of [preview, code, code]) {
      await press(page, control);
      assert.equal(await isOpen(page, "README.md"), true);
    }
    assert.equal(await state(page, "state.previewPaths.size"), 0);
    await press(page, `${header("README.md")}.querySelector('.rv-open')`);
    assert.equal(await isOpen(page, "README.md"), true);
  });

  // parity: P06-055
  check("Viewed fills its box, dims the path, folds the file and counts it, and takes all of it back", { scene: "mixed", lang: "en" }, async (page) => {
    await scrollTo(page, "src/app.ts");
    const look = () => page.evaluate(`(() => { const header = ${header("src/app.ts")}; const box = header.querySelector('.rv-checkbox'); const { width, height, borderRadius, backgroundColor, boxShadow } = getComputedStyle(box); return { box: [width, height, borderRadius], fill: backgroundColor, line: boxShadow, check: box.querySelector('svg') !== null, path: getComputedStyle(header.querySelector('.rv-path')).color, pressed: header.querySelector('.rv-viewed').getAttribute('aria-pressed'), progress: document.querySelector('.rv-sidebar > header span').textContent, bar: document.querySelector('.rv-progress > div').style.width }; })()`);
    const [fill, line, dim, bright] = [await palette(page, "success-fill"), await palette(page, "separator-strong"), await palette(page, "text-tertiary"), await palette(page, "text-primary")];
    const before = await look();
    assert.deepEqual(before, { box: ["14px", "14px", "3.5px"], fill: "rgba(0, 0, 0, 0)", line: `${line} 0px 0px 0px 1px inset`, check: false, path: bright, pressed: "false", progress: "0/16 viewed", bar: "0%" });
    await press(page, `${header("src/app.ts")}.querySelector('.rv-viewed')`);
    assert.deepEqual(await look(), { box: before.box, fill, line: "none", check: true, path: dim, pressed: "true", progress: "1/16 viewed", bar: "6.25%" });
    assert.equal(await isOpen(page, "src/app.ts"), false);
    await press(page, `${header("src/app.ts")}.querySelector('.rv-viewed')`);
    assert.deepEqual([await look(), await isOpen(page, "src/app.ts")], [before, true]);
  });

  // parity: P06-057, P06-058
  check("only files with a new side to read have the document button, and only readable Markdown the switch", { scene: "mixed", lang: "en" }, async (page) => {
    const one = many(1);
    await shows(page, [file("a.md", one), file("b.ts", one), file("c.md", one, { status: "deleted" }), file("d.md", [], { isBinary: true }), file("e.md", [], { isUnreadable: true })]);
    const controls = await page.evaluate("Object.fromEntries([...document.querySelectorAll('.rv-file-header')].map((node) => [node.querySelector('.rv-file-name').getAttribute('aria-label'), [node.querySelector('.rv-open') !== null, [...node.querySelectorAll('.rv-preview-switch button')].map((button) => button.textContent).join(' / ')]]))");
    assert.deepEqual(controls, { "a.md": [true, "Code / Preview"], "b.ts": [true, ""], "c.md": [false, ""], "d.md": [false, ""], "e.md": [true, ""] });
    await press(page, `${header("b.ts")}.querySelector('.rv-open')`);
    assert.deepEqual(await state(page, "[state.mode, state.openFile.path]"), ["files", "b.ts"]);
  });

  // parity: P06-060
  check("a right click on a header offers to open, to show and to copy the path of its file", { scene: "mixed", lang: "en" }, async (page) => {
    const open = async (path) => {
      await scrollTo(page, path);
      const { x, y } = await page.evaluate(`${header(path)}.querySelector('.rv-counts').getBoundingClientRect().toJSON()`);
      for (const kind of ["mousePressed", "mouseReleased"]) await page.mouse(kind, { x: x + 4, y: y + 4 }, { button: "right" });
      await page.settle();
      return page.evaluate("[...document.querySelector('.rv-menu').children].map((node) => (node.tagName === 'HR' ? '-' : node.textContent + (node.disabled ? ' (off)' : '')))");
    };
    assert.deepEqual(await open("src/app.ts"), ["Open in Default App", "Show in Finder", "-", "Copy Path"]);
    assert.equal(await isOpen(page, "src/app.ts"), true);
    for (const [index, action] of ["openInDefaultApp", "revealInFinder", "copyPath"].entries()) {
      if (index > 0) await open("src/app.ts");
      await page.click(".rv-menu button", { index });
      assert.deepEqual(await page.evaluate("harness.calls.at(-1)"), ["fileAction", action, "src/app.ts"]);
    }
    assert.deepEqual(await open("docs/old.md"), ["Open in Default App (off)", "Show Folder in Finder", "-", "Copy Path"]);
  });

  // parity: P06-061
  check("a header is a button named by its path that says whether it is folded, with the switch beside it", { scene: "mixed", lang: "en" }, async (page) => {
    await scrollTo(page, "README.md");
    const { nodes } = await page.send("Accessibility.getFullAXTree");
    const named = (role, name) => nodes.filter((node) => node.role?.value === role && node.name?.value === name).map((node) => Object.fromEntries((node.properties ?? []).map(({ name: property, value }) => [property, value.value])));
    // One is the file's own, the header's; the tree's row of the same name folds nothing.
    assert.deepEqual(named("button", "README.md").map(({ expanded }) => expanded).filter((expanded) => expanded !== undefined), [true]);
    assert.deepEqual([named("button", "Code")[0]?.pressed, named("button", "Preview")[0]?.pressed], ["true", "false"]);
    await press(page, `${header("README.md")}.querySelector('.rv-file-name')`);
    assert.equal(await page.evaluate(`${header("README.md")}.querySelector('.rv-file-name').getAttribute('aria-expanded')`), "false");
    await page.evaluate(`[...${header("README.md")}.querySelectorAll('button')].find((node) => node.getAttribute('aria-label') === 'Preview').click()`);
    await page.settle();
    assert.equal(await state(page, "state.previewPaths.has('README.md')"), true);
  });

  // parity: P06-062
  check("lines the diff leaves out are counted beside their buttons, before the function they are in", { scene: "mixed", lang: "en" }, async (page) => {
    await scrollTo(page, "src/app.ts");
    const rows = await page.evaluate(`[...${section("src/app.ts")}.querySelectorAll('.rv-hunk-row')].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((row) => { const left = row.getBoundingClientRect().left; const inGutter = [...row.querySelectorAll('button')].every((node) => node.getBoundingClientRect().right - left <= view().input.metrics.numberColumn * 2); return [[...row.querySelectorAll('.rv-hidden, .rv-hunk-header')].map((node) => node.textContent), [...row.querySelectorAll('button')].map((node) => node.title), inGutter, Math.round(row.querySelector('.rv-hidden').getBoundingClientRect().left - left - view().input.metrics.unifiedText)]; })`);
    assert.deepEqual(rows.slice(0, 2), [
      [["26 hidden lines", "function run() {"], ["Show 20 lines above"], true, 0],
      [["43 hidden lines", "function tail() {"], ["Show 20 lines below", "Show 20 lines above"], true, 0],
    ]);
  });

  // parity: P06-064
  check("revealed lines are lines like any other: selected, found, commented on and colored", { scene: "mixed", lang: "en" }, async (page) => {
    await scrollTo(page, "src/app.ts");
    await press(page, `[...${section("src/app.ts")}.querySelectorAll('.rv-expand')].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0]`);
    await page.until("the lines are there", "harness.state.revealed.size === 1");
    await page.settle();
    await scrollTo(page, "src/app.ts", 8);
    const kind = "(() => { const row = lineRow('const app10 = ').closest('.rv-line'); return [row.dataset.kind, [...row.querySelectorAll('.rv-number')].map((node) => node.textContent)]; })()";
    assert.deepEqual(await page.evaluate(kind), ["context", ["10", "10"]]);
    await page.until("their colors", "lineRow('const app10 = ').querySelector('.rv-keyword')?.textContent === 'const'");
    await page.click(await at(page, "const app10 = ", { dx: CODE * 7 }), { count: 2 });
    assert.equal(await page.copy(), "app10");
    await page.key("f", { modifiers: 2 });
    await page.until("it is found", "document.querySelector('.rv-find-count').textContent.startsWith('1 / ') && document.querySelector('.rv-current')?.textContent === 'app10'");
    await page.key("Escape");
    await page.click(await gutter(page, "const app11 = "));
    await type(page, "here");
    await page.key("Enter", { modifiers: 2 });
    assert.deepEqual(await state(page, "state.comments.map(({ anchor }) => [anchor.path, anchor.side, anchor.startLine, anchor.endLine])"), [["src/app.ts", "new", 11, 11]]);
    assert.equal(await page.evaluate("document.querySelector('.rv-viewer .rv-row.rv-comment').getBoundingClientRect().top - lineRow('const app11 = ').closest('.rv-line').getBoundingClientRect().bottom"), 0);
  });

  // parity: P06-069, P06-070, P07-080
  check("a preview takes the place of the lines, says what it is, and says so while it loads and when it cannot be read", { scene: "mixed", lang: "en" }, async (page) => {
    await scrollTo(page, "README.md");
    const body = () => page.evaluate(`${section("README.md")}.querySelector('.rv-preview-body')?.innerText.trim()`);
    const lines = () => page.evaluate(`${section("README.md")}.querySelectorAll('.rv-line, .rv-hunk-row').length`);
    assert.ok(await lines() > 0);
    await press(page, `${header("README.md")}.querySelectorAll('.rv-segment')[1]`);
    await page.until("the whole file is drawn", `${section("README.md")}.querySelector('.rv-preview-body table')`);
    assert.deepEqual([await lines(), await page.evaluate(`${section("README.md")}.querySelector('.rv-preview-notice').innerText.trim()`)], [0, "Shows the whole file after the change. Comment on lines in the code view."]);
    assert.deepEqual(await page.evaluate(`(() => { const body = ${section("README.md")}.querySelector('.rv-preview-body'); return [body.querySelector('h1').innerText, body.querySelector('strong').innerText]; })()`), ["Title", "bold"]);
    for (const [side, words, spinners] of [["loading", "Loading preview\u2026", 1], ["unavailable", "Couldn't show a preview. Refresh to read the file again.", 0]]) {
      await page.evaluate(`harness.setState((state) => ({ ...state, newSides: new Map([['README.md', { state: '${side}' }]]) }))`);
      await page.settle();
      assert.deepEqual([await body(), await page.evaluate("document.querySelectorAll('.rv-preview-body .rv-spinner').length"), await lines()], [words, spinners, 0]);
    }
  });

  // parity: P06-070
  check("a preview that was switched on in Files is read for Changes as well", { scene: "mixed", lang: "en" }, async (page) => {
    await scrollTo(page, "README.md");
    await press(page, `${header("README.md")}.querySelector('.rv-open')`);
    await page.until("the file is open", "document.querySelector('.rv-open-file .rv-segments')");
    await page.click(".rv-open-file .rv-segment", { index: 1 });
    await page.until("its preview", "document.querySelector('.rv-file-preview table')");
    await page.click(".rv-open-file .rv-text-button");
    await page.until("the same preview in the diff", "harness.state.mode === 'changes' && document.querySelector('.rv-row.rv-preview table')");
    assert.deepEqual(await page.evaluate("harness.calls.filter(([name]) => name === 'readNewSide')"), [["readNewSide", "README.md"]]);
  });

  // parity: P06-072
  check("the pointer turns the marker of its line into a round blue plus, on its own half only", { scene: "reviewing", layout: "split" }, async (page) => {
    await scrollTo(page, "tests/fixtures/session.ts");
    const marks = () => page.evaluate("[...document.querySelectorAll('.rv-half, .rv-line')].filter((node) => getComputedStyle(node.querySelector('.rv-marker'), '::before').content !== 'none').map((node) => [node.dataset.kind, node.classList.contains('rv-old') ? 'old' : 'new'])");
    const box = await page.evaluate(`(() => { const rows = [...document.querySelectorAll('.rv-split')].filter((node) => node.textContent.includes('shop_sid') && node.closest('.rv-section').textContent.includes('signedInCookie')); const { x, y, width } = rows[0].getBoundingClientRect(); return { x, y, width }; })()`);
    await page.mouse("mouseMoved", { x: box.x + box.width / 2 + 200, y: box.y + 10 });
    await page.settle();
    assert.deepEqual(await marks(), [["addition", "new"]]);
    const look = await page.evaluate("(() => { const marker = [...document.querySelectorAll('.rv-half:hover .rv-marker')][0]; const { width, height, borderRadius, backgroundColor } = getComputedStyle(marker, '::before'); return [width, height, borderRadius, backgroundColor, getComputedStyle(marker).fontSize]; })()");
    // The + of the added line gives way: its own letter has no size left.
    assert.deepEqual(look, ["16px", "16px", "50%", await palette(page, "accent"), "0px"]);
    await page.mouse("mouseMoved", { x: box.x + 200, y: box.y + 10 });
    await page.settle();
    assert.deepEqual(await marks(), [["deletion", "old"]]);
    await page.mouse("mouseMoved", { x: 100, y: 10 });
    await page.settle();
    assert.deepEqual(await marks(), []);
    await page.evaluate("harness.setState((state) => ({ ...state, layout: 'unified' }))");
    await page.settle();
    await page.mouse("mouseMoved", await at(page, "createSession", { dx: 60 }));
    await page.settle();
    assert.equal((await marks()).length, 1);
  });

  // parity: P06-073
  check("a drag in the gutter that runs into the next file keeps to the first", { scene: "mixed" }, async (page) => {
    await scrollTo(page, "src/more/file1.ts", 27);
    await page.drag(await gutter(page, "const more029 = "), await gutter(page, "const more13 = "));
    assert.deepEqual(await state(page, "[state.draft.anchor.path, state.draft.anchor.startLine, state.draft.anchor.endLine]"), ["src/more/file1.ts", 28, 29]);
    assert.equal(await page.evaluate("document.querySelector('.rv-draft-slot').getBoundingClientRect().top - lineRow('const more030 = ').closest('.rv-line').getBoundingClientRect().bottom"), 0);
  });

  // parity: P06-074, P06-078
  check("side by side the half a drag begins in decides what is commented on and highlighted", { scene: "reviewing", layout: "split" }, async (page) => {
    await scrollTo(page, "tests/e2e/login.spec.ts");
    const picked = () => page.evaluate("[...document.querySelectorAll('.rv-viewer [data-picked]')].map((node) => [node.classList.contains('rv-old') ? 'old' : 'new', node.querySelector('.rv-number').textContent]).sort((a, b) => a[1] - b[1])");
    const cookie = "const cookie = ";
    await page.drag(await gutter(page, cookie, "old"), { ...(await gutter(page, "expect(cookie", "new")) });
    assert.deepEqual(await state(page, "[state.draft.anchor.side, state.draft.anchor.startLine, state.draft.anchor.endLine, state.draft.anchor.revision]"), ["old", 20, 21, { commit: "9d2e7f1c0ffee" }]);
    assert.deepEqual(await picked(), [["old", "20"], ["old", "21"]]);
    const [image, size, repeat, width] = await page.evaluate("(() => { const node = document.querySelector('.rv-viewer [data-picked]'); const { backgroundImage, backgroundSize, backgroundRepeat } = getComputedStyle(node); return [backgroundImage, backgroundSize, backgroundRepeat, node.getBoundingClientRect().width === Math.floor(document.querySelector('.rv-scroller').clientWidth / 2)]; })()");
    const [accent, subtle] = [await palette(page, "accent"), await palette(page, "accent-subtle")];
    assert.deepEqual([image, size, repeat, width], [`linear-gradient(${accent}, ${accent}), linear-gradient(${subtle}, ${subtle})`, "3px 100%, auto", "no-repeat", true]);
    await page.key("Escape");
    assert.deepEqual([await state(page, "state.draft"), await picked()], [undefined, []]);
    await page.click(await gutter(page, cookie, "new"));
    assert.deepEqual([await state(page, "[state.draft.anchor.side, state.draft.anchor.startLine]"), await picked()], [["new", 20], [["new", "20"]]]);
  });

  // parity: P06-076
  check("selected text ends with another layout and with another content, and not with a comment", { scene: "mixed" }, async (page) => {
    const select = async () => {
      await scrollTo(page, "src/more/file1.ts", 1);
      await page.drag(await at(page, "more02 = ", { dx: CODE * 6 + 1 }), await at(page, "more02 = ", { dx: CODE * 12 + 1 }));
      assert.equal(await page.copy(), "more02");
    };
    const selected = () => page.evaluate("document.querySelectorAll('.rv-selected').length");
    await select();
    await page.evaluate(`harness.setState((state) => ({ ...state, comments: [${comment("above", "src/more/file1.ts", 1)}] }))`);
    await page.settle();
    assert.deepEqual([await page.copy(), await page.evaluate("document.querySelector('.rv-selected').closest('.rv-line').textContent.includes('more02')")], ["more02", true]);
    for (const layout of ["split", "unified"]) {
      await page.evaluate(`harness.setState((state) => ({ ...state, layout: '${layout}' }))`);
      await page.settle();
      assert.deepEqual([await selected(), await page.copy()], [0, "(nothing copied)"], layout);
    }
    await select();
    await page.evaluate("harness.setState((state) => review.receiveDiff(state, review.reviewDiff({ kind: 'uncommitted' }, state.diff.files.filter(({ path }) => path !== 'yarn.lock'))))");
    await page.settle();
    assert.deepEqual([await selected(), await page.copy()], [0, "(nothing copied)"]);
  });

  // parity: P06-077
  check("a line's layers lie over each other in the Mac's order, and the selection pales without the keyboard", { scene: "fresh", plain: "" }, async (page) => {
    await scrollTo(page, "tests/fixtures/session.ts");
    await page.key("f", { modifiers: 2 });
    await type(page, "shop_sid");
    await page.until("the match is shown", "document.querySelector('.rv-current')");
    await scrollTo(page, "tests/fixtures/session.ts");
    await page.evaluate("document.querySelector('.rv-scroller').focus()");
    const text = 'export const SESSION_COOKIE = "shop_sid"';
    const point = await page.evaluate(`(() => { const { x, y } = [...document.querySelectorAll('.rv-line[data-kind=addition] .rv-text')].find((node) => node.closest('.rv-section').textContent.includes('signedInCookie')).getBoundingClientRect(); return { x: x + 1, y: y + 10 }; })()`);
    // From the start of the line to the start of the next one: the line break is selected too.
    await page.drag(point, { x: point.x, y: point.y + 20 });
    assert.equal(await page.copy(), `${text};\n`);
    const layers = await page.evaluate(`(() => {
      const row = document.querySelector('.rv-line:has(.rv-break)');
      const word = [...row.querySelectorAll('.rv-changed')].find((node) => node.textContent === 'shop_sid');
      const sliver = row.querySelector('.rv-break');
      return { classes: word.className.trim().split(/\\s+/), images: getComputedStyle(word).backgroundImage.match(/linear-gradient\\((?:[^()]|\\([^()]*\\))*\\)/g).length, tint: getComputedStyle(row).backgroundColor, last: sliver === row.querySelector('.rv-text').lastChild, sliver: sliver.getBoundingClientRect().width, size: parseFloat(getComputedStyle(sliver).fontSize) };
    })()`);
    // The first image of a background is its top one: selection, current match, match, changed word, over the row's own tint.
    assert.deepEqual(["rv-changed", "rv-match", "rv-selected"].filter((name) => !layers.classes.includes(name)), []);
    assert.deepEqual([layers.images, layers.tint, layers.last], [4, await palette(page, "addition-background"), true]);
    assert.equal(layers.sliver, layers.size / 4);
    const colorsOf = (name) => page.evaluate(`(() => { const node = document.querySelector('.rv-text').appendChild(document.createElement('span')); node.className = 'rv-layer ${name}'; const images = getComputedStyle(node).backgroundImage.match(/(?:rgba?|color)\\([^)]*\\)/g); node.remove(); return images.filter((_, index) => index % 2 === 0).map((color) => !/, 0\\)$|\\/ 0\\)$/.test(color)); })()`);
    assert.deepEqual(await Promise.all(["rv-selected", "rv-match rv-current", "rv-match"].map(colorsOf)), [[true, false, false, false], [false, true, false, false], [false, false, true, false]]);
    const selection = () => page.evaluate("getComputedStyle(document.querySelector('.rv-selected')).backgroundImage.split('linear-gradient')[1]");
    const focused = await selection();
    await page.evaluate("document.querySelector('.rv-sidebar input').focus()");
    await page.settle();
    const resting = await selection();
    const reference = (color) => page.evaluate(`(() => { const node = document.querySelector('.rv-window').appendChild(document.createElement('i')); node.style.color = '${color}'; const { color } = getComputedStyle(node); node.remove(); return color; })()`);
    assert.ok(focused.includes(await reference("color-mix(in srgb, Highlight 45%, transparent)")), focused);
    assert.ok(resting.includes(await reference("color-mix(in srgb, GrayText 30%, transparent)")), resting);
  });

  // parity: P06-084
  check("Shift+C is no comment, Return is, and Escape first ends the selection and then the editor", { scene: "mixed" }, async (page) => {
    await scrollTo(page, "src/more/file1.ts", 1);
    const select = async () => page.drag(await at(page, "more02 = ", { dx: 1 }), await at(page, "more02 = ", { dx: CODE * 9 }));
    await select();
    await page.key("C", { text: "C", modifiers: 8 });
    assert.deepEqual([await state(page, "state.draft"), await page.evaluate("document.querySelectorAll('.rv-selected').length > 0")], [undefined, true]);
    await page.key("Escape");
    assert.equal(await page.evaluate("document.querySelectorAll('.rv-selected').length"), 0);
    // With nothing selected neither key does anything.
    await page.key("c", { text: "c" });
    await page.key("Enter");
    assert.equal(await state(page, "state.draft"), undefined);
    await select();
    await page.key("Enter");
    assert.equal(await state(page, "state.draft.anchor.startLine"), 2);
    await page.evaluate("document.querySelector('.rv-scroller').focus()");
    await select();
    await page.key("Escape");
    assert.deepEqual([await state(page, "state.draft !== undefined"), await page.evaluate("document.querySelectorAll('.rv-selected').length")], [true, 0]);
    await page.key("Escape");
    assert.equal(await state(page, "state.draft"), undefined);
  });
}
