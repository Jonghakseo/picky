#!/usr/bin/env tsx
/** The review window as it ships, on a real repository read by a real Host. `node web/desktop/tools/check-all.mjs review`. */
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { near, ok, runChecks, same, type Page } from "./checks";
import { CTRL, git, leave, setActive, startDocuments } from "./document-kit";

const documents = await startDocuments();
const { run, settled, shell, work } = documents;
const shop = join(work, "shop");
const at = (path: string): string => join(shop, path);
const lines = (count: number, change: Record<number, string> = {}): string => `${Array.from({ length: count }, (_, index) => change[index + 1] ?? `const line${index + 1} = ${index + 1};`).join("\n")}\n`;

/** origin/main with one commit; feat/total with two more, and changes on disk; another branch in a worktree of its own. */
async function makeRepository(): Promise<Record<"base" | "first" | "second" | "other", string>> {
  const remote = join(work, "remote.git");
  await git(work, "init", "-q", "--bare", "-b", "main", remote);
  await git(work, "clone", "-q", remote, shop);
  await git(shop, "checkout", "-q", "-B", "main");
  await mkdir(at("src"), { recursive: true });
  for (const [path, text] of Object.entries({ "src/cart.ts": lines(60), "src/old-name.ts": lines(12), "src/gone.ts": "export const gone = true;\n", "README.md": "# Shop\n\nA **small** shop.\n", "run.sh": "echo run\n" })) await writeFile(at(path), text);
  await writeFile(at("logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]));
  const commit = async (message: string): Promise<string> => { await git(shop, "add", "-A"); await git(shop, "commit", "-q", "-m", message); return git(shop, "rev-parse", "HEAD"); };
  const base = await commit("Start the shop");
  await git(shop, "push", "-q", "-u", "origin", "main");
  await git(shop, "remote", "set-head", "origin", "main");
  await git(shop, "checkout", "-q", "-b", "feat/total");
  await writeFile(at("src/cart.ts"), lines(60, { 5: "const discount = 5;" }));
  await git(shop, "mv", "src/old-name.ts", "src/new-name.ts");
  await writeFile(at("src/new-name.ts"), lines(12, { 3: "const renamed = true;" }));
  const first = await commit("Take the discount off");
  await rm(at("src/gone.ts"));
  await writeFile(at("logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 9, 9, 9]));
  // Windows has no such bit on disk: Git keeps it in its index.
  await chmod(at("run.sh"), 0o755);
  await git(shop, "add", "-A");
  await git(shop, "update-index", "--chmod=+x", "run.sh");
  await git(shop, "commit", "-q", "-m", "Remove what is gone");
  const second = await git(shop, "rev-parse", "HEAD");
  await git(shop, "worktree", "add", "-q", "-b", "fix/taxes", join(work, "taxes"), "main");
  await writeFile(join(work, "taxes", "taxes.ts"), "export const taxes = 7;\n");
  await git(join(work, "taxes"), "add", "-A");
  await git(join(work, "taxes"), "commit", "-q", "-m", "Add taxes");
  await writeFile(at("src/cart.ts"), lines(60, { 5: "const discount = 5;", 20: "const twenty = 20;", 35: "const more = 35;", 50: "const total = 50 - discount;" }));
  await writeFile(at("NOTES.md"), "# Notes\n\n- one\n- two\n");
  return { base, first, second, other: await git(join(work, "taxes"), "rev-parse", "HEAD") };
}

const texts = (page: Page, selector: string): Promise<string[]> => page.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((node) => node.innerText.replace(/\\s+/g, " ").trim())`);
const paths = "[...document.querySelectorAll('.rv-tree-row[aria-label]')].map((node) => node.getAttribute('aria-label')).filter((path) => /\\./.test(path)).sort()";
const files = (page: Page, expected: string[]): Promise<void> => page.until(`the files ${expected.join(", ")}`, `JSON.stringify(${paths}) === ${JSON.stringify(JSON.stringify([...expected].sort()))}`);
const press = (page: Page, selector: string): Promise<void> => page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
const segment = (page: Page, title: string): Promise<void> => press(page, `.rv-toolbar [title="${title}"]`);
const row = (path: string): string => `.rv-tree-row[aria-label="${path}"] .rv-tree-name`;
const style = (page: Page, selector: string, name: string, pseudo = ""): Promise<string> => page.evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})${pseudo ? `, ${JSON.stringify(pseudo)}` : ""}).getPropertyValue(${JSON.stringify(name)})`);
const NEW_LINE = '.rv-line[data-kind="addition"]';
const topOf = (page: Page): Promise<number> => page.evaluate("document.querySelector('.rv-scroller').scrollTop");

try {
  const hashes = await makeRepository();
  const pickle = async (cwd: string, title: string): Promise<string> => {
    const { sessionId } = await run("pickle.create", { cwd });
    await run("session.rename", { sessionId, title });
    return sessionId;
  };
  const one = await pickle(shop, "Fix the total");
  const other = await pickle(join(work, "taxes"), "Taxes");
  const plain = join(work, "plain");
  await mkdir(plain);
  await writeFile(join(plain, "todo.txt"), "one\n");
  const folder = await pickle(plain, "Plain folder");
  const review = (show?: string): string => `review.html?sessionId=${one}${show ? `&show=${show}` : ""}`;
  documents.client.subscribe("dock", () => {});
  await settled("all three are named", () => [one, other, folder].every((id) => documents.client.state("dock")?.rows[id]?.titleOrigin === "user"));
  const comment = async (page: Page, text: string): Promise<void> => {
    // Rows are not in the document in the order they are in on screen.
    await page.click(await page.evaluate("(() => { const { x, y, width, height } = [...document.querySelectorAll('.rv-line')].find((node) => node.innerText.includes('twenty')).querySelector('.rv-marker').getBoundingClientRect(); return { x: x + width / 2, y: y + height / 2 }; })()"));
    await page.until("the editor", "document.activeElement?.matches('.rv-editor textarea')");
    await page.type(text);
    await page.click(".rv-editor .rv-primary");
    await page.until("the comment", `[...document.querySelectorAll('.rv-card')].some((node) => node.innerText.includes(${JSON.stringify(text)}))`);
  };

  await runChecks("Review window", [
    ["it opens on the uncommitted changes with every mark a file can have, colored, under the Pickle's name", async (page) => {
      // parity: P23-240, P23-241, P07-098
      await documents.open(page, review());
      await files(page, ["NOTES.md", "src/cart.ts"]);
      same(await page.evaluate("document.title"), "Fix the total \u00b7 Changes and Files");
      same(await page.evaluate("[...document.querySelectorAll('.rv-location .rv-middle')].map((node) => node.textContent)"), ["shop \u00b7 feat/total", "Changes since the last commit (HEAD)"]);
      await page.until("colors from the worker", "document.querySelector('.rv-line .rv-keyword')");
      ok(await style(page, NEW_LINE, "background-color") !== await style(page, '.rv-line[data-kind="context"]', "background-color"), "added lines are tinted");
      ok(await style(page, '.rv-line[data-kind="deletion"]', "background-color") !== await style(page, NEW_LINE, "background-color"), "removed ones in another color");
      same(await page.evaluate("getComputedStyle(document.querySelector('.rv-file-header')).borderTopWidth + getComputedStyle(document.querySelector('.rv-file-header')).borderBottomWidth"), "1px1px");
      await segment(page, "Split");
      await page.until("two halves", "document.querySelector('.rv-half[data-kind=empty]')");
      ok(!["rgba(0, 0, 0, 0)", await style(page, '.rv-half[data-kind="addition"]', "background-color")].includes(await style(page, '.rv-half[data-kind="empty"]', "background-color")), "the half without a line is gray");
      ok((await style(page, ".rv-new", "box-shadow")).includes("1px 0px 0px 0px inset"), "a line between the halves");
      // The next window starts with this choice.
      await segment(page, "Unified");
      await documents.open(page, review("branch"));
      await files(page, ["NOTES.md", "src/cart.ts", "src/gone.ts", "src/new-name.ts", "logo.png", "run.sh"]);
      same(await page.evaluate("Object.fromEntries([...document.querySelectorAll('.rv-tree-row')].flatMap((node) => { const status = [...(node.querySelector('.rv-status')?.classList ?? [])].at(-1); return status ? [[node.getAttribute('aria-label'), status]] : []; }))"), {
        "NOTES.md": "rv-status-added", "logo.png": "rv-status-modified", "run.sh": "rv-status-modified", "src/cart.ts": "rv-status-modified", "src/gone.ts": "rv-status-deleted", "src/new-name.ts": "rv-status-renamed",
      });
      const facts = "Object.fromEntries(__document.review.state.peek().review.diff.files.map(({ path, previousPath, isBinary, oldMode, newMode, isTruncated }) => [path, [previousPath, isBinary && 'binary', oldMode && newMode && oldMode !== newMode && oldMode + ' ' + newMode, isTruncated && 'cut'].filter(Boolean)]))";
      same(await page.evaluate(facts), { "NOTES.md": [], "logo.png": ["binary"], "run.sh": ["100644 100755"], "src/cart.ts": [], "src/gone.ts": [], "src/new-name.ts": ["src/old-name.ts"] });
      await writeFile(at("big.txt"), "a long line of text to be cut\n".repeat(40_000));
      try {
        await page.click(".rv-refresh");
        await page.until("a new file is read in part", `(${facts})["big.txt"]?.includes("cut")`);
      } finally {
        await rm(at("big.txt"));
      }
    }],
    ["the timeline compares one commit, a run of them, and the files as they were", async (page) => {
      // parity: P23-240, P23-242
      await documents.open(page, review("uncommitted"));
      await page.until("the commits", "document.querySelectorAll('.rv-timeline-row').length === 3");
      const commits = await page.evaluate("__document.review.state.peek().commits.value.map(({ hash, subject, author, isInBase, filesChanged }) => [hash, subject, author, isInBase, filesChanged])");
      same(commits, [[hashes.second, "Remove what is gone", "Check", false, 3], [hashes.first, "Take the discount off", "Check", false, 2], [hashes.base, "Start the shop", "Check", true, 6]]);
      await page.click('[data-row="2"] .rv-timeline-text');
      await files(page, ["src/cart.ts", "src/new-name.ts"]);
      await page.move(await page.centre('[data-row="2"]'));
      await page.until("a way to the newest from here", "document.querySelector('[data-row=\"2\"] .rv-from-here')?.offsetWidth > 0");
      await page.click('[data-row="2"] .rv-from-here');
      await files(page, ["NOTES.md", "src/cart.ts", "src/gone.ts", "src/new-name.ts", "logo.png", "run.sh"]);
      await page.evaluate("__document.review.actions.selectScope({ kind: 'range', from: __document.review.state.peek().commits.value[1].hash, to: __document.review.state.peek().commits.value[0].hash }, false)");
      await files(page, ["src/cart.ts", "src/gone.ts", "src/new-name.ts", "logo.png", "run.sh"]);
      await segment(page, "Files");
      await page.until("the tree of that commit", `${paths}.includes('README.md') && !${paths}.includes('NOTES.md')`);
      await page.click('[data-row="2"] .rv-timeline-text');
      await page.until("an older point still has the file", `${paths}.includes('src/gone.ts')`);
      await press(page, row("src/gone.ts"));
      await page.until("its text then", "document.querySelector('.rv-fileLine')?.innerText.includes('export const gone = true;')");
      same(await page.evaluate(`document.querySelector('.rv-open-file [title="Open Current File in Default App"]') !== null`), true);
    }],
    ["the branch picker names the Pickle that has a branch checked out, keeps pins, and another branch shows its commits", async (page) => {
      // parity: P06-006, P23-242
      await documents.open(page, review());
      await page.until("the branches", "__document.review.state.peek().branches.state === 'loaded'");
      const branch = await page.evaluate("__document.review.state.peek().branches.value.find(({ name }) => name === 'fix/taxes')") as { tipCommit: string; committerDate: number; worktreePath: string };
      same([branch.tipCommit, branch.committerDate > 1_700_000_000, branch.worktreePath.replaceAll("\\", "/").endsWith("/taxes")], [hashes.other, true, true]);
      await page.click(".rv-branch");
      const taxes = `[...document.querySelectorAll('.rv-branch-row')].find((node) => node.title === 'fix/taxes')`;
      await page.until("the other Pickle's branch", `${taxes}?.innerText.includes('Taxes')`);
      await run("session.rename", { sessionId: other, title: "Taxes 2026" });
      await page.until("under its new name", `${taxes}?.innerText.includes('Taxes 2026')`);
      await page.evaluate(`${taxes}.querySelector('.rv-pin').click()`);
      await page.evaluate(`${taxes}.click()`);
      await page.until("its commit", "document.querySelector('.rv-timeline-row')?.innerText.includes('Add taxes')");
      await files(page, ["taxes.ts"]);
      await documents.open(page, review());
      await page.until("the pin is still there", "JSON.stringify(__document.review.state.peek().pinned) === '[\"fix/taxes\"]'");
      ok((await page.evaluate("document.querySelector('.rv-branch').textContent") as string).includes("feat/total"), "and the window is about the Pickle's own branch again");
    }],
    ["the Files viewer marks changes only of the version it shows, previews Markdown, and acts on the file on disk", async (page) => {
      // parity: P07-086, P07-090, P07-092
      await documents.open(page, review());
      await page.until("the diff", `document.querySelector('${NEW_LINE}')`);
      await segment(page, "Files");
      await press(page, row("src/cart.ts"));
      await page.until("the file with its marks", "document.querySelector('.rv-fileLine[data-mark]')");
      await page.click('[data-row="1"] .rv-timeline-text');
      await page.until("an older version of it", "document.querySelector('.rv-open-file [title=\"Open Current File in Default App\"]') && document.querySelector('.rv-fileLine')");
      same(await page.evaluate("document.querySelector('.rv-fileLine[data-mark]')"), null);
      await page.click('[data-row="0"] .rv-timeline-text');
      await page.until("the marks are back", "document.querySelector('.rv-fileLine[data-mark]')");
      shell.calls.length = 0;
      await press(page, '.rv-open-file [title="Open in Default App"]');
      await press(page, '.rv-open-file [title="Show in Finder"], .rv-open-file [title="Show in File Explorer"]');
      await settled("the shell was asked for both", () => shell.calls.length === 2);
      same(shell.calls, [["openFile", at("src/cart.ts")], ["revealFile", at("src/cart.ts")]]);
      await rename(at("src/cart.ts"), at("src/away.ts"));
      try {
        await press(page, '.rv-open-file [title="Open in Default App"]');
        await settled("it beeped", () => shell.calls.at(-1)?.[0] === "beep");
      } finally {
        await rename(at("src/away.ts"), at("src/cart.ts"));
      }
      await press(page, row("NOTES.md"));
      await page.until("the Markdown file", "document.querySelector('.rv-open-file')?.innerText.includes('NOTES.md') && document.querySelector('.rv-open-file .rv-segments')");
      await press(page, '.rv-open-file .rv-segment[title="Preview"]');
      await page.until("rendered", "document.querySelector('.rv-file-preview h1')?.innerText === 'Notes' && document.querySelectorAll('.rv-file-preview li').length === 2");
      same([await style(page, ".rv-file-preview", "padding"), await page.evaluate("document.querySelector('.rv-inline-notice') !== null")], ["16px 24px", true]);
    }],
    ["a comment lights up its lines, and its editor is a card that points at them", async (page) => {
      // parity: P07-099, P07-129, P07-142, P07-143, P07-100
      await documents.open(page, review("uncommitted"));
      await page.until("the changes", `document.querySelector('${NEW_LINE}')`);
      const line = await page.centre(`${NEW_LINE} .rv-text`);
      await page.move(line);
      await page.until("a + in the gutter", `getComputedStyle(document.querySelector('${NEW_LINE} .rv-marker'), '::before').borderRadius === '50%'`);
      same([await style(page, `${NEW_LINE} .rv-text`, "cursor"), await style(page, `${NEW_LINE} .rv-marker`, "cursor"), await style(page, ".rv-file-header", "cursor")], ["text", "pointer", "auto"]);
      await setActive(page, false);
      await page.until("not in a window behind another", `getComputedStyle(document.querySelector('${NEW_LINE} .rv-marker'), '::before').content === 'none'`);
      await page.move({ x: line.x + 5, y: line.y });
      same(await page.evaluate("document.querySelector('.rv-viewer [data-hover]')"), null);
      await setActive(page, true);
      await page.click(`${NEW_LINE} .rv-marker`);
      await page.until("the editor", "document.activeElement?.matches('.rv-editor textarea')");
      ok(/^Comment on Line \d+$/.test((await texts(page, ".rv-editor-title"))[0]!), "named by its line");
      same(await page.evaluate("document.activeElement.getAttribute('aria-label')"), "Comment");
      same(await texts(page, ".rv-editor footer button"), ["Cancel", "Add Comment"]);
      ok((await texts(page, ".rv-editor-hint"))[0]!.length > 0, "the keys are named");
      same([await style(page, ".rv-editor", "border-radius"), await style(page, ".rv-editor", "border-top-width"), await style(page, ".rv-editor", "rotate", "::before")], ["12px", "1px", "45deg"]);
      same(await style(page, ".rv-editor", "border-top-color"), await style(page, ".rv-editor .rv-primary", "background-color"));
      for (const button of [".rv-primary", ".rv-secondary"]) same([await style(page, `.rv-editor ${button}`, "height"), await style(page, `.rv-editor ${button}`, "border-radius")], ["28px", "6px"]);
      const [picked] = [await page.evaluate("(() => { const { backgroundImage, backgroundSize } = getComputedStyle(document.querySelector('.rv-line[data-picked]')); return [backgroundImage.includes('gradient'), backgroundSize.split(',')[0]]; })()")];
      same(picked, [true, "3px 100%"]);
      same(await style(page, ".rv-primary", "color"), "rgb(255, 255, 255)");
      await page.move(await page.centre(".rv-editor .rv-primary"));
      await page.until("6% lighter under the pointer", "getComputedStyle(document.querySelector('.rv-editor .rv-primary')).backgroundImage.includes('0.06')");
      const primary = await page.centre(".rv-editor .rv-primary");
      await page.mouse("mousePressed", primary);
      ok((await style(page, ".rv-editor .rv-primary", "background-image")).includes("0.12"), "12% pressed");
      await page.move({ x: primary.x, y: primary.y + 200 });
      await page.mouse("mouseReleased", { x: primary.x, y: primary.y + 200 });
      await page.move(await page.centre(".rv-editor .rv-secondary"));
      await page.until("the quiet one fills", "getComputedStyle(document.querySelector('.rv-editor .rv-secondary')).backgroundColor !== 'rgba(0, 0, 0, 0)'");
      await page.click(".rv-editor .rv-secondary");
      await page.until("closed", "document.querySelector('.rv-editor') === null");
    }],
    ["unsent work survives the window, typing in the sheet is saved within a second, and a new window starts at the top", async (page) => {
      // parity: P06-165, P07-140, P07-141, P07-014, P06-102, P07-012
      await documents.open(page, review("uncommitted"), { width: 900, height: 480 });
      await page.until("the changes", `document.querySelector('${NEW_LINE}')`);
      await comment(page, "Is this rounded?");
      await page.evaluate("document.querySelector('.rv-scroller').scrollTop = 200");
      await page.until("scrolled", "document.querySelector('.rv-scroller').scrollTop > 100");
      const saved = async () => (await run("review.load", { sessionId: one })).saved;
      await page.key("Enter", { keyCode: 13, modifiers: CTRL | 8 });
      await page.until("the sheet", "document.querySelector('dialog[open] textarea')");
      await page.evaluate("document.querySelector('dialog textarea').focus()");
      await page.type("Close, but");
      await settled("it was saved", async () => (await saved())?.overallNote === "Close, but", 1_000);
      await page.type(" not there");
      // Quitting takes the keyboard away from the window first, and that is enough.
      same(await page.evaluate("(() => { window.dispatchEvent(new Event('blur')); return __document.review.state.peek().overallNote; })()"), "Close, but not there");
      await settled("the last words are saved", async () => (await saved())?.overallNote === "Close, but not there", 2_000);
      await page.type(".");
      await leave(page);
      await settled("nor did they when the window closed", async () => (await saved())?.overallNote === "Close, but not there.", 2_000);
      await documents.open(page, review("uncommitted"), { width: 900, height: 480 });
      await page.until("the comment is back", "document.querySelector('.rv-send-status')?.innerText.includes('1 comment')");
      await page.until("the changes", "document.querySelector('.rv-scroller .rv-line')");
      same(await topOf(page), 0);
      same((await saved())?.comments.map(({ text }) => text), ["Is this rounded?"]);
    }],
    ["the note as it was typed last is saved when the page says that Picky may quit", async (page) => {
      // parity: P07-014
      // Quitting destroys the window without a word to its page; the shell asks first (windows/shell/src/last-words.ts).
      const source = "window.pickyHub = { version: '', state: { isVisible: true, displays: [] }, onState() {}, onOpen: () => () => {}, close() {}, openExternal() {}, pathOf() {}, quit() {}, onFlush: (flush) => { globalThis.__flush = flush; } }";
      const { identifier } = await page.send("Page.addScriptToEvaluateOnNewDocument", { source }) as { identifier: string };
      await documents.open(page, review("uncommitted"));
      await page.until("what was not sent", "document.querySelector('.rv-send')");
      await page.click(".rv-send");
      await page.until("the sheet at rest", "document.querySelector('dialog[open]')?.getAnimations().length === 0");
      const note = async () => (await run("review.load", { sessionId: one })).saved?.overallNote;
      const before = (await note())!;
      await page.click("dialog[open] textarea");
      await page.key("End", { keyCode: 35, modifiers: CTRL });
      await page.type("!");
      await page.evaluate("globalThis.__flush().then(() => true)");
      same(await note(), `${before}!`);
      await page.key("Backspace", { keyCode: 8 });
      await page.evaluate("globalThis.__flush().then(() => true)");
      same(await note(), before);
      await page.send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
      await leave(page);
    }],
    ["the review goes to the Pickle once, is counted for the badges, and leaves nothing behind", async (page) => {
      // parity: P06-085
      documents.client.subscribe("hubActivity", () => {});
      documents.client.subscribe(`session/${one}`, () => {});
      await documents.open(page, review("uncommitted"));
      await page.until("what was not sent", "document.querySelector('.rv-send')");
      const counted = (): number => Object.values(documents.client.state("hubActivity")?.days.reviewComment ?? {}).reduce((sum, count) => sum + count, 0);
      const before = counted();
      await page.click(".rv-send");
      await page.until("the sheet", "document.querySelector('dialog[open]')");
      await page.key("Enter", { keyCode: 13, modifiers: CTRL });
      await page.until("it closed", "document.querySelector('dialog') === null", 30_000);
      await page.until("nothing is pending", "document.querySelector('.rv-send') === null && document.querySelector('.rv-card[data-sent]')");
      const session = () => { const state = documents.client.state(`session/${one}`); return state?.availability === "ready" ? state.session : undefined; };
      await settled("the Pickle has it", () => session()?.messages?.items.some(({ kind, text }) => kind === "user_text" && text?.includes("Is this rounded?") === true && text.includes("Close, but not there.")) === true);
      // The quote is the commented line itself.
      ok(session()!.messages!.items.some(({ text }) => text?.includes(": Is this rounded?\n  > const twenty = 20;") === true), "with the line it is about");
      await settled("it counts for the badges", () => counted() === before + 1);
      same((await run("review.load", { sessionId: one })).saved, null);
    }],
    ["in front it marks a change on disk without moving anything, and a refresh shows it", async (page) => {
      // parity: P06-026, P07-030
      await documents.open(page, review("uncommitted"));
      await page.until("the changes", `document.querySelector('${NEW_LINE}')`);
      const shown = (await texts(page, ".rv-line")).sort();
      await setActive(page, false);
      const before = await readFile(at("NOTES.md"), "utf8");
      await writeFile(at("NOTES.md"), `${before}- three\n`);
      await new Promise((resolve) => setTimeout(resolve, 500));
      same(await page.evaluate("document.querySelector('.rv-has-changes')"), null);
      await setActive(page, true);
      await page.until("the button is marked", "document.querySelector('.rv-has-changes')");
      same((await texts(page, ".rv-line")).sort(), shown);
      await page.click(".rv-refresh");
      await page.until("the new line", "document.querySelector('.rv-has-changes') === null && [...document.querySelectorAll('.rv-line')].some((node) => node.innerText.includes('- three'))");
      await writeFile(at("NOTES.md"), before);
    }],
    ["scrolling while a refresh brings another diff shows whole lines of the one or of the other", async (page) => {
      // parity: P06-016
      await documents.open(page, review("branch"), { width: 1000, height: 480 });
      await page.until("the changes", `document.querySelector('${NEW_LINE}')`);
      const before = await readFile(at("src/cart.ts"), "utf8");
      // Every line below the first two has another number, and says which.
      await page.evaluate("(() => { const look = () => ({ version: __document.review.state.peek().review.diff, rows: [...document.querySelectorAll('.rv-section .rv-line')].map((node) => [node.querySelectorAll('.rv-number')[1]?.innerText ?? '', node.querySelector('.rv-text').innerText]), holes: (() => { const view = document.querySelector('.rv-scroller').getBoundingClientRect(); const rows = [...document.querySelectorAll('.rv-section .rv-row')].map((node) => node.getBoundingClientRect()).filter(({ top, bottom }) => bottom > view.top && top < view.bottom).sort((a, b) => a.top - b.top); let end = view.top; const holes = []; for (const { top, bottom } of rows) { if (top - end > 12.5) holes.push([end - view.top, top - view.top]); end = Math.max(end, bottom); } if (view.bottom - end > 12.5) holes.push([end - view.top, view.height]); return holes; })(), height: document.querySelector('.rv-content').offsetHeight }); globalThis.__frames = []; let step = 0; const frame = () => { const scroller = document.querySelector('.rv-scroller'); scroller.scrollTop = (step += 9) % Math.max(1, scroller.scrollHeight - scroller.clientHeight); requestAnimationFrame(() => { globalThis.__frames.push(look()); if (!globalThis.__stop) frame(); }); }; frame(); })()");
      await writeFile(at("src/cart.ts"), `// a new first line\n// and a second\n${before}`);
      try {
        await press(page, ".rv-refresh");
        await page.until("the other diff", "globalThis.__frames.some(({ version }) => version !== globalThis.__frames[0].version) && globalThis.__frames.length > 60");
        await new Promise((resolve) => setTimeout(resolve, 300));
        await page.evaluate("globalThis.__stop = true");
        const wrong = await page.evaluate(`(() => {
          const known = new Map();
          const linesOf = (diff) => { if (!known.has(diff)) known.set(diff, new Set(diff.files.flatMap(({ hunks }) => hunks.flatMap(({ lines }) => lines.map(({ newNumber, text }) => (newNumber || '') + '|' + text))))); return known.get(diff); };
          const versions = [...new Set(globalThis.__frames.map(({ version }) => version))];
          return [versions.length, globalThis.__frames.filter(({ rows }) => rows.length === 0 || !versions.some((version) => rows.every(([number, text]) => linesOf(version).has(number.trim() + '|' + text.replace(/\\n$/, ''))))).length];
        })()`);
        same(wrong, [2, 0]);
        // And none is missing: between two rows in view there is at most the gap after a file.
        same(await page.evaluate("globalThis.__frames.flatMap(({ holes }) => holes).slice(0, 5)"), []);
      } finally {
        await writeFile(at("src/cart.ts"), before);
      }
    }],
    ["a folder outside Git shows its files and has no branch or commits", async (page) => {
      // parity: P07-046, P07-022
      await documents.open(page, `review.html?sessionId=${folder}`);
      await files(page, ["todo.txt"]);
      same(await page.evaluate("[document.querySelector('.rv-git'), document.querySelector('.rv-timeline'), document.querySelector('.rv-changed-only')]"), [null, null, null]);
      await rename(plain, `${plain}-away`);
      // parity: P06-022
      try {
        await documents.open(page, `review.html?sessionId=${folder}`);
        await page.until("an empty list and no error", "document.querySelector('.rv-tree-empty')?.innerText === 'No files to show'");
        same(await page.evaluate("document.querySelector('.rv-side').innerText.includes('answer')"), false);
      } finally {
        await rename(`${plain}-away`, plain);
      }
    }],
    ["a second request reaches the open window; its name follows then, and its language at once", async (page) => {
      // parity: P06-001, P06-002, P07-001, P07-008, P07-019
      shell.calls.length = 0;
      await run("shell.openWindow", { window: { kind: "review", sessionId: one, show: "uncommitted" } });
      await documents.open(page, review("branch"));
      // What client-core was asked for is newer than the address the window was made with.
      await files(page, ["NOTES.md", "src/cart.ts"]);
      await run("session.rename", { sessionId: one, title: "Fix the sum" });
      await settled("the Pickle has its new name", () => documents.client.state("dock")?.rows[one]?.title === "Fix the sum");
      await new Promise((resolve) => setTimeout(resolve, 200));
      same(await page.evaluate("document.title"), "Fix the total \u00b7 Changes and Files");
      await run("shell.openWindow", { window: { kind: "review", sessionId: one, show: "branch" } });
      await files(page, ["NOTES.md", "src/cart.ts", "src/gone.ts", "src/new-name.ts", "logo.png", "run.sh"]);
      same(await page.evaluate("document.title"), "Fix the sum \u00b7 Changes and Files");
      same(shell.calls.length, 2);
      await run("settings.change", { changes: [{ path: ["appLanguage"], value: "ko" }, { path: ["appearance"], value: "light" }, { path: ["fontScales", "app"], value: 1.2 }] });
      await page.until("Korean", "document.title === 'Fix the sum \u00b7 \ubcc0\uacbd\uacfc \ud30c\uc77c' || /[\uac00-\ud7a3]/.test(document.title)");
      await page.until("light and larger", "document.documentElement.dataset.theme === 'light' && document.documentElement.style.getPropertyValue('--hud-font-scale') === '1.2'");
      await page.until("the words of the page too", "/[\uac00-\ud7a3]/.test(document.querySelector('.rv-toolbar').innerText)");
      await run("settings.change", { changes: [{ path: ["appLanguage"], value: "en" }, { path: ["appearance"], value: "dark" }, { path: ["fontScales", "app"], value: 1 }] });
    }],
    ["code stays where it is on another display and in another appearance", async (page) => {
      // parity: P06-093
      await documents.open(page, review("uncommitted"));
      await page.until("colored", "document.querySelector('.rv-line .rv-keyword')");
      const look = "(() => { const node = document.querySelector('.rv-line .rv-text'); const { width, height, x } = node.getBoundingClientRect(); return { box: [x, width, height], canvases: document.querySelectorAll('.rv-viewer canvas').length }; })()";
      const before = await page.evaluate(look);
      const color = await style(page, ".rv-line .rv-keyword", "color");
      for (const scale of [1.25, 1.5, 2]) {
        await page.size(1180, 760, scale);
        const now = await page.evaluate(look) as { box: number[]; canvases: number };
        same(now.canvases, 0);
        now.box.forEach((value, index) => near(value, (before as { box: number[] }).box[index]!, 1, `at ${scale}`));
      }
      await run("settings.change", { changes: [{ path: ["appearance"], value: "light" }] });
      await page.until("the colors of the other appearance", `getComputedStyle(document.querySelector('.rv-line .rv-keyword')).color !== ${JSON.stringify(color)}`);
      await run("settings.change", { changes: [{ path: ["appearance"], value: "dark" }] });
      await page.size(1180, 760);
    }],
    ["sizes a reader dragged and the layout they chose are the next window's; at its smallest it all fits", async (page) => {
      await documents.open(page, review("uncommitted"));
      await page.until("the changes", `document.querySelector('${NEW_LINE}')`);
      await page.evaluate("document.querySelector('.rv-resize-x').focus()");
      const width = (await page.box(".rv-side"))!.width;
      await page.key("ArrowRight", { keyCode: 39 });
      await page.until("wider", `document.querySelector('.rv-side').getBoundingClientRect().width > ${width}`);
      const wider = (await page.box(".rv-side"))!.width;
      const layout = await page.evaluate("__document.review.state.peek().review.layout");
      await segment(page, layout === "split" ? "Unified" : "Split");
      const chosen = layout === "split" ? "unified" : "split";
      await settled("it is a setting", async () => { let values: Record<string, unknown> = {}; documents.client.subscribe("settings", (state) => { values = state.values; })(); return values.reviewDiffLayout === chosen && values.reviewSidebarWidth === wider; });
      await documents.open(page, review("uncommitted"), { width: 760, height: 480 });
      await page.until("the changes again", "document.querySelector('.rv-scroller')");
      same(await page.evaluate("__document.review.state.peek().review.layout"), chosen);
      same(await page.evaluate("[document.documentElement.scrollWidth, document.documentElement.scrollHeight]"), [760, 480]);
      await segment(page, layout === "split" ? "Split" : "Unified");
    }],
    ["Ctrl+W closes the window from anywhere, and a deleted Pickle takes its window and its review along", async (page) => {
      // parity: P07-010, P07-013, P06-167
      await documents.open(page, review("uncommitted"));
      await page.until("the changes", `document.querySelector('${NEW_LINE}')`);
      const closes = "globalThis.__closed ?? 0";
      await page.evaluate("(() => { __document.page.shell.close = () => { globalThis.__closed = (globalThis.__closed ?? 0) + 1; }; })()");
      await page.click(".rv-sidebar .rv-field input");
      await page.key("w", { code: "KeyW", keyCode: 87, modifiers: CTRL });
      same(await page.evaluate(closes), 1);
      // With the Korean input source, which names the key by its letter.
      await page.key("\u3148", { code: "KeyW", keyCode: 87, modifiers: CTRL });
      same(await page.evaluate(closes), 2);
      await comment(page, "Gone with the Pickle");
      await settled("it is saved", async () => (await run("review.load", { sessionId: one })).saved !== null);
      await run("session.archive", { sessionId: one, mode: "stopThenArchive" });
      await new Promise((resolve) => setTimeout(resolve, 300));
      same(await page.evaluate(closes), 2);
      await run("session.delete", { sessionId: one });
      await page.until("the window closes", `(${closes}) === 3`, 30_000);
      await page.evaluate("__document.review.actions.setOverallNote('still typing')");
      await new Promise((resolve) => setTimeout(resolve, 100));
      same(await run("review.load", { sessionId: one }), { saved: null, kept: null });
    }],
  ]);
} finally {
  await documents.stop();
}
