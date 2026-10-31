// Window-matching probe against a throwaway Chrome (own profile, port 9333). Never touches the user's Chrome.
// 1. Puts three windows on the three displays (and one at 150% page zoom via CDP Emulation is NOT browser zoom, so
//    zoom is checked by source reading only), reads screenX/screenY/outerWidth/outerHeight/visibilityState in each
//    page, and compares with the macOS window list (zorder) for that Chrome's pid.
// 2. Opens a background tab in one window and reads its visibilityState.
import { execFileSync } from "node:child_process";

const port = 9333;
const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((resolve) => ws.addEventListener("open", resolve, { once: true }));
let nextId = 1;
const pending = new Map();
ws.addEventListener("message", (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
});
function send(method, params = {}, sessionId) {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  return new Promise((resolve) => pending.set(id, resolve));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function evalIn(targetId, expression) {
  const { result } = await send("Target.attachToTarget", { targetId, flatten: true });
  const r = await send("Runtime.evaluate", { expression, returnByValue: true }, result.sessionId);
  await send("Target.detachFromTarget", { sessionId: result.sessionId });
  return r.result?.result?.value;
}

const probe = "({ screenX, screenY, outerWidth, outerHeight, innerWidth, visibility: document.visibilityState, dpr: devicePixelRatio })";
// Chrome's windows go where the displays are: built-in, DELL, portrait LG above the primary's top.
const places = [
  { name: "builtin", left: 200, top: 150, width: 900, height: 600 },
  { name: "dell", left: 1950, top: 60, width: 900, height: 600 },
  { name: "lg", left: 3800, top: -450, width: 800, height: 700 },
];
const targets = [];
for (const place of places) {
  const { result } = await send("Target.createTarget", { url: `data:text/html,<title>poc-${place.name}</title><h1>${place.name}</h1>`, newWindow: true });
  const { result: win } = await send("Browser.getWindowForTarget", { targetId: result.targetId });
  await send("Browser.setWindowBounds", { windowId: win.windowId, bounds: { windowState: "normal" } });
  await send("Browser.setWindowBounds", { windowId: win.windowId, bounds: { left: place.left, top: place.top, width: place.width, height: place.height } });
  targets.push({ ...place, targetId: result.targetId, windowId: win.windowId });
}
await sleep(1500);
const pid = Number(process.argv[2]);
const cg = execFileSync("./zorder", [], { encoding: "utf8" })
  .trim().split("\n").map((line) => line.split("\t"))
  .filter((cols) => cols[2] === "Google Chrome")
  .map((cols) => { const [xy, wh] = cols[3].split(" "); const [x, y] = xy.split(",").map(Number); const [w, h] = wh.split("x").map(Number); return { id: cols[1], x, y, w, h }; });
const pidWindows = JSON.parse(execFileSync("/usr/bin/python3", ["-c", `
import json,subprocess
out=[]
for line in subprocess.run(['./zorder'],capture_output=True,text=True).stdout.splitlines():
    c=line.split('\\t')
    info=subprocess.run(['./zorder','info',c[1]],capture_output=True,text=True).stdout
    if info: d=json.loads(info); out.append(d) if d['pid']==${pid} else None
print(json.dumps(out))`], { encoding: "utf8" }));
for (const t of targets) {
  const page = await evalIn(t.targetId, probe);
  const { result: chromeSide } = await send("Browser.getWindowBounds", { windowId: t.windowId });
  const match = pidWindows.find((w) => Math.abs(w.bounds[0][0] - page.screenX) < 2 && Math.abs(w.bounds[0][1] - page.screenY) < 2
    && Math.abs(w.bounds[1][0] - page.outerWidth) < 2 && Math.abs(w.bounds[1][1] - page.outerHeight) < 2);
  console.log(JSON.stringify({ place: t.name, page, chromeBounds: chromeSide.bounds, macWindow: match ? { id: match.id, bounds: match.bounds } : null }));
}
// A background tab in the DELL window.
const dell = targets[1];
const { result: bg } = await send("Target.createTarget", { url: "data:text/html,<title>poc-bg</title>bg", background: true, windowId: dell.windowId });
await sleep(800);
console.log(JSON.stringify({ backgroundTab: await evalIn(bg.targetId, probe), foregroundTabSameWindow: await evalIn(dell.targetId, probe) }));
ws.close();
