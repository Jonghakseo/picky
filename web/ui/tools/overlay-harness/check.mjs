#!/usr/bin/env node
/**
 * Works what Picky draws on the screen in headless Chrome, with the bundled fonts, and checks what is drawn and what is asked for.
 * `node web/ui/tools/overlay-harness/check.mjs [part of a name ...]`
 */
import assert from "node:assert/strict";
import { openHarness } from "../review-harness/browser.mjs";
import { serveHarness } from "./build.mjs";

const checks = [];
const check = (name, query, run, size = [800, 600]) => checks.push({ name, query, run, size });

const box = (page, selector, index = 0) => page.box(selector, index);
const count = (page, selector) => page.evaluate(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
const text = (page, selector) => page.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`);
const calls = (page, name) => page.evaluate(`harness.calls.filter(([one]) => one === ${JSON.stringify(name)}).map(([, ...values]) => values)`);
const hover = async (page, selector, isOver = true) => {
  await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).toggleAttribute("data-hover", ${isOver})`);
  await page.settle();
};
const at = async (page, seconds) => {
  await page.evaluate(`harness.at(${seconds})`);
  await page.settle();
};
/** Colors of points on the screen, 0 to 255. */
const pixels = async (page, points) => page.evaluate(`(async (png, points) => {
  const bitmap = await createImageBitmap(await (await fetch("data:image/png;base64," + png)).blob());
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext("2d");
  context.drawImage(bitmap, 0, 0);
  return points.map(([x, y]) => [...context.getImageData(x, y, 1, 1).data].slice(0, 3));
})(${JSON.stringify((await page.screenshot()).toString("base64"))}, ${JSON.stringify(points)})`);
const round = (value) => Math.round(value * 10) / 10;

// parity: P15-089, P15-093, P15-094, P15-095
check("the reply card draws each line whole, where it was measured", { scene: "replies" }, async (page) => {
  const cards = await page.evaluate(`[...document.querySelectorAll(".ov-reply")].map((card) => {
    const text = card.querySelector(".ov-reply-text").getBoundingClientRect();
    const lines = [...card.querySelectorAll(".ov-line")];
    const ends = lines.map((line) => { const range = document.createRange(); range.selectNodeContents(line); return Math.max(...[...range.getClientRects()].map(({ right }) => right), text.left) - text.left; });
    const words = lines.map((line) => line.textContent);
    return { width: text.width, widest: Math.max(...words.map((word, index) => ends[index] - (word.length - word.trimEnd().length) * 6)), tops: lines.map((line) => line.getBoundingClientRect().top - text.top), size: parseFloat(getComputedStyle(card).fontSize) };
  })`);
  assert.equal(cards.length, 8);
  for (const { width, widest, tops, size } of cards) {
    assert.ok(widest <= width + 1, `${widest} in ${width}`);
    assert.ok(tops.length <= 8);
    const natural = Math.ceil(size * 1.178);
    // A line is 1.3 of the font's height from the next; between paragraphs there is 10/13 of the size more.
    for (const [index, top] of tops.slice(1).entries()) {
      const step = top - tops[index];
      assert.ok([natural * 1.3, natural * 1.3 + (size * 10) / 13].some((wanted) => Math.abs(step - wanted) < 0.1), `${step} at ${size}`);
    }
  }
}, [560, 1200]);

// parity: P15-141, P15-143, P15-144, P15-133
check("notes and labels hold their whole text", { scene: "texts" }, async (page) => {
  const notes = await page.evaluate(`[...document.querySelectorAll(".ov-callout")].map((card) => { const text = card.querySelector("span"); return { room: card.clientHeight - 16, drawn: text.scrollHeight - 4, wide: text.scrollWidth - text.clientWidth }; })`);
  assert.equal(notes.length, 6);
  for (const { room, drawn, wide } of notes) assert.ok(drawn <= room + 0.5 && wide <= 0, JSON.stringify({ room, drawn, wide }));
  const labels = await page.evaluate(`[...document.querySelectorAll(".ov-chip")].map((chip) => [chip.offsetWidth, chip.scrollWidth > chip.clientWidth])`);
  assert.deepEqual(labels.map(([, isCut]) => isCut), [false, false, false, true]);
  assert.equal(labels[3][0], 240);
}, [800, 1200]);

