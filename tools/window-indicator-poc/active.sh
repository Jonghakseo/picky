#!/bin/bash
# Window order under activation, with and without re-inserting the indicator, and full screen.
RUN=active; source "$(dirname "$0")/lib.sh"
set -u
start_target tgt 3
start_target occ 5
t window A titled 1950 60 720 460
sleep 1.0
t2 window B titled 2450 10 520 360
sleep 1.2
A=$(wid tgt A); B=$(wid occ B)
names() { # front-to-back order of A, B, the indicator, and the stand-in Hub window
  ./zorder | awk -F'\t' -v a="$A" -v b="$B" -v ov="$OV_PID" '
    $2==a {printf "A "} $2==b {printf "B "} $3=="overlay" && $4 ~ / 360x/ {printf "Hub "; next} $3=="overlay" {printf "IND "} END {print ""}'
}
for mode in reorder no-reorder; do
  echo "== $mode"
  if [ "$mode" = reorder ]; then start_overlay "$A" "act-$mode" --extra-window; else start_overlay "$A" "act-$mode" --extra-window --no-reorder; fi
  sleep 1.2
  echo "start            : $(names)  (want: B IND A, Hub anywhere)"
  t activate A; sleep 0.8
  echo "activate A       : $(names)  (want: IND A B)"
  t2 activate B; sleep 0.8
  echo "activate B       : $(names)  (want: B IND A)"
  o activate-self; sleep 0.8
  echo "Picky activates  : $(names)  (want: IND right above A)"
  t2 front B; sleep 0.8
  echo "B ordered front  : $(names)  (want: B IND A)"
  stop_overlay
  sleep 0.5
done

echo "== full screen"
start_overlay "$A" act-fullscreen
sleep 1.0
t fullscreen A
sleep 3.0
./zorder | head -5
t fullscreen A
sleep 3.0
./zorder | head -5
stop_overlay
stop_targets
