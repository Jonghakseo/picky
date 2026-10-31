#!/bin/bash
# Production PickyDeviceControlWindowIndicatorController (through a harness linked to the Debug module) on real windows.
RUN=prod; source "$(dirname "$0")/lib.sh"
OUT="$OUT/prod"; mkdir -p "$OUT"
H="$P/Harness.app/Contents/MacOS/Harness"
cap() { "$P/capture" "$OUT/$1.png" "$2" "$3" "$4" "$5" >/dev/null 2>&1; echo "  shot $1"; }
cleanup() { echo quit >&6 2>/dev/null; exec 6>&-; pkill -f "$P/chrome-profile" 2>/dev/null; pkill -f "$P/Harness.app" 2>/dev/null; }
trap cleanup EXIT
rm -f "$P/h.fifo"; mkfifo "$P/h.fifo"; "$H" < "$P/h.fifo" > "$OUT/harness.out" 2>&1 & HPID=$!; exec 6>"$P/h.fifo"
h() { echo "$*" >&6; }
echo "== 8 Chrome: find the window by tab title"
rm -rf "$P/chrome-profile"; ("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --user-data-dir="$P/chrome-profile" --remote-debugging-port=9333 --no-first-run --no-default-browser-check --window-position=1950,60 --window-size=900,600 "data:text/html,<title>poc-front</title><h1>front</h1>" > "$P/chrome.out" 2>&1 &)
for i in $(seq 1 30); do curl -s http://127.0.0.1:9333/json/version >/dev/null && break; sleep 0.5; done; sleep 1.5
cat > "$P/mk-bg.mjs" <<'JS'

const v = await (await fetch("http://127.0.0.1:9333/json/version")).json(); const ws = new WebSocket(v.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true })); let n = 1; const pend = new Map();
ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
const send = (method, params = {}) => { const id = n++; ws.send(JSON.stringify({ id, method, params })); return new Promise((r) => pend.set(id, r)); };
const t = (await send("Target.getTargets")).result.targetInfos.find((x) => x.title === "poc-front");
const w = (await send("Browser.getWindowForTarget", { targetId: t.targetId })).result;
await send("Target.createTarget", { url: "data:text/html,<title>poc-back</title>back", background: true, windowId: w.windowId });
await new Promise((r) => setTimeout(r, 500)); ws.close();
JS
node "$P/mk-bg.mjs" 2>&1 | tail -2
h titled com.google.Chrome; sleep 1.0
CW=$(./zorder | awk -F'\t' '$3=="Google Chrome" && $4 ~ /^1950,60/ {print $2; exit}')
h timed "$CW" 3 pickle "주간 보고 정리"; sleep 0.1; h share; sleep 1.0; cap 8-chrome 1850 -30 1020 720
sleep 0.3; cat "$OUT/harness.out" | grep -E "titled|match" | sed 's/^/  /'
echo "  chrome window id: $CW"
