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
  const parts = () => ({
    row: shownRow?.getBoundingClientRect().top,
    scroll: (document.querySelector(".room-scroll") ?? document.querySelector(".app-scroll")).getBoundingClientRect().top,
    height: (document.querySelector(".room-scroll") ?? document.querySelector(".app-scroll")).clientHeight,
    scrollTop: (document.querySelector(".room-scroll") ?? document.querySelector(".app-scroll")).scrollTop,
    title: document.querySelector(".hdr-title, .app-topbar-title")?.getBoundingClientRect().left,
    composer: document.querySelector(".composer")?.getBoundingClientRect().top,
    send: document.querySelector(".send-main")?.getBoundingClientRect().top,
    // At 320pt the room's usage and status push the menu off the screen; the chip is narrower and brings it back.
    menu: innerWidth < 360 ? undefined : document.querySelector(".hdr-menu, .app-topbar .list-new")?.getBoundingClientRect().left,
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

const NARROW = { width: 320, height: 568, deviceScaleFactor: 2, mobile: true, screenWidth: 320, screenHeight: 568 };
const ANDROID = { width: 412, height: 915, deviceScaleFactor: 2.625, mobile: true, screenWidth: 412, screenHeight: 915 };

export async function checkConnectionFlow({ go, run, control, expect, sleep, type, wide }) {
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
    { name: "wide layout", path: "/room/s-archive?demo=1", viewport: wide },
  ];
  for (const { name, path, viewport, prepare } of scenes) {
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
  }

  // Back within a moment, as after a short while in another app: no flash, even when the first attempt fails.
  await go("/?demo=1");
  await run(RECORD);
  await control("dropSocket()");
  await sleep(200);
  await control("failAttempt()");
  await sleep(300);
  await control("restoreSocket()");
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
  await run(`document.querySelector("${CHIP}")?.click()`);
  await sleep(300);
  const details = await run(SHEET);
  await run(`globalThis.__retries = 0; __pickyDemo.store.reconnectNow = () => { globalThis.__retries += 1; }; document.querySelector(".connection-sheet .primary-button")?.click()`);
  const retries = await run(`globalThis.__retries`);
  await control("restoreSocket()");
  await sleep(400);
  const closed = await run(`({ ...${SHEET}, path: location.pathname })`);
  expect("connection details: the reason and Retry, gone once connected with the room still open", details.open && details.over && details.retry && details.text.includes("잠자기") && retries === 1 && !closed.open && closed.path === "/room/s-archive", { details, retries, closed });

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
