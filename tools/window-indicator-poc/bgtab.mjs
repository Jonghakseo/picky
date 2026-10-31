// Does a tab that was shown and then sent to the back still report a window rect? (raw CDP, throwaway Chrome)
const v = await (await fetch("http://127.0.0.1:9333/json/version")).json();
const ws = new WebSocket(v.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let n = 1; const pend = new Map();
ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
const send = (method, params = {}, sessionId) => { const id = n++; ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); return new Promise((r) => pend.set(id, r)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const probe = "({ x: screenX, y: screenY, w: outerWidth, h: outerHeight, v: document.visibilityState })";
async function ev(t) { const { result } = await send("Target.attachToTarget", { targetId: t, flatten: true }); const r = await send("Runtime.evaluate", { expression: probe, returnByValue: true }, result.sessionId); await send("Target.detachFromTarget", { sessionId: result.sessionId }); return r.result.result.value; }
const { result: { targetInfos } } = await send("Target.getTargets");
const pages = Object.fromEntries(targetInfos.filter((t) => t.type === "page").map((t) => [t.title, t.targetId]));
const bg = pages["poc-bg"], dell = pages["poc-dell"];
console.log("bg never shown:", JSON.stringify(await ev(bg)));
await send("Target.activateTarget", { targetId: bg }); await sleep(600);
console.log("bg activated  :", JSON.stringify(await ev(bg)), "| dell now back:", JSON.stringify(await ev(dell)));
await send("Target.activateTarget", { targetId: dell }); await sleep(600);
console.log("bg sent back  :", JSON.stringify(await ev(bg)), "| dell front again:", JSON.stringify(await ev(dell)));
const { result: w } = await send("Browser.getWindowForTarget", { targetId: dell });
await send("Browser.setWindowBounds", { windowId: w.windowId, bounds: { windowState: "minimized" } }); await sleep(800);
console.log("dell minimized:", JSON.stringify(await ev(dell)));
await send("Browser.setWindowBounds", { windowId: w.windowId, bounds: { windowState: "normal" } }); await sleep(800);
ws.close();
