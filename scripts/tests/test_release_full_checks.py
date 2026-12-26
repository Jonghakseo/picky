"""A release publishes only a commit that passed GitHub's full checks.

`gh` is a stand-in that answers from a scripted list of runs. Everything else is
real: the gate script, and for the release tests `release-local.sh` itself in a
throwaway repository whose publish step only records that it ran.
"""

import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
GATE = ROOT / "scripts/release-full-checks.py"
REPO = "owner/name"
TAG = "9.9.9-alpha.1"

FAKE_GH = f"#!{sys.executable}\n" + r'''import json, os, sys
arguments = sys.argv[1:]
scenario = json.load(open(os.environ["FAKE_GH_SCENARIO"]))
state_path = os.environ["FAKE_GH_LOG"] + ".state"
state = json.load(open(state_path)) if os.path.exists(state_path) else {"lists": 0, "dispatched": False}
def note(line):
    with open(os.environ["FAKE_GH_LOG"], "a") as log:
        log.write(line + "\n")
if arguments[:2] == ["repo", "view"]:
    print("owner/name")
elif arguments[:2] == ["run", "list"]:
    note("list " + arguments[arguments.index("--commit") + 1])
    if state["lists"] in scenario.get("failing_lists", []) or state["lists"] >= scenario.get("lists_fail_from", 1e9):
        state["lists"] += 1
        json.dump(state, open(state_path, "w"))
        sys.exit("HTTP 502: bad gateway")
    answers = scenario["after_dispatch"] if state["dispatched"] else scenario["runs"]
    print(json.dumps(answers[min(state["lists"], len(answers) - 1)]))
    state["lists"] += 1
elif arguments[:2] == ["workflow", "run"]:
    note("dispatch " + arguments[arguments.index("--ref") + 1])
    if scenario.get("dispatch_error"):
        sys.exit(scenario["dispatch_error"])
    state = {"lists": 0, "dispatched": True}
elif arguments[0] == "api" and "/attempts/" in arguments[1]:
    # What scripts/rerun-unstarted-jobs.py --list reads: the failed run's jobs, and below, GitHub's note on each.
    print(json.dumps({"jobs": scenario.get("jobs", [])}))
elif arguments[0] == "api" and "/check-runs/" in arguments[1]:
    print(json.dumps([{"message": "The job was not acquired by Runner of type hosted even after multiple attempts"}]))
else:
    sys.exit("unexpected gh " + " ".join(arguments))
json.dump(state, open(state_path, "w"))
'''


def run(run_id, status, conclusion=None, created="2026-12-26T00:00:00Z", attempt=1):
    return {"databaseId": run_id, "status": status, "conclusion": conclusion, "createdAt": created, "event": "push",
            "url": f"https://github.example/runs/{run_id}", "attempt": attempt}


PASSED = run(1, "completed", "success")
RUNNING = run(2, "in_progress")
FAILED = run(3, "completed", "failure")
CANCELLED = run(4, "completed", "cancelled")


class FullChecksFixture(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name).resolve()
        self.bin = self.directory / "bin"
        self.bin.mkdir()
        self.gh_log = self.directory / "gh.log"
        self.executable(self.bin / "gh", FAKE_GH)
        self.env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
        self.env.update(PATH=f"{self.bin}:{os.environ['PATH']}", FAKE_GH_LOG=str(self.gh_log),
                        FAKE_GH_SCENARIO=str(self.directory / "scenario.json"),
                        PICKY_FULL_CHECKS_POLL_SECONDS="0.05")

    def executable(self, path, text):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        path.chmod(0o755)

    def scenario(self, runs, after_dispatch=None, **extra):
        """`runs` is what each successive listing shows; the last one repeats. It starts a new story."""
        self.continue_scenario(runs, after_dispatch, **extra)
        for leftover in (self.gh_log, Path(f"{self.gh_log}.state")):
            leftover.unlink(missing_ok=True)

    def continue_scenario(self, runs, after_dispatch=None, **extra):
        (self.directory / "scenario.json").write_text(json.dumps({"runs": runs, "after_dispatch": after_dispatch or [[]], **extra}))

    def gh_calls(self):
        return self.gh_log.read_text().splitlines() if self.gh_log.exists() else []

    def dispatches(self):
        return [call for call in self.gh_calls() if call.startswith("dispatch")]


