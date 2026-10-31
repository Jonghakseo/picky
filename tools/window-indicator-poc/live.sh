#!/bin/bash
# Checks that need an unlocked screen. Takes about 3 minutes; it activates test apps, enters full screen, opens
# Mission Control, and drags a test window with the real cursor. Every window it makes is its own (a test app and a
# throwaway Chrome profile); real apps only get the indicator drawn around them, without being activated.
# DRY=1 skips the steps that move the cursor or open Mission Control.
RUN=live; source "$(dirname "$0")/lib.sh"
set -u
OUT="$OUT/live"; mkdir -p "$OUT"
CAPTURE=1
cleanup() {
  stop_overlay 2>/dev/null; stop_targets 2>/dev/null
  pkill -f "$P/chrome-profile" 2>/dev/null
  pkill -f "$P/(target|overlay)" 2>/dev/null
}
trap cleanup EXIT
cap() { "$P/capture" "$OUT/$1.png" "$2" "$3" "$4" "$5" >/dev/null 2>&1; echo "  shot $1"; }
cgdisplay() { # capture a whole display by CG rect name
  case $1 in dell) cap "$2" 1728 -258 1920 1080 ;; lg) cap "$2" 3648 -570 1440 2560 ;; builtin) cap "$2" 0 0 1728 1117 ;; esac
}
locked=$("$P/session" | awk '/screen locked/{print $3}')
[ "$locked" = "1" ] && echo "WARNING: screen is locked; results will not be meaningful"

echo "== L1 look on real apps' windows (corners), without activating them"
ME_IDS=""
./zorder | awk -F'\t' '$3!="target" && $3!="overlay" && $3!="Picky"' | awk -F'\t' '!seen[$3]++' | head -5 > "$OUT/real-windows.txt"
while IFS=$'\t' read -r idx id owner geom; do
  xy=${geom% *}; wh=${geom#* }; x=${xy%,*}; y=${xy#*,}; w=${wh%x*}; h=${wh#*x}
  slug=$(echo "$owner" | tr -cd 'A-Za-z0-9')
  start_overlay "$id" "L1-$slug" --sharing readonly
  sleep 1.0
  cap "L1-$slug-topleft" $((x-30)) $((y-40)) 140 120
  cap "L1-$slug-topright" $((x+w-110)) $((y-40)) 140 120
  cap "L1-$slug-bottomright" $((x+w-110)) $((y+h-80)) 140 120
  cap "L1-$slug-tag" $((x+w/2-200)) $((y-40)) 400 90
  stop_overlay
done < "$OUT/real-windows.txt"

echo "== L2 the test window's occlusion state, without and with the indicator"
start_target tgt 3
start_target occ 5
t window A titled 1950 60 720 460
sleep 1.0
t2 window B titled 2450 10 520 360
sleep 1.2
A=$(wid tgt A); B=$(wid occ B)
t occlusion; sleep 0.3
start_overlay "$A" L2-occlusion --sharing readonly
sleep 1.2
t occlusion; sleep 0.3
cgdisplay dell L2-dell-indicator-and-covering-window

echo "== L3 screen sharing: sharingType none must hide it"
stop_overlay
start_overlay "$A" L3-sharing-none --sharing none
sleep 1.0
cap L3-sharing-none 1900 0 1100 560
stop_overlay

names() {
  ./zorder | awk -F'\t' -v a="$A" -v b="$B" '
    $2==a {printf "A "} $2==b {printf "B "} $3=="overlay" && $4 ~ / 360x/ {printf "Hub "; next} $3=="overlay" {printf "IND "} END {print ""}'
}
echo "== L4 activation (re-insert on/off)"
for mode in reorder no-reorder; do
  if [ $mode = reorder ]; then start_overlay "$A" "L4-$mode" --sharing readonly --extra-window; else start_overlay "$A" "L4-$mode" --sharing readonly --extra-window --no-reorder; fi
  sleep 1.2
  echo "  [$mode] start          : $(names)  (want B IND A)"
  t activate A; sleep 0.8
  echo "  [$mode] activate A     : $(names)  (want IND A B)"
  cap "L4-$mode-after-activate-A" 1900 -20 1100 600
  t2 activate B; sleep 0.8
  echo "  [$mode] activate B     : $(names)  (want B IND A)"
  o activate-self; sleep 0.8
  echo "  [$mode] Picky activates: $(names)  (want IND right above A)"
  cap "L4-$mode-after-picky-activates" 1900 -20 1100 600
  stop_overlay
done

echo "== L5 full screen"
t2 close B
start_overlay "$A" L5-fullscreen --sharing readonly
sleep 1.0
t fullscreen A
sleep 3.5
cgdisplay dell L5-fullscreen
./zorder | head -4 | sed 's/^/  /'
t fullscreen A
sleep 3.0
cap L5-after-exit 1900 0 820 560
stop_overlay

if [ "${DRY:-0}" != 1 ]; then
  echo "== L6 Mission Control"
  start_overlay "$A" L6-mission-control --sharing readonly
  sleep 1.0
  open -b com.apple.exposelauncher; sleep 1.8
  cgdisplay dell L6-mission-control
  open -b com.apple.exposelauncher; sleep 1.2
  stop_overlay

  echo "== L7 real drag: hide while moving (poll) vs follow live with AX notifications"
  t activate A; sleep 0.6
  for mode in "hide poll" "live ax"; do
    set -- $mode
    start_overlay "$A" "L7-drag-$1-$2" --sharing readonly --follow "$1" --track "$2"
    sleep 1.0
    "$P/drag" 2250 74 500 0 900 "$OUT/L7-drag-$1-$2-mid.png" 1900 0 1500 560
    sleep 0.8
    cap "L7-drag-$1-$2-end" 1900 0 1500 560
    t move A 1950 60; sleep 0.8
    stop_overlay
  done
fi

echo "== L8 Chrome: visible tab check, and does the indicator make Chrome hide the page?"
stop_targets
rm -rf "$P/chrome-profile"
("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --user-data-dir="$P/chrome-profile" --remote-debugging-port=9333 \
  --no-first-run --no-default-browser-check --window-position=1950,60 --window-size=900,600 "data:text/html,<title>poc-front</title>front" > "$P/chrome.out" 2>&1 &)
for i in $(seq 1 30); do curl -s http://127.0.0.1:9333/json/version >/dev/null && break; sleep 0.5; done
sleep 1.5
CHROME_WIN=$(./zorder | awk -F'\t' '$3=="Google Chrome" && $4 ~ /^1950,60/ {print $2; exit}')
echo "  chrome window $CHROME_WIN"
node "$SRC/live-chrome.mjs" before
start_overlay "$CHROME_WIN" L8-chrome --sharing readonly --name "주간 보고 정리" --actor pickle
sleep 1.5
node "$SRC/live-chrome.mjs" with-indicator
cgdisplay dell L8-chrome
node "$SRC/live-chrome.mjs" tabs
stop_overlay
pkill -f "$P/chrome-profile"
echo done
