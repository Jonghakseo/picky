// live-chrome.mjs before|with-indicator|tabs — raw CDP against the throwaway Chrome on port 9333.
const mode = process.argv[2];
const v = await (await fetch("http://127.0.0.1:9333/json/version")).json();
const ws = new WebSocket(v.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let n = 1; const pend = new Map();
ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
const send = (method, params = {}, sessionId) => { const id = n++; ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); return new Promise((r) => pend.set(id, r)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const probe = "({ x: screenX, y: screenY, w: outerWidth, h: outerHeight, v: document.visibilityState, title: document.title })";
async function ev(t) { const { result } = await send("Target.attachToTarget", { targetId: t, flatten: true }); const r = await send("Runtime.evaluate", { expression: probe, returnByValue: true }, result.sessionId); await send("Target.detachFromTarget", { sessionId: result.sessionId }); return r.result.result.value; }
const pages = async () => Object.fromEntries((await send("Target.getTargets")).result.targetInfos.filter((t) => t.type === "page").map((t) => [t.title, t.targetId]));
let p = await pages();
const front = p["poc-front"];
if (mode === "before" || mode === "with-indicator") {
  console.log(`  [${mode}] front tab:`, JSON.stringify(await ev(front)));
} else if (mode === "tabs") {
  const { result: w } = await send("Browser.getWindowForTarget", { targetId: front });
  const { result: bg } = await send("Target.createTarget", { url: "data:text/html,<title>poc-back</title>back", background: true, windowId: w.windowId });
  await sleep(600);
  console.log("  background tab never shown :", JSON.stringify(await ev(bg.targetId)));
  await send("Target.activateTarget", { targetId: bg.targetId }); await sleep(800);
  console.log("  after switching to it      :", JSON.stringify(await ev(bg.targetId)), "| old front:", JSON.stringify(await ev(front)));
  await send("Target.activateTarget", { targetId: front }); await sleep(800);
  console.log("  after switching back       :", JSON.stringify(await ev(bg.targetId)), "| front:", JSON.stringify(await ev(front)));
}
ws.close();
