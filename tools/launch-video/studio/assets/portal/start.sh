#!/bin/sh
# Runs the portal in the guest on https://gw.haneulshop.example (127.0.0.1:443)
# with the Node inside Picky.app. Stops one already running first.
#
#   ~/Studio/assets/portal/start.sh [ko|en] [--no-otp] [--think <ms>]
# Needs ~/Studio/portal-tls/{gw.pem,gw-key.pem} (made by tls.sh on the host)
# and "127.0.0.1 gw.haneulshop.example" in /etc/hosts. Log: ~/Studio/portal-data/access.log
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
LANG_CODE="${1:-ko}"; [ $# -gt 0 ] && shift
NODE=/Applications/Picky.app/Contents/Resources/agentd-runtime/bin/node
DATA="$HOME/Studio/portal-data"
mkdir -p "$DATA"
echo admin | sudo -S -p '' pkill -f "portal/server.mjs" 2>/dev/null || true
sleep 0.5
echo admin | sudo -S -p '' nohup "$NODE" "$HERE/server.mjs" --port 443 --lang "$LANG_CODE" \
  --cert "$HOME/Studio/portal-tls/gw.pem" --key "$HOME/Studio/portal-tls/gw-key.pem" \
  --data "$DATA" --user "$(id -un)" "$@" >/tmp/portal.log 2>&1 &
sleep 1.5
cat /tmp/portal.log