// parity: P15-130, P15-131, P15-170, P15-137
check("strokes are drawn one after the other in 0.4 s, under the notes and rings", { scene: "every" }, async (page) => {
  await at(page, 0.2);
  const progress = await page.evaluate(`[...document.querySelectorAll(".ov-drawings g[stroke]")][0].querySelectorAll("path").length`);
  assert.equal(progress, 4);
  await at(page, 0.41);
  assert.equal(await count(page, ".ov-drawings path[stroke-dasharray]"), 0);
  const ring = await box(page, ".ov-ring");
  assert.deepEqual([ring.x, ring.y, ring.width, ring.height].map(round), [633, 473, 104, 46]);
  assert.deepEqual(await page.evaluate(`[...document.querySelector(".ov-drawings").children].map((node) => node.classList[0] ?? node.tagName).filter((name, index, all) => all.indexOf(name) === index)`), ["ov-replace", "svg", "ov-chip", "ov-number", "ov-callout"]);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll(".ov-number")].map((node) => node.textContent)`), ["1", "2"]);
});

// parity: P15-130
check("Reduce Motion shows drawings at once", { scene: "every", reduce: "" }, async (page) => {
  await at(page, 0);
  assert.equal(await count(page, ".ov-drawings path[stroke-dasharray]"), 0);
  assert.ok(await count(page, ".ov-drawings g > path") >= 3);
});

// parity: P16-090, P16-091, P16-100
check("a translation covers the original in its own colors, on one line", { scene: "every" }, async (page) => {
  const cover = await box(page, ".ov-replace");
  assert.ok(cover.x <= 470 && cover.y <= 420 && cover.width >= 130 && cover.height >= 24);
  const [edge] = await pixels(page, [[469, 432]]);
  assert.deepEqual(edge, [242, 245, 250]);
  assert.ok((await box(page, ".ov-replace span")).height < 30);
});

// parity: P15-132, P15-126
check("a spotlight dims everything but the marked places, and overlaps stay clear", { scene: "spotlight" }, async (page) => {
  const [marked, both, outside] = await pixels(page, [[120, 110], [250, 150], [700, 300]]);
  assert.ok(marked[0] > 225 && both[0] > 225, JSON.stringify([marked, both]));
  assert.ok(outside[0] < 160);
});

// parity: P15-140
check("a screen reader hears the labels, translations and notes as one thing", { scene: "every", lang: "en" }, async (page) => {
  const label = await page.evaluate(`document.querySelector(".ov-drawings").getAttribute("aria-label")`);
  assert.match(label, /^Screen guidance: 저장 버튼, 여기로 이동, 추세 Translated on screen: 첫 응답까지 걸린 시간 Notes beside on-screen text: 결제 주기/);
});

// parity: P13-106, P14-037, P14-038, P15-035, P15-078, P15-083
check("a spoken turn shows its words, its work and its answer beside the mascot", { scene: "turn", still: "" }, async (page) => {
  const seen = async (seconds) => {
    await at(page, seconds);
    await page.settle();
    return [await page.evaluate(`document.querySelector(".display").dataset.cursor`), await text(page, ".ov-prompt"), await count(page, ".ov-activity"), await text(page, ".ov-reply-text"), await count(page, ".ov-companion")];
  };
  assert.deepEqual(await seen(0.5), ["listening", null, 0, null, 1]);
  assert.deepEqual(await seen(1.5), ["processing", "설정 열어줘", 1, null, 1]);
  assert.deepEqual(await seen(3), ["responding", null, 0, "열어볼게요.", 1]);
  assert.deepEqual(await seen(6), ["idle", null, 0, null, 1]);
  await seen(1.5);
  const [mascot, prompt, activity] = [await box(page, ".ov-mascot"), await box(page, ".ov-prompt"), await box(page, ".ov-activity")];
  const [x, y] = [mascot.x + mascot.width / 2, mascot.y + mascot.height / 2];
  assert.ok(Math.abs(prompt.x - x - 12) <= 1.5 && Math.abs(prompt.y - y - 20) <= 1.5, JSON.stringify({ x, y, prompt }));
  assert.ok(Math.abs(activity.x - x - 12) <= 1.5 && Math.abs(y - 20 - activity.y - activity.height) <= 1.5);
});

// parity: P14-076, P14-086, P14-087, P15-065, P15-074
check("a narrated drawing appears, is visited, and the mascot goes on and comes back", { scene: "drawings", still: "" }, async (page) => {
  const seen = async (seconds) => {
    await at(page, seconds);
    return page.evaluate(`[document.querySelector(".display").dataset.mode, document.querySelectorAll(".ov-drawings g > path").length > 0]`);
  };
  assert.deepEqual(await seen(1), ["following", false]);
  assert.deepEqual(await seen(3.3), ["flying", true]);
  assert.deepEqual(await seen(8), ["pointing", true]);
  assert.deepEqual(await seen(10.35), ["flying", true]);
  assert.deepEqual(await seen(11.3), ["returning", true]);
  assert.deepEqual(await seen(13), ["following", true]);
  assert.equal(await page.evaluate(`document.querySelector(".display").hasAttribute("data-drawing")`), false);
});

// parity: P15-159, P15-153, P15-106
check("ink has the Mac's sizes, and the edge of a sent display glows inward", { scene: "ink" }, async (page) => {
  const dot = await box(page, ".ov-ink-dot");
  assert.deepEqual([dot.width, dot.height], [20, 20]);
  assert.equal(await page.evaluate(`getComputedStyle(document.querySelector(".ov-ink-strokes path")).strokeWidth`), "8px");
  const [edge, near, middle, plain] = await pixels(page, [[300, 0], [300, 6], [300, 40], [300, 200]]);
  assert.ok(edge[0] < near[0] && near[0] < middle[0], JSON.stringify([edge, near, middle]));
  assert.ok(Math.abs(middle[0] - plain[0]) < 8);
});

// parity: P16-031, P16-038, P16-039, P16-048, P16-049, P16-035, P16-055, P16-054
check("the stop pill explains dismiss under the pointer, and only what is drawn takes clicks", { scene: "pills", lang: "en" }, async (page) => {
  const pill = await box(page, ".ov-stop-pill");
  assert.equal(pill.height, 28);
  const rest = await page.evaluate("harness.drawn.stop");
  assert.deepEqual([rest.x, rest.y, rest.width, rest.height].map(round), [pill.x - 4, pill.y - 4, pill.width + 8, 36].map(round));
  assert.equal(await page.evaluate(`getComputedStyle(document.querySelector(".ov-stop-caption")).display`), "none");
  await hover(page, ".ov-stop-dismiss");
  assert.equal((await box(page, ".ov-stop-caption")).height, 22);
  assert.equal((await page.evaluate("harness.drawn.stop")).height, 28 + 5 + 22 + 8);
  assert.deepEqual(await box(page, ".ov-stop-pill"), pill);
  await page.click(".ov-stop-button");
  await page.click(".ov-stop-dismiss");
  assert.deepEqual([(await calls(page, "stop")).length, (await calls(page, "dismissReply")).length], [1, 1]);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll(".ov-stop button")].map((node) => node.getAttribute("aria-label"))`), ["Stop main-agent work", "Dismiss reply. Work continues."]);
}, [480, 760]);

