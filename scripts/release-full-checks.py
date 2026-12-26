#!/usr/bin/env python3
"""Require a passing Full checks run (.github/workflows/full-checks.yml) of one commit.

  scripts/release-full-checks.py --repo OWNER/NAME --ref TAG --sha COMMIT [--start] [--started-file FILE]

A release ships a commit only when GitHub's full checks passed on exactly that
commit. Every run of the workflow for the commit counts, whatever started it
(the push to main, a manual run, this script):

- one succeeded: pass;
- one is queued or running: wait for it (--start: report it and return);
- one failed and none is running: stop. Nothing is retried here. After fixing
  the cause, rerun the failed jobs yourself and call this again; it waits for
  the rerun. One case is not the code's: GitHub gave a job no runner. Then
  full-checks-rerun.yml starts that job again by itself within a minute or so,
  and this waits for that instead of stopping;
- none, or only cancelled ones (main keeps only the newest waiting run): start
  one on the ref, once, and wait for it. --started-file names a file that is
  written when a run is started, so that the two calls of one release start
  one run between them; a started run that was cancelled stops the release.

--start is for the beginning of a release: it fails early on a failed run and
starts a missing one, so the checks run while the build does. Without it the
script returns 0 only after a run of the commit has succeeded. While it waits,
a listing that fails (GitHub or the network for a moment) is asked again; only
when GitHub cannot be asked for several minutes on end does it give up, and it
says that, not that the checks failed.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import time

WORKFLOW = "full-checks.yml"
POLL_SECONDS = float(os.environ.get("PICKY_FULL_CHECKS_POLL_SECONDS", "30"))
# The macOS job may take its whole 120-minute limit after waiting for a runner.
WAIT_LIMIT_SECONDS = float(os.environ.get("PICKY_FULL_CHECKS_WAIT_LIMIT_SECONDS", str(180 * 60)))
# How long listings may keep failing while waiting before this gives up. An expired login must not hide for hours.
UNREACHABLE_LIMIT_SECONDS = float(os.environ.get("PICKY_FULL_CHECKS_UNREACHABLE_LIMIT_SECONDS", str(10 * 60)))
# full-checks-rerun.yml starts a run again while its attempt is below this, and needs about a minute to do so.
RERUN_ATTEMPT_LIMIT = 3
RERUN_GRACE_SECONDS = float(os.environ.get("PICKY_FULL_CHECKS_RERUN_GRACE_SECONDS", str(10 * 60)))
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
                           "--json", "databaseId,status,conclusion,createdAt,event,url,attempt"))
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


def jobs_without_runner(repo: str, run: dict) -> list[str]:
    """The failed run's jobs that GitHub gave no runner, when nothing else failed in it: a run that can still pass."""
    listing = subprocess.run(
        [sys.executable, str(Path(__file__).with_name("rerun-unstarted-jobs.py")), "--repo", repo, "--run-id", str(run["databaseId"]),
         "--attempt", str(run.get("attempt", 1)), "--list"], capture_output=True, text=True)
    return listing.stdout.split("\n")[:-1] if listing.returncode == 0 else []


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


def require(repo: str, ref: str, sha: str, start_only: bool, started_file: Path | None) -> None:
    dispatched = started_file is not None and started_file.exists()
    reported: int | None = None
    deadline = time.monotonic() + WAIT_LIMIT_SECONDS
    unreachable_since: float | None = None
    awaited_rerun: tuple[int, int] | None = None
    rerun_deadline = 0.0
    while True:
        try:
            runs = runs_of(repo, sha)
        except GateError as error:
            # Before the build there is nothing to lose by stopping. After it, one bad answer must not end the release.
            unreachable_since = unreachable_since or time.monotonic()
            if start_only or time.monotonic() - unreachable_since >= UNREACHABLE_LIMIT_SECONDS:
                raise GateError(f"could not ask GitHub for the runs of {sha[:12]}; the checks themselves may be fine.\n{error}") from error
            say(f"{error}; asking again in {POLL_SECONDS:g}s")
            time.sleep(POLL_SECONDS)
            continue
        unreachable_since = None
        state, run = verdict(runs)
        if state == "passed":
            say(f"passed on {sha[:12]}: {run['url']}")
            return
        if state == "failed":
            attempt = (run["databaseId"], run.get("attempt", 1))
            if awaited_rerun != attempt:
                unstarted = jobs_without_runner(repo, run)
                if unstarted and run.get("attempt", 1) >= RERUN_ATTEMPT_LIMIT:
                    raise GateError(
                        f"{run['url']} got no runner in {run.get('attempt', 1)} attempts; the automatic restarts are used up.\n"
                        f"Start it with 'gh run rerun {run['databaseId']} -R {repo} --failed' and run this again.")
                if unstarted:
                    say(f"GitHub gave no runner to {', '.join(unstarted)} in {run['url']}; that says nothing about the code. "
                        f"full-checks-rerun.yml starts it again; waiting up to {RERUN_GRACE_SECONDS / 60:g} minutes for that.")
                    awaited_rerun, rerun_deadline = attempt, time.monotonic() + RERUN_GRACE_SECONDS
            if awaited_rerun == attempt:
                if time.monotonic() < rerun_deadline:
                    time.sleep(POLL_SECONDS)
                    continue
                raise GateError(
                    f"{run['url']} got no runner and was not started again within {RERUN_GRACE_SECONDS / 60:g} minutes.\n"
                    f"Start it with 'gh run rerun {run['databaseId']} -R {repo} --failed' and run this again.")
            raise GateError(
                f"failed on {sha[:12]}: {run['url']}\n"
                f"Fix the cause first. If the failure was not the code's, rerun it with "
                f"'gh run rerun {run['databaseId']} -R {repo} --failed' and run this again.")
        if state == "missing":
            if dispatched:
                raise GateError(f"the run started for {sha[:12]} was cancelled; start it again and rerun this")
            dispatch(repo, ref, sha, {known["databaseId"] for known in runs})
            dispatched = True
            if started_file is not None:
                started_file.touch()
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
    parser.add_argument("--started-file", type=Path, help="written when a run is started; if present, none is started again")
    options = parser.parse_args()
    try:
        require(options.repo, options.ref, options.sha, options.start, options.started_file)
    except GateError as error:
        say(str(error))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
