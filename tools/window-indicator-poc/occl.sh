RUN=occl; source "$(dirname "$0")/lib.sh"
start_target tgt 3
t window D titled 1950 60 600 400
t window M titled 1180 640 500 360
sleep 1.5
echo "-- without indicator"; t occlusion; sleep 0.5
D=$(python3 -c "import json; print(json.load(open('$P/tgt-ids.json'))['D'])")
M=$(python3 -c "import json; print(json.load(open('$P/tgt-ids.json'))['M'])")
echo "-- indicator on M (built-in display)"
start_overlay "$M" occl-ov-M --sharing readonly
sleep 1.5; t occlusion; sleep 0.5
stop_overlay
echo "-- indicator on D (DELL)"
start_overlay "$D" occl-ov-D --sharing readonly
sleep 1.5; t occlusion; sleep 0.5
stop_overlay
sleep 0.5; t occlusion; sleep 0.3
stop_targets
