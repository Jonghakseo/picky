#!/bin/bash
# Scenarios that need no user hands-off: nothing is activated and the cursor is not moved.
# Every window stays on the DELL display (CG x 1728..3648, y -258..822) except the multi-display moves.
RUN=quiet; source "$(dirname "$0")/lib.sh"
set -u

start_target tgt 3
t window A titled 1950 60 720 460
sleep 1.2
A=$(wid tgt A); echo "A=$A"

echo "== 1. basic, tag above the top edge"
start_overlay "$A" q1-basic --sharing readonly --name "Picky" --actor main
sleep 1.0
shot q1-basic 1900 0 820 560
./zorder | head -6

echo "== 2. another app's window covers the right part and the band above the top edge"
start_target occ 5
t2 window B titled 2450 10 520 360
sleep 1.2
B=$(wid occ B); echo "B=$B"
sleep 0.6
shot q2-covered 1900 -20 1100 600
./zorder | head -6

echo "== 3. tag flips inside when the window touches the menu bar"
t move A 1950 -228
sleep 1.0
shot q3-top-edge 1900 -258 820 520
t move A 1950 60
sleep 0.8

echo "== 4. occlusion state the target app sees with the indicator above it"
t occlusion
sleep 0.3
stop_overlay

echo "== 5. sharingType none: screen capture must not see it"
start_overlay "$A" q5-sharing-none --sharing none
sleep 1.0
shot q5-sharing-none 1900 0 820 560
stop_overlay

echo "== 6. programmatic move: live follow vs hide while moving (poll 30 Hz) vs AX notifications"
t2 close B
for mode in "live poll" "hide poll" "live ax"; do
  set -- $mode
  start_overlay "$A" "q6-move-$1-$2" --sharing readonly --follow "$1" --track "$2"
  sleep 1.0
  t animate A 500 0 1000
  sleep 0.5
  shot "q6-move-$1-$2-mid" 1900 0 1400 560
  sleep 1.2
  shot "q6-move-$1-$2-end" 1900 0 1400 560
  t move A 1950 60
  sleep 0.8
  stop_overlay
done

echo "== 7. minimize and restore"
start_overlay "$A" q7-minimize --sharing readonly
sleep 1.0
t minimize A
sleep 1.5
shot q7-minimized 1900 0 820 560
t restore A
sleep 1.5
shot q7-restored 1900 0 820 560

echo "== 8. CPU while tracking a still window (5 samples)"
for i in 1 2 3 4 5; do ps -o %cpu= -p "$OV_PID"; sleep 1; done
stop_overlay

echo "== 9. across displays: DELL|LG boundary, then fully on the portrait LG above the primary's top"
start_overlay "$A" q9-displays --sharing readonly
sleep 0.8
t move A 3300 100
sleep 1.0
shot q9-straddle 3200 40 900 600
t move A 3900 -450
sleep 1.0
shot q9-lg 3850 -540 820 600
t move A 1950 60
sleep 0.8
stop_overlay

stop_targets
echo done
