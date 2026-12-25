/** The window around the viewers: what its bars say, what its controls look like and do, and where another pick or file lands. */
import assert from "node:assert/strict";

/** What `check.mjs` hands over: its helpers, and `check`, which adds one. */
export function windowChecks({ check, scrollTo, state }) {
  const palette = (page, name) => page.evaluate(`(() => { const node = document.querySelector('.rv-window').appendChild(document.createElement('i')); node.style.color = 'var(--picky-hud-review-palette-${name})'; const { color } = getComputedStyle(node); node.remove(); return color; })()`);
  const REPOSITORY = { root: "/work/shop", isGitRepository: true, branchName: "fix/login-tests", baseRef: "origin/main", baseCommit: "base" };
  const [CHANGES, FILES] = [0, 1];
  const mode = async (page, index) => { await page.click(".rv-toolbar .rv-segment", { index }); };
  const location = (page) => page.evaluate("[...document.querySelectorAll('.rv-toolbar .rv-location > *')].map((node) => node.textContent)");
  const set = async (page, props) => { await page.evaluate(`harness.set(${props})`); await page.settle(); };
  const setState = async (page, change) => { await page.evaluate(`harness.setState((state) => (${change}))`); await page.settle(); };
  const current = (page) => page.evaluate("document.querySelector('.rv-tree-row[aria-selected=true]')?.getAttribute('aria-label') ?? null");
  const commit = (hash, isInBase = false) => ({ hash, shortHash: hash.slice(0, 7), subject: `Commit ${hash}`, author: "Kim", date: Math.floor(Date.now() / 1000) - 7_300, isInBase, filesChanged: 1, additions: 12, deletions: 3 });
  const commits = (list) => `{ commits: { state: 'loaded', value: ${JSON.stringify(list)} } }`;
  const rows = (page) => page.evaluate("[...document.querySelectorAll('.rv-timeline-title')].map((node) => node.textContent)");
  const end = (page) => page.evaluate("document.querySelector('.rv-timeline-end')?.textContent ?? null");
  const picked = (page) => page.evaluate("[...document.querySelectorAll('.rv-timeline-row')].flatMap((node) => (node.hasAttribute('data-picked') && node.getAttribute('aria-selected') === 'true' ? [Number(node.dataset.row)] : []))");
  const pane = (page) => page.evaluate("(() => { const node = document.querySelector('.rv-main .rv-state'); return node && { title: node.querySelector('strong')?.textContent, detail: node.querySelector('p')?.textContent ?? null, action: node.querySelector('button')?.textContent ?? null, symbol: node.querySelector('.rv-state-icon svg')?.innerHTML }; })()");
  /** The icon at the size the empty states draw it. */
  const symbol = (page, name) => page.evaluate(`review.symbol('${name}', 20)`);

  // parity: P07-033
  check("the toolbar's first line is the folder and the branch, and before that what is known", { scene: "mixed", lang: "en" }, async (page) => {
    assert.equal((await location(page))[0], "shop \u00b7 fix/login-tests");
    await set(page, "{ viewedBranch: 'feat/other' }");
    assert.equal((await location(page))[0], "shop \u00b7 feat/other");
    await set(page, "{ viewedBranch: undefined, repository: { state: 'loading' }, cwd: '/work/market' }");
    assert.equal((await location(page))[0], "market");
    await set(page, "{ cwd: undefined }");
    assert.equal((await location(page))[0], "Fix login");
    const long = `${"a".repeat(80)}-the-end`;
    await set(page, `{ repository: { state: 'loaded', value: { ...${JSON.stringify(REPOSITORY)}, branchName: '${long}' } } }`);
    await page.size(760, 760);
    await page.settle();
    const [height, whole, front, tail] = await page.evaluate("(() => { const node = document.querySelector('.rv-location-title'); const [front, tail] = node.children; return [node.getBoundingClientRect().height, node.textContent, front.scrollWidth > front.clientWidth && getComputedStyle(front).textOverflow === 'ellipsis', tail.scrollWidth <= tail.clientWidth && tail.textContent]; })()");
    assert.deepEqual([height, whole, front, tail], [16, `shop \u00b7 ${long}`, true, long.slice(-12)]);
  });

  // parity: P07-034
  check("the toolbar's second line says what is compared, or which files are shown", { scene: "mixed", lang: "en" }, async (page) => {
    const detail = async () => (await location(page))[1];
    assert.equal(await detail(), "Changes since the last commit (HEAD)");
    for (const [scope, text] of [
      ["{ kind: 'branch' }", "Changes since branching from origin/main"], ["{ kind: 'commit', hash: 'aaaaaaa111' }", "Changes in commit aaaaaaa"],
      ["{ kind: 'range', from: 'bbbbbbb222', to: '9d2e7f1c0ffee' }", "Changes in commits bbbbbbb through 9d2e7f1"], ["{ kind: 'range', from: 'bbbbbbb222' }", "Changes from commit bbbbbbb through uncommitted changes"],
    ]) {
      await setState(page, `{ ...state, scope: ${scope} }`);
      assert.equal(await detail(), text);
    }
    await setState(page, "{ ...state, scope: { kind: 'uncommitted' } }");
    await mode(page, FILES);
    assert.equal(await detail(), "Current files");
    await page.click(".rv-timeline-row", { index: 2 });
    assert.equal(await detail(), "Files as of commit aaaaaaa");
    await set(page, "{ viewedBranch: 'feat/other' }");
    assert.equal(await detail(), "feat/other branch: Files as of commit aaaaaaa");
    await setState(page, "{ ...state, mode: 'changes', scope: { kind: 'commit', hash: 'aaaaaaa111' } }");
    assert.equal(await detail(), "feat/other branch: Changes in commit aaaaaaa");
    // Outside Git, in either viewer, the whole path.
    await set(page, "{ viewedBranch: undefined, cwd: '/work/some/plain folder', repository: { state: 'loaded', value: { root: '/work/some/plain folder', isGitRepository: false } } }");
    assert.deepEqual(await location(page), ["plain folder", "/work/some/plain folder"]);
    await mode(page, FILES);
    assert.equal(await detail(), "/work/some/plain folder");
  });

  // parity: P07-036
  check("both viewers come back to where they were read", { scene: "mixed" }, async (page) => {
    await scrollTo(page, "src/wide.ts", 21);
    const changes = await page.evaluate("view().top");
    await mode(page, FILES);
    await page.until("the file is open at its first change", "document.querySelector('.rv-fileLine') && view().top > 0");
    await page.settle();
    await page.evaluate("(view().scrollTo(137), view().setCodeX(21))");
    await mode(page, CHANGES);
    assert.equal(await page.evaluate("view().top"), changes);
    await page.evaluate("view().scrollTo(view().top - 55)");
    await mode(page, FILES);
    assert.deepEqual(await page.evaluate("[view().top, view().codeX]"), [137, 21]);
    await mode(page, CHANGES);
    assert.equal(await page.evaluate("view().top"), changes - 55);
  });

  // parity: P07-037, P07-081
  check("Files opens on the file being read, then on the diff's first one, and without one asks for a choice", { scene: "mixed", lang: "en" }, async (page) => {
    const opened = () => page.evaluate("harness.calls.filter(([name]) => name === 'openFile').map(([, path]) => path)");
    await scrollTo(page, "src/more/file3.ts", 9);
    await mode(page, FILES);
    assert.deepEqual(await opened(), ["src/more/file3.ts"]);
    // A diff without the file that was read: its first file is the one.
    await setState(page, "(({ openFile, ...rest }) => ({ ...rest, mode: 'changes' }))(state)");
    await page.evaluate("harness.setState((state) => review.receiveDiff(state, review.reviewDiff({ kind: 'uncommitted' }, state.diff.files.filter(({ path }) => path.startsWith('src/more/') && path !== 'src/more/file3.ts'))))");
    await page.settle();
    await mode(page, FILES);
    assert.deepEqual(await opened(), ["src/more/file3.ts", await state(page, "state.diff.files[0].path")]);
    // A pick without changes leaves no file at all, whatever was read before.
    await setState(page, "(({ openFile, ...rest }) => ({ ...rest, mode: 'changes' }))(state)");
    await page.click(".rv-timeline-row", { index: 2 });
    await page.until("it is empty", "harness.state.diff?.files.length === 0");
    await page.settle();
    await mode(page, FILES);
    assert.equal((await opened()).length, 2);
    assert.deepEqual(await pane(page), { title: "Choose a file on the left", detail: null, action: null, symbol: await symbol(page, "sidebar.left") });
    assert.equal(await page.evaluate("document.querySelector('.rv-open-file')"), null);
  });

  // parity: P07-038
  check("the layout has its control in Changes inside Git alone, and side by side keeps the file at the top", { scene: "mixed", lang: "en" }, async (page) => {
    const titles = () => page.evaluate("[...document.querySelectorAll('.rv-toolbar .rv-segment')].map((node) => node.title)");
    assert.deepEqual(await titles(), ["Changes", "Files", "Unified", "Split", "Wrap lines"]);
    await scrollTo(page, "src/more/file3.ts", 9);
    await page.click(".rv-toolbar .rv-segment", { index: 3 });
    assert.equal(await state(page, "state.layout"), "split");
    assert.deepEqual(await page.evaluate("[document.querySelectorAll('.rv-line').length, document.querySelectorAll('.rv-split').length > 10, document.querySelector('[title=Split]').getAttribute('aria-pressed')]"), [0, true, "true"]);
    assert.equal(await page.evaluate("document.querySelector('.rv-file-name[aria-label=\"src/more/file3.ts\"]').closest('.rv-row').getBoundingClientRect().top - document.querySelector('.rv-scroller').getBoundingClientRect().top"), 0);
    assert.equal(await current(page), "src/more/file3.ts");
    await page.click(".rv-toolbar .rv-segment", { index: 2 });
    assert.equal(await state(page, "state.layout"), "unified");
    await mode(page, FILES);
    assert.deepEqual(await titles(), ["Changes", "Files", "Wrap lines"]);
    await mode(page, CHANGES);
    await set(page, "{ repository: { state: 'loaded', value: { root: '/work/plain', isGitRepository: false } } }");
    assert.deepEqual(await titles(), ["Changes", "Files", "Wrap lines"]);
    await set(page, "{ repository: { state: 'loading' } }");
    assert.deepEqual(await titles(), ["Changes", "Files"]);
  });

  // parity: P07-039
  check("long lines wrap in both viewers with one control that says On and Off", { scene: "mixed", lang: "en" }, async (page) => {
    const wrap = () => page.evaluate("(() => { const node = document.querySelector('.rv-toolbar [title=\"Wrap lines\"]'); return [node.getAttribute('aria-label'), node.getAttribute('aria-description'), node.getAttribute('aria-pressed')]; })()");
    const height = (kind) => page.evaluate(`lineRow('const table = [0').closest('${kind}').offsetHeight`);
    await scrollTo(page, "src/wide.ts", 21);
    assert.deepEqual([await wrap(), await height(".rv-line")], [["Wrap lines", "Off", "false"], 20]);
    await page.click('.rv-toolbar [title="Wrap lines"]');
    await scrollTo(page, "src/wide.ts", 21);
    assert.deepEqual(await wrap(), ["Wrap lines", "On", "true"]);
    assert.ok(await height(".rv-line") > 20);
    await mode(page, FILES);
    await page.until("the wrapped line in the file", "document.querySelector('.rv-fileLine') && lineRow('const table = [0')");
    assert.deepEqual(await wrap(), ["Wrap lines", "On", "true"]);
    assert.ok(await height(".rv-fileLine") > 20);
    await page.click('.rv-toolbar [title="Wrap lines"]');
    assert.deepEqual([await wrap(), await height(".rv-fileLine")], [["Wrap lines", "Off", "false"], 20]);
  });

  // parity: P07-040, P07-031
  check("the refresh button turns blue and gets a dot when changes wait, and keeps its name", { scene: "mixed", lang: "en" }, async (page) => {
    const look = () => page.evaluate("(() => { const node = document.querySelector('.rv-refresh'); const dot = getComputedStyle(node, '::after'); return { size: [node.offsetWidth, node.offsetHeight], color: getComputedStyle(node).color, name: node.getAttribute('aria-label'), value: node.getAttribute('aria-description'), help: node.title, dot: dot.content === 'none' ? null : [dot.width, dot.height, dot.top, dot.right, dot.borderRadius, dot.backgroundColor] }; })()");
    assert.deepEqual(await look(), { size: [28, 28], color: await palette(page, "text-secondary"), name: "Refresh", value: null, help: "Refresh", dot: null });
    await set(page, "{ hasNewChanges: true }");
    assert.deepEqual(await look(), { size: [28, 28], color: await palette(page, "accent-text"), name: "Refresh", value: "New changes", help: "There are new changes. Refresh to show them.", dot: ["7px", "7px", "4px", "4px", "50%", await palette(page, "accent")] });
  });

  // parity: P07-041
  for (const theme of ["light", "dark"]) {
    check(`the segments have the Mac's sizes and get lighter under the pointer (${theme})`, { scene: "mixed", lang: "en", theme }, async (page) => {
      const [track, segment] = await page.evaluate("(() => { const style = (node) => { const { padding, borderRadius, backgroundColor, height, gap, transitionDuration, transitionTimingFunction, transitionProperty } = getComputedStyle(node); return { padding, borderRadius, backgroundColor, height, gap, transition: `${transitionProperty} ${transitionDuration} ${transitionTimingFunction}` }; }; const track = document.querySelector('.rv-toolbar .rv-segments'); return [style(track), style(track.children[0])]; })()");
      assert.deepEqual([track.padding, track.borderRadius, track.gap, track.backgroundColor], ["2px", "8px", "2px", await palette(page, "surface-hover")]);
      assert.deepEqual([segment.height, segment.borderRadius, segment.backgroundColor, segment.transition], ["24px", "6px", await palette(page, "surface"), "filter 0.15s ease-out"]);
      // What is drawn, not what the style says: SwiftUI adds 0.06 to each channel.
      const { x, y, width } = await page.box(".rv-toolbar .rv-segment");
      const pixel = async () => {
        const { data } = await page.send("Page.captureScreenshot", { format: "png", clip: { x: x + 5, y: y + 5, width: 1, height: 1, scale: 1 } });
        return page.evaluate(`(async () => { const image = new Image(); image.src = 'data:image/png;base64,${data}'; await image.decode(); const canvas = document.createElement('canvas'); const context = canvas.getContext('2d'); context.drawImage(image, 0, 0); return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3); })()`);
      };
      const resting = await pixel();
      await page.mouse("mouseMoved", { x: x + width / 2, y: y + 12 });
      await page.evaluate("Promise.all(document.getAnimations().map((animation) => animation.finished)).then(() => true)");
      await page.settle();
      const lifted = await pixel();
      const expected = resting.map((channel) => Math.min(255, channel + 0.06 * 255));
      lifted.forEach((channel, index) => assert.ok(Math.abs(channel - expected[index]) <= 1.5, `${resting} ${lifted}`));
      await page.evaluate("document.querySelector('.rv-toolbar .rv-segment').disabled = true");
      assert.equal(await page.evaluate("getComputedStyle(document.querySelector('.rv-toolbar .rv-segment')).opacity"), "0.45");
    });
  }

  // parity: P07-044, P07-045
  check("the commits fit up to 45% of the sidebar, and the divider under them drags, steps and fits them again", { scene: "mixed", lang: "en" }, async (page) => {
    const height = async () => (await page.box(".rv-git")).height;
    const spoken = (axis) => page.evaluate(`(() => { const node = document.querySelector('.rv-resize-${axis}'); return [node.getAttribute('role'), node.getAttribute('aria-label'), node.getAttribute('aria-valuetext')]; })()`);
    const divider = () => page.centre(".rv-resize-y");
    const body = (await page.box(".rv-body")).height;
    const fitted = await height();
    // All four rows and the end, without scrolling.
    assert.deepEqual(await page.evaluate("(() => { const node = document.querySelector('.rv-timeline'); return node.scrollHeight === node.clientHeight; })()"), true);
    assert.deepEqual(await spoken("y"), ["separator", "Commit Area Height", `${Math.round(fitted)} points`]);
    await page.drag(await divider(), { x: 100, y: 2_000 });
    assert.equal(await height(), body - 160);
    await page.drag(await divider(), { x: 100, y: 0 });
    assert.equal(await height(), 120);
    await page.evaluate("document.querySelector('.rv-resize-y').focus()");
    await page.key("ArrowDown");
    assert.deepEqual([await height(), (await spoken("y"))[2]], [144, "144 points"]);
    await page.key("ArrowUp");
    assert.deepEqual([await height(), (await spoken("y"))[2]], [120, "120 points"]);
    await page.click(".rv-resize-y", { count: 2 });
    assert.deepEqual([await height(), (await spoken("y"))[2]], [fitted, `${Math.round(fitted)} points`]);
    // The next drag starts from there, not from the height before the double click.
    const from = await divider();
    await page.drag(from, { x: from.x, y: from.y + 10 });
    assert.equal(await height(), fitted + 10);
    await page.click(".rv-resize-y", { count: 2 });
    await set(page, commits([...Array.from({ length: 40 }, (_, index) => commit(`c${index}000000`)), commit("base", true)]));
    const list = await page.evaluate("document.querySelector('.rv-timeline').getBoundingClientRect().height");
    assert.ok(Math.abs(list - body * 0.45) < 0.1, `${list} ${body}`);
    const width = (await page.box(".rv-side")).width;
    assert.deepEqual(await spoken("x"), ["separator", "Sidebar Width", `${width} points`]);
    await page.evaluate("document.querySelector('.rv-resize-x').focus()");
    await page.key("ArrowRight", { keyCode: 39 });
    assert.equal((await spoken("x"))[2], `${width + 24} points`);
    await page.key("ArrowLeft", { keyCode: 37 });
    assert.equal((await spoken("x"))[2], `${width} points`);
  });

  // parity: P07-044
  for (const [axis, box, side] of [["y", ".rv-git", "height"], ["x", ".rv-side", "width"]]) {
    check(`a divider dragged back to where it was is let go there (${axis})`, { scene: "mixed" }, async (page) => {
      const size = async () => (await page.box(box))[side];
      const initial = await size();
      const from = await page.centre(`.rv-resize-${axis}`);
      const away = { x: from.x + 40, y: from.y + 40 };
      await page.drag(from, away);
      assert.equal(await size(), initial + 40);
      await page.mouse("mouseMoved", away);
      await page.mouse("mousePressed", away);
      for (const step of [60, 30, 0]) await page.mouse("mouseMoved", { x: away.x + step, y: away.y + step }, { buttons: 1 });
      await page.mouse("mouseReleased", away);
      await page.settle();
      assert.equal(await size(), initial + 40);
      await page.click(`.rv-resize-${axis}`, { count: 2 });
      assert.equal(await size(), initial);
    });
  }

  // parity: P07-047, P07-048, P07-049
  check("the timeline ends where the branch began, and says nothing or that it was cut where it cannot", { scene: "mixed", lang: "en" }, async (page) => {
    assert.deepEqual([await rows(page), await end(page)], [["Uncommitted changes", "feat: newest", "fix: middle", "chore: first of the branch"], "Branched from origin/main"]);
    await set(page, "{ viewedBranch: 'feat/other' }");
    assert.deepEqual([await rows(page), await end(page)], [["feat: newest", "fix: middle", "chore: first of the branch"], "Branched from origin/main"]);
    // Nothing new since the base: the history, without an end.
    await set(page, `{ viewedBranch: undefined, ...${commits([commit("b2", true), commit("b1", true)])} }`);
    assert.deepEqual([await rows(page), await end(page)], [["Uncommitted changes", "Commit b2", "Commit b1"], null]);
    // No base.
    const { baseRef: _ref, baseCommit: _commit, ...rootless } = REPOSITORY;
    await set(page, `{ repository: { state: 'loaded', value: ${JSON.stringify(rootless)} }, ...${commits([commit("n2"), commit("n1")])} }`);
    assert.deepEqual([await rows(page), await end(page)], [["Uncommitted changes", "Commit n2", "Commit n1"], null]);
    const hundred = Array.from({ length: 100 }, (_, index) => commit(`x${index}`));
    await set(page, `{ repository: { state: 'loaded', value: ${JSON.stringify(REPOSITORY)} }, ...${commits(hundred)} }`);
    assert.deepEqual([(await rows(page)).length, await end(page)], [101, "Older commits aren't shown"]);
    // One of them is the base's: the list reached it.
    await set(page, commits([...hundred.slice(0, 99), commit("base", true)]));
    assert.deepEqual([(await rows(page)).length, await end(page)], [100, "Branched from origin/main"]);
  });

  // parity: P07-052
  check("the rows of what is compared are highlighted, all of a cut list for the whole branch", { scene: "mixed", lang: "en" }, async (page) => {
    for (const [scope, expected] of [["{ kind: 'uncommitted' }", [0]], ["{ kind: 'commit', hash: 'aaaaaaa111' }", [2]], ["{ kind: 'range', from: 'bbbbbbb222', to: 'aaaaaaa111' }", [2, 3]], ["{ kind: 'range', from: 'aaaaaaa111' }", [0, 1, 2]], ["{ kind: 'branch' }", [0, 1, 2, 3]], ["{ kind: 'commit', hash: 'gone' }", []]]) {
      await setState(page, `{ ...state, scope: ${scope} }`);
      assert.deepEqual(await picked(page), expected, scope);
    }
    await setState(page, "{ ...state, scope: { kind: 'range', from: 'aaaaaaa111' } }");
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.rv-timeline-row')].map((node) => getComputedStyle(node).backgroundColor)"), [...Array(3).fill(await palette(page, "accent-subtle")), "rgba(0, 0, 0, 0)"]);
    await setState(page, "{ ...state, scope: { kind: 'branch' } }");
    await set(page, commits(Array.from({ length: 100 }, (_, index) => commit(`x${index}`))));
    assert.equal((await picked(page)).length, 101);
  });

  // parity: P07-054, P07-055
  check("the highlight follows a drag and a held key at once and says what the run holds", { scene: "mixed", lang: "en" }, async (page) => {
    // A page that loads later than the pick moves: only the pick is taken over.
    await page.evaluate("document.querySelector('.rv-timeline').focus()");
    await page.click(".rv-timeline-row", { index: 1 });
    await page.key("ArrowDown", { modifiers: 8 });
    assert.deepEqual(await picked(page), [1, 2]);
    assert.deepEqual(await page.evaluate("harness.calls.filter(([name]) => name === 'selectScope').at(-1)[2]"), true);
    const label = () => page.evaluate("document.querySelector('.rv-run')?.textContent ?? null");
    assert.equal(await label(), null);
    const row = async (index) => ({ x: (await page.centre(".rv-handle[data-edge=bottom]")).x, y: (await page.centre(".rv-timeline-row", index)).y });
    await page.click(".rv-timeline-row", { index: 0 });
    const steps = [[1, "1 commit + uncommitted", [0, 1]], [2, "2 commits + uncommitted", [0, 1, 2]], [0, "Uncommitted changes", [0]]];
    const start = await page.centre(".rv-handle[data-edge=bottom]");
    await page.mouse("mouseMoved", start);
    await page.mouse("mousePressed", start);
    for (const [index, text, expected] of steps) {
      await page.mouse("mouseMoved", await row(index), { buttons: 1 });
      await page.settle();
      assert.deepEqual([await label(), await picked(page)], [text, expected]);
    }
    await page.mouse("mouseReleased", await row(0));
    await page.settle();
    assert.equal(await label(), null);
    await page.click(".rv-timeline-row", { index: 1 });
    await page.drag(await page.centre(".rv-handle[data-edge=bottom]"), await row(3), { release: false });
    assert.equal(await label(), "3 commits");
    await page.mouse("mouseMoved", await row(1), { buttons: 1 });
    await page.settle();
    assert.equal(await label(), "1 commit");
    await page.mouse("mouseReleased", await row(1));
  });

  // parity: P07-056
  check("another pick says that it loads and opens at its first file, wherever the one before was left", { scene: "mixed", lang: "en" }, async (page) => {
    await scrollTo(page, "src/more/file6.ts", 9);
    await page.evaluate("view().setCodeX(40)");
    await page.evaluate("[...document.querySelectorAll('.rv-timeline-row')][1].click()");
    await page.until("it says that it loads, or has loaded", "document.querySelector('.rv-main .rv-loading') || harness.state.diff?.scope.kind === 'commit'");
    await page.until("the commit's diff", "harness.state.diff?.scope.kind === 'commit' && document.querySelector('.rv-file-header')");
    await page.settle();
    assert.deepEqual(await page.evaluate("[view().top, view().codeX]"), [0, 0]);
    // From Files, where no viewer of the changes hears of it.
    await setState(page, "review.receiveDiff({ ...state, scope: { kind: 'uncommitted' }, diff: undefined }, harness.scene.diffs.get('uncommitted'))");
    await scrollTo(page, "src/more/file6.ts", 9);
    await mode(page, FILES);
    await setState(page, "review.receiveDiff({ ...state, diff: undefined }, harness.scene.diffs.get('branch'))");
    await mode(page, CHANGES);
    assert.equal(await page.evaluate("view().top"), 0);
    await setState(page, "(({ diff, ...rest }) => rest)(state)");
    assert.equal(await page.evaluate("document.querySelector('.rv-main .rv-state').innerText.trim()"), "Loading");
  });

  // parity: P07-059
  check("in Files a row shows the files of its moment, and the pick's newest end follows the pick again", { scene: "mixed", lang: "en" }, async (page) => {
    await setState(page, "{ ...state, scope: { kind: 'range', from: 'bbbbbbb222', to: 'aaaaaaa111' } }");
    await set(page, "{ filesRevision: { commit: 'aaaaaaa111' } }");
    await mode(page, FILES);
    const shown = () => page.evaluate("[...document.querySelectorAll('.rv-timeline-row')].map((node) => [node.hasAttribute('data-picked'), node.getAttribute('aria-selected') === 'true', node.querySelector('.rv-eye') !== null])");
    assert.deepEqual(await shown(), [[false, false, false], [false, false, false], [true, true, true], [true, false, false]]);
    await page.click(".rv-timeline-row", { index: 3 });
    assert.deepEqual(await page.evaluate("harness.calls.at(-1)"), ["selectFilesRevision", { commit: "bbbbbbb222" }]);
    await set(page, "{ filesRevision: { commit: 'bbbbbbb222' } }");
    assert.deepEqual(await shown(), [[false, false, false], [false, false, false], [true, false, false], [true, true, true]]);
    assert.equal(await state(page, "state.scope.kind"), "range");
    await page.click(".rv-timeline-row", { index: 2 });
    assert.deepEqual(await page.evaluate("harness.calls.at(-1)"), ["selectFilesRevision", { commit: "aaaaaaa111" }]);
  });

  // parity: P07-082
  check("a file opens at its first change, and one without a change at its top", { scene: "mixed", lang: "en" }, async (page) => {
    await mode(page, FILES);
    const open = async (path) => {
      await page.evaluate(`harness.scene.files.set('src/untouched/a.ts', { state: 'text', isTruncated: false, lines: Array.from({ length: 200 }, (_, index) => 'const plain' + index + ' = 0;') })`);
      await page.click(".rv-sidebar .rv-field input");
      await page.evaluate("document.querySelector('.rv-sidebar .rv-field input').select()");
      await page.type(path);
      await page.evaluate(`document.querySelector('.rv-tree-row[aria-label="${path}"] .rv-tree-name').click()`);
      await page.until("the file is open", `harness.state.openFile?.path === '${path}' && harness.state.openFile.content && document.querySelector('.rv-fileLine')`);
      await page.settle();
      return page.evaluate("view().top");
    };
    // Line 30 is the first that changed; three lines stand above it.
    assert.equal(await open("src/app.ts"), 26 * 20);
    assert.equal(await open("src/untouched/a.ts"), 0);
  });

  // parity: P07-064
  check("a branch's row names who has it, or the base, or its last commit", { scene: "mixed", lang: "en" }, async (page) => {
    await page.click(".rv-branch");
    const details = () => page.evaluate("Object.fromEntries([...document.querySelectorAll('.rv-branch-row')].map((node) => [node.title, node.querySelector('.rv-branch-detail').textContent]))");
    const all = await details();
    assert.deepEqual([all["fix/login-tests"], all["feat/other"], all.main, all["old/branch-1"]], ["", "Other Pickle", "Base", "3 days ago"]);
    await page.evaluate("document.querySelector('.rv-branches input').focus()");
    // In results a row says of the Pickle's own branch what its section says otherwise, and only that another Pickle has one.
    await page.type("f");
    assert.deepEqual(await details(), { "fix/login-tests": "This Pickle", "feat/other": "Other Pickles" });
  });

  // parity: P07-066
  check("while something loads a small spinner turns over the word, in the middle", { scene: "mixed", lang: "en" }, async (page) => {
    await setState(page, "(({ diff, ...rest }) => rest)(state)");
    const place = await page.evaluate("(() => { const pane = document.querySelector('.rv-main .rv-state'); const range = document.createRange(); range.selectNodeContents(pane.lastChild); const box = (node) => node.getBoundingClientRect(); const [outer, spinner, text] = [box(pane), box(pane.querySelector('.rv-spinner')), box(range)]; const middle = ({ left, width }) => left + width / 2; return { words: pane.innerText.trim(), size: [getComputedStyle(pane.querySelector('.rv-spinner')).width, getComputedStyle(pane.querySelector('.rv-spinner')).height], turns: pane.querySelector('.rv-spinner').getAnimations().length, sideways: [middle(spinner) - middle(outer), middle(text) - middle(outer)], isUnder: text.top >= outer.top + outer.height / 2 - 18 && text.top > spinner.top + 10, updown: (Math.min(spinner.top, text.top) + text.bottom) / 2 - (outer.top + outer.height / 2) }; })()");
    assert.deepEqual([place.words, place.size, place.turns, place.isUnder], ["Loading", ["16px", "16px"], 1, true]);
    for (const off of [...place.sideways, place.updown]) assert.ok(Math.abs(off) <= 3, JSON.stringify(place));
  });

  // parity: P07-067, P07-025, P06-023, P06-032, P07-023, P06-020
  check("a diff that could not be loaded says why in words, which can be copied, and is asked for again", { scene: "mixed", lang: "en" }, async (page) => {
    const reasons = {
      notGitRepository: "This folder is not a Git repository",
      noBranchBase: "Can't show the whole branch: no base branch (origin/HEAD, origin/main, origin/master) was found",
      gitFailed: "Could not load changes: git could not answer",
      folderMissing: "Could not load changes: the folder no longer exists",
      unreadableAnswer: "Could not load changes: the answer from Picky's background service could not be read",
      resultTooLarge: "Too large to load at once. Pick a smaller view, such as a single commit.",
      hostUnavailable: "Picky didn't answer, so this couldn't be loaded. Refresh to try again.",
    };
    await setState(page, "(({ diff, ...rest }) => rest)(state)");
    const warning = await symbol(page, "exclamationmark.triangle");
    for (const [failure, detail] of Object.entries(reasons)) {
      await set(page, `{ diffState: { state: 'failed', failure: '${failure}' } }`);
      assert.deepEqual(await pane(page), { title: "Couldn't load changes", detail, action: "Refresh", symbol: warning });
      assert.equal(await page.evaluate("document.querySelector('.rv-tree-empty').textContent"), detail);
    }
    assert.equal(await page.evaluate("getComputedStyle(document.querySelector('.rv-main .rv-state p')).userSelect"), "text");
    await page.click(".rv-main .rv-state p", { count: 3 });
    assert.equal(await page.evaluate("getSelection().toString().trim()"), reasons.hostUnavailable);
    await page.click(".rv-main .rv-state .rv-text-button");
    assert.deepEqual(await page.evaluate("harness.calls.at(-1)"), ["refresh"]);
    // Nothing at all was read: no branch, no timeline, and Files has nothing to list.
    await setState(page, "(({ diff, ...rest }) => rest)(state)");
    await set(page, "{ repository: { state: 'failed', failure: 'hostUnavailable' }, commits: { state: 'failed', failure: 'hostUnavailable' }, listing: { state: 'failed', failure: 'hostUnavailable' } }");
    assert.deepEqual([(await pane(page)).detail, await page.evaluate("[document.querySelector('.rv-git'), document.querySelector('.rv-tree-empty').textContent]")], [reasons.hostUnavailable, [null, reasons.hostUnavailable]]);
    await mode(page, FILES);
    assert.equal(await page.evaluate("document.querySelector('.rv-tree-empty').textContent"), "No files to show");
  });

  // parity: P07-068, P07-069, P07-070, P07-022
  check("each kind of nothing has its own mark, sentence and way on", { scene: "mixed", lang: "en" }, async (page) => {
    const [done, folder] = [await symbol(page, "checkmark.circle"), await symbol(page, "folder")];
    const empty = async (scope) => { await setState(page, `review.receiveDiff({ ...state, diff: undefined, mode: 'changes' }, review.reviewDiff(${scope}, []))`); return pane(page); };
    assert.deepEqual(await empty("{ kind: 'uncommitted' }"), { title: "No uncommitted changes", detail: "Changes since the last commit (HEAD)", action: "Show Whole Branch", symbol: done });
    assert.deepEqual(await empty("{ kind: 'branch' }"), { title: "No changes on this branch", detail: "Changes since branching from origin/main", action: "Files", symbol: done });
    assert.deepEqual(await empty("{ kind: 'commit', hash: 'aaaaaaa111' }"), { title: "No files changed in this commit", detail: "Changes in commit aaaaaaa", action: "Files", symbol: done });
    assert.deepEqual(await empty("{ kind: 'range', from: 'aaaaaaa111', to: '9d2e7f1c0ffee' }"), { title: "No files changed in these commits", detail: "Changes in commits aaaaaaa through 9d2e7f1", action: "Files", symbol: done });
    await page.click(".rv-main .rv-state .rv-text-button");
    assert.equal(await state(page, "state.mode"), "files");
    const { baseCommit: _commit, ...rootless } = REPOSITORY;
    await set(page, `{ repository: { state: 'loaded', value: ${JSON.stringify(rootless)} } }`);
    assert.equal((await empty("{ kind: 'uncommitted' }")).action, "Files");
    await set(page, "{ repository: { state: 'loaded', value: { root: '/work/plain', isGitRepository: false } } }");
    assert.deepEqual(await pane(page), { title: "This folder is not a Git repository", detail: "You can still browse the folder in Files.", action: "Files", symbol: folder });
    await page.click(".rv-main .rv-state .rv-text-button");
    assert.equal(await state(page, "state.mode"), "files");
    assert.ok(await page.evaluate("document.querySelector('.rv-tree-row[aria-label=\"README.md\"]') !== null"));
  });

  // parity: P06-012
  check("the tree lists the changed files in the order the diff shows them", { scene: "mixed", lang: "en" }, async (page) => {
    await page.evaluate("harness.set({ timelineHeight: 120 })");
    await page.settle();
    const inTree = await page.evaluate("[...document.querySelectorAll('.rv-tree-row:has(.rv-tree-viewed)')].sort((a, b) => a.offsetTop - b.offsetTop).map((node) => node.getAttribute('aria-label'))");
    assert.equal(inTree.length, 16);
    const inDiff = [];
    for (const path of inTree) {
      await scrollTo(page, path);
      const at = await page.evaluate(`view().geometry.segmentTop(view().geometry.segments.findIndex((item) => item.path === ${JSON.stringify(path)}))`);
      inDiff.push([at, path]);
    }
    assert.deepEqual(inDiff.toSorted(([a], [b]) => a - b).map(([, path]) => path), inTree);
    assert.deepEqual(inTree.slice(0, 4), ["assets/logo.png", "docs/old.md", "scripts/run.sh", "src/more/file1.ts"]);
  });

  // parity: P07-072
  check("a folded file hides its lines, and shows them again", { scene: "mixed", lang: "en" }, async (page) => {
    await scrollTo(page, "src/new/name.ts");
    const lines = () => page.evaluate("[...document.querySelectorAll('.rv-section')].find((node) => node.querySelector('.rv-file-name')?.getAttribute('aria-label') === 'src/new/name.ts').querySelectorAll('.rv-line').length");
    assert.equal(await lines(), 4);
    for (const expected of [0, 4]) {
      await page.evaluate("document.querySelector('.rv-file-name[aria-label=\"src/new/name.ts\"]').click()");
      await page.settle();
      assert.equal(await lines(), expected);
    }
  });

  // parity: P07-075, P07-076
  check("a file picked in the tree is the current one, also when it is too close to the end to reach the top", { scene: "mixed", lang: "en" }, async (page) => {
    const pick = async (path) => { await page.evaluate(`document.querySelector('.rv-tree-row[aria-label="${path}"] .rv-tree-name').click()`); await page.settle(); };
    const top = (path) => page.evaluate(`document.querySelector('.rv-file-name[aria-label="${path}"]').closest('.rv-row').getBoundingClientRect().top - document.querySelector('.rv-scroller').getBoundingClientRect().top`);
    await page.evaluate("harness.set({ timelineHeight: 120 })");
    await page.settle();
    await pick("src/more/file2.ts");
    assert.deepEqual([await current(page), await top("src/more/file2.ts")], ["src/more/file2.ts", 0]);
    // The last one is folded: it opens and is shown as far as the end allows.
    assert.equal(await state(page, "state.collapsedPaths.has('yarn.lock')"), true);
    await pick("yarn.lock");
    assert.deepEqual([await current(page), await state(page, "state.collapsedPaths.has('yarn.lock')"), await top("yarn.lock") > 0], ["yarn.lock", false, true]);
    await pick("README.md");
    assert.equal(await current(page), "README.md");
    // The reader's own scrolling says it by what is at the top.
    await page.evaluate("view().scrollTo(view().top - 1)");
    await page.settle();
    assert.equal(await current(page), await page.evaluate("[...document.querySelectorAll('.rv-file-header')].map((node) => [node.getBoundingClientRect().top - document.querySelector('.rv-scroller').getBoundingClientRect().top, node.querySelector('.rv-file-name').getAttribute('aria-label')]).filter(([y]) => y <= 0.5).sort(([a], [b]) => b - a)[0][1]"));
    await scrollTo(page, "src/more/file5.ts", 9);
    assert.equal(await current(page), "src/more/file5.ts");
    await page.evaluate("document.querySelector('.rv-file-name[aria-label=\"src/more/file5.ts\"]').closest('.rv-file-header').querySelector('.rv-open').click()");
    await page.until("the file is open", "document.querySelector('.rv-open-file .rv-text-button')");
    await setState(page, "{ ...state, collapsedPaths: new Set(['src/more/file5.ts']) }");
    await page.click(".rv-open-file .rv-text-button");
    assert.deepEqual([await state(page, "[state.mode, state.collapsedPaths.size]"), await current(page)], [["changes", 0], "src/more/file5.ts"]);
  });

  // parity: P07-076, P07-075
  for (const [when, isEarly] of [["with its text there", false], ["before its text came", true]]) {
    check(`Show in Changes makes its file the current one, also the last of a long diff (${when})`, { scene: "mixed", lang: "en" }, async (page) => {
      await page.evaluate("harness.set({ timelineHeight: 120 })");
      await scrollTo(page, "yarn.lock");
      const show = "document.querySelector('.rv-open-file .rv-text-button')";
      // Early: in the turn the file's header appears. The page answers with the text 20 ms after it was asked.
      const early = page.evaluate(`new Promise((done) => {
        if (!${isEarly}) return done(true);
        const observer = new MutationObserver(() => { if (!${show}) return; observer.disconnect(); globalThis.hadText = harness.state.openFile?.content !== undefined; ${show}.click(); done(true); });
        observer.observe(document.body, { subtree: true, childList: true });
      })`);
      await page.evaluate("document.querySelector('.rv-file-name[aria-label=\"yarn.lock\"]').closest('.rv-file-header').querySelector('.rv-open').click()");
      await early;
      await page.until("its text is there", "harness.state.openFile?.content");
      if (isEarly) assert.equal(await page.evaluate("globalThis.hadText"), false);
      else await page.click(".rv-open-file .rv-text-button");
      await page.until("the diff", "harness.state.mode === 'changes' && document.querySelector('.rv-file-name[aria-label=\"yarn.lock\"]')");
      // The viewer is a new one, which measures again once it knows that the fonts are there.
      await page.evaluate("document.fonts.ready.then(() => true)");
      await page.settle();
      assert.ok(await page.evaluate("document.querySelector('.rv-file-name[aria-label=\"yarn.lock\"]').closest('.rv-row').getBoundingClientRect().top - document.querySelector('.rv-scroller').getBoundingClientRect().top") > 0, "it cannot reach the top");
      assert.equal(await current(page), "yarn.lock");
    });
  }
}
