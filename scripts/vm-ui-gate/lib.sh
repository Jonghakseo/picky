#!/usr/bin/env bash
# Shared helpers for the local VM UI gate.
# See docs/local-macos-vm-ideas.md. Source this file; it defines functions only.

PICKY_VM_TART="${PICKY_VM_TART:-$(command -v tart || echo "$HOME/.local/bin/tart")}"
# Cirrus Labs vanilla image: user admin/admin, SSH on, auto login to the desktop.
# Match the GitHub `xcode-27` runner's major OS (macOS 27.0.1 on 2026-11-02):
# a macOS 26.6 guest moves dialog focus differently and fails
# PickyHubNativeFocusTests where the runner passes. A guest cannot be newer
# than the host, so 27.0 rather than 27.2.
PICKY_VM_BASE_IMAGE="${PICKY_VM_BASE_IMAGE:-ghcr.io/cirruslabs/macos-golden-gate-vanilla:27.0}"
PICKY_VM_BASE="${PICKY_VM_BASE:-picky-ui-base-27}"
PICKY_VM_GOLDEN="${PICKY_VM_GOLDEN:-picky-ui-golden}"
PICKY_VM_USER="${PICKY_VM_USER:-admin}"
PICKY_VM_PASSWORD="${PICKY_VM_PASSWORD:-admin}"

vm_require_tart() {
  if [ ! -x "$PICKY_VM_TART" ]; then
    echo "❌ vm-ui-gate: tart is not installed. See docs/local-macos-vm-ideas.md." >&2
    return 127
  fi
}

vm_tart() { "$PICKY_VM_TART" "$@"; }

# Read the whole list before matching: `tart list | grep -q` under pipefail
# fails when grep exits early and tart dies of SIGPIPE (141), which reported a
# present golden VM as missing in about one run of five.
vm_exists() {
  local names
  names="$(vm_tart list --quiet 2>/dev/null)" || return 1
  grep -qx -- "$1" <<<"$names"
}

# The vanilla image only knows a password. Feed it through SSH_ASKPASS so no
# terminal prompt or extra tool (sshpass) is needed; the key never leaves /tmp.
VM_ASKPASS=""
vm_prepare_askpass() {
  [ -n "$VM_ASKPASS" ] && return 0
  VM_ASKPASS="$(mktemp /private/tmp/picky-vm-askpass.XXXXXX)"
  printf '#!/bin/sh\necho %s\n' "$PICKY_VM_PASSWORD" > "$VM_ASKPASS"
  chmod 700 "$VM_ASKPASS"
}

vm_ssh() {
  local ip="$1"; shift
  vm_prepare_askpass
  SSH_ASKPASS="$VM_ASKPASS" SSH_ASKPASS_REQUIRE=force DISPLAY=none \
    ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR \
      -o ConnectTimeout=10 -o ServerAliveInterval=30 \
      "$PICKY_VM_USER@$ip" "$@" </dev/null
}

# Same as vm_ssh but forwards this process's stdin (for streaming archives).
vm_ssh_stdin() {
  local ip="$1"; shift
  vm_prepare_askpass
  SSH_ASKPASS="$VM_ASKPASS" SSH_ASKPASS_REQUIRE=force DISPLAY=none \
    ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR \
      -o ConnectTimeout=10 -o ServerAliveInterval=30 \
      "$PICKY_VM_USER@$ip" "$@"
}

# Start a VM headless in the background. Extra args go to `tart run` (e.g. --dir).
# Prints the PID of the tart process.
vm_start() {
  local name="$1"; shift
  local log="$1"; shift
  nohup "$PICKY_VM_TART" run --no-graphics "$@" "$name" >"$log" 2>&1 &
  echo $!
}

vm_wait_ssh() {
  local name="$1"
  local ip
  ip="$(vm_tart ip --wait 180 "$name")" || return 1
  local deadline=$((SECONDS + 180))
  while [ "$SECONDS" -lt "$deadline" ]; do
    if vm_ssh "$ip" true 2>/dev/null; then echo "$ip"; return 0; fi
    sleep 3
  done
  echo "❌ vm-ui-gate: SSH to $name ($ip) did not come up." >&2
  return 1
}

# Shut the guest down cleanly so its disk is consistent before clone or delete.
vm_stop() {
  local name="$1"
  vm_tart stop --timeout 60 "$name" >/dev/null 2>&1 || true
}