// parity: P16-040, P16-055, P16-056
check("an armed pill says what the next press does, whatever the text size", { scene: "pills", look: "armed", scale: 1.3, lang: "en" }, async (page) => {
  assert.equal(await text(page, ".ov-stop-button"), "escpress once more to stop");
  assert.equal(await page.evaluate(`getComputedStyle(document.querySelector(".ov-stop-pill")).fontSize`), "11.5px");
}, [480, 760]);

// parity: P15-178, P15-181, P15-182, P15-183, P15-184, P15-185, P15-186, P15-188, P15-190
check("the guide pill keeps its place when the hint comes, and its buttons answer", { scene: "pills" }, async (page) => {
  const pills = await page.evaluate(`[...document.querySelectorAll(".ov-guide")].map((node) => { const pill = node.firstElementChild.getBoundingClientRect(); return [pill.top - node.getBoundingClientRect().top, pill.height, node.querySelectorAll("button").length, node.querySelector(".ov-guide-hint") !== null]; })`);
  assert.deepEqual(pills, [[0, 26, 2, false], [0, 26, 2, true], [0, 26, 0, false]]);
  const [plain, hinted] = await page.evaluate("[harness.drawn.waiting.height, harness.drawn.emphasized.height]");
  assert.ok(plain === 34 && hinted > 50);
  await page.click(".ov-guide-done");
  await page.click(".ov-guide-stop");
  assert.deepEqual([(await calls(page, "done")).length, (await calls(page, "stopGuide")).length], [1, 1]);
  assert.equal(await page.evaluate(`document.querySelector(".ov-guide-pill").getAttribute("aria-label")`), "안내 1단계");
  assert.equal(await text(page, ".ov-guide-checking"), "화면 확인 중");
}, [480, 760]);

