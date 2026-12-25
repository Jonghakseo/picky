#!/bin/bash
# Runs tools/vm/check.mjs against the packaged folder in the Windows VM and brings the results back. The whole desktop is used: call it
# through the VM's lock. usage: run.sh [--changed] <arm64|x64> <results folder> [steps]
#
# --changed: Electron, Node and agentd stay as the last run left them there; only the shell, client-core and the pages are copied. The
# whole folder is 20,000 files and takes about 15 minutes.
set -uo pipefail
export LC_ALL=en_US.UTF-8
parts=()
if [ "$1" = "--changed" ]; then shift; changed=1; else changed=""; fi
arch="$1"; results="$2"; steps="${3:-}"
here="$(cd "$(dirname "$0")" && pwd)"; dist="$here/../../dist"; vm="${PICKY_VM:-picky-win}"; name="picky-shell-$arch"; at="C:\\probe\\$name"
if [ -n "$changed" ]; then for part in app runtime/client-core runtime/pages; do parts+=("win-$arch/resources/$part"); done; else parts=("win-$arch"); fi
tarball="$(mktemp -d)/$name.tar"
COPYFILE_DISABLE=1 tar -cf "$tarball" -C "$dist" "${parts[@]}" -C "$here/.." vm
guest() { osmates vm exec "$vm" "$@"; }
if [ -n "$changed" ]; then
  for part in "${parts[@]}" vm out; do guest --timeout 120 -- cmd /c "if exist $at\\${part//\//\\} rmdir /s /q $at\\${part//\//\\}"; done
else
  guest --timeout 300 -- cmd /c "(if exist $at rmdir /s /q $at) & mkdir $at"
fi
osmates vm copy "$tarball" "$vm:$at\\" 2>&1 | tail -1 || exit 1
rm -rf "$(dirname "$tarball")"
guest --desktop --timeout 1200 -- cmd /c "cd /d $at && tar -xf $name.tar && del $name.tar" 2>&1 | tail -3
guest --timeout 60 -- cmd /c "if not exist $at\\win-$arch\\Picky.exe exit 1" || { echo "the app did not arrive in the VM"; exit 1; }
ime() { guest --desktop --timeout 90 -- powershell -NoProfile -ExecutionPolicy Bypass -File "$at\\vm\\ime.ps1" -Op "$1" 2>&1 | grep "tips now"; }
ime enable
guest --desktop --timeout 1500 -- "$at\\win-$arch\\resources\\runtime\\node\\node.exe" "$at\\vm\\check.mjs" "$at\\win-$arch" "$at\\out" $steps 2>&1
echo "check exit $?"
ime restore
mkdir -p "$results"
osmates vm copy "$vm:$at\\out" "$results/" 2>&1 | tail -1
