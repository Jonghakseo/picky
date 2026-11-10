#!/usr/bin/env bash
# The shooting VM for the launch video: a clone of the UI gate's golden VM,
# started headless with Virtualization's VNC server so shots and input go
# through the framebuffer and never touch this Mac's desktop.
#
#   studio/vm.sh up        clone (once), boot, switch to 1920x1080 @2x, print state
#   studio/vm.sh install   put the released Picky.dmg into the guest's /Applications
#   studio/vm.sh ssh CMD   run a command in the guest
#   studio/vm.sh gui CMD   run a command inside the guest's login session
#   studio/vm.sh clip TEXT put text on the guest's clipboard (paste with alt-v)
#   studio/vm.sh push      copy studio/assets and the sheet mockup to ~/Studio in the guest
#   studio/vm.sh clock H   show hour H (0-23) in the guest's menu bar by changing its time zone
#   studio/vm.sh stop      shut down, keep the disk (settings and sign-ins stay)
#   studio/vm.sh destroy   shut down and delete the VM
#
# State (guest IP, VNC port and password) is written to
# build/launch-video/studio/state.env with mode 600. See ../README.md.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel)"
# shellcheck source=scripts/vm-ui-gate/lib.sh
. "$ROOT/scripts/vm-ui-gate/lib.sh"

VM="${PICKY_VIDEO_VM:-picky-video-studio}"
STATE_DIR="$ROOT/build/launch-video/studio"
STATE="$STATE_DIR/state.env"
LOG="$STATE_DIR/tart.log"
VNC_LOG="$STATE_DIR/vnc.log"
VNC_PID="$STATE_DIR/vnc.pid"
POINTS_WIDE=1920
POINTS_HIGH=1080

state_value() { [ -f "$STATE" ] && sed -n "s/^$1=//p" "$STATE" | head -1; }

guest_ip() {
  local ip
  ip="$(state_value IP)"
  [ -n "$ip" ] || { echo "❌ studio: the VM is not up. Run studio/vm.sh up." >&2; exit 1; }
  echo "$ip"
}

