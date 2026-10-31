#!/bin/bash
# Production PickyDeviceControlWindowIndicatorController (through a harness linked to the Debug module) on real windows.
RUN=prod; source "$(dirname "$0")/lib.sh"
OUT="$OUT/prod"; mkdir -p "$OUT"
H="$P/Harness.app/Contents/MacOS/Harness"
cap() { "$P/capture" "$OUT/$1.png" "$2" "$3" "$4" "$5" >/dev/null 2>&1; echo "  shot $1"; }
cleanup() { echo quit >&6 2>/dev/null; exec 6>&-; stop_targets 2>/dev/null; pkill -f "$P/chrome-profile" 2>/dev/null; pkill -f "$P/Harness.app" 2>/dev/null; }
trap cleanup EXIT
rm -f "$P/h.fifo"; mkfifo "$P/h.fifo"; "$H" < "$P/h.fifo" > "$OUT/harness.out" 2>&1 & HPID=$!; exec 6>"$P/h.fifo"
h() { echo "$*" >&6; }
start_target tgt 3; start_target occ 5
t window A titled 1950 60 720 460; sleep 1.2; A=$(wid tgt A)
panel_above() { ./zorder | awk -F'\t' -v a="$A" -v hp="$HPID" '{print}' >/dev/null; python3 - "$A" <<'PY'
import subprocess,sys
a=sys.argv[1]
rows=[l.split('\t') for l in subprocess.run(['./zorder'],capture_output=True,text=True).stdout.splitlines()]
ids=[r[1] for r in rows]; owners=[r[2] for r in rows]
i=ids.index(a) if a in ids else -1
print('  order:', ' '.join(('A' if x==a else ('IND' if o=='Harness' else o)) for x,o in zip(ids,owners)), '| directly above A:', i>0 and owners[i-1]=='Harness')
PY
}
echo "== 1 main agent"; h run "$A" main Picky; sleep 0.1; h share; sleep 1.0; cap 1-main 1850 -30 920 600; panel_above
echo "== 2 covered by another app"; t2 window B titled 2450 10 520 360; sleep 1.5; cap 2-covered 1850 -30 1150 600; panel_above
echo "== 3 activate A (target comes forward)"; t activate A; sleep 1.0; panel_above; cap 3-activated 1850 -30 1150 600
echo "== 4 end of run"; h end; sleep 0.6; cap 4-ended 1850 -30 920 600; t2 close B
echo "== 5 move: hidden while moving, back after"; h run "$A" pickle "주간 보고 정리"; sleep 0.1; h share; sleep 0.8
t animate A 400 0 900; sleep 0.45; cap 5-moving 1850 -30 1300 600; sleep 1.2; cap 5-settled 1850 -30 1300 600; h end; t move A 1950 60; sleep 0.6
echo "== 6 maximized window"; t window M titled 1728 -228 1920 1050; sleep 1.2; M=$(wid tgt M); h run "$M" pickle "Slack 사용자 그룹을 정리하고 결과를 Notion 페이지에 기록하기"; sleep 0.1; h share; sleep 1.2
cap 6-max-top 1728 -258 1920 120; cap 6-max-bottomright 3448 722 200 100; h end; t close M; sleep 0.5
echo "== 7 timed mark expires"; h timed "$A" 1.5 external "Pi 터미널"; sleep 0.1; h share; sleep 0.6; cap 7-timed-shown 1850 -30 920 600; sleep 1.8; cap 7-timed-gone 1850 -30 920 600
echo "== 8 Chrome: find the window by tab title"
stop_targets
rm -rf "$P/chrome-profile"; ("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --user-data-dir="$P/chrome-profile" --remote-debugging-port=9333 --no-first-run --no-default-browser-check --window-position=1950,60 --window-size=900,600 "data:text/html,<title>poc-front</title><h1>front</h1>" > "$P/chrome.out" 2>&1 &)
for i in $(seq 1 30); do curl -s http://127.0.0.1:9333/json/version >/dev/null && break; sleep 0.5; done; sleep 1.5
node -e '
const v = await (await fetch("http://127.0.0.1:9333/json/version")).json(); const ws = new WebSocket(v.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true })); let n = 1; const pend = new Map();
ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
const send = (method, params = {}) => { const id = n++; ws.send(JSON.stringify({ id, method, params })); return new Promise((r) => pend.set(id, r)); };
const t = (await send("Target.getTargets")).result.targetInfos.find((x) => x.title === "poc-front");
const w = (await send("Browser.getWindowForTarget", { targetId: t.targetId })).result;
await send("Target.createTarget", { url: "data:text/html,<title>poc-back</title>back", background: true, windowId: w.windowId });
await new Promise((r) => setTimeout(r, 500)); ws.close();' --input-type=module 2>&1 | tail -2
h titled com.google.Chrome; sleep 1.0
CW=$(./zorder | awk -F'\t' '$3=="Google Chrome" && $4 ~ /^1950,60/ {print $2; exit}')
h timed "$CW" 3 pickle "주간 보고 정리"; sleep 0.1; h share; sleep 1.0; cap 8-chrome 1850 -30 1020 720
sleep 0.3; cat "$OUT/harness.out" | grep -E "titled|match" | sed 's/^/  /'
echo "  chrome window id: $CW"
