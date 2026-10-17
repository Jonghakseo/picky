#!/usr/bin/env bash
set -euo pipefail

# Thin local packaging entry point. It delegates to package-signed-app.sh and
# does not notarize, build a DMG, or publish anything.
#
# The real release pipeline (Developer ID signing, notarization, DMG, Sparkle
# update zip and appcast, GitHub Release, R2 upload to dl.picky.day, Slack
# notification) is scripts/release-local.sh. See runbook/release.md. Use this
# script only for local packaging smoke tests.
#
# For a local ad-hoc signed package:
#   ./scripts/release.sh
#
# For a Developer ID-signed local package (not notarized):
#   PICKY_CODE_SIGN_IDENTITY="Developer ID Application: Example (TEAMID)" \
#   PICKY_DEVELOPMENT_TEAM="TEAMID" \
#   ./scripts/release.sh

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec "${SCRIPT_DIR}/package-signed-app.sh" "$@"
