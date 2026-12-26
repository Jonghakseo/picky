#!/usr/bin/env python3
"""Start again the jobs of one workflow run that GitHub never gave a runner.

  scripts/rerun-unstarted-jobs.py --repo OWNER/NAME --run-id ID --attempt N

Called by .github/workflows/full-checks-rerun.yml when a Full checks run ends
without success. GitHub sometimes assigns no macOS runner: after 15 minutes
the job is cancelled without a step having run, and its check carries the note
"The job was not acquired by Runner". Such a job says nothing about the code.

Only that case is started again, and only that job. A job that ran and failed
is never retried here (a failure must be seen and fixed), and neither is a job
somebody cancelled or one that a newer run replaced: those have no such note.
The workflow limits how often a run is started again.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys

NEVER_STARTED = "not acquired by Runner"


def gh_api(*arguments: str) -> str:
    result = subprocess.run(["gh", "api", *arguments], capture_output=True, text=True)
    if result.returncode != 0:
        sys.exit(f"rerun-unstarted-jobs: gh api {' '.join(arguments)} failed: {result.stderr.strip() or result.stdout.strip()}")
    return result.stdout


def never_started(repo: str, job: dict) -> bool:
    if job.get("conclusion") != "cancelled" or job.get("steps"):
        return False
    annotations = json.loads(gh_api(f"repos/{repo}/check-runs/{job['id']}/annotations"))
    return any(NEVER_STARTED in (annotation.get("message") or "") for annotation in annotations)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--repo", required=True)
    parser.add_argument("--run-id", required=True, type=int)
    parser.add_argument("--attempt", required=True, type=int)
    options = parser.parse_args()

    jobs = json.loads(gh_api(f"repos/{options.repo}/actions/runs/{options.run_id}/attempts/{options.attempt}/jobs?per_page=100"))["jobs"]
    restarted = 0
    for job in jobs:
        if never_started(options.repo, job):
            gh_api("-X", "POST", f"repos/{options.repo}/actions/jobs/{job['id']}/rerun")
            print(f"started again: {job['name']} (GitHub assigned it no runner in attempt {options.attempt})")
            restarted += 1
    if not restarted:
        print("nothing to start again: every job of this run either ran or was cancelled on purpose")
    return 0


if __name__ == "__main__":
    sys.exit(main())
