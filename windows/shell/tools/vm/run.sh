#!/bin/bash
# Runs tools/vm/check.mjs against the packaged folder in the Windows VM and brings the results back. The whole desktop is used: call it
# through the VM's lock. usage: run.sh <arm64|x64> <results folder> [steps]
set -uo pipefail
export LC_ALL=en_US.UTF-8
arch="$1"; results="$2"; steps="${3:-}"
here="$(cd "$(dirname "$0")" && pwd)"; dist="$here/../../dist"; vm="${PICKY_VM:-picky-win}"; name="picky-shell-$arch"
tarball="$(mktemp -d)/$name.tar"
COPYFILE_DISABLE=1 tar -cf "$tarball" -C "$dist" "win-$arch" -C "$here/.." vm
guest() { osmates vm exec "$vm" "$@"; }
guest --timeout 300 -- cmd /c "(if exist C:\\probe\\$name rmdir /s /q C:\\probe\\$name) & mkdir C:\\probe\\$name" 2>&1
osmates vm copy "$tarball" "$vm:C:\\probe\\$name\\" 2>&1 | tail -1 || exit 1
guest --desktop --timeout 600 -- cmd /c "cd /d C:\\probe\\$name && tar -xf $name.tar && del $name.tar" 2>&1 | tail -3
ime() { guest --desktop --timeout 90 -- powershell -NoProfile -ExecutionPolicy Bypass -File "C:\\probe\\$name\\vm\\ime.ps1" -Op "$1" 2>&1 | grep "tips now"; }
guest --timeout 60 -- cmd /c "if not exist C:\\probe\\$name\\win-$arch\\Picky.exe exit 1" || { echo "the app did not arrive in the VM"; exit 1; }
ime enable
guest --desktop --timeout 1500 -- "C:\\probe\\$name\\win-$arch\\resources\\runtime\\node\\node.exe" "C:\\probe\\$name\\vm\\check.mjs" "C:\\probe\\$name\\win-$arch" "C:\\probe\\$name\\out" $steps 2>&1
echo "check exit $?"
ime restore
mkdir -p "$results"
osmates vm copy "$vm:C:\\probe\\$name\\out" "$results/" 2>&1 | tail -1
rm -rf "$(dirname "$tarball")"
