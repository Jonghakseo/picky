#!/usr/bin/env tsx
/** Pictures in the conversation and what was on the screen, row by row of the parity ledger. `pnpm --dir web/desktop exec tsx tools/pictures-check.ts [name part ...]`. */
import { agent, answers, change, has, items, open, press, sent, site, system, TALL, text, time, user, type Item } from "./card-kit";
import { boxes, boxOf, choose, draws, menuOn, one, onWindows, styleOf, token } from "./bubble-kit";
import { uponArrival } from "./pixels";
import { near, ok, runChecks, same, type Page } from "./checks";

/** Files by path: `size` is what their beginning says, `drawn` what their bytes are. */
interface Held { size?: [number, number]; drawn?: [number, number] | "broken"; modifiedAt?: string }
const files = (page: Page, held: Record<string, Held>, more: Record<string, string> = {}): Promise<void> => page.evaluate(`(() => {
  globalThis.__files = ${JSON.stringify(held)};
  const [table, waiting] = [{ ${Object.entries(more).map(([name, source]) => `${JSON.stringify(name)}: ${source}`).join(", ")} }, []];
  globalThis.__bytes = () => { for (const answer of waiting.splice(0)) answer(); };
  __picky.source.answer = (name, args) => {
    if (table[name]) return table[name](args);
    if (name === "file.describe") {
      const file = __files[args.path];
      return file ? { ok: true, value: { fileId: args.path, path: args.path, name: "x", kind: "image", mime: "image/svg+xml", size: 9, modifiedAt: file.modifiedAt ?? "a", ...(file.size ? { pixels: { width: file.size[0], height: file.size[1] } } : {}) } } : { ok: false, error: { code: "notFound", message: "", uncertain: false } };
    }
    if (name === "file.read") {
      const drawn = __files[args.fileId]?.drawn;
      const answer = () => { const [width, height] = drawn ?? []; const text = drawn === "broken" ? "none" : '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '"><rect width="100%" height="100%" fill="red"/></svg>'; return { ok: true, value: { base64: btoa(text), size: 9, next: null } }; };
      return drawn ? answer() : new Promise((resolve) => waiting.push(() => resolve({ ok: true, value: { base64: btoa("none"), size: 9, next: null } })));
    }
    return { ok: true, value: null };
  };
})()`);
const read = (path: string): Item => system({ toolImage: { toolName: "read", path, mimeType: "image/png" } });
const looked = (path: string, more: object = {}): object => ({ path, label: "Main", widthInPixels: 1600, heightInPixels: 1000, ...more });
const request = (screenshots: object[], more: object = {}): Item => user("Look", { screenContext: { capturedAt: time(0), screenshots, ...more } });
/** The card on a conversation that shows these files. */
async function shown(page: Page, session: object, held: Record<string, Held>, more: Record<string, string> = {}): Promise<void> {
  await open(page, items(user("Before")), TALL);
  await files(page, held, more);
  await change(page, session);
}
const sizes = (page: Page, selector: string): Promise<number[][]> => boxes(page, selector).then((list) => list.map(({ width, height }) => [width, height]));
const opened = (page: Page): Promise<unknown[]> => sent(page, "shell.openFile");

