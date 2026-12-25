"""Lock behavior that the pre-push runner tests cannot reach with a fake Xcode."""

import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import unittest

LOCK = Path(__file__).resolve().parents[1] / "derived-data-lock.py"


class DerivedDataLockTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.derived_data = self.directory / "DerivedData"

    def start(self, *command, derived_data=None):
        process = subprocess.Popen([sys.executable, str(LOCK), "--derived-data", str(derived_data or self.derived_data),
                                    "--", *command], text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        self.addCleanup(process.stdout.close)
        self.addCleanup(process.wait)
        self.addCleanup(process.terminate)
        return process

    def pid_from(self, name):
        path = self.directory / name
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            if path.exists() and (text := path.read_text().strip()):
                return int(text)
            time.sleep(0.05)
        self.fail(f"{name} was never written")

    def test_a_leftover_child_does_not_keep_the_lock(self):
        # The background child inherits the lock's file and outlives the command.
        first = self.start("sh", "-c", f"sleep 60 >/dev/null 2>&1 & echo $! > '{self.directory}/child'")
        self.assertEqual(first.wait(timeout=10), 0)
        child = self.pid_from("child")
        self.addCleanup(os.kill, child, signal.SIGKILL)
        os.kill(child, 0)
        second = self.start("true")
        self.assertEqual(second.wait(timeout=10), 0)
        self.assertNotIn("Waiting", second.stdout.read())

    def test_killing_only_the_lock_process_keeps_the_path_locked_until_the_build_ends(self):
        first = self.start("sh", "-c", f"echo $$ > '{self.directory}/build'; exec sleep 60")
        build = self.pid_from("build")
        first.kill()
        first.wait(timeout=10)
        second = self.start("true")
        with self.assertRaises(subprocess.TimeoutExpired):
            second.wait(timeout=2)
        os.kill(build, signal.SIGKILL)
        self.assertEqual(second.wait(timeout=10), 0)

    def test_two_spellings_of_one_path_share_a_lock_and_other_paths_do_not(self):
        self.derived_data.mkdir()
        link = self.directory / "link"
        link.symlink_to(self.derived_data)
        self.start("sh", "-c", f"echo $$ > '{self.directory}/build'; exec sleep 60")
        self.pid_from("build")
        other = self.start("true", derived_data=self.directory / "Other")
        self.assertEqual(other.wait(timeout=10), 0)
        same = self.start("true", derived_data=link)
        with self.assertRaises(subprocess.TimeoutExpired):
            same.wait(timeout=2)

    def test_the_command_status_is_passed_on(self):
        self.assertEqual(self.start("sh", "-c", "exit 65").wait(timeout=10), 65)
        self.assertEqual(self.start("sh", "-c", "kill -9 $$").wait(timeout=10), 137)


if __name__ == "__main__":
    unittest.main()
