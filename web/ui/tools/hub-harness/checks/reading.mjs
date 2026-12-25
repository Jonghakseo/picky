/** Documents to read, drawn as the Mac draws them: contracts/markdown/expected.json has what its own code made of the same text. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const contract = (name) => JSON.parse(readFileSync(new URL(`../../../../../contracts/markdown/${name}.json`, import.meta.url), "utf8"));
const [cases, expected] = [contract("cases"), contract("expected")];
const READING = { scene: "reading", lang: "en" };
const PRESETS = ["hubReading", "compact", "report", "taskDetails"];
const show = (page, part) => page.evaluate(`(readings.value = { ...readings.value, ...${JSON.stringify(part)} }, 0)`).then(() => page.settle());
const names = [...new Set(JSON.stringify(expected).match(/(?:ds|picky-hub)-color-[a-z0-9-]+/g))];

/** What is drawn, in the words of the record: one entry a paragraph. */
const DRAWN = `(() => {
  const colors = Object.fromEntries(${JSON.stringify(names)}.map((name) => { const node = document.createElement("i"); node.style.color = "var(--" + name + ")"; document.body.append(node); const { color } = getComputedStyle(node); node.remove(); return [name, color]; }));
  const all = [...document.querySelectorAll(".rd > :not(ul, table, .rd-lines, blockquote), .rd li, .rd :is(th, td), .rd-lines > p, .rd > blockquote")];
  const number = (value) => Math.round(parseFloat(value) * 100) / 100;
  // Where its box is in the flow: a line's words are moved inside it.
  const flow = (node) => { const { top, bottom } = node.getBoundingClientRect(); const moved = parseFloat(getComputedStyle(node).top) || 0; return [top - moved, bottom - moved]; };
  let end;
  return { colors, paragraphs: all.map((node) => {
    const style = getComputedStyle(node);
    const cell = node.closest("table") ? [node.parentElement.rowIndex, node.cellIndex] : null;
    const box = cell ? node.closest("table") : node;
    const [top, bottom] = flow(box);
    const gap = end === undefined || (cell && (cell[0] > 0 || cell[1] > 0)) ? 0 : number(top - end);
    end = bottom;
    const runs = [];
    let pending = "";
    const walk = (at) => {
      if (at.nodeName === "BR") { pending = "\\n"; return; }
      if (at.nodeType !== 3) return void at.childNodes.forEach(walk);
      const own = getComputedStyle(at.parentElement);
      const run = [pending + at.data, number(own.fontSize), +own.fontWeight, (own.fontStyle === "italic" ? "i" : "") + (own.fontFamily.includes("D2Coding") ? "c" : ""), own.color, at.parentElement.closest("a")?.getAttribute("href") ?? ""];
      pending = "";
      const last = runs.at(-1);
      if (last && last.slice(1).join() === run.slice(1).join()) last[0] += run[0]; else runs.push(run);
    };
    walk(node);
    const bullet = node.matches("li") ? getComputedStyle(node, "::before") : null;
    return { gap, indent: node.matches("li") ? number(style.paddingLeft) : 0, runs, height: number(bottom - top), line: number(style.lineHeight), bullet: bullet && [number(bullet.fontSize), +bullet.fontWeight, bullet.color],
      box: node.matches("pre, th, td, blockquote") ? { fill: getComputedStyle(cell && cell[0] > 0 ? node.parentElement : node).backgroundColor, borderColor: style.borderLeftColor, padding: [number(style.paddingTop), number(style.paddingLeft)], cell: cell ?? [] } : null };
  }) };
})()`;

