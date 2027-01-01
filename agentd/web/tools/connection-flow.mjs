/**
 * The connection drops and comes back (app/connection-grace.ts, screens/ConnectionStatus.tsx), for room-flow-check.mjs.
 *
 * The notice appears in the top bar and goes again while the list, the conversation and the composer stay where they are,
 * frame by frame. A drop that is over within a moment shows nothing; one that lasts is named on screen, and its details
 * have Retry. The same for the Mac leaving while the phone's own connection stays open.
 */
const CHIP = ".connection-chip";

/** Starts recording, every frame, where the named parts are. `STOP` ends it with how far each one strayed from its start. */
const RECORD = `(() => {
  const shownRow = (() => {
    const box = (document.querySelector(".room-scroll") ?? document.querySelector(".app-scroll")).getBoundingClientRect();
    return [...document.querySelectorAll(".msgs > *, .room-row, .settings-row")].find((el) => { const r = el.getBoundingClientRect(); return r.height > 0 && r.top >= box.top; });
  })();
  const bar = document.querySelector(".room-header, .app-topbar");
  const parts = () => ({
    row: shownRow?.getBoundingClientRect().top,
    scroll: (document.querySelector(".room-scroll") ?? document.querySelector(".app-scroll")).getBoundingClientRect().top,
    height: (document.querySelector(".room-scroll") ?? document.querySelector(".app-scroll")).clientHeight,
    scrollTop: (document.querySelector(".room-scroll") ?? document.querySelector(".app-scroll")).scrollTop,
    title: document.querySelector(".hdr-title, .app-topbar-title")?.getBoundingClientRect().left,
    composer: document.querySelector(".composer")?.getBoundingClientRect().top,
    send: document.querySelector(".send-main")?.getBoundingClientRect().top,
    // Where the room's usage and status already push the menu past the edge, the narrower chip brings it back: not a jump to check.
    menu: bar && bar.scrollWidth - bar.clientWidth <= 1 ? document.querySelector(".hdr-menu, .app-topbar .list-new")?.getBoundingClientRect().left : undefined,
  });
  const start = parts();
  const moved = {};
  let chips = 0;
  const watch = () => {
    const now = parts();
    for (const key of Object.keys(start)) {
      const by = Math.round(((now[key] ?? NaN) - start[key]) * 10) / 10;
      if (start[key] !== undefined && by !== 0 && !(Math.abs(by) <= Math.abs(moved[key] ?? 0))) moved[key] = by;
    }
    if (document.querySelector("${CHIP}, .connection-banner")) chips += 1;
    globalThis.__watch = requestAnimationFrame(watch);
  };
  globalThis.__stop = () => { cancelAnimationFrame(globalThis.__watch); return { moved, chips, watched: start.row !== undefined }; };
  watch();
})()`;
const STOP = `globalThis.__stop()`;
/**
 * The notice, whether a tap at its center reaches it, and whether it overlaps the title or a button of the same bar.
 * `overflow` is 1 in a room either way: the last button's 44pt target reaches that far past the edge.
 */
const NOTICE = `(() => {
  const chip = [...document.querySelectorAll("${CHIP}")].find((el) => el.getBoundingClientRect().width > 0);
  const said = document.querySelector(".connection-live")?.textContent ?? "";
  if (!chip) return { shown: false, said };
  const r = chip.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  const bar = chip.closest(".room-header, .app-topbar");
  const overlaps = [...(bar?.querySelectorAll("h1, h2, button") ?? [])].filter((el) => el !== chip).filter((el) => {
    const o = el.getBoundingClientRect();
    return o.left < r.right - 0.5 && o.right > r.left + 0.5;
  }).map((el) => el.className);
  const title = bar?.querySelector("h1, h2")?.getBoundingClientRect().width ?? 0;
  return { shown: true, text: chip.textContent, said, tappable: chip.contains(hit), overlaps, title: Math.round(title), inside: r.left >= 0 && r.right <= innerWidth, overflow: bar ? bar.scrollWidth - bar.clientWidth : 0 };
})()`;
const SHEET = `(() => {
  const sheet = document.querySelector(".connection-sheet");
  const bar = document.querySelector(".todo-line")?.getBoundingClientRect() ?? { left: 0, width: 0, top: 0, height: 0 };
  return { open: !!sheet, over: !!document.elementFromPoint(bar.left + bar.width / 2, bar.top + bar.height / 2)?.closest(".sheet-scrim"), text: sheet?.textContent ?? "", retry: !!sheet?.querySelector(".primary-button") };
})()`;
const still = (result) => result.watched && Object.keys(result.moved).length === 0;
const clear = (notice) => notice.shown && notice.tappable && notice.overlaps.length === 0 && notice.inside && notice.overflow <= 1 && notice.title >= 40;

/** An image of the demo's files (src/demo). */
const IMAGE = "/Users/you/Pickles/picky/build/render-gallery/read-image/tool-image-landscape.png";

const NARROW = { width: 320, height: 568, deviceScaleFactor: 2, mobile: true, screenWidth: 320, screenHeight: 568 };
const ANDROID = { width: 412, height: 915, deviceScaleFactor: 2.625, mobile: true, screenWidth: 412, screenHeight: 915 };