// parity: P15-112, P15-115, P15-118, P15-120, P15-148, P15-149
check("a display's pill says whether it is sent, and the drawings can be cleared", { scene: "pills" }, async (page) => {
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll(".ov-capture-pill")].map((node) => node.innerText.split("\\n").filter(Boolean))`), [["다음 요청에 이 화면을 포함해요", "취소"], ["다음 요청에 이 화면을 포함하지 않아요", "포함"]]);
  await page.click(".ov-capture-pill button");
  await page.click(".ov-dismiss-button");
  assert.deepEqual([(await calls(page, "toggleDisplay")).length, (await calls(page, "dismiss")).length], [1, 1]);
  const [pill, drawn] = [await box(page, ".ov-capture-pill"), await page.evaluate(`harness.drawn["capture-true"]`)];
  assert.ok(drawn.width === pill.width && pill.width < 420);
}, [480, 760]);

// parity: P14-144, P14-145, P14-146, P14-147, P14-150
check("the draft grows upward to five lines, then scrolls", { scene: "composer" }, async (page) => {
  const height = async () => (await calls(page, "size")).at(-1)[0].height;
  assert.deepEqual((await calls(page, "size")).at(-1)[0], { width: 342, height: 70 });
  assert.deepEqual(await page.evaluate(`[document.activeElement.className, document.activeElement.placeholder, document.querySelector(".qi-send").disabled]`), ["qi-draft", "Picky에게 메시지 보내기…", true]);
  await page.type("한 줄");
  const lower = await page.evaluate(`document.querySelector(".qi-controls").getBoundingClientRect().bottom`);
  assert.equal(await height(), 70);
  const heights = [];
  for (let line = 2; line <= 7; line += 1) {
    await page.key("Enter", { modifiers: 1 });
    await page.type(`${line}째 줄`);
    heights.push(await height());
  }
  assert.deepEqual(heights, [86, 102, 118, 134, 134, 134]);
  assert.equal(await page.evaluate(`document.querySelector(".qi-controls").getBoundingClientRect().bottom`), lower);
  assert.deepEqual(await calls(page, "submit"), []);
  await page.key("Enter", { modifiers: 2 });
  assert.deepEqual(await calls(page, "submit"), []);
  await page.key("Enter");
  assert.deepEqual(await calls(page, "submit"), [["한 줄\n2째 줄\n3째 줄\n4째 줄\n5째 줄\n6째 줄\n7째 줄"]]);
}, [342, 420]);

// parity: P14-145
check("a long sentence wraps at spaces instead of scrolling away", { scene: "composer" }, async (page) => {
  await page.type("이 화면에 보이는 PR에서 결제 재시도 로직이 바뀐 부분만 골라서 요약해 주고, 테스트가 빠진 곳이 있으면 같이 알려줘");
  assert.equal((await calls(page, "size")).at(-1)[0].height, 86);
}, [342, 420]);

// parity: P13-205, P13-204, P14-141, P14-146
check("keys an input method is using neither send nor close", { scene: "composer" }, async (page) => {
  await page.send("Input.imeSetComposition", { text: "にほん", selectionStart: 3, selectionEnd: 3 });
  await page.key("Enter", { keyCode: 229 });
  await page.key("Escape", { keyCode: 229 });
  assert.deepEqual([await calls(page, "submit"), await calls(page, "close")], [[], []]);
  // The Return chose a candidate.
  await page.type("日本");
  assert.deepEqual(await calls(page, "submit"), []);
  await page.key("Enter");
  assert.deepEqual(await calls(page, "submit"), [["日本"]]);
  await page.key("Escape");
  await page.click(".qi-close");
  assert.equal((await calls(page, "close")).length, 2);
}, [342, 420]);

// parity: P14-140, P14-148, P14-152, P14-153, P14-154, P14-155, P14-157, P14-158
check("the card says who gets the draft, what goes with it, and why a send failed", { scene: "composer", lang: "en" }, async (page) => {
  const name = "Refactor the payment module retry policy and logging";
  await page.type("Run the tests");
  await page.evaluate(`harness.set({ recipient: { kind: "pickle", id: "p", name: ${JSON.stringify(name)} }, screens: 3, replyTo: { role: "assistant", excerpt: "earlier" } })`);
  await page.settle();
  const [recipient, escape, send] = [await box(page, ".qi-recipient"), await box(page, ".qi-close"), await box(page, ".qi-send")];
  assert.ok(recipient.x + recipient.width < escape.x && escape.width === 28 && send.width === 22);
  assert.equal(await page.evaluate(`document.querySelector(".qi-draft").placeholder`), `Message ${name}…`);
  assert.equal(await count(page, ".qi-reply"), 0);
  assert.deepEqual([await text(page, ".qi-screens"), await page.evaluate(`document.querySelector(".qi-screens").title`)], ["3 screens", "Include 3 screens with the next request"]);
  await page.click(".qi-screens");
  assert.equal((await calls(page, "toggleScreens")).length, 1);
  await page.evaluate(`harness.set({ recipient: { kind: "main" }, screens: null, error: "Picky could not be reached. Check that Picky is running, then send it again." })`);
  await page.settle();
  assert.deepEqual([await count(page, ".qi-screens"), await count(page, ".qi-recipient"), await text(page, ".qi-reply span")], [0, 0, "earlier"]);
  const [error, controls] = [await box(page, ".qi-error"), await box(page, ".qi-controls")];
  assert.ok(error.y + error.height <= controls.y);
  await page.click(".qi-reply button");
  assert.equal((await calls(page, "clearReply")).length, 1);
  await page.evaluate("(document.activeElement.blur(), harness.set({ opening: 1 }))");
  await page.settle();
  assert.deepEqual(await page.evaluate(`[document.activeElement.className, document.activeElement.value]`), ["qi-draft", "Run the tests"]);
}, [342, 420]);

// parity: P14-159, P14-160, P14-161, P14-162, P14-163, P14-165, P14-166, P14-167
check("the conversation opens at its question, turns solid on a real scroll, and is light at the next opening", { scene: "history" }, async (page) => {
  const surface = () => page.evaluate(`document.querySelector(".qi-history").dataset.surface`);
  const top = () => page.evaluate(`document.querySelector('[data-key="decision-q"]').getBoundingClientRect().top - document.querySelector(".qi-history-view").getBoundingClientRect().top`);
  const composer = await box(page, ".qi-card");
  assert.equal((await box(page, ".qi-history-view")).height, 128);
  assert.deepEqual([await surface(), await count(page, ".qi-history-fade")], ["light", 0]);
  assert.equal(await page.evaluate(`document.querySelector(".qi-history-actions button").disabled`), true);
  const { x, y, width, height } = await box(page, ".qi-history-view");
  // The view cannot scroll further than its end.
  assert.ok(await top() >= 0 && await top() < 128);
  await page.wheel({ x: x + width / 2, y: y + height / 2 }, 0, -60);
  await page.until("the card is solid", `document.querySelector(".qi-history").dataset.surface === "solid"`);
  await page.settle();
  assert.equal(await count(page, ".qi-history-fade"), 1);
  assert.deepEqual(await box(page, ".qi-card"), composer);
  await page.click(".qi-history-actions button");
  assert.equal((await calls(page, "newConversation")).length, 1);
}, [342, 420]);

check("a message has its speaker in color and its time, no bubble, one text to select, and a reply on a right click", { scene: "history", short: "", opaque: "", lang: "en" }, async (page) => {
  const shown = await page.evaluate(`[...document.querySelectorAll(".qi-message")].slice(0, 2).map((node) => { const [name, time] = [node.querySelector("header b"), node.querySelector("header time")]; return { role: node.dataset.role, name: name.textContent, color: getComputedStyle(name).color, right: Math.round(node.getBoundingClientRect().right - time.getBoundingClientRect().right), fill: getComputedStyle(node).backgroundColor }; })`);
  assert.deepEqual(shown.map(({ role, name, right, fill }) => [role, name, right, fill]), [["user", "You", 0, "rgba(0, 0, 0, 0)"], ["assistant", "Picky", 0, "rgba(0, 0, 0, 0)"]]);
  const token = (name) => page.evaluate(`(() => { const node = document.querySelector(".qi").appendChild(document.createElement("i")); node.style.color = "var(${name})"; const { color } = getComputedStyle(node); node.remove(); return color; })()`);
  assert.deepEqual(shown.map(({ color }) => color), [await token("--ds-color-accent-text"), await token("--ds-color-text-secondary")]);
  await page.evaluate(`harness.say("First **bold**.\\n\\n- one\\n- two\\n\\n| a | b |\\n|---|---|\\n| 1 | 2 |")`);
  await page.settle();
  const answer = `[...document.querySelectorAll('.qi-message[data-role="assistant"]')].at(-1)`;
  await page.until("the table is drawn", `${answer}.querySelector("td")`);
  assert.equal(await page.evaluate(`Boolean(${answer}.querySelector(".rd-compact"))`), true);
  // From the first word to the last cell, as a drag would.
  const words = await page.evaluate(`(() => { const text = ${answer}.querySelector(".rd"); const cells = text.querySelectorAll("td"); getSelection().setBaseAndExtent(text.querySelector("strong").firstChild, 0, cells[cells.length - 1].firstChild ?? cells[cells.length - 1], 1); return getSelection().toString(); })()`);
  for (const part of ["bold", "one", "two", "2"]) assert.ok(words.includes(part), JSON.stringify(words));
  await page.evaluate("getSelection().removeAllRanges()");
  const said = await page.evaluate(`document.querySelector('.qi-message[data-role="user"] > p').textContent`);
  // Anywhere on the row, also beside its text; the answer's text has the same choice in its own menu.
  const replyAt = async (node) => {
    await page.evaluate(`${node}.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }))`);
    await page.until("the menu", `document.querySelector(".rd-menu")`);
    assert.equal(await count(page, ".rd-menu"), 1);
    await page.evaluate(`[...document.querySelectorAll(".rd-menu button")].find((node) => node.textContent === "Reply").click()`);
    await page.until("the menu has gone", `!document.querySelector(".rd-menu")`);
  };
  await replyAt(`document.querySelector('.qi-message[data-role="user"] > p')`);
  await replyAt(`document.querySelector('.qi-message[data-role="user"] header')`);
  await replyAt(`${answer}.querySelector("header")`);
  await replyAt(`${answer}.querySelector("strong")`);
  assert.deepEqual((await calls(page, "reply")).map(([{ role, excerpt }]) => [role, excerpt.startsWith("First") || excerpt === said]), [["user", true], ["user", true], ["assistant", true], ["assistant", true]]);
  assert.equal(await count(page, ".qi-message header button"), 0);
  // All of the text is what was written, without who said it and when.
  const allOf = async (row) => {
    // A real right click takes the focus out of the draft first.
    await page.evaluate(`document.querySelector(".qi-history-view").focus()`);
    await page.evaluate(`${row}.querySelector("header").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }))`);
    await page.until("the menu", `document.querySelector(".rd-menu")`);
    await page.evaluate(`[...document.querySelectorAll(".rd-menu button")].find((node) => node.textContent === "Select All").click()`);
    return page.evaluate("getSelection().toString().trim()");
  };
  assert.equal(await allOf(`document.querySelector('.qi-message[data-role="user"]')`), said);
  assert.match(await allOf(answer), /^First bold\.[^]*2$/);
  await page.evaluate("getSelection().removeAllRanges()");
  await page.evaluate(`harness.say("and *plain*", { role: "user", replyTo: { role: "assistant", excerpt: "First\\nbold." } })`);
  await page.settle();
  const last = await page.evaluate(`(() => { const node = [...document.querySelectorAll(".qi-message")].at(-1); return [node.querySelector(".qi-message-quote").textContent, node.querySelector(".qi-message-quote").title, node.querySelector("p").textContent, node.querySelectorAll("em").length]; })()`);
  assert.deepEqual(last, ["First bold.", "First\nbold.", "and *plain*", 0]);
}, [342, 640]);

// parity: P13-114
check("the open conversation takes a new message at once, and shows it when it is at its end", { scene: "history", short: "" }, async (page) => {
  const before = await count(page, "[data-key]");
  await page.evaluate(`harness.say("All done.")`);
  await page.settle();
  assert.equal(await count(page, "[data-key]"), before + 1);
  assert.match(await page.evaluate(`[...document.querySelectorAll("[data-key]")].at(-1).textContent`), /All done\./);
}, [342, 420]);

// parity: P14-164
check("with Reduce Transparency the conversation is solid from the start", { scene: "history", opaque: "" }, async (page) => {
  assert.equal(await page.evaluate(`document.querySelector(".qi-history").dataset.surface`), "solid");
}, [342, 420]);

// parity: P14-168, P14-169, P14-170, P14-172, P14-173
check("Tasks and questions can be read and answered in the conversation", { scene: "history", opaque: "", lang: "en" }, async (page) => {
  assert.equal(await page.evaluate(`document.querySelector(".qi-task").getAttribute("aria-label")`), "Task, 분기 매출 표를 다시 계산해서 보고서에 넣기, Balanced, Running");
  assert.equal(await text(page, ".qi-task-time"), "1:15");
  await page.evaluate(`[...document.querySelectorAll(".qi-answer")].forEach((node) => node.click())`);
  assert.deepEqual(await calls(page, "resolve"), [["q", "cancel"], ["q", "task"], ["q", "pickle"]]);
  await page.evaluate(`document.querySelector(".qi-answered button").click()`);
  assert.deepEqual(await calls(page, "openPickle"), [["s"]]);
}, [342, 420]);

// parity: P15-033, P15-044, P15-050
check("a theme's own picture stands in for the mascot, and its glow is an outline of it", { scene: "bubbles", themed: "", reduce: "" }, async (page) => {
  const layers = await page.evaluate(`[...document.querySelectorAll('[data-cursor="idle"]')[0].querySelectorAll(".ov-theme-image")].map((node) => { const style = getComputedStyle(node); return [node.offsetWidth, style.backgroundImage !== "none", style.maskImage !== "none"]; })`);
  assert.deepEqual(layers, [[14, false, true], [25, true, false], [25, false, true]]);
  assert.equal(await text(page, ".ov-startled"), "꺄악");
}, [420, 860]);

const styles = (page, selector, ...names) => page.evaluate(`(() => { const style = getComputedStyle(document.querySelector(${JSON.stringify(selector)})); return ${JSON.stringify(names)}.map((name) => style.getPropertyValue(name)); })()`);

// parity: P15-075, P16-002, P15-014, P15-086, P15-087, P15-101
check("the cards share one surface, follow Picky's light and dark mode, and keep their width when the voice starts", { scene: "cards" }, async (page) => {
  const surfaces = () => page.evaluate(`[".ov-reply", ".ov-activity", ".ov-dots"].map((one) => { const { backgroundColor, boxShadow } = getComputedStyle(document.querySelector(one)); return backgroundColor + boxShadow; })`);
  const light = await surfaces();
  assert.equal(new Set(light).size, 1);
  assert.match(light[0], /0\.96/);
  await page.evaluate(`document.documentElement.dataset.theme = "dark"`);
  const dark = await surfaces();
  assert.ok(new Set(dark).size === 1 && dark[0] !== light[0]);
  const cards = await page.evaluate(`[...document.querySelectorAll(".ov-reply")].slice(0, 2).map((node) => [node.offsetWidth, getComputedStyle(node.querySelector(".ov-reply-speaker")).opacity, getComputedStyle(node).borderRadius, node.firstElementChild.textContent])`);
  assert.deepEqual(cards.map(([, ...rest]) => rest), [["0", "14px", "Picky"], ["1", "14px", "Picky"]]);
  assert.equal(cards[0][0], cards[1][0]);
  assert.notEqual((await styles(page, "[data-hub] .ov-reply", "color"))[0], (await styles(page, ".ov-reply", "color"))[0]);
}, [460, 1100]);

// parity: P16-005, P16-006, P16-007, P16-008, P16-009, P16-029, P16-001
check("activity lines step back, pulse, finish with a check, and give way to a question", { scene: "cards" }, async (page) => {
  const line = (index, what) => page.evaluate(`(() => { const line = document.querySelectorAll(".ov-activity-line")[${index}]; return ${what}; })()`);
  assert.deepEqual([await line(0, "line.style.opacity"), await line(1, "line.style.opacity")], ["0.55", "1"]);
  assert.deepEqual([await line(0, "line.querySelector('.ov-activity-done') !== null"), await line(1, "line.querySelector('.ov-activity-done') !== null")], [true, false]);
  const pulse = async (index) => {
    const values = [];
    for (const seconds of [0, 0.75, 1.5]) {
      await at(page, seconds);
      values.push(Number(await line(index, "line.firstElementChild.style.opacity")));
    }
    return values;
  };
  assert.deepEqual([await pulse(0), await pulse(1), await pulse(2)], [[1, 1, 1], [1, 0.55, 1], [1, 0.38, 1]]);
  assert.deepEqual([await line(1, "line.firstElementChild.offsetWidth"), await line(1, "getComputedStyle(line).columnGap"), await line(1, "line.querySelector('img') !== null")], [13, "6px", true]);
  assert.deepEqual([await line(0, "line.getAttribute('aria-label')"), await line(1, "line.getAttribute('aria-label')")], ["파일 보는 중, 완료", "Google Chrome 조작 중: 주문 내역, 실행 중"]);
  const question = await page.evaluate(`[...document.querySelectorAll(".ov-activity")].at(-1).textContent`);
  assert.equal(question, "답변을 기다리고 있어요");
  await at(page, 75);
  assert.equal(await line(1, "line.querySelector('.ov-activity-time').textContent"), "1:15");
}, [460, 1100]);

// parity: P15-104, P15-034, P15-042, P15-051, P15-081, P15-082
check("dots bounce, the glow swells in flight, and the small bubbles have the Mac's measures", { scene: "cards" }, async (page) => {
  const dots = () => page.evaluate(`[...document.querySelectorAll(".ov-dots i")].map((node) => [Number(node.style.opacity).toFixed(2), node.style.transform])`);
  assert.equal((await box(page, ".ov-dots")).height, 15);
  assert.deepEqual((await dots())[0], ["0.42", "translateY(1px) scale(0.72)"]);
  const glow = async () => Number(/([\d.]+)px\)?$/.exec((await styles(page, ".ov-mascot", "filter"))[0].replace(/^.*0px 0px /, ""))[1]);
  const [resting, opacity] = [await glow(), Number((await styles(page, ".ov-prompt", "opacity"))[0])];
  await at(page, 0.58);
  assert.deepEqual((await dots())[0], ["0.95", "translateY(-1px) scale(1)"]);
  await at(page, 1);
  assert.deepEqual([resting, await glow()], [8, 35]);
  assert.deepEqual([opacity, Number((await styles(page, ".ov-prompt", "opacity"))[0])], [0, 1]);
  assert.deepEqual(await styles(page, ".ov-prompt", "background-color", "border-radius", "padding"), ["rgb(255, 178, 36)", "8px", "7px 10px"]);
  assert.deepEqual(await styles(page, ".ov-startled", "background-color", "border-radius", "padding", "font-size", "font-weight"), ["rgb(51, 128, 255)", "8px", "6px 10px", "12px", "600"]);
  const pickle = await page.evaluate(`(() => { const node = document.querySelector(".ov-pickle").parentElement; return [getComputedStyle(node).filter, [...node.querySelectorAll("svg")].map((svg) => svg.getAttribute("width"))]; })()`);
  assert.deepEqual(pickle, ["none", ["18.5", "21.5"]]);
}, [460, 1100]);

// parity: P15-105
check("with Reduce Motion the dots stand still at full size", { scene: "cards", reduce: "" }, async (page) => {
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll(".ov-dots i")].map((node) => node.style.transform)`), Array(3).fill("translateY(0px) scale(1)"));
}, [460, 1100]);

