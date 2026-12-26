#!/usr/bin/env python3
"""Require a passing Full checks run (.github/workflows/full-checks.yml) of one commit.

  scripts/release-full-checks.py --repo OWNER/NAME --ref TAG --sha COMMIT [--start]

A release ships a commit only when GitHub's full checks passed on exactly that
commit. Every run of the workflow for the commit counts, whatever started it
(the push to main, a manual run, this script):

- one succeeded: pass;
- one is queued or running: wait for it (--start: report it and return);
- one failed and none is running: stop. Nothing is retried here. After fixing
  the cause, or when the failure was GitHub's (no runner), rerun the failed
  jobs yourself and call this again; it waits for the rerun;
- none, or only cancelled ones (main keeps only the newest waiting run): start
  one on the ref, once, and wait for it.

--start is for the beginning of a release: it fails early on a failed run and
starts a missing one, so the checks run while the build does. Without it the
script returns 0 only after a run of the commit has succeeded.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time

WORKFLOW = "full-checks.yml"
POLL_SECONDS = float(os.environ.get("PICKY_FULL_CHECKS_POLL_SECONDS", "30"))
# The macOS job may take its whole 120-minute limit after waiting for a runner.
WAIT_LIMIT_SECONDS = float(os.environ.get("PICKY_FULL_CHECKS_WAIT_LIMIT_SECONDS", str(180 * 60)))
DISPATCH_LOOKUPS = 30
DISPATCH_LOOKUP_SECONDS = min(POLL_SECONDS, 4)
# A completed run that neither passed nor failed the commit: it says nothing about it.
INCONCLUSIVE = {"cancelled", "skipped", "neutral", "stale"}


class GateError(Exception):
    pass


def say(message: str) -> None:
    print(f"full checks: {message}", file=sys.stderr, flush=True)


def gh(*arguments: str) -> str:
    result = subprocess.run(["gh", *arguments], capture_output=True, text=True)
    if result.returncode != 0:
        raise GateError(f"gh {' '.join(arguments)} failed: {result.stderr.strip() or result.stdout.strip()}")
    return result.stdout


def runs_of(repo: str, sha: str) -> list[dict]:
    listed = json.loads(gh("run", "list", "-R", repo, "--workflow", WORKFLOW, "--commit", sha, "--limit", "50",
                           "--json", "databaseId,status,conclusion,createdAt,event,url"))
    return sorted(listed, key=lambda run: run["createdAt"], reverse=True)


def verdict(runs: list[dict]) -> tuple[str, dict | None]:
    """passed, active, failed or missing, with the run that decides it (the newest of its kind)."""
    passed = [run for run in runs if run["status"] == "completed" and run["conclusion"] == "success"]
    active = [run for run in runs if run["status"] != "completed"]
    failed = [run for run in runs if run["status"] == "completed" and run["conclusion"] not in {"success", *INCONCLUSIVE}]
    for name, group in (("passed", passed), ("active", active), ("failed", failed)):
        if group:
            return name, group[0]
    return "missing", None


def dispatch(repo: str, ref: str, sha: str, known: set[int]) -> None:
    say(f"no run for {sha[:12]} yet; starting one on {ref}")
    try:
        gh("workflow", "run", WORKFLOW, "-R", repo, "--ref", ref)
    except GateError as error:
        raise GateError(f"{error}\nIf {ref} was made before {WORKFLOW} existed, its source cannot be checked this way.") from error
    for _ in range(DISPATCH_LOOKUPS):
        if any(run["databaseId"] not in known for run in runs_of(repo, sha)):
            return
        time.sleep(DISPATCH_LOOKUP_SECONDS)
    raise GateError(f"started {WORKFLOW} on {ref}, but no run for {sha[:12]} appeared")


def require(repo: str, ref: str, sha: str, start_only: bool) -> None:
    dispatched = False
    reported: int | None = None
    deadline = time.monotonic() + WAIT_LIMIT_SECONDS
    while True:
        runs = runs_of(repo, sha)
        state, run = verdict(runs)
        if state == "passed":
            say(f"passed on {sha[:12]}: {run['url']}")
            return
        if state == "failed":
            raise GateError(
                f"failed on {sha[:12]}: {run['url']}\n"
                f"Fix the cause first. If the failure was not the code's (no runner), rerun it with "
                f"'gh run rerun {run['databaseId']} -R {repo} --failed' and run this again.")
        if state == "missing":
            if dispatched:
                raise GateError(f"the run started for {sha[:12]} was cancelled; start it again and rerun this")
            dispatch(repo, ref, sha, {known["databaseId"] for known in runs})
            dispatched = True
            continue
        if run["databaseId"] != reported:
            say(f"{'running' if start_only else 'waiting for'} {run['url']}")
            reported = run["databaseId"]
        if start_only:
            return
        if time.monotonic() >= deadline:
            raise GateError(f"still not finished after {int(WAIT_LIMIT_SECONDS // 60)} minutes: {run['url']}")
        time.sleep(POLL_SECONDS)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--repo", required=True)
    parser.add_argument("--ref", required=True, help="the pushed tag; a missing run is started on it")
    parser.add_argument("--sha", required=True, help="the commit the tag points at")
    parser.add_argument("--start", action="store_true", help="do not wait for a queued or running run")
    options = parser.parse_args()
    try:
        require(options.repo, options.ref, options.sha, options.start)
    except GateError as error:
        say(str(error))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
