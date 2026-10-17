#!/usr/bin/env bash
# Install, remove, or inspect the launchd job that runs
# scripts/distribution-health-monitor.py every 10 minutes on this Mac.
#
#   scripts/install-distribution-health-monitor.sh install    # (re)install and start
#   scripts/install-distribution-health-monitor.sh uninstall
#   scripts/install-distribution-health-monitor.sh status
#
# launchd jobs cannot read files under ~/Documents (TCC), so install copies the
# monitor and the check it runs into ~/Library/Application Support/
# PickyDistributionHealth/scripts. Rerun `install` after changing those scripts.
# Log: ~/Library/Logs/Picky/distribution-health.log
set -euo pipefail

LABEL=com.picky.distribution-health
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PLIST="${HOME}/Library/LaunchAgents/${LABEL}.plist"
LOG="${HOME}/Library/Logs/Picky/distribution-health.log"
DOMAIN="gui/$(id -u)"
INSTALL_DIR="${HOME}/Library/Application Support/PickyDistributionHealth"
SCRIPTS=(distribution-health-monitor.py check-distribution-health.py sparkle-update-zip.py)

case "${1:-}" in
  install)
    mkdir -p "$(dirname "${PLIST}")" "$(dirname "${LOG}")" "${INSTALL_DIR}/scripts"
    for script in "${SCRIPTS[@]}"; do
      install -m 0755 "${ROOT}/scripts/${script}" "${INSTALL_DIR}/scripts/${script}"
    done
    cat > "${PLIST}" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/python3</string>
    <string>${INSTALL_DIR}/scripts/distribution-health-monitor.py</string>
  </array>
  <key>StartInterval</key><integer>600</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>${LOG}</string>
  <key>StandardErrorPath</key><string>${LOG}</string>
  <key>ProcessType</key><string>Background</string>
</dict>
</plist>
PLIST
    plutil -lint "${PLIST}" >/dev/null
    launchctl bootout "${DOMAIN}/${LABEL}" 2>/dev/null || true
    launchctl bootstrap "${DOMAIN}" "${PLIST}"
    echo "installed ${LABEL}; log: ${LOG}"
    ;;
  uninstall)
    launchctl bootout "${DOMAIN}/${LABEL}" 2>/dev/null || true
    rm -f "${PLIST}"
    rm -rf "${INSTALL_DIR}"
    echo "removed ${LABEL}"
    ;;
  status)
    launchctl print "${DOMAIN}/${LABEL}" 2>/dev/null | grep -E "state =|last exit code|run interval" || echo "${LABEL} is not loaded"
    tail -n 5 "${LOG}" 2>/dev/null || true
    ;;
  *)
    echo "usage: $0 install|uninstall|status" >&2
    exit 2
    ;;
esac