class FullChecksGateTests(FullChecksFixture):
    def gate(self, *arguments):
        return subprocess.run([sys.executable, str(GATE), "--repo", REPO, "--ref", TAG, "--sha", "a" * 40, *arguments],
                              env=self.env, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=30)

    def test_a_passed_run_of_the_commit_is_enough_even_next_to_a_failed_one(self):
        for runs in ([PASSED], [FAILED, PASSED]):
            with self.subTest(runs=[item["conclusion"] for item in runs]):
                self.scenario([runs])
                result = self.gate()
                self.assertEqual(result.returncode, 0, result.stdout)
                self.assertEqual(self.dispatches(), [])

    def test_a_running_run_is_waited_for_and_its_result_decides(self):
        for last, status in ((PASSED, 0), (FAILED, 1)):
            with self.subTest(result=last["conclusion"]):
                self.scenario([[RUNNING], [RUNNING], [dict(last, databaseId=RUNNING["databaseId"])]])
                result = self.gate()
                self.assertEqual(result.returncode, status, result.stdout)
                self.assertEqual(len(self.gh_calls()), 3)

    def test_start_reports_a_running_run_without_waiting(self):
        self.scenario([[RUNNING]])
        result = self.gate("--start")
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertEqual(len(self.gh_calls()), 1)

    def test_a_failed_run_stops_and_is_never_retried_here(self):
        for arguments in ((), ("--start",)):
            with self.subTest(arguments=arguments):
                self.scenario([[FAILED]])
                result = self.gate(*arguments)
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn(FAILED["url"], result.stdout)
                self.assertEqual(self.dispatches(), [])

    def test_a_rerun_of_a_failed_run_is_waited_for(self):
        self.scenario([[FAILED, RUNNING], [FAILED, dict(PASSED, databaseId=RUNNING["databaseId"])]])
        result = self.gate()
        self.assertEqual(result.returncode, 0, result.stdout)

    def test_a_commit_without_a_run_gets_one_started_on_the_tag(self):
        for before in ([], [CANCELLED]):
            with self.subTest(before=len(before)):
                self.scenario([before], after_dispatch=[before + [RUNNING], before + [PASSED]])
                result = self.gate()
                self.assertEqual(result.returncode, 0, result.stdout)
                self.assertEqual(self.dispatches(), [f"dispatch {TAG}"])

    def test_a_started_run_that_is_cancelled_again_stops_instead_of_starting_another(self):
        self.scenario([[]], after_dispatch=[[RUNNING], [dict(CANCELLED, databaseId=RUNNING["databaseId"])]])
        result = self.gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertEqual(len(self.dispatches()), 1)

    def test_the_two_calls_of_one_release_start_one_run_between_them(self):
        started = self.directory / "started"
        mine = RUNNING["databaseId"]
        self.scenario([[]], after_dispatch=[[RUNNING], [RUNNING], [dict(CANCELLED, databaseId=mine)]])
        self.assertEqual(self.gate("--start", "--started-file", str(started)).returncode, 0)
        result = self.gate("--started-file", str(started))
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertEqual(len(self.dispatches()), 1)

    def test_a_run_that_main_cancelled_after_the_release_began_is_started_on_the_tag(self):
        # The release began while main's run was waiting; a newer merge then replaced it.
        started = self.directory / "started"
        self.scenario([[RUNNING]])
        self.assertEqual(self.gate("--start", "--started-file", str(started)).returncode, 0)
        self.scenario([[CANCELLED]], after_dispatch=[[CANCELLED, RUNNING], [CANCELLED, dict(PASSED, databaseId=RUNNING["databaseId"])]])
        result = self.gate("--started-file", str(started))
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertEqual(self.dispatches(), [f"dispatch {TAG}"])

    def test_a_listing_that_fails_while_waiting_is_asked_again(self):
        self.scenario([[RUNNING], [RUNNING], [PASSED]], failing_lists=[1])
        result = self.gate()
        self.assertEqual(result.returncode, 0, result.stdout)

    def test_github_out_of_reach_stops_and_does_not_call_it_a_failed_check(self):
        cases = {"before the build, at once": ("--start",), "while waiting, after the limit": ()}
        for name, arguments in cases.items():
            with self.subTest(name):
                self.scenario([[RUNNING]], lists_fail_from=0 if arguments else 1)
                self.env["PICKY_FULL_CHECKS_UNREACHABLE_LIMIT_SECONDS"] = "0.3"
                result = self.gate(*arguments)
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn("could not ask GitHub", result.stdout)
                self.assertNotIn("failed on", result.stdout)

    def test_a_run_that_failed_only_for_want_of_a_runner_is_waited_for_while_it_is_started_again(self):
        # GitHub cancelled the macOS job without running a step. full-checks-rerun.yml starts it again about a minute later.
        no_runner = [{"id": 9, "name": "macOS", "conclusion": "cancelled", "steps": []}]
        again = FAILED["databaseId"]
        for arguments in ((), ("--start",)):
            with self.subTest(arguments=arguments):
                self.scenario([[FAILED], [FAILED], [run(again, "in_progress", attempt=2)], [run(again, "completed", "success", attempt=2)]],
                              jobs=no_runner)
                result = self.gate(*arguments)
                self.assertEqual(result.returncode, 0, result.stdout)
                self.assertIn("gave no runner to macOS", result.stdout)
                self.assertEqual(self.dispatches(), [])

    def test_a_run_without_a_runner_that_is_not_started_again_stops_and_says_how_to_start_it(self):
        no_runner = [{"id": 9, "name": "macOS", "conclusion": "cancelled", "steps": []}]
        cases = {"nobody started it again in time": (FAILED, "0.3", "was not started again within"),
                 "it had its automatic attempts": (dict(FAILED, attempt=3), "600", "the automatic restarts are used up")}
        for name, (failed, grace, reason) in cases.items():
            with self.subTest(name):
                self.scenario([[failed]], jobs=no_runner)
                self.env["PICKY_FULL_CHECKS_RERUN_GRACE_SECONDS"] = grace
                result = self.gate()
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn("got no runner", result.stdout)
                self.assertIn(reason, result.stdout)
                self.assertIn(f"gh run rerun {failed['databaseId']}", result.stdout)

    def test_a_real_failure_beside_a_job_without_a_runner_stops_at_once(self):
        # Starting macOS again cannot make this run pass: Linux ran and failed.
        jobs = [{"id": 8, "name": "Linux", "conclusion": "failure", "steps": [{"name": "step"}]},
                {"id": 9, "name": "macOS", "conclusion": "cancelled", "steps": []}]
        for arguments in ((), ("--start",)):
            with self.subTest(arguments=arguments):
                self.scenario([[FAILED]], jobs=jobs)
                result = self.gate(*arguments)
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn("failed on", result.stdout)
                self.assertEqual([call for call in self.gh_calls() if call.startswith("list")], [f"list {'a' * 40}"])

    def test_a_tag_that_cannot_be_checked_stops(self):
        self.scenario([[]], dispatch_error="HTTP 404: workflow not found on ref")
        result = self.gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("workflow not found on ref", result.stdout)