try {
  await runChecks("pictures", [
    ["a picture a tool read has its file's name over it and the shape of a reply", async (page) => {
      const long = `C:\\Users\\me\\Pictures\\a-screenshot-with-${"a-very-long-name-".repeat(4)}of-the-cart.png`;
      await shown(page, items(user("Go"), read("C:\\Users\\me\\shot.png"), read(long), read("/Users/me/other.png")), { "C:\\Users\\me\\shot.png": { size: [1120, 700], drawn: [1120, 700] }, [long]: { size: [1120, 700], drawn: [1120, 700] }, "/Users/me/other.png": { size: [1120, 700], drawn: [1120, 700] } });
      await page.until("the pictures", "document.querySelectorAll('.tool-image img').length === 3");
      // parity: P01-183
      const names = "[...document.querySelectorAll('.tool-image-name .pn-middle-shown')].map((node) => node.textContent)";
      const [first, cut, third] = await page.evaluate(names) as [string, string, string];
      same([first, third], ["shot.png", "other.png"]);
      ok(/^a-screenshot-with-a.*….*of-the-cart\.png$/.test(cut), `cut in the middle: ${cut}`);
      same(await page.evaluate("[...document.querySelectorAll('.tool-image-caption')].map((node) => node.title)"), ["C:\\Users\\me\\shot.png", long, "/Users/me/other.png"]);
      ok(await draws(page, one(".tool-image-caption"), "photo"), "the mark of a photo");
      same([await styleOf(page, one(".tool-image-caption"), "color", "font-size"), await styleOf(page, one(".tool-image-name"), "color")], [[await token(page, "text-secondary"), "10.5px"], [await token(page, "text-tertiary")]]);
      same(await styleOf(page, one(".tool-image-thumb"), "border-radius", "background-color", "overflow"), ["12px 12px 12px 4px", await token(page, "surface2"), "hidden"]);
      const [caption, picture] = [await boxOf(page, one(".tool-image-caption", 1)), await boxOf(page, one(".tool-image-thumb", 1))];
      ok(caption.bottom <= picture.y && caption.right <= picture.x + 280, "over it, and no wider");
      // parity: P01-188
      await page.click(".tool-image-thumb");
      same(await opened(page), [{ sessionId: "one", path: "C:\\Users\\me\\shot.png" }]);
      same(await page.evaluate("[document.querySelector('.tool-image-thumb').title, document.querySelector('.tool-image-thumb').getAttribute('aria-label')]"), ["Open Image", "Image read: shot.png"]);
    }],
    ["it is half its pixels, within 280 by 220, and never under 48", async (page) => {
      // parity: P01-184
      const cases: Array<[pixels: [number, number], drawn: [number, number]]> = [[[300, 200], [150, 100]], [[1120, 700], [280, 175]], [[1000, 2000], [110, 220]], [[4000, 400], [280, 48]], [[20, 20], [48, 48]], [[560, 440], [280, 220]]];
      const at = (index: number): string => `/tmp/${index}.png`;
      await shown(page, items(user("Go"), ...cases.map((_, index) => read(at(index)))), Object.fromEntries(cases.map(([size], index) => [at(index), { size, drawn: size }])));
      await page.until("the pictures", `document.querySelectorAll('.tool-image img').length === ${cases.length}`);
      same(await sizes(page, ".tool-image-thumb"), cases.map(([, drawn]) => drawn));
      // Whole, not cut.
      same(await styleOf(page, one(".tool-image img"), "object-fit"), ["contain"]);
    }],
    ["its row has its size from the first moment, and the picture follows without a jump", async (page) => {
      // parity: P01-185
      // The height of the row in every frame in which the conversation can be seen; "" is a frame without one.
      const watch = "(() => { globalThis.__heights = []; const look = () => { const isSeen = document.querySelector('.hud-card:not(.is-opening) .msgs'); const row = document.querySelector('.tool-image'); if (isSeen) globalThis.__heights.push(row ? row.offsetHeight : ''); requestAnimationFrame(look); }; look(); })()";
      const heights = async (): Promise<unknown[]> => {
        await page.until("a frame with the row", "typeof globalThis.__heights.at(-1) === 'number'");
        return page.evaluate("[...new Set(globalThis.__heights)]");
      };
      await open(page, items(user("Go")), TALL);
      await files(page, { "/tmp/a.png": { size: [1000, 600] } });
      await page.evaluate(watch);
      await change(page, items(user("Go"), read("/tmp/a.png"), agent("After")));
      await page.until("its place", has(".tool-image-thumb"));
      same([await sizes(page, ".tool-image-thumb"), await page.evaluate("document.querySelector('.tool-image img')")], [[[280, 168]], null]);
      const row = (await boxOf(page, one(".tool-image"))).height;
      await page.evaluate("__bytes()");
      await page.until("what came cannot be drawn", has(".tool-image-thumb svg"));
      same(await heights(), ["", row]);
      // A conversation that opens waits for the sizes, so that it does not move once it is seen, and stands at its end.
      const turns = Array.from({ length: 6 }, (_, index) => [user(`Turn ${index}`), agent("line\n\n".repeat(8))]).flat();
      await open(page, items(...turns, read("/tmp/a.png"), agent("After")));
      await files(page, { "/tmp/a.png": { size: [1000, 600], drawn: [1000, 600] } });
      await press(page, ".hud-card-close");
      await page.until("closed", "document.querySelector('[data-card]') === null");
      await page.evaluate("(() => { const { answer } = __picky.source; __picky.source.answer = (name, args) => (name === 'file.describe' ? new Promise((resolve) => setTimeout(() => resolve(answer(name, args)), 60)) : answer(name, args)); })()");
      await page.evaluate(watch);
      await page.click('[data-row="one"]');
      await page.until("the picture", has("[data-card=one]:not(.is-opening) .tool-image img"));
      same(await heights(), [row]);
      const place = await page.evaluate("(() => { const node = document.querySelector('.room-scroll'); return [node.scrollHeight, node.clientHeight, node.scrollTop]; })()") as [number, number, number];
      ok(place[0] > place[1], "it scrolls");
      near(place[0] - place[1] - place[2], 0, 1, `at the end ${place}`);
    }],
    ["a picture that arrives keeps a reader at the end there, and moves nobody else", async (page) => {
      const turns = Array.from({ length: 6 }, (_, index) => [user(`Turn ${index}`), agent("line\n\n".repeat(8))]).flat();
      await open(page, items(...turns));
      await files(page, { "/tmp/a.png": { size: [1000, 600], drawn: [1000, 600] }, "/tmp/b.png": { size: [1000, 600], drawn: [1000, 600] } });
      const place = "(() => { const node = document.querySelector('.room-scroll'); return [node.scrollTop, node.scrollHeight - node.clientHeight - node.scrollTop]; })()";
      await change(page, items(...turns, read("/tmp/a.png")));
      await page.until("the picture, whole", `document.querySelector('.tool-image img') && ${place}[1] < 1`);
      await page.evaluate("(() => { document.querySelector('.room-scroll').scrollTop = 200; })()");
      await page.evaluate("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
      await change(page, items(...turns, read("/tmp/a.png"), read("/tmp/b.png")));
      await page.until("another picture", "document.querySelectorAll('.tool-image img').length === 2");
      same((await page.evaluate(place) as number[])[0], 200);
    }],
    ["a file written anew at the same path is another picture, of its own size", async (page) => {
      // parity: P01-186
      await shown(page, items(user("Go"), read("/tmp/a.png")), { "/tmp/a.png": { size: [300, 200], drawn: [300, 200] } });
      await page.until("the picture", has(".tool-image img"));
      const source = await page.evaluate("document.querySelector('.tool-image img').src");
      same(await sizes(page, ".tool-image-thumb"), [[150, 100]]);
      await page.evaluate("(() => { __files['/tmp/a.png'] = { size: [200, 400], drawn: [200, 400], modifiedAt: 'b' }; })()");
      await change(page, items(user("Go")));
      await page.until("away", "document.querySelector('.tool-image') === null");
      await change(page, items(user("Go"), read("/tmp/a.png")));
      await page.until("the new size", "document.querySelector('.tool-image-thumb')?.offsetHeight === 200");
      same(await sizes(page, ".tool-image-thumb"), [[100, 200]]);
      await page.until("the new picture", `document.querySelector('.tool-image img') && document.querySelector('.tool-image img').src !== ${JSON.stringify(source)} && document.querySelector('.tool-image img').naturalHeight === 400`);
      // One that did not change is not read a second time.
      const reads = (await sent(page, "file.read")).length;
      await change(page, items(user("Go")));
      await change(page, items(user("Go"), read("/tmp/a.png")));
      await page.until("again", has(".tool-image img"));
      same((await sent(page, "file.read")).length, reads);
    }],
    ["one that is gone says so, and one that cannot be drawn keeps its frame", async (page) => {
      // parity: P01-187
      await shown(page, items(user("Go"), read("/tmp/gone.png"), read("/tmp/broken.png")), { "/tmp/broken.png": { size: [1120, 700], drawn: "broken" } });
      await page.until("both", "document.querySelector('.tool-image-missing') && document.querySelector('.tool-image-thumb svg')");
      same(await text(page, ".tool-image-missing"), ["Image not found"]);
      ok(await draws(page, one(".tool-image-missing"), "photo.badge.exclamationmark"), "a broken photo");
      same([await sizes(page, ".tool-image-thumb"), await page.evaluate("document.querySelectorAll('.tool-image-thumb img').length"), await draws(page, one(".tool-image-thumb"), "photo.badge.exclamationmark")], [[[280, 175]], 0, true]);
      same(await styleOf(page, one(".tool-image-missing"), "color", "background-color", "padding", "border-radius"), [await token(page, "text-tertiary"), await token(page, "surface2"), "8px 12px", "12px 12px 12px 4px"]);
    }],
    ["one that could not be read is tried again the next time its row appears", async (page) => {
      // parity: P01-187
      await shown(page, items(user("Go"), read("/tmp/a.png")), { "/tmp/a.png": { size: [300, 200], drawn: "broken" } });
      await page.until("its frame alone", has(".tool-image-thumb svg"));
      // The same file, as large and as old as before.
      await page.evaluate("(() => { __files['/tmp/a.png'].drawn = [300, 200]; })()");
      await change(page, items(user("Go")));
      await page.until("away", "document.querySelector('.tool-image') === null");
      await change(page, items(user("Go"), read("/tmp/a.png")));
      await page.until("the picture", has(".tool-image img"));
      same(await sizes(page, ".tool-image-thumb"), [[150, 100]]);
    }],
    ["the right button on a picture leads to its folder and its path", async (page) => {
      // parity: P01-189
      await onWindows(page, async () => {
        await shown(page, items(user("Go"), read("/tmp/a.png")), { "/tmp/a.png": { size: [300, 200], drawn: [300, 200] } });
        await page.until("the picture", has(".tool-image img"));
      });
      same(await menuOn(page, one(".tool-image-thumb")), ["Reveal in File Explorer", "Copy Path"]);
      await choose(page, "Reveal in File Explorer");
      same(await opened(page), [{ sessionId: "one", path: "/tmp/a.png", reveal: true }]);
      await menuOn(page, one(".tool-image-caption"));
      await choose(page, "Copy Path");
      same(await sent(page, "shell.writeClipboard"), [{ text: "/tmp/a.png" }]);
    }],
    ["the screens that went with a request are under it, each as wide as the others", async (page) => {
      const [wide, tall, flat] = [looked("/tmp/a.png"), looked("/tmp/b.png", { widthInPixels: 1000, heightInPixels: 2000 }), looked("/tmp/c.png", { widthInPixels: 4000, heightInPixels: 400 })];
      const held: Record<string, Held> = { "/tmp/a.png": { size: [1600, 1000], drawn: [1600, 1000] }, "/tmp/b.png": { size: [1000, 2000], drawn: [1000, 2000] }, "/tmp/c.png": { size: [4000, 400], drawn: [4000, 400] } };
      // parity: P01-190
      await shown(page, items(request([wide]), request([tall]), request([wide, tall, flat])), held);
      await page.until("the pictures", "document.querySelectorAll('.screen-context-thumb img').length === 5");
      same(await sizes(page, ".screen-context-thumb"), [[132, 83], [132, 120], [103, 64], [103, 120], [103, 32]]);
      same(await styleOf(page, one(".screen-context-thumb img"), "object-fit"), ["cover"]);
      const [bubble, row, last] = [await boxOf(page, one(".bubble--user", 2)), await boxOf(page, one(".screen-context-thumbs", 2)), await boxOf(page, one(".screen-context-thumb", 4))];
      ok(row.y >= bubble.bottom, "under the message");
      near(row.y - bubble.bottom, 4, 0.5, "the gap");
      same(last.right, bubble.right);
      // parity: P01-191
      await shown(page, items(request([wide, tall]), request([tall]), agent("After")), { "/tmp/a.png": held["/tmp/a.png"]! });
      await page.until("the one that is left", has(".screen-context-thumb img"));
      same(await sizes(page, ".screen-context-thumb"), [[132, 83]]);
      const [message, reply] = [await boxOf(page, one(".bubble--user", 1)), await boxOf(page, one(".bubble--agent"))];
      await shown(page, items(user("Look"), user("Look"), agent("After")), {});
      const [bare, answer] = [await boxOf(page, one(".bubble--user", 1)), await boxOf(page, one(".bubble--agent"))];
      same(reply.y - message.bottom, answer.y - bare.bottom);
    }],
    ["a screen darkens under the pointer and offers what else was sent", async (page) => {
      // parity: P01-192
      const shots = [looked("/tmp/a.png", { isCursorScreen: true }), looked("/tmp/b.png")];
      const held: Record<string, Held> = { "/tmp/a.png": { size: [1600, 1000], drawn: [1600, 1000] }, "/tmp/b.png": { size: [1600, 1000], drawn: [1600, 1000] } };
      await onWindows(page, () => shown(page, items(request(shots)), held));
      await page.until("the pictures", "document.querySelectorAll('.screen-context-thumb img').length === 2");
      const look = (): Promise<unknown> => page.evaluate("[...document.querySelectorAll('.screen-context-cell')].map((node) => [getComputedStyle(node.querySelector('.screen-context-thumb'), '::after').backgroundColor, getComputedStyle(node.querySelector('.screen-context-info')).opacity])");
      const rest = ["rgba(0, 0, 0, 0)", "0"];
      await page.move({ x: 5, y: 5 });
      await page.until("at rest", "document.querySelector('.screen-context-cell[data-hover]') === null");
      same(await look(), [rest, rest]);
      const [first, second] = await boxes(page, ".screen-context-cell");
      await page.move({ x: first!.x + 10, y: first!.y + 10 });
      await page.until("under the pointer", has(".screen-context-cell[data-hover]"));
      same(await look(), [["rgba(0, 0, 0, 0.16)", "1"], rest]);
      const info = await boxOf(page, one(".screen-context-info"));
      same([info.right, info.bottom], [first!.right, first!.bottom]);
      await page.move({ x: second!.x + 10, y: second!.y + 10 });
      await page.until("the other", `${one(".screen-context-cell", 1)}.matches('[data-hover]')`);
      same(await look(), [rest, ["rgba(0, 0, 0, 0.16)", "1"]]);
      // parity: P01-193
      await page.click({ x: first!.x + 10, y: first!.y + 10 });
      same(await opened(page), [{ sessionId: "one", path: "/tmp/a.png" }]);
      const menu = await menuOn(page, one(".screen-context-thumb", 1));
      same(menu, ["Open Image", "Show Screen Context", "Reveal in File Explorer", "Copy Path"]);
      await choose(page, "Reveal in File Explorer");
      await menuOn(page, one(".screen-context-thumb", 1));
      await choose(page, "Copy Path");
      await menuOn(page, one(".screen-context-thumb", 1));
      await choose(page, "Open Image");
      same([(await opened(page)).slice(1), await sent(page, "shell.writeClipboard")], [[{ sessionId: "one", path: "/tmp/b.png", reveal: true }, { sessionId: "one", path: "/tmp/b.png" }], [{ text: "/tmp/b.png" }]]);
      await menuOn(page, one(".screen-context-thumb", 1));
      await page.evaluate("[...document.querySelectorAll('.hud-menu-item')].find((node) => node.innerText === 'Show Screen Context').click()");
      await page.until("the details", has(".sc-details"));
      await page.key("Escape", { keyCode: 27 });
      await page.until("away", "document.querySelector('.sc-details') === null");
      // parity: P01-197
      const { nodes } = await page.send("Accessibility.getFullAXTree") as { nodes: Array<{ role?: { value: string }; name?: { value: string } }> };
      const names = nodes.filter(({ role }) => role?.value === "button").map(({ name }) => name?.value);
      same(names.filter((name) => /^(Screen sent|Show Screen)/.test(name ?? "")), ["Screen sent with this message: Cursor screen 1600×1000", "Show Screen Context", "Screen sent with this message: Other screen 1600×1000", "Show Screen Context"]);
    }],
    ["what was on the screen is told in a popover that moves nothing", async (page) => {
      const long = "word ".repeat(120).trim();
      const captured = await page.evaluate("(() => { const at = new Date(); at.setHours(15, 12, 0, 0); return at.toISOString(); })()") as string;
      const path = `/var/folders/zz/${"deep-folder/".repeat(5)}capture-1.png`;
      const all = { appName: "Safari", windowTitle: long, url: "https://example.com/cart", selectedText: long, capturedAt: captured };
      const held: Record<string, Held> = { [path]: { size: [1600, 1000], drawn: [1600, 1000] }, "/tmp/b.png": { size: [1600, 1000], drawn: [1600, 1000] } };
      await shown(page, items(request([looked(path, { isCursorScreen: true }), looked("/tmp/b.png")], all), agent("After")), held);
      await page.until("the pictures", "document.querySelectorAll('.screen-context-thumb img').length === 2");
      const below = (await boxOf(page, one(".bubble--agent"))).y;
      const cell = await boxOf(page, one(".screen-context-cell"));
      await page.click({ x: cell.right - 8, y: cell.bottom - 8 });
      await page.until("the details", has(".sc-details"));
      // parity: P01-194
      const [details, row] = [await boxOf(page, one(".sc-details")), await boxOf(page, one(".screen-context-thumbs"))];
      same([details.width, (await boxOf(page, one(".bubble--agent"))).y, await page.evaluate("document.querySelector('.hud-card .sc-details')")], [320, below, null]);
      ok(details.y >= row.bottom, "under the pictures");
      same(await text(page, ".sc-details > strong"), ["Screen context sent"]);
      same(await text(page, ".sc-details dt"), ["App", "Window", "URL", "Selected text", "Screens", "Captured"]);
      const values = await text(page, ".sc-details dd");
      same([values[0], values[2], values[4], values[5]!.replaceAll("\u202f", " ")], ["Safari", "https://example.com/cart", "Cursor screen 1600×1000 · Other screen 1600×1000", "Today at 3:12 PM"]);
      // parity: P01-195
      const lines = await page.evaluate("[...document.querySelectorAll('.sc-details dd')].map((node) => [Math.round(node.offsetHeight / document.querySelector('.sc-details dd').offsetHeight), node.scrollHeight > node.clientHeight + 1])");
      same(lines, [[1, false], [3, true], [1, false], [2, true], [2, false], [1, false]]);
      same(await page.evaluate("[...document.querySelectorAll('.sc-details dd')].map((node) => node.title).slice(0, 4)"), ["Safari", long, "https://example.com/cart", `“${long}”`]);
      const name = await boxOf(page, one(".sc-details dd"));
      await page.drag({ x: name.x + 1, y: name.y + 7 }, { x: name.x + 60, y: name.y + 7 });
      await page.mouse("mouseReleased", { x: name.x + 60, y: name.y + 7 });
      same(await page.evaluate("getSelection().toString().trim()"), "Safari");
      const cut = await page.evaluate("document.querySelector('.sc-path .pn-middle-shown').textContent") as string;
      ok(/^\/var\/.*….*capture-1\.png$/.test(cut), `cut in the middle: ${cut}`);
      same(await page.evaluate("document.querySelector('.sc-path > span').title"), path);
      await press(page, ".sc-path > button");
      same(await opened(page), [{ sessionId: "one", path, reveal: true }]);
      // parity: P01-196
      await page.key("Escape", { keyCode: 27 });
      await page.until("away", "document.querySelector('.sc-details') === null");
      same([await page.evaluate("document.querySelector('[data-card]') !== null"), await sent(page, "session.abort")], [true, []]);
      // Also while the Pickle runs, where Esc alone stops it.
      await change(page, { meta: { status: "running" } });
      await page.evaluate("document.querySelector('.screen-context-info').click()");
      await page.until("the details", has(".sc-details"));
      await page.key("Escape", { keyCode: 27 });
      await page.until("away", "document.querySelector('.sc-details') === null");
      same(await sent(page, "session.abort"), []);
      // Esc in the turn it appears is for it as well.
      await uponArrival(page, ".sc-details", "(node) => (document.activeElement ?? node).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))");
      await page.evaluate("document.querySelector('.screen-context-info').click()");
      await page.until("it came and went", "document.querySelector('.sc-details') === null && document.querySelector('.screen-context-info[aria-expanded=false]')");
      same([await sent(page, "session.abort"), await page.evaluate("document.querySelector('[data-card]') !== null")], [[], true]);
      // parity: P01-194
      await shown(page, items(request([looked(path)], { capturedAt: undefined, appName: " " })), held);
      await page.until("the picture", has(".screen-context-thumb img"));
      await page.evaluate("document.querySelector('.screen-context-info').click()");
      await page.until("the details", has(".sc-details"));
      same(await text(page, ".sc-details dt"), ["Screens"]);
    }],
  ]);
} finally {
  await site.close();
}
