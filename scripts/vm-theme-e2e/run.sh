#!/usr/bin/env bash
# The theme check that needs a real screen (docs/ui-customization-plan.md, section 6.3): the app built
# from this checkout runs in a throwaway VM, `picky ui-theme-*` runs inside the guest, and the guest's
# display is read through VNC before and after. Nothing touches this Mac's own Picky or desktop.
#
#   scripts/vm-theme-e2e/run.sh
#
# It shows, on pixels: a theme recolors the open Hub window and replaces its logo while the app keeps its
# process id; reset brings the first screen back; a refused theme changes nothing; and after a restart
# the saved theme is drawn without applying it again.
# Evidence (screenshots, CLI output, measurements.json) goes to build/vm-theme-e2e/<time>/.
# Ends with "VM theme E2E passed." and exit 0 only when every measurement held. On demand: it is not
# part of pre-push or of a release.
#
# Needs: Tart and the golden VM (scripts/vm-ui-gate/provision-golden.sh), uv, a Debug build of this
# checkout in the agent DerivedData (any `xcodebuild ... test` or `build` makes one), and a packaged
# Picky.app to take Node and agentd's dependencies from (PICKY_THEME_RUNTIME, default the dev-signed build).
#
# Known limits: the guest's first-run screen is driven by clicks at fixed places of a 2048x1536 display,
# and a fresh guest does not open the Hub at the same size every time, so measure.py counts colors over
# the whole display instead of reading places. The menu bar icon is in the theme but is not judged: the
# Picky menu bar item was not on screen in every run. Typing is not checked: keys sent through VNC did
# not reach the guest's text fields.
set -euo pipefail
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
. "$ROOT/scripts/vm-ui-gate/lib.sh"
VM=picky-theme-e2e
OUT="$ROOT/build/vm-theme-e2e/$(date +%Y%m%d-%H%M%S)"
APP="${PICKY_THEME_APP:-$HOME/Library/Caches/Picky/AgentDD/Build/Products/Debug/Picky.app}"
BUNDLE="${PICKY_THEME_RUNTIME:-$ROOT/build/dev-signed/export/Picky.app/Contents/Resources}"
# The film's VNC client, pointed at this run's VM and evidence folder instead of the shooting VM's.
VNC_TOOL="$ROOT/tools/launch-video/studio/vnc.py"
export PICKY_VNC_STATE_DIR="$OUT" PICKY_VNC_SOCKET=/private/tmp/picky-theme-e2e/vnc.sock PICKY_VNC_SCALE=1 PICKY_VNC_FRAME=2048x1536
CREATED=false
VNC_PID=''
IP=''
mkdir -p "$OUT" /private/tmp/picky-theme-e2e
vm_require_tart
if vm_exists "$VM"; then echo "Refusing to touch an existing $VM" >&2; exit 1; fi
cleanup() {
  status=$?
  trap - EXIT
  if [ "$CREATED" = true ]; then
    if [ -n "$IP" ]; then
      vm_ssh "$IP" 'cat ~/Library/Application\ Support/Picky/Logs/agentd.stdout.log 2>/dev/null' > "$OUT/agentd.stdout.log" || true
      vm_ssh "$IP" 'cat ~/Library/Application\ Support/Picky/Logs/agentd.stderr.log 2>/dev/null' > "$OUT/agentd.stderr.log" || true
    fi
    vm_stop "$VM"
    [ -z "$VNC_PID" ] || kill "$VNC_PID" 2>/dev/null || true
    vm_tart delete "$VM" || status=1
  fi
  [ -z "$VM_ASKPASS" ] || rm -f "$VM_ASKPASS"
  vm_tart list > "$OUT/final-tart-list.txt"
  git -C "$ROOT" status --short > "$OUT/git-status.txt"
  echo "Evidence: $OUT (exit $status)"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
strings "$APP/Contents/MacOS/Picky.debug.dylib" > "$OUT/app-strings.txt"
grep 'PickyThemeStore' "$OUT/app-strings.txt" > "$OUT/theme-symbol.txt"
git -C "$ROOT" rev-parse HEAD > "$OUT/source-commit.txt"
pnpm --dir "$ROOT/agentd" run build > "$OUT/agentd-build.txt" 2>&1
vm_tart clone "$PICKY_VM_GOLDEN" "$VM" || vm_tart clone "$PICKY_VM_BASE" "$VM"
CREATED=true
vm_start "$VM" "$OUT/tart.log" --no-audio --vnc-experimental > "$OUT/tart.pid"
IP="$(vm_wait_ssh "$VM")"
python3 - "$OUT" <<'PY'
import re,sys,os
from pathlib import Path
p=Path(sys.argv[1]); password,port=re.search(r'vnc://:([^@]+)@127.0.0.1:(\d+)',(p/'tart.log').read_text()).groups()
(p/'state.env').write_text(f'VNC_PORT={port}\nVNC_PASSWORD={password}\n')
os.chmod(p/'state.env',0o600)
PY
"$VNC_TOOL" serve > "$OUT/vnc.log" 2>&1 &
VNC_PID=$!
tar -C "$(dirname "$APP")" -cf - Picky.app | vm_ssh_stdin "$IP" 'tar -C /Applications -xf -'
tar -C "$BUNDLE" -cf - agentd agentd-runtime | vm_ssh_stdin "$IP" 'mkdir -p ~/ThemeE2E; tar -C ~/ThemeE2E -xf -'
tar -C "$ROOT/agentd" -cf - dist package.json | vm_ssh_stdin "$IP" 'tar -C ~/ThemeE2E/agentd -xf -'
tar -C "$ROOT/scripts/vm-theme-e2e" -cf - theme.json logo.svg | vm_ssh_stdin "$IP" 'tar -C ~/ThemeE2E -xf -'
launch='open --env PICKY_AGENTD_RUNTIME=mock --env PICKY_AGENTD_ROOT=/Users/admin/ThemeE2E/agentd --env PICKY_NODE_PATH=/Users/admin/ThemeE2E/agentd-runtime/bin/node /Applications/Picky.app'
vm_ssh "$IP" "defaults write com.jonghakseo.picky AppleLanguages -array en; $launch; caffeinate -u -t 20; sleep 10"
vnc() { "$VNC_TOOL" "$@"; }
cli() { vm_ssh "$IP" "~/ThemeE2E/agentd-runtime/bin/node ~/ThemeE2E/agentd/dist/cli.js $*"; }
pid() { vm_ssh "$IP" 'pgrep -x Picky'; }
BEFORE="$(pid)"; echo "$BEFORE" > "$OUT/pid-before.txt"
echo '1: guest app running'
vnc key shift wait 3 move 220 1365 click wait 2 drag 1600 160 2040 160 move 2040 1510 wait 2 shot "$OUT/01-before.png"
cli ui-theme-tokens > "$OUT/tokens.txt"
cli 'ui-theme-apply ~/ThemeE2E/theme.json' > "$OUT/apply.txt" 2>&1
[ "$(pid)" = "$BEFORE" ]
pid > "$OUT/pid-applied.txt"
vnc wait 2 shot "$OUT/02-colors.png"
echo '2-3: colors and icons captured, PID unchanged (pixel assertions below)'
cli ui-theme-show > "$OUT/show.txt"
cli 'ui-theme-show --json' > "$OUT/show.json"
cli ui-theme-reset > "$OUT/reset.txt"
[ "$(pid)" = "$BEFORE" ]; pid > "$OUT/pid-reset.txt"
vnc wait 2 shot "$OUT/03-reset.png"
echo '4: reset captured'
vm_ssh "$IP" "printf '%s' '{\"colors\":{\"unknownE2E\":\"#123456\"}}' > ~/ThemeE2E/invalid.json"
set +e
cli 'ui-theme-apply ~/ThemeE2E/invalid.json' > "$OUT/refused.txt" 2>&1
REFUSED=$?
set -e
echo "$REFUSED" > "$OUT/refused-exit.txt"
[ "$REFUSED" -ne 0 ]; grep 'Unknown color' "$OUT/refused.txt"
[ "$(pid)" = "$BEFORE" ]; pid > "$OUT/pid-refused.txt"
vnc wait 2 shot "$OUT/04-refused.png"
echo '5: invalid theme refused with a nonzero exit'
cli 'ui-theme-apply ~/ThemeE2E/theme.json' > "$OUT/reapply.txt"
vm_ssh "$IP" 'kill -TERM "$(pgrep -x Picky)"; for i in 1 2 3 4 5; do pgrep -x Picky >/dev/null || exit 0; sleep 1; done; exit 1'
vm_ssh "$IP" "$launch; sleep 8"
AFTER="$(pid)"; echo "$AFTER" > "$OUT/pid-restarted.txt"
[ "$BEFORE" != "$AFTER" ]
cli 'ui-theme-show --json' > "$OUT/restart.json"
vnc wait 2 shot "$OUT/05-restart.png" move 220 1365 click move 2040 1510 wait 2 shot "$OUT/06-restart-hub.png"
echo '6: restarted with saved theme, different PID'
uv run --with pillow python "$ROOT/scripts/vm-theme-e2e/measure.py" "$OUT"
echo 'VM theme E2E passed.'