@unittest.skipUnless(shutil.which("jq"), "release-local.sh needs jq")
class ReleaseRequiresFullChecksTests(FullChecksFixture):
    """`release-local.sh` on an alpha tag: no install gate and no UI gate, so the full checks are the only gate."""

    def setUp(self):
        super().setUp()
        policy = self.directory / "policy"
        for name in ("release-local.sh", "release-full-checks.py", "rerun-unstarted-jobs.py", "release-version-policy.py",
                     "lib/pinned-toolchain.sh"):
            (policy / "scripts" / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(ROOT / "scripts" / name, policy / "scripts" / name)
        self.published = self.directory / "published"
        self.executable(policy / "scripts/publish-r2-release.sh", f'#!/bin/sh\necho "$TARGET_TAG" >> "{self.published}"\n')
        self.executable(policy / "scripts/check-distribution-health.py", "import sys\nsys.exit(0)\n")

        def git(*arguments, cwd=policy):
            subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false",
                            "-c", "tag.gpgsign=false", *arguments], cwd=cwd, env=self.env, check=True, capture_output=True)

        git("init", "-q", "--bare", str(self.directory / "origin.git"), cwd=self.directory)
        git("init", "-q")
        git("add", ".")
        git("commit", "-q", "-m", "release fixture")
        git("tag", "-a", TAG, "-m", TAG)
        git("remote", "add", "origin", str(self.directory / "origin.git"))
        git("push", "-q", "origin", "HEAD:refs/heads/main", TAG)
        self.commit = subprocess.run(["git", "rev-parse", "HEAD"], cwd=policy, env=self.env, check=True,
                                     capture_output=True, text=True).stdout.strip()
        self.release = policy / "scripts/release-local.sh"

        package = self.directory / "worktree/build/package"
        package.mkdir(parents=True)
        (package / "release-local-metadata.json").write_text(json.dumps({
            "tag": TAG, "channel": "alpha", "final_dmg_name": "Picky.dmg", "update_zip_name": "Picky.zip",
            "ed_signature": "", "length_bytes": "0", "marketing_version": "9.9.9", "build_number": "1",
            "sha256": "0", "build_label": "fixture", "git_sha": self.commit, "dmg_submission_id": "none"}))
        (self.directory / "release.env").write_text(
            "PICKY_CODE_SIGN_IDENTITY='Fixture Identity'\nPICKY_DEVELOPMENT_TEAM=FIXTURE\nPICKY_NOTARY_KEYCHAIN_PROFILE=fixture\n")
        (self.directory / "r2.env").write_text(
            "R2_ACCESS_KEY_ID=x\nR2_SECRET_ACCESS_KEY=x\nR2_ENDPOINT=https://r2.invalid\nR2_BUCKET=fixture\n")

        pins = dict(re.findall(r'^PICKY_PINNED_XCODE_(VERSION|BUILD)="([^"]+)"', (ROOT / "scripts/lib/pinned-toolchain.sh").read_text(), re.M))
        self.executable(self.bin / "xcodebuild", f'#!/bin/sh\nprintf "Xcode {pins["VERSION"]}\\nBuild version {pins["BUILD"]}\\n"\n')
        self.executable(self.bin / "security", "#!/bin/sh\necho '  1) ABCDEF \"Fixture Identity\"'\n")
        for name in ("aws", "curl", "xcrun"):
            self.executable(self.bin / name, "#!/bin/sh\nexit 0\n")
        # The build's first step. Failing here ends a --build-only run before it reaches a real build.
        self.executable(self.bin / "pnpm", "#!/bin/sh\necho 'fixture pnpm stops the build' >&2\nexit 1\n")
        self.env.update(HOME=str(self.directory), TMPDIR=str(self.directory),
                        PICKY_RELEASE_WORKTREE=str(self.directory / "worktree"),
                        PICKY_RELEASE_ENV=str(self.directory / "release.env"), PICKY_R2_ENV=str(self.directory / "r2.env"),
                        PICKY_RELEASE_DEVELOPER_DIR=self.developer_dir())
        self.env.pop("PICKY_SLACK_BOT_TOKEN", None)

    def developer_dir(self):
        # The script exports it as DEVELOPER_DIR. On a Mac, git itself is started through that folder, so it must be a
        # real one; the Xcode version the script checks still comes from the stand-in xcodebuild.
        if sys.platform != "darwin":
            return str(self.directory)
        return os.environ.get("DEVELOPER_DIR") or subprocess.run(
            ["xcode-select", "-p"], check=True, capture_output=True, text=True).stdout.strip()

    def release_tag(self, *arguments):
        return subprocess.run(["bash", str(self.release), TAG, *arguments], cwd=self.directory, env=self.env, text=True,
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=60)

    def test_a_tag_whose_commit_passed_is_published(self):
        self.scenario([[RUNNING], [RUNNING], [PASSED]])
        result = self.release_tag("--publish-only")
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertEqual(self.published.read_text().split(), [TAG])
        self.assertEqual(set(self.gh_calls()), {f"list {self.commit}"})

    def test_nothing_is_published_while_the_commit_has_not_passed(self):
        cases = {
            "failed before the release started": [[FAILED]],
            "failed while the release waited": [[RUNNING], [RUNNING], [dict(FAILED, databaseId=RUNNING["databaseId"])]],
        }
        for name, runs in cases.items():
            with self.subTest(name):
                self.scenario(runs)
                result = self.release_tag("--publish-only")
                self.assertNotEqual(result.returncode, 0, result.stdout)
                self.assertIn("full checks", result.stdout)
                self.assertFalse(self.published.exists(), result.stdout)

    def test_a_build_only_run_does_not_ask_for_the_full_checks(self):
        self.scenario([[FAILED]])
        self.env["PICKY_RELEASE_WORKTREE"] = str(self.directory / "fresh-worktree")
        result = self.release_tag("--build-only")
        self.assertIn("fixture pnpm stops the build", result.stdout)
        self.assertEqual(self.gh_calls(), [])


if __name__ == "__main__":
    unittest.main()
