"""Drive the real retry helper with a fake stapler that replays scripted results."""

import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
HELPER = ROOT / "scripts/retry-transient-stapler.py"

TRANSIENT = (
    'error is Error Domain=NSURLErrorDomain Code=-1005 "The network connection was lost." '
    "NSErrorFailingURLStringKey=https://api.apple-cloudkit.com/database/1/com.apple.gk.ticket-delivery/"
    "production/public/records/lookup\n"
    "The staple and validate action failed! Error 68.\n"
)


class RetryTransientStaplerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.dir = Path(self.temp.name)
        self.script = self.dir / "fake-stapler.py"
        self.count = self.dir / "count"
        # Result n comes from <dir>/result-n.txt as "<exit>\n<output>".
        self.script.write_text(
            "import sys, pathlib\n"
            f"count = pathlib.Path({str(self.count)!r})\n"
            "n = int(count.read_text()) + 1 if count.exists() else 1\n"
            "count.write_text(str(n))\n"
            f"result = pathlib.Path({str(self.dir)!r}) / f'result-{{min(n, 99)}}.txt'\n"
            "code, _, out = result.read_text().partition('\\n')\n"
            "sys.stdout.write(out)\n"
            "sys.exit(int(code))\n"
        )

    def script_results(self, *results):
        for index, (code, output) in enumerate(results, start=1):
            (self.dir / f"result-{index}.txt").write_text(f"{code}\n{output}")
        # Repeat the last scripted result for any extra attempt.
        for index in range(len(results) + 1, 100):
            (self.dir / f"result-{index}.txt").write_text(f"{results[-1][0]}\n{results[-1][1]}")

    def run_helper(self, attempts=3):
        completed = subprocess.run(
            [sys.executable, str(HELPER), "--attempts", str(attempts), "--delay", "0", "--",
             sys.executable, str(self.script)],
            capture_output=True, text=True, env=dict(os.environ),
        )
        calls = int(self.count.read_text()) if self.count.exists() else 0
        return completed, calls

    def test_retries_connection_loss_then_succeeds(self):
        self.script_results((68, TRANSIENT), (68, TRANSIENT), (0, "The staple and validate action worked!\n"))
        completed, calls = self.run_helper(attempts=3)
        self.assertEqual(completed.returncode, 0)
        self.assertEqual(calls, 3)
        self.assertIn("worked!", completed.stdout)

    def test_persistent_connection_loss_stops_at_limit_and_fails(self):
        self.script_results((68, TRANSIENT))
        completed, calls = self.run_helper(attempts=3)
        self.assertEqual(completed.returncode, 68)
        self.assertEqual(calls, 3)

    def test_ticket_rejection_is_not_retried(self):
        self.script_results((65, "Could not find base64 encoded ticket in response for 123\n"))
        completed, calls = self.run_helper()
        self.assertEqual(completed.returncode, 65)
        self.assertEqual(calls, 1)

    def test_exit_68_without_network_evidence_is_not_retried(self):
        self.script_results((68, "The staple and validate action failed! Error 68.\n"))
        completed, calls = self.run_helper()
        self.assertEqual(completed.returncode, 68)
        self.assertEqual(calls, 1)

    def test_success_runs_once(self):
        self.script_results((0, "ok\n"))
        completed, calls = self.run_helper()
        self.assertEqual((completed.returncode, calls), (0, 1))


if __name__ == "__main__":
    unittest.main()
