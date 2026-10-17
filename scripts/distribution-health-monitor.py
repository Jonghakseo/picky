#!/usr/bin/env python3
"""Run the distribution check on a schedule and alert Slack when updates break.

scripts/install-distribution-health-monitor.sh runs this from launchd every 10
minutes on the maintainer's Mac. The release script and `pnpm run deploy`
check the distribution right after they change it; this catches changes made
any other way (Cloudflare dashboard, `cf workers triggers deploy`, DNS, R2),
which is how dl.picky.day went 404 on 2026-10-17 without anyone noticing.

Alert rules:
- Skip the run when this Mac is offline (a non-Cloudflare URL is unreachable),
  so a sleeping or offline laptop does not page anyone.
- Alert after FAIL_THRESHOLD consecutive failed runs, then remind every
  REMIND_AFTER while it keeps failing, and post once when it recovers.

Slack credentials come from ~/.config/picky/release.env (the same bot and
channel as release notifications). State lives in the state directory.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FAIL_THRESHOLD = 2
REMIND_AFTER = 6 * 60 * 60
STATE_DIR = Path(os.environ.get("PICKY_HEALTH_STATE_DIR", Path.home() / "Library/Caches/Picky/distribution-health"))
RELEASE_ENV = Path(os.environ.get("PICKY_RELEASE_ENV", Path.home() / ".config/picky/release.env"))
SLACK_API = os.environ.get("PICKY_SLACK_API_URL", "https://slack.com/api/chat.postMessage")
CONNECTIVITY_URL = os.environ.get("PICKY_HEALTH_CONNECTIVITY_URL", "https://www.apple.com/library/test/success.html")
CHECK_COMMAND = json.loads(os.environ["PICKY_HEALTH_CHECK_CMD"]) if "PICKY_HEALTH_CHECK_CMD" in os.environ else [
    sys.executable, str(ROOT / "scripts/check-distribution-health.py"), "--skip-zip-layout"]


def log(message: str) -> None:
    print(f"{time.strftime('%Y-%m-%d %H:%M:%S')} {message}", flush=True)


def read_env(path: Path) -> dict[str, str]:
    values = {}
    for line in path.read_text().splitlines() if path.is_file() else []:
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, value = line.removeprefix("export ").split("=", 1)
            values[key.strip()] = value.strip().strip("'\"")
    return values


def online() -> bool:
    if not CONNECTIVITY_URL:
        return True
    try:
        with urllib.request.urlopen(CONNECTIVITY_URL, timeout=15) as response:
            return response.status == 200
    except (urllib.error.URLError, TimeoutError, OSError):
        return False


def load_state() -> dict:
    try:
        return json.loads((STATE_DIR / "state.json").read_text())
    except (OSError, ValueError):
        return {}


def save_state(state: dict) -> None:
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    (STATE_DIR / "state.json").write_text(json.dumps(state, indent=2))


def post_slack(text: str) -> bool:
    env = read_env(RELEASE_ENV)
    token, channel = env.get("PICKY_SLACK_BOT_TOKEN"), env.get("PICKY_RELEASE_SLACK_CHANNEL_ID")
    if not token or not channel:
        log(f"no Slack bot token or release channel in {RELEASE_ENV}; alert not sent")
        return False
    request = urllib.request.Request(
        SLACK_API, data=json.dumps({"channel": channel, "text": text, "unfurl_links": False}).encode(),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json; charset=utf-8"})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            ok = json.loads(response.read()).get("ok") is True
    except (urllib.error.URLError, ValueError, OSError) as error:
        log(f"Slack post failed: {error}")
        return False
    if not ok:
        log("Slack answered ok=false")
    return ok


def failure_lines(output: str) -> str:
    lines = [line for line in output.splitlines() if line.startswith("FAIL")]
    return "\n".join(lines[:15]) or output.strip()[-1500:]


def main() -> int:
    if not online():
        log("offline; skipped")
        return 0
    result = subprocess.run(CHECK_COMMAND, capture_output=True, text=True, timeout=600)
    output = result.stdout + result.stderr
    state = load_state()
    now = time.time()

    if result.returncode == 0:
        if state.get("alerted"):
            down_minutes = round((now - state.get("first_failure_at", now)) / 60)
            if post_slack(f":white_check_mark: Picky updates and downloads are healthy again "
                          f"(down about {down_minutes} min)."):
                log("recovered; posted")
        elif state.get("failures"):
            log(f"recovered after {state['failures']} failed run(s) without alerting")
        else:
            log("ok")
        save_state({})
        return 0

    failures = state.get("failures", 0) + 1
    state.update(failures=failures, first_failure_at=state.get("first_failure_at", now), last_output=output[-4000:])
    details = failure_lines(output)
    if failures < FAIL_THRESHOLD:
        log(f"failed run {failures}/{FAIL_THRESHOLD}; waiting before alerting\n{details}")
    elif not state.get("alerted") or now - state.get("last_alert_at", 0) >= REMIND_AFTER:
        prefix = "still failing" if state.get("alerted") else "failing"
        text = (f":rotating_light: Picky distribution check {prefix}: installed apps may not be able to "
                f"check for or download updates.\n```\n{details}\n```\n"
                "Rerun: `python3 scripts/check-distribution-health.py`. Recovery: runbook/rollback.md")
        if post_slack(text):
            state.update(alerted=True, last_alert_at=now)
            log(f"{prefix}; alert posted\n{details}")
        else:
            log(f"{prefix}; alert NOT posted\n{details}")
    else:
        log(f"still failing (run {failures}); reminder later\n{details}")
    save_state(state)
    return 1


if __name__ == "__main__":
    sys.exit(main())