/** The record in the same form: a code box is one paragraph a line there, and one element here. */
function recorded(paragraphs) {
  const joined = [];
  for (const { runs, box, ...rest } of paragraphs) {
    const words = runs.filter(([text, , , , color]) => !(text === "\n" && color === "")).map((run) => [...run]);
    const last = joined.at(-1);
    if (box && box.cell.length === 0 && box.fill !== "" && last?.box?.cell.length === 0 && last.isCode) last.runs[0][0] += words[0][0];
    else joined.push({ ...rest, runs: words, box, isCode: box !== undefined && box.cell.length === 0 && box.fill !== "" });
  }
  return joined.map(({ isCode, runs, box, ...rest }) => {
    const bullet = runs[0][0] === "\u2022\t" ? runs.shift().slice(1, 3).concat(paragraphs.find((one) => one.runs[0][0] === "\u2022\t").runs[0][4]) : null;
    runs.at(-1)[0] = runs.at(-1)[0].replace(/\n$/, "");
    return { ...rest, runs, bullet, box: box && { fill: box.fill, borderColor: box.borderColor, padding: box.padding, cell: box.cell } };
  });
}

function compare(drawn, mac, where) {
  const { colors, paragraphs } = drawn;
  const color = (name) => {
    if (name === "") return "rgba(0, 0, 0, 0)";
    const [token, alpha] = name.split(" ");
    return alpha === undefined ? colors[token] : [colors[token], Number(alpha)];
  };
  const close = (one, other, what) => assert.ok(Math.abs(one - other) <= 0.51, `${where}: ${what} is ${one}, on the Mac ${other}`);
  const same = (one, other, what) => {
    if (!Array.isArray(other)) return assert.equal(one, other, `${where}: ${what}`);
    // A color with a strength of its own is computed as \`color(srgb ...)\`.
    assert.ok(one.includes(`/ ${other[1]}`), `${where}: ${what} is ${one}`);
  };
  assert.deepEqual(paragraphs.map(({ runs }) => runs.map(([text]) => text.replace(/\u00a0/g, " "))), mac.map(({ runs }) => runs.map(([text]) => text)), where);
  mac.forEach((paragraph, index) => {
    const own = paragraphs[index];
    const what = JSON.stringify(paragraph.runs[0][0]);
    close(own.gap, paragraph.gap, `the gap above ${what}`);
    close(own.indent, paragraph.indent, `the indent of ${what}`);
    paragraph.runs.forEach(([text, size, weight, traits, name, link], at) => {
      const run = own.runs[at];
      assert.deepEqual([run[2], run[3], run[5]], [weight, traits, link], `${where}: ${JSON.stringify(text)}`);
      assert.ok(Math.abs(run[1] - size) < 0.02, `${where}: ${JSON.stringify(text)} is ${run[1]} points, on the Mac ${size}`);
      same(run[4], color(name), `the color of ${JSON.stringify(text)}`);
    });
    if (paragraph.bullet) assert.deepEqual(own.bullet, [...paragraph.bullet.slice(0, 2), color(paragraph.bullet[2])], where);
    if (!paragraph.box) return assert.equal(own.box, null, `${where}: ${what}`);
    assert.deepEqual([own.box.cell, own.box.padding], [paragraph.box.cell, paragraph.box.padding], `${where}: the box of ${what}`);
    same(own.box.borderColor, color(paragraph.box.borderColor), `the border of ${what}`);
    same(own.box.fill, color(paragraph.box.fill), `the fill of ${what}`);
  });
}

