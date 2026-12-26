"""Only a job GitHub never gave a runner is started again. `gh` answers from a scripted run."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / "rerun-unstarted-jobs.py"
NO_RUNNER = "The job was not acquired by Runner of type hosted even after multiple attempts"

FAKE_GH = f"#!{sys.executable}\n" + r'''import json, os, sys
arguments = sys.argv[2:]  # after "api"
run = json.load(open(os.environ["FAKE_RUN"]))
if arguments[:2] == ["-X", "POST"]:
    with open(os.environ["FAKE_RERUNS"], "a") as log:
        log.write(arguments[2] + "\n")
elif "/attempts/" in arguments[0]:
    print(json.dumps({"jobs": run["jobs"]}))
elif "/check-runs/" in arguments[0]:
    job = arguments[0].split("/check-runs/")[1].split("/")[0]
    print(json.dumps([{"message": message} for message in run["notes"].get(job, [])]))
else:
    sys.exit("unexpected gh api " + " ".join(arguments))
'''


def job(job_id, name, conclusion, steps=3):
    return {"id": job_id, "name": name, "conclusion": conclusion, "steps": [{"name": "step"}] * steps}


class RerunUnstartedJobsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        gh = self.directory / "bin/gh"
        gh.parent.mkdir()
        gh.write_text(FAKE_GH)
        gh.chmod(0o755)
        self.reruns = self.directory / "reruns"

    def reruns_for(self, jobs, notes, *arguments):
        (self.directory / "run.json").write_text(json.dumps({"jobs": jobs, "notes": notes}))
        self.reruns.unlink(missing_ok=True)
        result = subprocess.run(
            [sys.executable, str(SCRIPT), "--repo", "owner/name", "--run-id", "7", "--attempt", "1", *arguments], text=True,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=30,
            env=dict(os.environ, PATH=f"{self.directory / 'bin'}:{os.environ['PATH']}", FAKE_RUN=str(self.directory / "run.json"),
                     FAKE_RERUNS=str(self.reruns)))
        self.assertEqual(result.returncode, 0, result.stdout)
        self.output = result.stdout
        return self.reruns.read_text().split() if self.reruns.exists() else []

    def test_a_job_that_got_no_runner_is_started_again_and_a_failed_one_beside_it_is_not(self):
        jobs = [job(1, "Linux", "failure"), job(2, "macOS", "cancelled", steps=0)]
        self.assertEqual(self.reruns_for(jobs, {"2": [NO_RUNNER], "1": ["Process completed with exit code 1."]}),
                         ["repos/owner/name/actions/jobs/2/rerun"])

    def test_one_restart_covers_every_job_when_none_of_them_got_a_runner(self):
        # GitHub takes one restart per finished run; a second call for the other job would be refused.
        jobs = [job(1, "Linux", "cancelled", steps=0), job(2, "macOS", "cancelled", steps=0)]
        self.assertEqual(self.reruns_for(jobs, {"1": [NO_RUNNER], "2": [NO_RUNNER]}),
                         ["repos/owner/name/actions/runs/7/rerun-failed-jobs"])

    def test_beside_a_real_failure_one_job_is_started_again_and_the_other_waits(self):
        jobs = [job(1, "Linux", "failure"), job(2, "macOS", "cancelled", steps=0), job(3, "macOS UI", "cancelled", steps=0)]
        self.assertEqual(self.reruns_for(jobs, {"2": [NO_RUNNER], "3": [NO_RUNNER]}), ["repos/owner/name/actions/jobs/2/rerun"])
        self.assertIn("waits for the next attempt: macOS UI", self.output)

    def test_listing_starts_nothing_and_names_the_jobs_only_when_a_restart_can_make_the_run_pass(self):
        without_runner = job(2, "macOS", "cancelled", steps=0)
        self.assertEqual(self.reruns_for([job(1, "Linux", "success"), without_runner], {"2": [NO_RUNNER]}, "--list"), [])
        self.assertEqual(self.output, "macOS\n")
        # Beside a job that really failed, starting macOS again cannot change the run's result.
        self.assertEqual(self.reruns_for([job(1, "Linux", "failure"), without_runner], {"2": [NO_RUNNER]}, "--list"), [])
        self.assertEqual(self.output, "")

    def test_a_job_that_ran_or_was_cancelled_on_purpose_is_left_alone(self):
        cases = {
            "failed after running": ([job(1, "macOS", "failure")], {"1": ["Process completed with exit code 65."]}),
            "cancelled while running": ([job(1, "macOS", "cancelled", steps=4)], {"1": ["The operation was canceled."]}),
            "cancelled before it started, by a person or a newer run": ([job(1, "macOS", "cancelled", steps=0)], {}),
        }
        for name, (jobs, notes) in cases.items():
            with self.subTest(name):
                self.assertEqual(self.reruns_for(jobs, notes), [])


if __name__ == "__main__":
    unittest.main()