# `tart set --display` only offers the mode; the guest keeps the one it used
# last (1024x768 in the golden image), so pick the HiDPI mode from inside.
set_display_mode() {
  vm_ssh "$1" "cat > /tmp/picky-display.swift <<'SWIFT'
import CoreGraphics
let display = CGMainDisplayID()
let options = [kCGDisplayShowDuplicateLowResolutionModes: true] as CFDictionary
let modes = CGDisplayCopyAllDisplayModes(display, options) as! [CGDisplayMode]
guard let mode = modes.first(where: { \$0.width == $POINTS_WIDE && \$0.height == $POINTS_HIGH && \$0.pixelWidth == $POINTS_WIDE * 2 }) else {
  print(\"no ${POINTS_WIDE}x${POINTS_HIGH} @2x mode\"); exit(1)
}
var config: CGDisplayConfigRef?
CGBeginDisplayConfiguration(&config)
CGConfigureDisplayWithDisplayMode(config, display, mode, nil)
exit(CGCompleteDisplayConfiguration(config, .permanently) == .success ? 0 : 1)
SWIFT
swift /tmp/picky-display.swift"
}

vnc_session_alive() { [ -f "$VNC_PID" ] && kill -0 "$(cat "$VNC_PID")" 2>/dev/null; }

stop_vnc_session() {
  if vnc_session_alive; then kill "$(cat "$VNC_PID")" 2>/dev/null || true; fi
  rm -f "$VNC_PID"
}

# One VNC connection for the whole session; see the note in studio/vnc.py.
start_vnc_session() {
  vnc_session_alive && return 0
  nohup "$SCRIPT_DIR/vnc.py" serve >"$VNC_LOG" 2>&1 &
  echo $! > "$VNC_PID"
  for _ in $(seq 1 60); do
    grep -q "VNC session started" "$VNC_LOG" 2>/dev/null && return 0
    vnc_session_alive || break
    sleep 1
  done
  echo "❌ studio: the VNC session did not start ($VNC_LOG)." >&2
  exit 1
}

cmd_up() {
  vm_require_tart
  mkdir -p "$STATE_DIR"
  if ! vm_exists "$VM"; then
    vm_exists "$PICKY_VM_GOLDEN" || { echo "❌ studio: no $PICKY_VM_GOLDEN VM. Run scripts/vm-ui-gate/provision-golden.sh first." >&2; exit 1; }
    echo "▶ Cloning $PICKY_VM_GOLDEN to $VM"
    vm_tart clone "$PICKY_VM_GOLDEN" "$VM"
    vm_tart set "$VM" --display "${POINTS_WIDE}x${POINTS_HIGH}" --cpu 6 --memory 12288
  fi
  if vm_tart list | awk -v vm="$VM" '$2 == vm { print $NF }' | grep -qx running; then
    echo "▶ $VM is already running"
  else
    stop_vnc_session
    : > "$LOG"
    nohup "$PICKY_VM_TART" run --no-graphics --no-audio --vnc-experimental "$VM" >"$LOG" 2>&1 &
    echo "▶ Booting $VM (tart pid $!)"
  fi
  local ip url
  ip="$(vm_wait_ssh "$VM")"
  for _ in $(seq 1 30); do
    url="$(grep -o 'vnc://[^[:space:]]*' "$LOG" | head -1 || true)"
    [ -n "$url" ] && break
    sleep 1
  done
  [ -n "$url" ] || { echo "❌ studio: tart did not print a VNC address ($LOG)." >&2; exit 1; }
  ( umask 077
    printf 'IP=%s\nVNC_PORT=%s\nVNC_PASSWORD=%s\n' \
      "$ip" "${url##*:}" "$(echo "$url" | sed -E 's#vnc://:([^@]+)@.*#\1#')" > "$STATE" )
  set_display_mode "$ip"
  # The fictional pages are served from the guest itself (see cmd_push).
  vm_ssh "$ip" "[ -x ~/Studio/serve.sh ] && ! pgrep -qf 'http.server 80' && (echo '$PICKY_VM_PASSWORD' | sudo -S -p '' nohup ~/Studio/serve.sh >/tmp/serve.log 2>&1 &) ; true"
  start_vnc_session
  echo "✅ $VM is up at $ip, ${POINTS_WIDE}x${POINTS_HIGH} @2x. Shots: studio/vnc.py"
}

cmd_install() {
  local ip
  ip="$(guest_ip)"
  vm_ssh "$ip" 'set -e
    cd /tmp
    curl -fsSL -o Picky.dmg https://dl.picky.day/Picky.dmg
    hdiutil attach -nobrowse -quiet Picky.dmg
    rm -rf /Applications/Picky.app
    cp -R /Volumes/Picky*/Picky.app /Applications/
    hdiutil detach -quiet /Volumes/Picky*
    rm -f Picky.dmg
    defaults read /Applications/Picky.app/Contents/Info CFBundleShortVersionString
    spctl -a -vv /Applications/Picky.app 2>&1 | head -2'
}

# SSH sessions are outside the login session: no pasteboard, no wallpaper,
# no windows. launchctl asuser puts a command inside it.
cmd_gui() {
  vm_ssh "$(guest_ip)" "echo '$PICKY_VM_PASSWORD' | sudo -S -p '' launchctl asuser \$(id -u) sudo -u '$PICKY_VM_USER' env LC_ALL=en_US.UTF-8 $*"
}

cmd_clip() {
  local ip
  ip="$(guest_ip)"
  printf '%s' "$1" | vm_ssh_stdin "$ip" 'cat > /tmp/picky-clip.txt'
  cmd_gui "sh -c 'pbcopy < /tmp/picky-clip.txt'"
}

cmd_push() {
  local ip
  ip="$(guest_ip)"
  tar -C "$SCRIPT_DIR" -cf - assets | vm_ssh_stdin "$ip" 'mkdir -p ~/Studio && tar -C ~/Studio -xf -'
  tar -C "$ROOT/tools/product-content" -cf - sheets | vm_ssh_stdin "$ip" 'mkdir -p ~/Studio/site && tar -C ~/Studio/site -xf -'
  vm_ssh "$ip" 'cp ~/Studio/assets/pages/*.html ~/Studio/site/ && ls ~/Studio/site'
}

# The film follows one working day by the menu bar clock. Changing the guest's
# time zone moves the hour and leaves real time alone, so sign-ins and
# certificates keep working. Minutes stay the real ones.
cmd_clock() {
  local want="$1" utc offset zone
  # Cities without daylight saving time, from UTC-11 to UTC+14.
  local zones=(Pacific/Pago_Pago Pacific/Honolulu Pacific/Gambier Pacific/Pitcairn America/Phoenix
    America/Costa_Rica America/Bogota America/La_Paz America/Argentina/Buenos_Aires America/Noronha
    Atlantic/Cape_Verde Africa/Abidjan Africa/Lagos Africa/Johannesburg Asia/Riyadh Asia/Dubai
    Asia/Karachi Asia/Dhaka Asia/Bangkok Asia/Singapore Asia/Seoul Australia/Brisbane
    Pacific/Guadalcanal Pacific/Tarawa Pacific/Tongatapu Pacific/Kiritimati)
  utc="$(date -u +%H)"
  offset=$(( (want - 10#$utc + 24) % 24 ))
  [ "$offset" -gt 14 ] && offset=$(( offset - 24 ))
  zone="${zones[$(( offset + 11 ))]}"
  vm_ssh "$(guest_ip)" "echo '$PICKY_VM_PASSWORD' | sudo -S -p '' systemsetup -settimezone $zone >/dev/null 2>&1; date '+%m-%d %H:%M'"
}

cmd_stop() {
  stop_vnc_session
  vm_stop "$VM"
  rm -f "$STATE"
  echo "▶ $VM stopped (disk kept)"
}

case "${1:-}" in
  up) cmd_up ;;
  install) cmd_install ;;
  ssh) shift; vm_ssh "$(guest_ip)" "$@" ;;
  gui) shift; cmd_gui "$*" ;;
  clip) cmd_clip "$2" ;;
  push) cmd_push ;;
  clock) cmd_clock "$2" ;;
  stop) cmd_stop ;;
  destroy) cmd_stop; vm_tart delete "$VM"; echo "▶ $VM deleted" ;;
  *) sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'; exit 64 ;;
esac