// parity: P15-119, P15-150
check("small controls light up under the pointer", { scene: "pills" }, async (page) => {
  await page.evaluate(`document.head.append(Object.assign(document.createElement("style"), { textContent: "* { transition: none !important }" }))`);
  const looks = async (selector) => {
    const before = (await styles(page, selector, "background-color"))[0];
    await hover(page, selector);
    return [before, (await styles(page, selector, "background-color"))[0]];
  };
  assert.deepEqual(await looks(".ov-capture-pill button"), ["rgba(255, 255, 255, 0.08)", "rgba(255, 255, 255, 0.14)"]);
  assert.deepEqual(await looks(".ov-dismiss-button"), ["rgb(255, 255, 255)", "rgb(240, 241, 241)"]);
}, [480, 760]);

check("the buttons of Quick Input add 0.06 to every channel under the pointer", { scene: "composer" }, async (page) => {
  await page.evaluate(`document.head.append(Object.assign(document.createElement("style"), { textContent: "* { transition: none !important }" }))`);
  // The send button is filled, once there is something to send.
  await page.evaluate(`(() => { const draft = document.querySelector(".qi-draft"); draft.value = "x"; draft.dispatchEvent(new InputEvent("input", { bubbles: true })); return new Promise((done) => requestAnimationFrame(() => done(true))); })()`);
  const { x, y, height } = await box(page, ".qi-send");
  const at = [[Math.round(x + 4), Math.round(y + height / 2)]];
  for (const theme of ["dark", "light"]) {
    await page.evaluate(`document.documentElement.dataset.theme = "${theme}"`);
    await hover(page, ".qi-send", false);
    const [rest] = await pixels(page, at);
    await hover(page, ".qi-send");
    const [lit] = await pixels(page, at);
    lit.forEach((channel, index) => assert.ok(Math.abs(channel - Math.min(255, rest[index] + 15.3)) <= 1.5, `${theme}: ${rest} to ${lit}`));
  }
}, [460, 400]);

