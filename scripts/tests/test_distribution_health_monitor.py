"""Slack alerts from the scheduled distribution monitor.

The contract is what reaches Slack: nothing for a single failed run (flaky
network), one alert once failures repeat, no repeat on every later run, one
recovery message, and nothing at all while the Mac is offline. A local server
stands in for the Slack API; a stub replaces the distribution check.
"""

from __future__ import annotations

import http.server
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest

ROOT = Path(__file__).resolve().parents[2]
MONITOR = ROOT / "scripts/distribution-health-monitor.py"

FAKE_CHECK = """import pathlib, sys
pathlib.Path(sys.argv[1]).with_suffix(".ran").touch()
if pathlib.Path(sys.argv[1]).read_text().strip() == "fail":
    print("ok   github feed answers")
    print("FAIL r2 feed answers (404 https://dl.picky.day/appcast.xml)")
    sys.exit(1)
print("all distribution checks passed")
"""


class SlackStub(http.server.BaseHTTPRequestHandler):
    posts: list[dict] = []

    def log_message(self, *args):
        pass

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        SlackStub.posts.append({"auth": self.headers["Authorization"], **json.loads(body)})
        payload = b'{"ok": true}'
        self.send_response(200)
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self):  # connectivity probe
        self.send_response(200)
        self.send_header("Content-Length", "0")
        self.end_headers()


class DistributionHealthMonitorTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name)
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), SlackStub)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        SlackStub.posts = []
        base = f"http://127.0.0.1:{self.server.server_address[1]}"
        (self.dir / "check.py").write_text(FAKE_CHECK)
        self.result_file = self.dir / "result.txt"
        (self.dir / "release.env").write_text('PICKY_SLACK_BOT_TOKEN="xoxb-test"\nPICKY_RELEASE_SLACK_CHANNEL_ID=C123\n')
        self.env = dict(os.environ,
                        PICKY_HEALTH_STATE_DIR=str(self.dir / "state"),
                        PICKY_RELEASE_ENV=str(self.dir / "release.env"),
                        PICKY_SLACK_API_URL=f"{base}/api/chat.postMessage",
                        PICKY_HEALTH_CONNECTIVITY_URL=f"{base}/online",
                        PICKY_HEALTH_CHECK_CMD=json.dumps([sys.executable, str(self.dir / "check.py"),
                                                           str(self.result_file)]))

    def run_monitor(self, outcome: str):
        self.result_file.write_text(outcome)
        return subprocess.run([sys.executable, str(MONITOR)], env=self.env, capture_output=True, text=True,
                              timeout=60)

    def test_alerts_once_after_repeated_failures_then_reports_recovery(self):
        self.run_monitor("fail")
        self.assertEqual(SlackStub.posts, [], "a single failed run must not alert")

        self.run_monitor("fail")
        self.assertEqual(len(SlackStub.posts), 1)
        alert = SlackStub.posts[0]
        self.assertEqual((alert["channel"], alert["auth"]), ("C123", "Bearer xoxb-test"))
        self.assertIn("FAIL r2 feed answers", alert["text"])
        self.assertNotIn("ok   github", alert["text"])

        self.run_monitor("fail")
        self.assertEqual(len(SlackStub.posts), 1, "no repeat alert on every run")

        self.run_monitor("ok")
        self.assertEqual(len(SlackStub.posts), 2)
        self.assertIn("healthy again", SlackStub.posts[1]["text"])

        self.run_monitor("ok")
        self.assertEqual(len(SlackStub.posts), 2)

    def test_single_failure_that_recovers_stays_silent(self):
        self.run_monitor("fail")
        self.run_monitor("ok")
        self.run_monitor("fail")
        self.assertEqual(SlackStub.posts, [])

    def test_offline_mac_neither_checks_nor_alerts(self):
        self.env["PICKY_HEALTH_CONNECTIVITY_URL"] = "http://127.0.0.1:9/unreachable"
        for _ in range(3):
            result = self.run_monitor("fail")
            self.assertEqual(result.returncode, 0)
        self.assertFalse(self.result_file.with_suffix(".ran").exists())
        self.assertEqual(SlackStub.posts, [])


if __name__ == "__main__":
    unittest.main()
