#!/usr/bin/env bash
# Local VM UI gate, the default way to run the WindowServer UI contracts
# (docs/test-desktop-isolation.md). Builds the tests on this Mac, clones the
# golden VM, and runs every contract inside the guest, so the developer's own
# desktop never loses focus.
#
#   scripts/vm-ui-gate/run.sh [--source DIR] [--skip-build] [--only <Suite/test()>]... [--keep-vm]
#
#   --source DIR  Checkout to build and test (default: this checkout). The
#                 release script passes the tag's worktree; the guest scripts
#                 and log checks always come from this checkout.
#
# The first output line names the source commit ("vm UI gate: source <sha>");
# a clean pass ends with "VM UI gate passed.". Release logs are checked for both.
# Prerequisite: scripts/vm-ui-gate/provision-golden.sh once.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel)"
# shellcheck source=scripts/vm-ui-gate/lib.sh
. "$SCRIPT_DIR/lib.sh"

SKIP_BUILD=false
KEEP_VM=false
SOURCE="$ROOT"
ONLY=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    --skip-build) SKIP_BUILD=true ;;
    --keep-vm) KEEP_VM=true ;;
    --only) shift; ONLY+=("$1") ;;
    --source) shift; SOURCE="$(cd "$1" && pwd)" ;;
    *) echo "Usage: $0 [--source DIR] [--skip-build] [--only <Suite/test()>]... [--keep-vm]" >&2; exit 64 ;;
  esac
  shift
done

vm_require_tart
if ! vm_exists "$PICKY_VM_GOLDEN"; then
  echo "❌ vm-ui-gate: no $PICKY_VM_GOLDEN VM. Run scripts/vm-ui-gate/provision-golden.sh first." >&2
  exit 1
fi

source_commit="$(git -C "$SOURCE" rev-parse HEAD)"
if [ -n "$(git -C "$SOURCE" status --porcelain --untracked-files=no)" ]; then
  source_commit="$source_commit+modified"
fi
echo "vm UI gate: source $source_commit"

cd "$SOURCE"
# Another checkout gets its own persistent cache, so the agent cache of this
# checkout keeps its incremental state.
if [ "$SOURCE" = "$ROOT" ]; then
  DERIVED_DATA_PATH="${PICKY_DERIVED_DATA_PATH:-$HOME/Library/Caches/Picky/AgentDD}"
else
  DERIVED_DATA_PATH="${PICKY_DERIVED_DATA_PATH:-$HOME/Library/Caches/Picky/VMGateSourceDD}"
fi
PRODUCTS="$DERIVED_DATA_PATH/Build/Products"
if [ "$SKIP_BUILD" = false ]; then
  # shellcheck source=scripts/lib/pinned-toolchain.sh
  . "$ROOT/scripts/lib/pinned-toolchain.sh"
  picky_require_pinned_toolchain "vm-ui-gate"
  echo "▶ Build Picky tests once on the host"
  xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation -destination "platform=macOS,arch=$(uname -m)" \
    -derivedDataPath "$DERIVED_DATA_PATH" build-for-testing -quiet
fi

STAGE="$(mktemp -d /private/tmp/PickyVMGateStage.XXXXXX)"
RUN_ID="$(date +%Y%m%d-%H%M%S)"
OUT="$ROOT/build/vm-ui-gate/$RUN_ID"
VM="picky-ui-run-$RUN_ID"
TART_PID=""
mkdir -p "$OUT"

cleanup() {
  if [ -n "$TART_PID" ]; then
    if [ "$KEEP_VM" = true ]; then
      echo "▶ Keeping $VM running (tart stop $VM && tart delete $VM when done)"
    else
      vm_stop "$VM"
      kill "$TART_PID" 2>/dev/null || true
      wait "$TART_PID" 2>/dev/null || true
      vm_tart delete "$VM" 2>/dev/null || true
    fi
  fi
  rm -rf "$STAGE"
  rm -f "${VM_ASKPASS:-}"
}
trap cleanup EXIT

echo "▶ Stage test products"
# One archive, not a directory tree: the virtiofs share cannot resolve the
# symlinks inside framework bundles ("Too many levels of symbolic links").
tar -C "$PRODUCTS" --exclude '*.dSYM' --exclude '*.o' --exclude '*.swiftmodule' \
  -cf "$STAGE/products.tar" Debug "$(cd "$PRODUCTS" && ls ./*.xctestrun)"
cp "$SCRIPT_DIR/guest-run.sh" "$ROOT/scripts/validate-ui-effect-test-log.py" \
  "$ROOT/scripts/tests/test_hub_focus_perf_runner.py" "$ROOT/scripts/lib/pinned-toolchain.sh" "$STAGE/"
if [ "${#ONLY[@]}" -gt 0 ]; then
  printf '%s\n' "${ONLY[@]}" > "$STAGE/selectors.txt"
else
  python3 "$ROOT/scripts/check-test-environment-isolation.py" --ui-effect-selectors --source-root "$SOURCE" \
    > "$STAGE/selectors.txt"
fi
echo "  $(wc -l < "$STAGE/selectors.txt" | tr -d ' ') contract(s), $(du -sh "$STAGE" | cut -f1)"

echo "▶ Clone $PICKY_VM_GOLDEN into $VM and boot it"
started=$SECONDS
vm_tart clone "$PICKY_VM_GOLDEN" "$VM"
TART_PID="$(vm_start "$VM" "$OUT/tart.log" --dir "stage:$STAGE:ro" --dir "out:$OUT")"
IP="$(vm_wait_ssh "$VM")"
echo "  ready at $IP in $((SECONDS - started))s"

set +e
vm_ssh "$IP" "bash '/Volumes/My Shared Files/stage/guest-run.sh'" 2>&1 | tee "$OUT/guest.log"
status=${PIPESTATUS[0]}
set -e
echo "▶ Logs: $OUT"
if [ "$status" -eq 0 ]; then echo "✅ VM UI gate passed."; else echo "❌ VM UI gate failed ($status)."; fi
exit "$status"
