// Prepares three tabs in the throwaway Chrome: poc-front (shown), poc-was (shown, then sent back), poc-never (never shown).
const v = await (await fetch("http://127.0.0.1:9333/json/version")).json();
const ws = new WebSocket(v.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let n = 1; const pend = new Map();
ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
const send = (method, params = {}) => { const id = n++; ws.send(JSON.stringify({ id, method, params })); return new Promise((r) => pend.set(id, r)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pages = async () => Object.fromEntries((await send("Target.getTargets")).result.targetInfos.filter((t) => t.type === "page").map((t) => [t.title, t.targetId]));
const front = (await pages())["poc-front"];
const { result: w } = await send("Browser.getWindowForTarget", { targetId: front });
const was = (await send("Target.createTarget", { url: "data:text/html,<title>poc-was</title>was", background: true, windowId: w.windowId })).result.targetId;
await send("Target.createTarget", { url: "data:text/html,<title>poc-never</title>never", background: true, windowId: w.windowId });
await sleep(400);
await send("Target.activateTarget", { targetId: was }); await sleep(700);
await send("Target.activateTarget", { targetId: front }); await sleep(700);
if (process.argv[2] === "minimize") await send("Browser.setWindowBounds", { windowId: w.windowId, bounds: { windowState: "minimized" } });
ws.close();
