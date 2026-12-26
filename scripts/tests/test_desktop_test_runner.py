"""Exercise the real shell entry point with a fake Xcode process, never the desktop."""

import json
import os
from pathlib import Path
import runpy
import signal
import subprocess
import sys
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[2]
RUNNER = ROOT / "scripts/pre-push-checks.sh"
LOG_VALIDATOR = runpy.run_path(str(ROOT / "scripts/validate-ui-effect-test-log.py"))["validate_log"]


class RunnerFixture(unittest.TestCase):
    """The real runner script with stand-ins for Xcode and the other tools it starts."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.bin = self.directory / "bin"
        self.bin.mkdir()
        self.calls = self.directory / "calls.jsonl"
        toolchain = self.directory / "Xcode/Contents/Developer"
        swift = toolchain / "Toolchains/XcodeDefault.xctoolchain/usr/bin/swift"
        swift.parent.mkdir(parents=True)
        swift.write_text("#!/bin/sh\necho 'Apple Swift version 6.4'\n")
        swift.chmod(0o755)
        self.env = dict(os.environ, PATH=f"{self.bin}:{os.environ['PATH']}",
                        PICKY_DEVELOPER_DIR=str(toolchain),
                        # Never the shared cache: these runs would wait for this Mac's real builds.
                        PICKY_DERIVED_DATA_PATH=str(self.directory / "DerivedData"),
                        # Only its presence matters; the web checks behind it are a fake pnpm.
                        PICKY_CHROME_PATH="/usr/bin/true",
                        PICKY_HUB_FOCUS_PERF_REPORT_PATH=str(self.directory / "report.json"),
                        FAKE_CALLS=str(self.calls), FAKE_WAKES=str(self.directory / "wakes.jsonl"),
                        GITHUB_ACTIONS="", RUNNER_ENVIRONMENT="")
        # Fake only external executables. Selection, opt-in routing, validation,
        # shell failures and log persistence run through the production scripts.
        xcode = self.bin / "xcodebuild"
        xcode.write_text(f"#!{sys.executable}\n" + '''import json, os, pathlib, shutil, sys, time
def mark(event):
    with open(os.environ["FAKE_CALLS"] + ".timeline", "a") as file:
        file.write(json.dumps({"event": event, "run": os.environ.get("FAKE_RUN"), "pid": os.getpid()}) + "\\n")
if os.environ.get("FAKE_SLOW_TO_STOP"):
    # Like the real one, it takes a moment to wind down after SIGTERM.
    import signal
    def wind_down(*_):
        time.sleep(1.5)
        os._exit(143)
    signal.signal(signal.SIGTERM, wind_down)
if os.environ.get("FAKE_RUN"):
    mark("start")
    time.sleep(float(os.environ["FAKE_XCODE_SECONDS"]))
    mark("end")
with open(os.environ["FAKE_CALLS"], "a") as file:
    file.write(json.dumps({"args": sys.argv[1:], "environment": {
        key: value for key, value in os.environ.items()
        if "PICKY_PRE_PUSH_UI_EFFECT_TESTS" in key or "PICKY_UI_TEST_SESSION" in key or "PICKY_HUB_FOCUS_PERF_PROFILE" in key
    }}) + "\\n")
if os.environ.get("FAKE_XCODE_FAILURE"):
    sys.exit(int(os.environ["FAKE_XCODE_FAILURE"]))
if os.environ.get("FAKE_EMPTY_RUN"):
    print("** TEST SUCCEEDED **")
    sys.exit(0)
selectors = [arg.split("PickyTests/", 1)[1] for arg in sys.argv if arg.startswith("-only-testing:")]
if selectors:
    selector = selectors[0]
    if selector == "PickyHubFocusPerformanceTests":
        selector += "/productionHubFocusTransitionsMeetTheLocalLatencyBudget()"
        report = pathlib.Path(os.environ["TEST_RUNNER_PICKY_HUB_FOCUS_PERF_REPORT_PATH"])
        fixture = pathlib.Path(os.environ["FAKE_PERF_FIXTURE"])
        shutil.copyfile(fixture, report)
        shutil.copyfile(fixture.parent / "fixture.png", report.parent / "fixture.png")
    # A whole suite (a push's chosen suites) or one contract of it.
    suite, _, method = selector.partition("/")
    print(f"✔ Test {method or 'example()'} passed after 0.1 seconds.")
    print(f"✔ Suite {suite} passed after 0.1 seconds.")
    print("✔ Test run with 1 test passed after 0.1 seconds.")
else:
    print("✔ Test run with 2653 tests passed after 1 second.")
''')
        xcode.chmod(0o755)
        # These commands are not the contract under test. Python validators and
        # selector discovery remain real; avoid recursively running this suite.
        python = self.bin / "python3"
        python.write_text(f"#!{sys.executable}\n" + f'''import os, sys
if len(sys.argv) > 1 and ("--ui-effect-selectors" in sys.argv or any(
    sys.argv[1].endswith(name) for name in (
        "validate-ui-effect-test-log.py", "test_hub_focus_perf_runner.py", "derived-data-lock.py",
        "select-push-tests.py")
)):
    os.execv({sys.executable!r}, [{sys.executable!r}] + sys.argv[1:])
''')
        python.chmod(0o755)
        for name in ("node", "pnpm", "swiftlint"):
            command = self.bin / name
            command.write_text(f'#!/bin/sh\necho "{name} $*" >> "$FAKE_CALLS.tools"\n'
                               f'[ "$FAKE_FAILING_COMMAND" = {name} ] && exit 1\n'
                               'case "$*" in *"${FAKE_FAILING_ARGUMENT:-no such argument}"*) exit 1 ;; esac\nexit 0\n')
            command.chmod(0o755)
        # The runner asks the Mac whether its displays sleep and wakes them for the Swift suite.
        # A test must neither read this Mac's displays nor turn them on.
        profiler = self.bin / "system_profiler"
        profiler.write_text('#!/bin/sh\n'
                            '[ -n "$FAKE_DISPLAYS_ASLEEP" ] && echo \'"spdisplays_asleep" : "spdisplays_yes",\'\n'
                            'exit 0\n')
        profiler.chmod(0o755)
        # The runner recognizes an isolated VM by its hardware model. GitHub's macOS runners are such VMs,
        # so a refusal test has to stand on a developer Mac wherever it runs.
        sysctl = self.bin / "sysctl"
        sysctl.write_text("#!/bin/sh\necho Mac16,1\n")
        sysctl.chmod(0o755)
        caffeinate = self.bin / "caffeinate"
        caffeinate.write_text(f"#!{sys.executable}\n" + '''import json, os, sys
arguments = sys.argv[1:]
command = next(index for index, argument in enumerate(arguments) if not argument.startswith("-"))
with open(os.environ["FAKE_WAKES"], "a") as file:
    file.write(json.dumps({"flags": arguments[:command], "command": arguments[command:]}) + "\\n")
os.execvp(arguments[command], arguments[command:])
''')
        caffeinate.chmod(0o755)
        fixture_dir = self.directory / "fixture"
        fixture_dir.mkdir()
        fixture_test = runpy.run_path(str(ROOT / "scripts/tests/test_hub_focus_perf_runner.py"))[
            "HubFocusPerformanceRunnerTests"]()
        fixture, _ = fixture_test.write_artifacts(fixture_dir, profile="github-hosted")
        self.env["FAKE_PERF_FIXTURE"] = str(fixture)

    def run_runner(self, *args, **environment):
        return subprocess.run(["bash", str(RUNNER), *args], cwd=ROOT,
                              env=dict(self.env, **environment), input="", text=True,
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=20)

    def xcode_calls(self):
        return [json.loads(line) for line in self.calls.read_text().splitlines()] if self.calls.exists() else []

    def xcode_test_run_calls(self):
        return [call for call in self.xcode_calls() if "test-without-building" in call["args"]]

    def display_wakes(self):
        wakes = Path(self.env["FAKE_WAKES"])
        return [json.loads(line) for line in wakes.read_text().splitlines()] if wakes.exists() else []



class DesktopTestRunnerTests(RunnerFixture):
    def test_default_push_never_enables_ui_even_with_leaked_flags(self):
        result = self.run_runner(PICKY_PRE_PUSH_UI_EFFECT_TESTS="1", PICKY_UI_TEST_SESSION="isolated",
                                 TEST_RUNNER_PICKY_PRE_PUSH_UI_EFFECT_TESTS="1",
                                 TEST_RUNNER_PICKY_UI_TEST_SESSION="isolated",
                                 TEST_RUNNER_PICKY_HUB_FOCUS_PERF_PROFILE="github-hosted",
                                 GITHUB_ACTIONS="true", RUNNER_ENVIRONMENT="github-hosted")
        self.assertEqual(result.returncode, 0, result.stdout)
        tests = [call for call in self.xcode_calls() if "test" in call["args"]]
        self.assertEqual(len(tests), 1)
        self.assertEqual(tests[0]["environment"]["TEST_RUNNER_PICKY_PRE_PUSH_UI_EFFECT_TESTS"], "0")
        self.assertEqual(tests[0]["environment"]["TEST_RUNNER_PICKY_UI_TEST_SESSION"], "")
        self.assertEqual(tests[0]["environment"]["TEST_RUNNER_PICKY_HUB_FOCUS_PERF_PROFILE"], "")
        self.assertEqual(tests[0]["environment"]["PICKY_PRE_PUSH_UI_EFFECT_TESTS"], "0")
        self.assertFalse(any(arg.startswith("-only-testing:") for arg in tests[0]["args"]))

    def test_intrusive_modes_refuse_local_and_self_hosted_before_xcode(self):
        for mode in ("--ui-effects", "--hub-focus-perf", "--hub-focus-perf-calibrate"):
            for runner in ("", "self-hosted"):
                with self.subTest(mode=mode, runner=runner):
                    result = self.run_runner(mode, CI="true", GITHUB_ACTIONS="true", RUNNER_ENVIRONMENT=runner)
                    self.assertEqual(result.returncode, 78, result.stdout)
        self.assertEqual(self.xcode_calls(), [])

    def test_isolated_mode_executes_every_ui_contract_in_its_own_host(self):
        result = self.run_runner("--ui-effects", GITHUB_ACTIONS="true", RUNNER_ENVIRONMENT="github-hosted")
        self.assertEqual(result.returncode, 0, result.stdout)
        # Compile exactly once, first; every contract then launches its own host
        # without rebuilding, and nothing falls back to a building `test` action.
        all_calls = self.xcode_calls()
        self.assertIn("build-for-testing", all_calls[0]["args"])
        self.assertEqual(sum("build-for-testing" in call["args"] for call in all_calls), 1)
        self.assertFalse(any("test" in call["args"] for call in all_calls))
        calls = self.xcode_test_run_calls()
        self.assertEqual(len(calls), len(all_calls) - 1)
        expected_suites = {
            "PickyHUDUnreadFocusRoutingTests": 1,
            "PickyHubFocusPerformanceTests": 1, "PickyHubNativeFocusTests": 1,
            "PickyHubWindowLifecycleTests": 1, "PickyIMETextViewTests": 1,
            "PickyInstantPopoverTests": 2, "PickySecureSurfaceWindowCoordinatorTests": 1,
        }
        actual = {}
        for call in calls:
            selections = [arg for arg in call["args"] if arg.startswith("-only-testing:")]
            self.assertEqual(len(selections), 1)
            suite = selections[0].split("/")[1]
            actual[suite] = actual.get(suite, 0) + 1
            self.assertEqual(call["environment"]["TEST_RUNNER_PICKY_PRE_PUSH_UI_EFFECT_TESTS"], "1")
            self.assertEqual(call["environment"]["TEST_RUNNER_PICKY_UI_TEST_SESSION"], "isolated")
            self.assertEqual(call["environment"]["TEST_RUNNER_PICKY_HUB_FOCUS_PERF_PROFILE"], "github-hosted")
        self.assertEqual(actual, expected_suites)

    def test_current_policy_discovers_contracts_from_a_separate_source_checkout(self):
        source = self.directory / "historical-source"
        tests = source / "PickyTests"
        tests.mkdir(parents=True)
        subprocess.run(["git", "init", "-q", str(source)], check=True)
        for suite, method in (
            ("PickyHubFocusPerformanceTests", "productionHubFocusTransitionsMeetTheLocalLatencyBudget"),
            ("HistoricalWindowTests", "windowContract"),
        ):
            (tests / f"{suite}.swift").write_text(
                f"struct {suite} {{\n"
                "@Test(.enabled(if: PickyRuntimeEnvironment.runsPrePushUIEffectTests))\n"
                f"func {method}() {{}}\n}}\n")
        result = subprocess.run(["bash", str(RUNNER), "--ui-effects"], cwd=source,
                                env=dict(self.env, GITHUB_ACTIONS="true", RUNNER_ENVIRONMENT="github-hosted"),
                                input="", text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=20)
        self.assertEqual(result.returncode, 0, result.stdout)
        calls = self.xcode_test_run_calls()
        self.assertEqual(len(calls), 2)
        self.assertTrue(any("-only-testing:PickyTests/HistoricalWindowTests/windowContract()" in call["args"]
                            for call in calls))

    def test_sleeping_displays_are_woken_for_the_swift_suite_and_awake_ones_are_left_alone(self):
        awake = self.run_runner("--swift-tests")
        self.assertEqual(awake.returncode, 0, awake.stdout)
        self.assertEqual(self.display_wakes(), [])

        asleep = self.run_runner("--swift-tests", FAKE_DISPLAYS_ASLEEP="1")
        self.assertEqual(asleep.returncode, 0, asleep.stdout)
        wakes = self.display_wakes()
        self.assertEqual(len(wakes), 1)
        # Wake them (-u) and keep them awake until the suite ends (-d).
        self.assertEqual(sorted(wakes[0]["flags"]), ["-d", "-u"])
        self.assertIn("xcodebuild", wakes[0]["command"])
        self.assertEqual(sum("test" in call["args"] for call in self.xcode_calls()), 2)

    def test_xcode_failure_is_not_masked_by_tee_or_log_validation(self):
        result = self.run_runner("--swift-tests", FAKE_XCODE_FAILURE="65")
        self.assertEqual(result.returncode, 65, result.stdout)
        self.assertNotIn("checks passed", result.stdout)

    def test_zero_selected_ui_tests_fail_even_when_xcode_succeeds(self):
        result = self.run_runner("--ui-effects", GITHUB_ACTIONS="true", RUNNER_ENVIRONMENT="github-hosted",
                                 FAKE_EMPTY_RUN="1")
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertEqual(len(self.xcode_test_run_calls()), 1)

    def start_runner(self, *args, own_group=False, **environment):
        process = subprocess.Popen(["bash", str(RUNNER), *args], cwd=ROOT, env=dict(self.env, **environment),
                                   stdin=subprocess.DEVNULL, text=True, stdout=subprocess.PIPE,
                                   stderr=subprocess.STDOUT, start_new_session=own_group)
        self.addCleanup(process.stdout.close)
        self.addCleanup(process.wait)
        self.addCleanup(process.kill)
        return process

    def timeline(self):
        path = Path(f"{self.calls}.timeline")
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def wait_for(self, condition):
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            if value := condition():
                return value
            time.sleep(0.05)
        self.fail("condition was not met in time")

    def test_parallel_pushes_build_and_test_one_after_the_other(self):
        runs = [self.start_runner(FAKE_RUN=name, FAKE_XCODE_SECONDS="0.5") for name in ("a", "b")]
        outputs = [run.communicate(timeout=30)[0] for run in runs]
        self.assertEqual([run.returncode for run in runs], [0, 0], outputs)
        events = [(entry["run"], entry["event"]) for entry in self.timeline()]
        first = events[0][0]
        second = "b" if first == "a" else "a"
        # Each push builds and then tests; the other one enters only after both.
        one_push = ["start", "end", "start", "end"]
        self.assertEqual(events, [(first, event) for event in one_push] + [(second, event) for event in one_push])

    def test_killing_the_holding_push_stops_its_build_and_lets_the_next_one_in(self):
        for number in (signal.SIGKILL, signal.SIGTERM):
            with self.subTest(signal=number.name):
                Path(f"{self.calls}.timeline").unlink(missing_ok=True)
                holder = self.start_runner("--swift-tests", FAKE_RUN="holder", FAKE_XCODE_SECONDS="60")
                build = self.wait_for(self.timeline)[0]["pid"]
                waiter = self.start_runner("--swift-tests", FAKE_RUN="waiter", FAKE_XCODE_SECONDS="0")
                lines = []
                self.wait_for(lambda: lines.append(waiter.stdout.readline()) or "Holder: /" in lines[-1])
                self.assertIn(f"{ROOT} (PID {holder.pid})", lines[-1])
                holder.send_signal(number)
                holder.wait(timeout=10)
                output = waiter.communicate(timeout=20)[0]
                self.assertEqual(waiter.returncode, 0, output)
                with self.assertRaises(ProcessLookupError):
                    os.kill(build, 0)
                self.assertEqual([(entry["run"], entry["event"]) for entry in self.timeline()],
                                 [("holder", "start"), ("waiter", "start"), ("waiter", "end")])

    def test_a_signal_to_the_whole_group_keeps_the_lock_until_the_build_has_ended(self):
        # A closed terminal: every process of the push gets SIGTERM at once. The script's shells end at
        # once; the build needs longer and must still own the path until it is gone.
        holder = self.start_runner("--swift-tests", own_group=True, FAKE_RUN="holder", FAKE_XCODE_SECONDS="60",
                                   FAKE_SLOW_TO_STOP="1")
        build = self.wait_for(self.timeline)[0]["pid"]
        waiter = self.start_runner("--swift-tests", FAKE_RUN="waiter", FAKE_XCODE_SECONDS="0")
        self.wait_for(lambda: "Holder: /" in waiter.stdout.readline())
        os.killpg(holder.pid, signal.SIGTERM)
        self.wait_for(lambda: any(entry["run"] == "waiter" for entry in self.timeline()))
        with self.assertRaises(ProcessLookupError):
            os.kill(build, 0)
        self.assertEqual(waiter.wait(timeout=20), 0)

    def test_a_failing_guard_does_not_wait_for_another_build(self):
        self.start_runner("--swift-tests", FAKE_RUN="holder", FAKE_XCODE_SECONDS="60")
        self.wait_for(self.timeline)
        result = self.run_runner(FAKE_FAILING_COMMAND="node")
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertNotIn("Waiting for another Xcode run", result.stdout)

    def test_guards_agentd_and_web_checks_need_no_xcode(self):
        for mode in ("--guards", "--agentd-checks", "--web-checks"):
            with self.subTest(mode=mode):
                result = self.run_runner(mode, PICKY_DEVELOPER_DIR=str(self.directory / "missing"))
                self.assertEqual(result.returncode, 0, result.stdout)
        self.assertEqual(self.xcode_calls(), [])

    def test_locked_section_cannot_be_started_without_the_lock(self):
        result = self.run_runner("--locked-swift-test", PICKY_DERIVED_DATA_LOCK_HELD="")
        self.assertEqual(result.returncode, 64, result.stdout)
        self.assertEqual(self.xcode_calls(), [])

    def test_log_validator_rejects_a_skipped_or_different_contract(self):
        for log in ("Executed 0 tests. TEST SUCCEEDED", "✔ Test wanted() skipped",
                    "✔ Test other() passed\n✔ Suite Example passed\n✔ Test run with 1 test passed"):
            with self.assertRaises(ValueError):
                LOG_VALIDATOR("Example/wanted()", log)


    def test_log_validator_accepts_both_swift_testing_run_summaries(self):
        contract = "✔ Test wanted() passed after 1.7 seconds.\n✔ Suite Example passed after 1.7 seconds.\n"
        for summary in ("✔ Test run with 1 test passed after 1.7 seconds.",
                        "✔ Test run with 1 test in 1 suite passed after 1.7 seconds."):
            LOG_VALIDATOR("Example/wanted()", contract + summary)
        with self.assertRaises(ValueError):
            LOG_VALIDATOR("Example/wanted()", contract + "✔ Test run with 2 tests in 1 suite passed after 1.7 seconds.")


if __name__ == "__main__":
    unittest.main()