// parity: P14-171
check("a Pickle being made says so, and one that failed says why and can be tried again", { scene: "history", opaque: "", creating: "" }, async (page) => {
  const questions = await page.evaluate(`[...document.querySelectorAll(".qi-question")].map((node) => node.innerText.split("\\n").filter(Boolean))`);
  assert.deepEqual(questions[1], ["피클을 만드는 중이에요", "표 만들기", "피클을 만드는 중이에요"]);
  assert.deepEqual(questions[2], ["피클을 만들지 못했어요.", "표 고치기", "폴더를 찾지 못했어요.", "요청 취소", "맡기지 않기", "다시 시도"]);
}, [342, 420]);

const QUESTION = [380, 900];
const inPanel = (page, selector) => page.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((node) => node.textContent)`);
const answers = (page) => calls(page, "answer");
const shown = async (page) => (await calls(page, "shown")).map(([one]) => one);

// parity: P14-177, P14-180, P14-181, P14-187
check("the question panel says who asks and what, at the Mac's sizes, and grows with its question up to 420", { scene: "question", lang: "en" }, async (page) => {
  await page.until("its words are drawn", `document.querySelector(".ov-q-name strong")`);
  await page.settle();
  const card = await box(page, ".ov-q-card");
  assert.deepEqual([card.x, card.y, card.width], [10, 10, 360]);
  assert.deepEqual(await styles(page, ".ov-q-card", "border-radius"), ["14px"]);
  assert.equal((await calls(page, "size")).at(-1)[0].height, Math.ceil(card.height + 20));
  assert.deepEqual([await text(page, ".ov-q-head span"), await count(page, ".ov-q-head b"), await text(page, ".ov-q-voice")], ["Question from Picky", 0, "You can answer by voice"]);
  assert.deepEqual([await text(page, ".ov-q-name strong"), await text(page, ".ov-q-more code"), await text(page, ".ov-q-note em")], ["branch", "main", "ships"]);
  await page.click(".ov-q-more a");
  assert.deepEqual(await calls(page, "openLink"), [["https://example.com/guide"]]);
  await page.evaluate(`harness.ask("long")`);
  await page.settle();
  await page.settle();
  assert.equal((await box(page, ".ov-q-scroll")).height, 420);
  const wanted = (await calls(page, "size")).at(-1)[0].height;
  // In a window that is lower the buttons stay in reach, and what is wanted stays the same.
  await page.size(380, 400);
  await page.settle();
  const foot = await box(page, ".ov-q-foot");
  assert.ok(foot.y + foot.height <= 390, JSON.stringify(foot));
  assert.equal((await calls(page, "size")).at(-1)[0].height, wanted);
}, QUESTION);

// parity: P14-178
check("the grip moves the question panel from the first press, and nothing else does", { scene: "question" }, async (page) => {
  const [strip, grip] = [await box(page, ".ov-q-grip"), await box(page, ".ov-q-grip i")];
  assert.deepEqual([strip.height, strip.width, grip.width, grip.height], [20, 360, 36, 4]);
  assert.deepEqual(await styles(page, ".ov-q-grip", "cursor"), ["grab"]);
  const from = { x: strip.x + 40, y: strip.y + 10 };
  await page.drag(from, { x: from.x + 60, y: from.y + 30 });
  const moved = (await calls(page, "move")).reduce(([x, y], [by]) => [x + by.x, y + by.y], [0, 0]);
  assert.deepEqual(moved, [60, 30]);
  const before = (await calls(page, "move")).length;
  await page.mouse("mouseMoved", { x: 200, y: 20 });
  await page.drag({ x: 100, y: 60 }, { x: 160, y: 90 });
  assert.equal((await calls(page, "move")).length, before);
}, QUESTION);

// parity: P14-180, P14-181, P14-182, P14-185, P21-158, P21-161, P21-162
check("several questions are asked one at a time and answered together", { scene: "question", ask: "steps", lang: "en" }, async (page) => {
  const primary = ".ov-q-button[data-role=primary]";
  const isDisabled = () => page.evaluate(`document.querySelector(${JSON.stringify(primary)}).disabled`);
  assert.deepEqual([await text(page, ".ov-q-head b"), await text(page, ".ov-q-status"), await isDisabled(), await inPanel(page, ".ov-q-button")], ["1 / 3", "Fill in the required fields", true, ["Skipesc", "Next"]]);
  assert.equal(await page.evaluate(`getComputedStyle(document.querySelector(".ov-q-status")).color === getComputedStyle(document.querySelector(".ov-q-head")).color`), false);
  assert.deepEqual(await inPanel(page, ".ov-q-more"), ["Three things."]);
  await page.key("2", { code: "Digit2", keyCode: 50 });
  assert.deepEqual([await text(page, ".ov-q-status"), await isDisabled()], ["", false]);
  await page.key("Enter");
  assert.deepEqual([await text(page, ".ov-q-head b"), await inPanel(page, ".ov-q-more"), await inPanel(page, ".ov-q-chip"), await inPanel(page, ".ov-q-button")], ["2 / 3", [], ["WhenTomorrow"], ["Previous", "Next"]]);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll(".ov-q-option button")].map((node) => node.getAttribute("aria-checked"))`), ["true", "true", "false", "false"]);
  await page.click(primary);
  assert.deepEqual([await inPanel(page, ".ov-q-chip"), await isDisabled()], [["WhenTomorrow", "WhatNotes +1"], true]);
  // Back by the chip of the first: the answers wait where they were.
  await page.click(".ov-q-chip");
  assert.deepEqual([await text(page, ".ov-q-head b"), await page.evaluate(`document.querySelector(".ov-q-option[data-selected] .ov-q-label").textContent`)], ["1 / 3", "Tomorrow"]);
  await page.key("Enter");
  await page.key("Enter");
  await page.click(".ov-q-field");
  await page.type("  to be 1st ");
  // A field keeps its keys.
  await page.key("1", { code: "Digit1", keyCode: 49, text: "1" });
  await page.key("Enter");
  assert.deepEqual(await answers(page), [["steps", { value: { when: "tomorrow", what: ["notes", "files"], why: "to be 1st 1" } }]]);
}, QUESTION);