export default (check) => {
  for (const theme of ["light", "dark"]) {
    // parity: P26-145, P26-147, P26-149, P26-150, P26-153, P26-154, P26-156
    check(`reading: every look has the Mac's sizes, gaps, weights and colors, in ${theme}`, { ...READING, theme }, async (page) => {
      for (const preset of PRESETS) {
        for (const [index, text] of cases.readings.entries()) {
          await show(page, { preset, text });
          // A diagram of a report is drawn instead of its source; hud-panels-harness checks it.
          if (preset === "report" && text.includes("mermaid")) continue;
          compare(await page.evaluate(DRAWN), recorded(expected.readings[index][preset]), `${preset}, text ${index + 1}`);
        }
        await show(page, { preset, text: [{ kind: "label", text: "Instructions" }, { kind: "lines", lines: ["one", "two **as written**"] }, { kind: "label", text: "Checks" }, { kind: "lines", lines: ["$ ls", "$ pwd"], isMonospaced: true }, { kind: "bullet", text: "a decision" }, { kind: "bullet", text: "another" }] });
        compare(await page.evaluate(DRAWN), recorded(expected.labelled[preset]), `${preset}, labels`);
      }
    });
  }

  // parity: P26-146
  check("reading: a line is as high as the Mac's at every size a text can have", READING, async (page) => {
    const lines = await page.evaluate(`(() => { const box = document.createElement("div"); box.className = "rd rd-compact"; box.style.cssText = "--rd-multiple: 1; --rd-extra: 0px; --rd-scale: 1"; document.body.append(box); return Object.fromEntries(${JSON.stringify(Object.keys(expected.lineHeights))}.map((size) => { box.style.setProperty("--rd-body", size + "px"); box.innerHTML = "<p>가A</p>"; return [size, Math.round(box.firstChild.getBoundingClientRect().height)]; })); })()`);
    assert.deepEqual(lines, expected.lineHeights);
    await show(page, { preset: "hubReading", text: "one" });
    assert.equal((await page.evaluate(DRAWN)).paragraphs[0].line, 22.1);
    await show(page, { preset: "report" });
    assert.equal((await page.evaluate(DRAWN)).paragraphs[0].line, 24);
  });

  // parity: P26-157
  check("reading: the text follows the app's text size, and its proportions stay", { ...READING, scale: "1.3" }, async (page) => {
    await show(page, { preset: "hubReading", text: "First\n\nSecond\n- item\n\n| a |b |\n|---|---|\n| 1 | 2 |" });
    const { paragraphs } = await page.evaluate(DRAWN);
    assert.deepEqual([paragraphs[0].runs[0][1], paragraphs[1].gap, paragraphs[2].indent, paragraphs[3].box.padding], [18.2, 14.3, 20.8, [9.1, 9.1]]);
  });

  // parity: P26-143, P26-144
  check("reading: a drag selects across every kind of block, and copies them in reading order", READING, async (page) => {
    const text = "# Head\nWords with [a file](docs/a.md) in them\n- item\n```\ncode\n```\n| a | b |\n|---|---|\n| 1 | 2 |\n\nLast";
    await show(page, { preset: "report", text, width: 560 });
    const [first, last] = await page.evaluate("[box('.rd h1'), box('.rd > p', 1)]");
    await page.drag({ x: first.x + 1, y: first.y + 8 }, { x: last.x + 200, y: last.y + 14 });
    const copied = await page.copy();
    assert.deepEqual(copied.split(/\s*[\n\t]\s*/).filter(Boolean), ["Head", "Words with a file in them", "item", "code", "a", "b", "1", "2", "Last"]);
    await page.key("x", { text: "x" });
    assert.deepEqual(await page.evaluate("[$('.rd').textContent.includes('Head'), css('.rd', 'background-color'), $('.rd').isContentEditable, $('.rd').scrollHeight === $('.rd').clientHeight, css('.rd', 'overflow-y')]"), [true, "rgba(0, 0, 0, 0)", false, true, "visible"]);
  });

  // parity: P26-161
  check("reading: a selection outlives what changes around the text, and goes with the text itself", READING, async (page) => {
    await show(page, { text: "Some **words** to keep" });
    await page.evaluate("getSelection().selectAllChildren($('.rd strong')); globalThis.held = $('.rd strong')");
    await show(page, { tick: 1, repliesTo: true, width: 480 });
    assert.deepEqual(await page.evaluate("[getSelection().toString(), $('.rd strong') === held]"), ["words", true]);
    await show(page, { text: "Other" });
    assert.equal(await page.evaluate("getSelection().toString()"), "");
  });

  // parity: P26-148
  check("reading: Korean breaks between words, and a word wider than the line breaks anywhere", READING, async (page) => {
    const words = "결제가 실패하는 원인을 찾아서 고치고 테스트를 추가했습니다 그리고 문서도 함께 업데이트했습니다";
    await show(page, { preset: "hubReading", width: 150, text: words });
    const lines = await page.evaluate(`(() => { const node = $('.rd p').firstChild; const lines = []; let top; for (let at = 0; at < node.length; at += 1) { const range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + 1); const box = range.getClientRects()[0]; if (!box) continue; if (top === undefined || box.top - top > 4) { lines.push(""); top = box.top; } lines[lines.length - 1] += node.data[at]; } return lines.map((line) => line.trim()); })()`);
    assert.ok(lines.length > 3);
    assert.deepEqual(lines.flatMap((line) => line.split(" ")), words.split(" "));
    await show(page, { text: "가".repeat(60) });
    assert.ok(await page.evaluate("$('.rd p').scrollWidth <= 150"));
  });

  // parity: P26-151
  check("reading: long code wraps in its box, with no button and no sideways scrolling, and a diagram's source is code", READING, async (page) => {
    await show(page, { preset: "hubReading", width: 300, text: `\`\`\`mermaid\ngraph TD\n${"A-->B; ".repeat(40)}\n\`\`\`` });
    assert.deepEqual(await page.evaluate("[$('.rd pre').scrollWidth <= $('.rd pre').clientWidth, $('.rd pre').offsetWidth, $('.rd button'), $('.rd svg'), $('.rd pre').textContent.startsWith('graph TD')]"), [true, 300, null, null, true]);
  });

  // parity: P26-152
  check("reading: a table is as wide as its words, and its columns share what there is by their longest line", READING, async (page) => {
    const widths = () => page.evaluate("[$('.rd table').offsetWidth, ...[...document.querySelectorAll('.rd th')].map((node) => Math.round(node.getBoundingClientRect().width))]");
    await show(page, { preset: "hubReading", width: 560, text: "| # | Name |\n|---|---|\n| 1 | A name of some length |" });
    const [table, short, name] = await widths();
    assert.ok(table < 260 && Math.abs(short - 44) <= 1 && name > 120, String([table, short, name]));
    // Every cell of a table that has its room stands on one line, at every text size.
    for (const preset of PRESETS) {
      await show(page, { preset, text: "| 파일 | 추가 | 설명 |\n|---|---|---|\n| src/auth/session.ts | 2 | 이름을 바꾸고 상수로 옮겼어요 |" });
      const heights = await page.evaluate("[...document.querySelectorAll('.rd :is(th, td)')].map((node) => { const range = document.createRange(); range.selectNodeContents(node); return new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size; })");
      assert.deepEqual(heights, Array(6).fill(1), preset);
    }
    await show(page, { preset: "hubReading" });
    const long = `| # | Name | What |\n|---|---|---|\n| 1 | Ten letter | ${"words ".repeat(80)} |`;
    await show(page, { text: long });
    const [whole, first, second, third] = await widths();
    // 44 points, the name's own, and the most a column takes.
    assert.ok(whole < 500 && Math.abs(first - 44) <= 1 && Math.abs(third - 361) <= 2, String([whole, first, second, third]));
    await show(page, { width: 300 });
    const [narrow, ...columns] = await widths();
    assert.equal(narrow, 300);
    assert.ok(Math.abs(columns[2] / columns[0] - third / first) < 0.4, String(columns));
    assert.ok(await page.evaluate("[...document.querySelectorAll('.rd td')].every((node) => node.scrollWidth <= node.clientWidth + 1)"));
    assert.ok(await page.evaluate("box('.rd tbody tr').height") > 100);
  });

  // parity: P26-155
  check("reading: tables and boxes scroll into view whole", READING, async (page) => {
    const text = Array.from({ length: 12 }, (_, index) => `Part ${index}\n| a | b |\n|---|---|\n| 1 | ${"words ".repeat(12)} |\n| 2 | x |\n\n\`\`\`\nline\nline ${index}\n\`\`\``).join("\n");
    await show(page, { preset: "report", width: 560, text });
    const picture = async () => { await page.settle(); return (await page.screenshot()).toString("base64"); };
    for (let top = 0; top <= 900; top += 37) await page.evaluate(`$('.part').scrollTop = ${top}`).then(() => page.settle());
    const scrolled = await picture();
    const top = await page.evaluate("$('.part').scrollTop");
    await show(page, { text: "" });
    await show(page, { text });
    await page.evaluate(`$('.part').scrollTop = ${top}`);
    assert.ok(scrolled === await picture(), "scrolling there in steps and at once draw the same");
  });

  // parity: P26-158
  check("reading: links keep the text's own color and go to the page's one handler", READING, async (page) => {
    const text = "[web](https://example.com/a) [file](docs/a.md) [mine](picky://hub/usage) [odd](javascript:alert) https://picky.day에서";
    await show(page, { preset: "hubReading", text });
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.rd a')].map((node) => [node.textContent, getComputedStyle(node).cursor, getComputedStyle(node).textDecorationLine])"), ["web", "file", "mine", "https://picky.day"].map((words) => [words, "pointer", "none"]));
    for (let index = 0; index < 4; index += 1) await page.press(`$('.rd a', ${index})`);
    assert.deepEqual(await page.evaluate("[asked('openLink'), asked('openFile'), location.href.includes('scene=reading')]"), [[["https://example.com/a"], ["picky://hub/usage"], ["https://picky.day"]], [["docs/a.md"]], true]);
    // A page that opens nothing itself leaves web addresses to the browser, and shows the rest as words.
    await show(page, { noLinks: true });
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.rd a')].map((node) => [node.textContent, node.target])"), [["web", "_blank"], ["https://picky.day", "_blank"]]);
  });

  for (const hubMenu of [false, true]) {
    // parity: P26-159
    check(`reading: a right click copies, and replies where the text allows it, in ${hubMenu ? "the Hub's" : "its own"} menu`, READING, async (page) => {
      const right = async (at) => {
        for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, ...at, button: "right", clickCount: 1 });
        await page.settle();
      };
      const rows = () => page.evaluate("[...document.querySelectorAll('[role=menuitem]')].map((node) => node.textContent)");
      const row = (title) => `[...document.querySelectorAll('[role=menuitem]')].find((node) => node.textContent === ${JSON.stringify(title)})`;
      await show(page, { preset: "hubReading", width: 560, text: "First words\n\nSecond words", repliesTo: false, hubMenu });
      const at = await page.centre(".rd p");
      await page.evaluate("getSelection().removeAllRanges()");
      await right({ x: 500, y: at.y });
      assert.deepEqual(await rows(), ["Select All"]);
      await page.press(row("Select All"));
      assert.deepEqual(await page.evaluate("getSelection().toString().split(/\\n+/)"), ["First words", "Second words"]);
      await show(page, { repliesTo: true });
      await right({ x: 500, y: at.y });
      assert.deepEqual(await rows(), ["Copy", "Select All", "Reply", "Reply to Selection"]);
      await page.evaluate("navigator.clipboard.writeText('nothing')");
      await page.press(row("Copy"));
      assert.deepEqual((await page.evaluate("navigator.clipboard.readText()")).split(/\s*\n\s*/), ["First words", "Second words"]);
      // A selection beside the text is not a part of it.
      await page.evaluate("getSelection().selectAllChildren($('#beside'))");
      await right({ x: 500, y: at.y });
      assert.deepEqual(await rows(), ["Select All", "Reply"]);
      await page.key("Escape");
      await page.evaluate("getSelection().selectAllChildren($('.rd p', 1))");
      await right(await page.centre(".rd p", 1));
      await page.press(row("Reply to Selection"));
      await right(at);
      await page.press(row("Reply"));
      assert.deepEqual(await page.evaluate("asked('reply')"), [["Second words"], []]);
      await right(at);
      await page.key("Escape");
      assert.deepEqual(await rows(), []);
    });
  }
};