export async function checkConnectionFlow({ go, run, control, expect, sleep, type, wide, setLanguage }) {
  const scrollTo = (selector, top) => run(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); n.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -100 })); n.scrollTop = ${top}; n.dispatchEvent(new Event("scroll")); })()`);
  /** Down, one failed attempt, back: what was seen meanwhile. */
  const outage = async () => {
    await run(RECORD);
    await control("dropSocket()");
    await sleep(1_300);
    const connecting = await run(NOTICE);
    await control("failAttempt()");
    await sleep(200);
    const failed = await run(NOTICE);
    await control("restoreSocket()");
    await sleep(500);
    return { connecting, failed, after: await run(NOTICE), ...(await run(STOP)) };
  };

  const scenes = [
    { name: "room list", path: "/?demo=1" },
    { name: "room list, scrolled", path: "/?demo=1", prepare: () => scrollTo(".app-scroll", 120) },
    { name: "room, at the end", path: "/room/s-archive?demo=1" },
    { name: "room, reading above", path: "/room/s-release?demo=1", prepare: () => scrollTo(".room-scroll", 300) },
    { name: "room, a message half written", path: "/room/s-archive?demo=1", prepare: () => run(type("쓰던 글\n둘째 줄")) },
    { name: "Picky's room", path: "/room/main?demo=1" },
    { name: "settings", path: "/settings?demo=1" },
    { name: "room, small phone", path: "/room/s-archive?demo=1", viewport: NARROW },
    { name: "room list, small phone", path: "/?demo=1", viewport: NARROW },
    { name: "room, Android", path: "/room/s-archive?demo=1", viewport: ANDROID },
    { name: "room, small phone, English", path: "/room/s-release?demo=1", viewport: NARROW, language: "en-US" },
    { name: "room list, small phone, English", path: "/?demo=1", viewport: NARROW, language: "en-US" },
    { name: "room, English", path: "/room/s-archive?demo=1", language: "en-US" },
    { name: "wide layout", path: "/room/s-archive?demo=1", viewport: wide },
  ];
  for (const { name, path, viewport, prepare, language } of scenes) {
    if (language) await setLanguage(language);
    await go(path, viewport);
    if (prepare) await prepare();
    await sleep(300);
    const seen = await outage();
    expect(`connection lost and back, ${name}: nothing moves`, still(seen), { moved: seen.moved, watched: seen.watched });
    expect(
      `connection lost, ${name}: the top bar says so, clear of the title and buttons, and stops once back`,
      clear(seen.connecting) && clear(seen.failed) && seen.failed.text !== seen.connecting.text && seen.failed.said.length > 0 && !seen.after.shown,
      { connecting: seen.connecting, failed: seen.failed, after: seen.after },
    );
    if (language) await setLanguage("ko-KR");
  }

  // Back within a moment, as after a short while in another app: no flash, even when the first attempt fails.
  await go("/?demo=1");
  await run(RECORD);
  // In the page's own time, so a slow machine's round trips do not count toward the second.
  await run(`(async () => {
    const { control } = globalThis.__pickyDemo;
    const wait = (ms) => new Promise((done) => setTimeout(done, ms));
    control.dropSocket(); await wait(100); control.failAttempt(); await wait(100); control.restoreSocket();
  })()`);
  await sleep(1_300);
  const brief = await run(STOP);
  expect("connection back within a moment: nothing shown, nothing moves", brief.chips === 0 && still(brief), brief);

  // New content on the way back: a reader above it stays at the same line, also where the browser does not hold the scroll
  // itself (`overflow-anchor`, iOS before Safari 27).
  for (const anchoring of ["auto", "none"]) {
    await go("/room/s-archive?demo=1");
    await run(`document.querySelector(".room-scroll").style.overflowAnchor = "${anchoring}"`);
    await control(`appendQuietReply("s-archive", "n-long", ${JSON.stringify(Array.from({ length: 40 }, (_, line) => `긴 답 ${line + 1}번째 줄`).join("\n\n"))})`);
    await control("dropSocket()");
    await control("restoreSocket()");
    await sleep(600);
    await scrollTo(".room-scroll", 300);
    await sleep(300);
    await run(RECORD);
    await control("dropSocket()");
    await sleep(1_200);
    await control(`appendQuietReply("s-archive", "n-while-away", "끊긴 동안 온 답")`);
    await control("restoreSocket()");
    await sleep(600);
    const updated = await run(STOP);
    const arrived = await run(`document.querySelector(".room-scroll").textContent.includes("끊긴 동안 온 답")`);
    expect(`connection back with a new reply, scroll anchoring ${anchoring}: the reader stays at the same line`, arrived && still(updated), { arrived, ...updated });
  }

  // The details: why, and Retry, which opens over the page; they close by themselves once connected.
  await go("/room/s-archive?demo=1");
  await control("dropSocket()");
  await control("failAttempt()");
  await sleep(1_300);
  await run(`(() => { const chip = document.querySelector("${CHIP}"); chip?.focus(); chip?.click(); })()`);
  await sleep(300);
  const details = await run(SHEET);
  await run(`globalThis.__retries = 0; __pickyDemo.store.reconnectNow = () => { globalThis.__retries += 1; }; document.querySelector(".connection-sheet .primary-button")?.click()`);
  const retries = await run(`globalThis.__retries`);
  await control("restoreSocket()");
  await sleep(400);
  const closed = await run(`({ ...${SHEET}, path: location.pathname, focus: document.activeElement.className })`);
  expect("connection details: the reason and Retry, gone once connected with the room still open and the focus on its title", details.open && details.over && details.retry && details.text.includes("잠자기") && retries === 1 && !closed.open && closed.path === "/room/s-archive" && closed.focus === "hdr-title", { details, retries, closed });

  // With a message typed the field cannot say why it waits: the send button opens the details, and sends nothing.
  await go("/room/s-archive?demo=1");
  await run(type("쓰던 글"));
  const sent = await control("sendsMade()");
  await control("dropSocket()");
  await sleep(1_300);
  await run(`document.querySelector(".send-main").click()`);
  await sleep(300);
  const asked = await run(SHEET);
  const kept = await run(`document.querySelector(".composer-editor").value`);
  expect("connection lost with a message typed: send says why", asked.open && asked.text.includes("보낼 수 있어요") && kept === "쓰던 글" && (await run(`document.activeElement !== document.querySelector(".composer-editor")`)) && (await control("sendsMade()")) === sent, { asked, kept });
  await control("restoreSocket()");
  await sleep(300);
  // Return, where it sends (a computer): the same, and the field has the focus again once connected.
  await go("/room/s-archive?demo=1", wide);
  await run(type("쓰던 글"));
  await control("dropSocket()");
  await sleep(1_300);
  await run(`(() => { const el = document.querySelector(".composer-editor"); el.focus(); el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); })()`);
  await sleep(300);
  const returned = await run(SHEET);
  await control("restoreSocket()");
  await sleep(400);
  const typing = await run(`document.activeElement === document.querySelector(".composer-editor") && document.activeElement.value === "쓰던 글"`);
  expect("connection lost with a message typed: Return says why, and typing goes on once back", returned.open && typing && (await control("sendsMade()")) === 0, { returned, typing });

  // An image fills the screen with a bar of its own, which has the chip too.
  const buttons = `JSON.stringify([...document.querySelectorAll(".viewer-bar button:not(.connection-chip), .viewer-bar a")].map((el) => { const r = el.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width), Math.round(r.height)]; }))`;
  for (const [viewport, language] of [[undefined, "ko-KR"], [NARROW, "ko-KR"], [NARROW, "en-US"], [{ ...NARROW, width: 360, screenWidth: 360 }, "en-US"], [{ ...wide, width: 1000, screenWidth: 1000 }, "ko-KR"]]) {
    await setLanguage(language);
    await go(`/preview?room=s-release&path=${encodeURIComponent(IMAGE)}&demo=1`, viewport);
    const before = await run(buttons);
    await control("dropSocket()");
    await sleep(1_300);
    const image = await run(NOTICE);
    const connecting = await run(buttons);
    await control("failAttempt()");
    await sleep(200);
    const failed = await run(buttons);
    expect(`connection lost, image on screen at ${viewport?.width ?? 390}pt, ${language}: the bar says so and its buttons stay`, image.shown && image.tappable && image.inside && (await run(`!!document.querySelector(".viewer-bar")`)) && before === connecting && before === failed, { image, before, connecting, failed });
  }
  await setLanguage("ko-KR");

  // The chip alone has the focus when the connection is back.
  await go("/?demo=1");
  await control("dropSocket()");
  await sleep(1_300);
  await run(`document.querySelector("${CHIP}").focus()`);
  await control("restoreSocket()");
  await sleep(400);
  const focused = await run(`document.activeElement.className`);
  expect("connection back with the focus on the chip: the title takes it", focused === "app-topbar-title", focused);

  // A page that goes away with the details open (an update's reload, a link) gets where it was going.
  await go("/room/s-archive?demo=1");
  await control("dropSocket()");
  await sleep(1_300);
  await run(`document.querySelector("${CHIP}").click()`);
  await sleep(300);
  await go("/settings?demo=1");
  await sleep(500);
  const left = await run(`location.pathname`);
  expect("connection details open while the page goes away: the next page opens", left === "/settings", left);

  // The Mac leaves while the phone stays connected.
  for (const [name, path] of [["room list", "/?demo=1"], ["room", "/room/s-archive?demo=1"]]) {
    await go(path);
    await sleep(300);
    await run(RECORD);
    await control("setMacConnected(false)");
    await sleep(1_300);
    const away = await run(NOTICE);
    await control("setMacConnected(true)");
    await sleep(300);
    const seen = await run(STOP);
    expect(`Mac away and back, ${name}: named in the top bar, nothing moves`, still(seen) && clear(away) && away.said.includes("Mac"), { moved: seen.moved, away });
  }
}
