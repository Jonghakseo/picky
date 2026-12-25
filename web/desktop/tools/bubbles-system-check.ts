#!/usr/bin/env tsx
/** What extensions say, compaction, and the working line, row by row of the parity ledger. `pnpm --dir web/desktop exec tsx tools/bubbles-system-check.ts [name part ...]`. */
import { agent, change, has, items, lines, media, open, press, site, system, TALL, text, user, type Item } from "./card-kit";
import { boxes, boxOf, card, colorOf, noMenuOn, one, styleOf, token, unfolding } from "./bubble-kit";
import { near, ok, runChecks, same, type Page } from "./checks";

const failed = (message: string): Item => system({ text: `Auto-compaction failed: 429\n${message}`.trim() });
const compacted = (more: object): Item => system({ text: "Session compacted", presentation: { code: "sessionCompacted" }, compaction: { tokensBefore: 128_000, ...more } });
const line = (page: Page, shown: object | null, more: object = {}): Promise<void> => change(page, { presence: { writing: false, preparingTool: false, retry: null, line: shown }, ...more });
const reads = (page: Page, words: string): Promise<void> => page.until(words, `document.querySelector('.presence-text')?.innerText.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(words)}`);

try {
  await runChecks("bubbles-system", [
    ["a notice names its extension and level, in the level's colors", async (page) => {
      // parity: P01-095
      await open(page, items(user("Go"), system({ notifyType: "info", text: "one" }), system({ notifyType: "warning", text: "two" }), system({ notifyType: "error", text: "three" })), TALL);
      same(await text(page, ".notify-label"), ["Extension", "Extension", "Extension"]);
      same(await text(page, ".notify-level"), ["Info", "Warning", "Error"]);
      same(await page.evaluate("[...document.querySelectorAll('.notify-head > svg')].map((node) => node.dataset.sfSymbol)"), ["info.circle.fill", "exclamationmark.triangle.fill", "xmark.octagon.fill"]);
      for (const [index, name] of ["info", "warning-text", "destructive-text"].entries()) {
        const mixed = (share: number, base = "transparent"): Promise<string> => colorOf(page, `color-mix(in srgb, var(--ds-color-${name}) ${share}%, ${base})`);
        const [fill, base, border, radius] = await styleOf(page, one(".notify", index), "background-image", "background-color", "box-shadow", "border-radius") as [string, string, string, string];
        const tint = await mixed(5.5);
        same([fill, base, border, radius], [`linear-gradient(0deg, ${tint}, ${tint}), none`, await colorOf(page, "color-mix(in srgb, var(--ds-color-surface3) 86%, transparent)"), `${await mixed(34)} 0px 0px 0px 0.7px inset`, "12px 12px 12px 4px"]);
        same(await styleOf(page, one(".notify-level", index), "color", "background-color"), [await token(page, name), await mixed(12)]);
        same(await styleOf(page, one(".notify-head", index), "color"), [await token(page, name)]);
      }
      same((await boxes(page, ".notify")).map(({ width }) => width), [400, 400, 400]);
      await card(page, 646);
      await page.until("a wider card", "document.querySelector('.notify').offsetWidth === 592");
    }],
    ["a long notice is cut after four lines or 180 characters and opens in place", async (page) => {
      // parity: P01-096
      await open(page, items(user("Go"), system({ notifyType: "info", text: lines(6) }), system({ notifyType: "info", text: "x".repeat(200) }), system({ notifyType: "info", text: lines(4) }), system({ notifyType: "info", text: "x".repeat(180) })), TALL);
      const body = (index: number): Promise<string> => page.evaluate(`${one(".notify", index)}.querySelector('.notify-body').innerText`);
      same([await body(0), await body(1), await body(2), await body(3)], [`${lines(4)}...`, `${"x".repeat(180)}...`, lines(4), "x".repeat(180)]);
      same(await page.evaluate("[...document.querySelectorAll('.notify')].map((node) => node.querySelector('.notify-expand')?.innerText.trim() ?? null)"), ["Expand", "Expand", null, null]);
      const [button, box] = [one(".notify-expand"), one(".notify")];
      const run = { duration: 160, easing: "ease-in-out", grows: true };
      same(await unfolding(page, button, box), run);
      same([await body(0), await page.evaluate(`${button}.innerText.trim()`)], [lines(6), "Show less"]);
      same(await unfolding(page, button, box), run);
      same(await body(0), `${lines(4)}...`);
      // It never leads to a report.
      same([await page.evaluate("document.querySelector('.msgs .is-report')"), await noMenuOn(page, box), await page.evaluate("document.querySelector('.hud-side-panel')")], [null, true, null]);
    }],
    ["an extension's words lose their terminal colors, and one without a level is information", async (page) => {
      // parity: P01-097
      await open(page, items(user("Go"), system({ notifyType: "warning", text: "\u001b[1;31mred\u001b[0m and plain" }), system({ customType: "deploy", text: "\u001b[32mgreen\u001b[0m" })), TALL);
      same([await text(page, ".notify-body"), await text(page, ".xmsg-body")], [["red and plain"], ["green"]]);
      same(await page.evaluate("document.querySelector('.msgs').textContent.includes('\\u001b')"), false);
    }],
    ["an extension's message has its type and its text in the code font, on a neutral bubble", async (page) => {
      await open(page, items(user("Go"), system({ customType: "deploy-status", text: "job 1\n  12 files\n\njob 2\n  waits" }), system({ customType: "short", text: "one line" }), system({ customType: "many", text: Array.from({ length: 14 }, (_, index) => `block ${index + 1}`).join("\n\n") })), TALL);
      const [head, body, box] = [one(".xmsg-head"), one(".xmsg-body"), one(".xmsg")];
      // parity: P01-098
      const [family, ...rest] = await styleOf(page, body, "font-family", "font-size", "font-weight", "color", "user-select", "white-space-collapse");
      ok(family!.includes("D2Coding"), family!);
      same(rest, ["11px", "400", await token(page, "text-secondary"), "auto", "preserve"]);
      same(await styleOf(page, one(".xmsg-type"), "font-family", "font-size", "color"), [family, "10.5px", await token(page, "text-tertiary")]);
      same(await styleOf(page, box, "background-color", "box-shadow", "width"), [await colorOf(page, "color-mix(in srgb, var(--ds-color-surface3) 86%, transparent)"), `${await colorOf(page, "color-mix(in srgb, var(--ds-color-border-subtle) 60%, transparent)")} 0px 0px 0px 0.7px inset`, "400px"]);
      ok((await boxOf(page, body)).y >= (await boxOf(page, head)).bottom, "the text under its type");
      const at = await boxOf(page, body);
      await page.drag({ x: at.x + 1, y: at.y + 6 }, { x: at.x + 60, y: at.y + 6 });
      await page.mouse("mouseReleased", { x: at.x + 60, y: at.y + 6 });
      same(await page.evaluate("getSelection().toString().trim()"), "job 1");
      // parity: P01-099
      const shown = (): Promise<unknown[]> => page.evaluate(`[${head}.querySelector('svg').dataset.sfSymbol, ${head}.innerText.replace(/\\s+/g, ' ').trim(), ${body}.innerText]`);
      const [folded, whole] = [["chevron.right", "deploy-status +3 lines", "job 1\njob 2"], ["chevron.down", "deploy-status", "job 1\n  12 files\n\njob 2\n  waits"]];
      same(await shown(), folded);
      const run = { duration: 150, easing: "ease-out", grows: true };
      same(await unfolding(page, head, box), run);
      same(await shown(), whole);
      // parity: P01-101
      const spoken = `[${head}.getAttribute('aria-label'), ${head}.getAttribute('aria-expanded')]`;
      same(await page.evaluate(spoken), ["deploy-status", "true"]);
      same(await unfolding(page, head, box), run);
      same(await page.evaluate(spoken), ["deploy-status", "false"]);
      const { nodes } = await page.send("Accessibility.getFullAXTree") as { nodes: Array<{ role?: { value: string }; name?: { value: string }; properties?: Array<{ name: string; value: { value: unknown } }> }> };
      const button = nodes.find(({ role, name }) => role?.value === "button" && name?.value === "deploy-status");
      same(button?.properties?.find(({ name }) => name === "expanded")?.value.value, false);
      // parity: P01-099
      same(await shown(), folded);
      same(await page.evaluate(`(() => { const short = ${one(".xmsg", 1)}; return [short.innerText.trim().split(/\\n+/), short.querySelectorAll('button, svg').length]; })()`), [["short", "one line"], 0]);
      same(await page.evaluate(`${one(".xmsg", 2)}.querySelector('.xmsg-body').innerText.split("\\n")`), Array.from({ length: 10 }, (_, index) => `block ${index + 1}`));
      same((await text(page, ".xmsg-more")).at(-1), "+17 lines");
    }],
    ["while it is compacted the conversation lies under a blur that takes its clicks", async (page) => {
      await open(page, items(user("Go"), agent("[a](a.md) ".repeat(80))));
      await change(page, { meta: { status: "running", lastSummary: "Compacting conversation" } });
      await page.until("the cover", has(".hud-card-compacting"));
      const [cover, label] = [await boxOf(page, one(".hud-card-compacting")), await boxOf(page, one(".hud-card-compacting-label"))];
      // parity: P01-102
      same(await styleOf(page, one(".hud-card-compacting"), "backdrop-filter", "background-color"), ["blur(20px)", await colorOf(page, "color-mix(in srgb, var(--ds-color-surface1) 56%, transparent)")]);
      const under = await boxOf(page, one(".room-scroll"));
      same([cover.x, cover.y, cover.width, cover.height], [under.x, under.y, under.width, under.height]);
      near(label.x + label.width / 2, cover.x + cover.width / 2, 0.5, "in the middle");
      near(label.y + label.height / 2, cover.y + cover.height / 2, 0.5, "in the middle");
      same(await text(page, ".hud-card-compacting"), ["Compacting…"]);
      const [spins, size, tint] = await styleOf(page, one(".hud-card-compacting .recovery-spinner"), "animation-iteration-count", "width", "border-right-color");
      same([spins, size, tint], ["infinite", "12px", await token(page, "info")]);
      ok(parseFloat((await styleOf(page, one(".hud-card-compacting-label"), "border-radius"))[0]!) >= label.height / 2, "a capsule");
      const link = await boxOf(page, one(".msgs .md-file-link", 3));
      await page.click({ x: link.x + 3, y: link.y + 5 });
      same(await page.evaluate("__picky.source.sent.filter(({ name }) => name === 'shell.openFile').length"), 0);
      // parity: P01-103
      await media(page, "prefers-reduced-transparency", "reduce");
      same(await styleOf(page, one(".hud-card-compacting"), "backdrop-filter", "background-color"), ["none", await token(page, "surface1")]);
      await page.send("Emulation.setEmulatedMedia", { features: [] });
    }],
    ["a finished compaction is one quiet line with a check, and a press shows what was kept", async (page) => {
      await open(page, items(user("Go"), compacted({ tokensAfter: 21_400, summary: lines(9) }), compacted({ tokensAfter: 940 }), compacted({ tokensBefore: 9_500, tokensAfter: 2_040 }), compacted({ tokensBefore: 999 }), compacted({ tokensBefore: 9_960, tokensAfter: 1_000 })), TALL);
      // parity: P01-104
      const head = one(".compact-done-head");
      same(await page.evaluate("[...document.querySelectorAll('.compact-done-head > svg')].map((node) => node.dataset.sfSymbol)"), Array(5).fill("checkmark.circle"));
      same((await text(page, ".compact-done-head"))[0], "Conversation compacted 128k → ~21k");
      same(await styleOf(page, head, "color"), [await token(page, "text-tertiary")]);
      // parity: P01-105
      same(await text(page, ".compact-done-tokens"), ["128k → ~21k", "128k → ~940", "9.5k → ~2k", "999", "10k → ~1k"]);
      // parity: P01-106
      await page.evaluate(`${head}.click()`);
      await page.until("open", has(".compact-done-detail"));
      same(await page.evaluate("document.querySelector('.compact-done').getAnimations({ subtree: true }).length"), 0);
      same(await text(page, ".compact-done-detail > :first-child"), ["Older conversation was summarized."]);
      const summary = one(".compact-done-summary");
      const [color, clamp, height, size] = await styleOf(page, summary, "color", "-webkit-line-clamp", "height", "font-size") as [string, string, string, string];
      same([color, clamp, size], [await token(page, "text-tertiary"), "6", "11px"]);
      ok(await page.evaluate(`${summary}.scrollHeight > ${summary}.clientHeight`), "the rest is left out");
      const single = await page.evaluate(`(() => { const probe = ${summary}.cloneNode(); probe.textContent = "x"; ${summary}.after(probe); const { height } = probe.getBoundingClientRect(); probe.remove(); return height; })()`) as number;
      near(parseFloat(height), 6 * single, 0.5, "six lines");
      same(await styleOf(page, one(".compact-done-detail > p"), "color"), [await token(page, "text-secondary")]);
      await press(page, ".compact-done-report");
      await page.until("the whole of it", "document.querySelector('.hud-side-panel .pn-report, [data-window=report] .pn-report')?.innerText.includes('line 9')");
      await page.evaluate(`${one(".compact-done-head", 1)}.click()`);
      await page.until("without a summary", "document.querySelectorAll('.compact-done-detail').length === 2");
      same(await text(page, ".compact-done:nth-child(1 of .compact-done) .compact-done-report"), ["Open as Report"]);
      same(await page.evaluate("[...document.querySelectorAll('.compact-done-detail')].at(-1).children.length"), 1);
    }],
    ["a failed compaction is red, 86% wide at most, and gives the reason it knows", async (page) => {
      await open(page, items(user("Go"), failed("Context was not reduced."), failed(""), system({ text: "Session compacted after context overflow" })), TALL);
      // parity: P01-107
      const [box, mark] = [one(".compact-failed"), one(".compact-failed-mark")];
      const mixed = (share: number): Promise<string> => colorOf(page, `color-mix(in srgb, var(--ds-color-destructive-text) ${share}%, transparent)`);
      same(await styleOf(page, box, "background-color", "box-shadow", "width", "padding"), [await mixed(7), `${await mixed(38)} 0px 0px 0px 0.7px inset`, "360px", "9px 10px"]);
      same([await styleOf(page, mark, "width", "height", "color", "box-shadow"), await page.evaluate(`[getComputedStyle(${mark}, '::before').content, getComputedStyle(${mark}.querySelector('svg')).display]`)], [["18px", "18px", await token(page, "destructive-text"), `${await mixed(42)} 0px 0px 0px 0.8px inset`], ['"!"', "none"]]);
      same([await text(page, ".compact-failed-title"), await styleOf(page, one(".compact-failed-title"), "color")], [["Compaction failed", "Compaction failed"], [await token(page, "destructive-text")]]);
      // parity: P01-108
      // From before messages carried a code: known by their words, and the first line is the title that is there already.
      same(await text(page, ".compact-failed-text"), ["Compaction failed Context was not reduced.", "Compaction failed"]);
      same(await text(page, ".compact-done-title"), ["Conversation compacted"]);
      same(await page.evaluate("document.querySelector('.msgs').innerText.includes('Auto-compaction')"), false);
      await card(page, 1_000);
      await page.until("720 on a wide card", `${box}.offsetWidth === 720`);
    }],
    ["the working line is three dots in a bubble of their own, a title and what it is about", async (page) => {
      await open(page, {}, { recording: "working" });
      await line(page, { phase: "working", detail: "Clean the build" });
      await reads(page, "Working · Clean the build");
      // parity: P01-109
      same((await boxOf(page, one(".presence"))).height, 28);
      same(await styleOf(page, one(".presence-dots"), "background-color", "border-radius", "padding", "column-gap"), [await token(page, "surface2"), "12px 12px 12px 4px", "8px", "3px"]);
      const [dots, title, dot, detail] = [await boxOf(page, one(".presence-dots")), await boxOf(page, one(".presence-title")), await boxOf(page, one(".presence-sep")), await boxOf(page, one(".presence-detail"))];
      ok(dots.right < title.x && title.right < dot.x && dot.right < detail.x, "in this order");
      same([dots.width, dots.height], [3 * 5 + 2 * 3 + 16, 21]);
      // parity: P01-110
      const list = "[...document.querySelectorAll('.presence-dots i')]";
      same(await page.evaluate(`${list}.map((node) => { const { width, height, borderRadius, animationDuration, animationDelay, animationIterationCount } = getComputedStyle(node); return [width, height, parseFloat(borderRadius) >= 3, animationDuration, animationDelay, animationIterationCount]; })`), ["0s", "0.3s", "0.6s"].map((delay) => ["5px", "5px", true, "0.9s", delay, "infinite"]));
      same(await page.evaluate(`${list}[0].getAnimations()[0].effect.getKeyframes().map(({ offset, opacity }) => [offset, opacity])`), [[0, "1"], [0.5, "0.35"], [1, "1"]]);
      // parity: P01-111
      const still = `${list}.map((node) => { const { animationName, opacity } = getComputedStyle(node); return [animationName, opacity]; })`;
      await line(page, { phase: "waitingForInput" }, { meta: { status: "waiting_for_input" } });
      await reads(page, "Waiting");
      same(await page.evaluate(still), Array(3).fill(["none", "0.45"]));
      await media(page, "prefers-reduced-motion", "reduce");
      same(await page.evaluate(still), Array(3).fill(["none", "0.45"]));
      // An answer goes on with the same turn: its line comes back.
      await line(page, { phase: "working" }, { meta: { status: "running" } });
      await reads(page, "Working");
      same(await page.evaluate(still), Array(3).fill(["none", "0.8"]));
      await page.send("Emulation.setEmulatedMedia", { features: [] });
    }],
    ["it says that a reply or the next step is being written, and which file is touched", async (page) => {
      await open(page, {}, { recording: "working" });
      // parity: P01-113
      // By the second the turn began; a part of a second changes nothing.
      const at = (second: number): string => new Date(second * 1_000).toISOString();
      const said: string[] = [];
      for (const second of [1_000_000, 1_000_001, 1_000_002, 1_000_003, 1_000_004]) {
        await line(page, { phase: "writing", startedAt: at(second) });
        await page.until("another turn", `document.querySelector('.presence-text')?.innerText.trim() !== ${JSON.stringify(said.at(-1) ?? "Thinking")}`);
        said.push((await text(page, ".presence-text"))[0]!);
      }
      same(said, ["Choosing words", "Writing back", "Polishing sentences", "Putting it into words", "Choosing words"]);
      await line(page, { phase: "writing", startedAt: new Date(1_000_004_600).toISOString() });
      same((await text(page, ".presence-text"))[0], said[4]);
      // parity: P01-114
      await line(page, { phase: "preparing", startedAt: at(1_000_000) });
      await reads(page, "Preparing next step");
      // parity: P01-115
      for (const [phase, title] of [["readingFile", "Reading file"], ["editingFile", "Editing file"], ["writingFile", "Writing file"]] as const) {
        await line(page, { phase, detail: "cart.ts", path: "C:\\shop\\src\\cart.ts" });
        await reads(page, `${title} · cart.ts`);
        same(await page.evaluate("document.querySelector('.presence-detail').title"), "C:\\shop\\src\\cart.ts");
      }
    }],
  ]);
} finally {
  await site.close();
}