// parity: P14-183, P14-184, P21-160
check("the question panel works without the mouse, also for an answer of one's own", { scene: "question", lang: "en" }, async (page) => {
  await page.key("3", { code: "Digit3", keyCode: 51 });
  assert.equal(await page.evaluate(`document.activeElement.className`), "ov-q-field");
  await page.send("Input.imeSetComposition", { text: "한", selectionStart: 1, selectionEnd: 1 });
  await page.key("Escape", { keyCode: 229 });
  await page.key("Enter", { keyCode: 229 });
  assert.deepEqual(await answers(page), []);
  await page.type("한글");
  await page.key("Enter");
  assert.deepEqual(await answers(page), [["one", { value: { branch: "한글" } }]]);
  await page.until("it has gone", `document.querySelector(".ov-question") === null`);
  await page.evaluate(`harness.ask("optional")`);
  await page.settle();
  assert.deepEqual([await inPanel(page, ".ov-q-name"), await count(page, ".ov-q-ask")], [["Anything else?"], 0]);
  await page.key("Escape");
  assert.deepEqual((await answers(page)).at(-1), ["optional", { cancelled: true }]);
}, QUESTION);

// parity: P13-111, P14-186
check("the question panel goes the moment it is answered, and comes back with everything when that failed", { scene: "question", lang: "en" }, async (page) => {
  await page.evaluate(`harness.refusal = "Picky is offline."`);
  await page.key("1", { code: "Digit1", keyCode: 49 });
  await page.evaluate(`dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" })); dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }))`);
  assert.deepEqual([(await answers(page)).length, await shown(page)], [1, [true, false]]);
  await page.until("it is back", `document.querySelector(".ov-q-status")?.textContent === "Could not send your answer."`);
  assert.deepEqual([await shown(page), await page.evaluate(`document.querySelector(".ov-q-status").title`), await text(page, ".ov-q-option[data-selected] .ov-q-label")], [[true, false, true], "Picky is offline.", "main"]);
  await page.evaluate("harness.refusal = undefined");
  await page.key("Enter");
  await page.until("it has gone", `document.querySelector(".ov-question") === null`);
  await page.settle();
  assert.deepEqual([(await answers(page)).length, (await shown(page)).at(-1)], [2, false]);
}, QUESTION);

