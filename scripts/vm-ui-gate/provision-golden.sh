#!/usr/bin/env bash
# Build the golden VM the local UI gate clones for every run (proof of concept).
#
#   scripts/vm-ui-gate/provision-golden.sh
#
# Starts from the Cirrus Labs vanilla macOS image and adds what the gate needs
# but must not set up per run: the pinned Xcode copied into /Applications, its
# license and first-launch packages, and the keyboard navigation preference the
# GitHub workflow also sets. Rerun after the Xcode pin changes.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
# shellcheck source=scripts/vm-ui-gate/lib.sh
. "$SCRIPT_DIR/lib.sh"
# shellcheck source=scripts/lib/pinned-toolchain.sh
. "$ROOT/scripts/lib/pinned-toolchain.sh"

vm_require_tart
HOST_DEVELOPER_DIR="${PICKY_DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
DEVELOPER_DIR="$HOST_DEVELOPER_DIR" picky_require_exact_pinned_xcode "vm-ui-gate provision"
HOST_XCODE_APP="$(cd "$HOST_DEVELOPER_DIR/../.." && pwd)"

if ! vm_exists "$PICKY_VM_BASE"; then
  echo "▶ Pulling $PICKY_VM_BASE_IMAGE (tens of GB, once)"
  vm_tart clone "$PICKY_VM_BASE_IMAGE" "$PICKY_VM_BASE"
fi
if vm_exists "$PICKY_VM_GOLDEN"; then
  echo "▶ Replacing the existing $PICKY_VM_GOLDEN"
  vm_tart delete "$PICKY_VM_GOLDEN"
fi
vm_tart clone "$PICKY_VM_BASE" "$PICKY_VM_GOLDEN"

LOG="$(mktemp /private/tmp/picky-vm-golden.XXXXXX)"
TART_PID="$(vm_start "$PICKY_VM_GOLDEN" "$LOG")"
cleanup() {
  vm_stop "$PICKY_VM_GOLDEN"
  kill "$TART_PID" 2>/dev/null || true
  rm -f "$LOG" "$VM_ASKPASS"
}
trap cleanup EXIT

IP="$(vm_wait_ssh "$PICKY_VM_GOLDEN")"
echo "▶ Golden VM at $IP"
# A virtiofs share cannot resolve the framework symlinks inside Xcode.app
# ("Too many levels of symbolic links"), so stream a tar archive over SSH.
echo "▶ Copying $(basename "$HOST_XCODE_APP") into the guest"
vm_ssh "$IP" "rm -rf ~/Xcode.app.incoming && mkdir ~/Xcode.app.incoming"
tar -C "$HOST_XCODE_APP" -cf - . | vm_ssh_stdin "$IP" "tar -C ~/Xcode.app.incoming -xf -"

# stdin is /dev/null inside vm_ssh, so the guest script is one argument.
vm_ssh "$IP" "PW='$PICKY_VM_PASSWORD' bash -euo pipefail -c '
  sudo_() { echo \"\$PW\" | sudo -S -p \"\" \"\$@\"; }
  sudo_ rm -rf /Applications/Xcode.app
  sudo_ mv ~/Xcode.app.incoming /Applications/Xcode.app
  sudo_ xcode-select -s /Applications/Xcode.app/Contents/Developer
  sudo_ xcodebuild -license accept
  sudo_ xcodebuild -runFirstLaunch
  xcodebuild -version
  # Native Tab/Space focus contract, same as the GitHub workflow.
  defaults write -g AppleKeyboardUIMode -int 3
  # A sleeping display or screen saver would stall WindowServer contracts.
  sudo_ pmset -a displaysleep 0 sleep 0
  defaults -currentHost write com.apple.screensaver idleTime -int 0
  sysctl -n hw.model
'"
echo "✅ $PICKY_VM_GOLDEN is ready."