// parity: P14-187, P14-188
check("a permission is given with its buttons: Deny and Allow, what it lasts for, and the time that is left", { scene: "question", ask: "vault", lang: "en" }, async (page) => {
  assert.deepEqual([await inPanel(page, ".ov-q-button"), await count(page, ".ov-q-option"), await count(page, ".ov-q-voice")], [["Denyesc", "Allow"], 2, 0]);
  await page.until("its words are drawn", `document.querySelector(".ov-q-name:not(:has(.md-plain))")`);
  assert.match(await text(page, ".ov-q-name"), /Sentry_API/);
  const left = async () => Number(/^Denies in (\d+) seconds without an answer$/.exec(await text(page, ".ov-q-status"))?.[1]);
  // 45 seconds from the moment it was asked, however long this machine took to draw it; the panel looks at the clock once a second.
  const [before, due] = [await left(), await page.evaluate("Math.ceil((Date.parse(harness.askedAt) + 45_000 - Date.now()) / 1_000)")];
  assert.ok(before === due || before === due + 1, `${before}, ${due} are left`);
  await page.until("it counts", `!document.querySelector(".ov-q-status").textContent.includes(" ${before} ")`);
  // Return on the focused button is that button's.
  await page.evaluate(`document.querySelector(".ov-q-button[data-role=ghost]").focus()`);
  await page.key("Enter", { text: "\r" });
  assert.deepEqual(await answers(page), [["vault", { cancelled: true }]]);
  await page.until("it has gone", `document.querySelector(".ov-question") === null`);
  await page.evaluate(`harness.ask("vaultOnce")`);
  await page.settle();
  assert.deepEqual([await count(page, ".ov-q-option"), await text(page, ".ov-q-status")], [0, ""]);
  await page.click(".ov-q-button[data-role=primary]");
  assert.deepEqual((await answers(page)).at(-1), ["vaultOnce", { value: { scope: "once" } }]);
  await page.until("it has gone", `document.querySelector(".ov-question") === null`);
  await page.evaluate(`harness.ask("gmail")`);
  await page.settle();
  assert.deepEqual([await count(page, ".ov-q-voice"), await inPanel(page, ".ov-q-label")], [0, ["Allow", "Don't allow"]]);
}, QUESTION);

const only = process.argv.slice(2);
const chosen = checks.filter(({ name }) => only.length === 0 || only.some((part) => name.includes(part)));
const site = await serveHarness();
const page = await openHarness(site.origin);
let failed = 0;
try {
  for (const { name, query, run, size } of chosen) {
    try {
      await page.size(...size);
      await page.open(query);
      await run(page);
      console.log(`ok    ${name}`);
    } catch (error) {
      failed += 1;
      console.log(`FAIL  ${name}\n      ${String(error?.message ?? error).split("\n").join("\n      ")}`);
    }
  }
} finally {
  await page.close();
  await site.close();
}
console.log(failed === 0 ? `overlay: ${chosen.length} checks passed` : `overlay: ${failed} of ${chosen.length} checks failed`);
if (failed > 0) process.exitCode = 1;
