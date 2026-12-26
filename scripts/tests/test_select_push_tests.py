"""A push runs the tests its commits affect, says what it left to GitHub, and never calls an empty run a pass.

Everything is real except `node` (which would follow agentd imports with vitest; here it answers from a list) and,
in the runner tests, the tools the runner starts. The repository is a small one made for the test.
"""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_desktop_test_runner as runner_tests  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
SELECT = ROOT / "scripts/select-push-tests.py"
RUNNER = ROOT / "scripts/pre-push-checks.sh"
ZEROS = "0" * 40

FILES = {
    # agentd: one area with a unit test and a process test, another area's process test, and the daemon's core.
    "agentd/src/host/a.ts": "export const a = 1;\n",
    "agentd/src/host/a.test.ts": 'import { a } from "./a.js";\n',
    "agentd/src/host/a-e2e.test.ts": "// starts a real Host\n",
    "agentd/src/gateway/g.ts": "export const g = 1;\n",
    "agentd/src/gateway/g-e2e.test.ts": "// starts a real gateway\n",
    "agentd/src/server.ts": "export const server = 1;\n",
    "agentd/src/server.test.ts": 'import { server } from "./server.js";\n',
    "agentd/src/domain/meetings.test.ts": 'const fixture = join(root, "contracts", "meetings", "notes.json");\n',
    "agentd/src/domain/catalog.test.ts": 'const catalog = "Picky/Resources/Localizable.xcstrings";\n',
    "agentd/package.json": "{}\n",
    "contracts/meetings/notes.json": "{}\n",
    "contracts/voice/turn.json": "{}\n",
    # Swift: two app types, a helper, and the suites that name them.
    "Picky/Foo.swift": "struct PickyFoo {\n    let value = 1\n}\n",
    "Picky/Bar.swift": "final class PickyBar {\n}\n\nextension PickyFoo {\n    var doubled: Int { value * 2 }\n}\n\nextension String {\n    var shout: String { uppercased() }\n}\n",
    "Picky/Resources/Localizable.xcstrings": json.dumps({"strings": {"hub.title": {"ko": "허브"}, "hub.other": {"ko": "기타"}}}),
    "Picky.xcodeproj/project.pbxproj": "// project\n",
    "PickyTests/PickyFooTests.swift": "import Testing\n\n@Suite\nstruct PickyFooTests {\n    @Test func value() { #expect(PickyFoo().value == 1) }\n}\n",
    "PickyTests/PickyBarTests.swift": "import Testing\n\nstruct PickyBarTests {\n    @Test func bar() { _ = PickyBar(); _ = FooFixture() }\n}\n",
    "PickyTests/PickyCopyTests.swift": 'import Testing\n\nstruct PickyCopyTests {\n    @Test func title() { #expect(L10n.t("hub.title") == "허브") }\n}\n',
    "PickyTests/PickyVoiceContractTests.swift": 'import Testing\n\nstruct PickyVoiceContractTests {\n    @Test func turn() { load("contracts/voice/turn.json") }\n}\n',
    "PickyTests/PickyHubRenderGalleryTests.swift": "import Testing\n\nstruct PickyHubRenderGalleryTests {\n    @Test func gallery() { _ = PickyFoo() }\n}\n",
    "PickyTests/PickyRemoteGatewayIntegrationTests.swift": "import Testing\n\nstruct PickyRemoteGatewayIntegrationTests {\n    @Test func startsTheBuiltGateway() {}\n}\n",
    "PickyTests/Support.swift": "struct FooFixture {\n}\n",
    "docs/note.md": "note\n",
    "pnpm-lock.yaml": "lock\n",
    # What the runner itself starts from the checkout under test.
    "scripts/check-localizations.sh": "#!/bin/sh\nexit 0\n",
    "scripts/check-agentd-lint-snapshot.sh": "#!/bin/sh\nexit 0\n",
}


class PushRepository:
    """A repository whose `origin/main` is its first commit. `change` commits on top and answers git's pre-push line."""

    def __init__(self, directory: Path):
        self.root = directory
        for path, text in FILES.items():
            self.write(path, text)
        for script in ("scripts/check-localizations.sh", "scripts/check-agentd-lint-snapshot.sh"):
            (self.root / script).chmod(0o755)
        self.git("init", "-q")
        self.base = self.commit("base")
        self.git("update-ref", "refs/remotes/origin/main", self.base)

    def git(self, *arguments):
        environment = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
        return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false",
                               *arguments], cwd=self.root, env=environment, check=True, capture_output=True, text=True).stdout.strip()

    def write(self, path, text):
        (self.root / path).parent.mkdir(parents=True, exist_ok=True)
        (self.root / path).write_text(text)

    def commit(self, message):
        self.git("add", "-A")
        self.git("commit", "-q", "--allow-empty", "-m", message)
        return self.git("rev-parse", "HEAD")

    def change(self, changes, remote=ZEROS):
        """Commits `changes` ({path: new text, or None to append a line}); returns the line for a new branch by default."""
        for path, text in changes.items():
            self.write(path, (self.root / path).read_text() + "// changed\n" if text is None else text)
        return f"refs/heads/topic {self.commit('change')} refs/heads/topic {remote}\n"


class SelectionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        directory = Path(self.temp.name).resolve()
        self.repository = PushRepository(directory / "repo")
        self.out = directory / "plan"
        self.refs = directory / "refs"
        bin_directory = directory / "bin"
        bin_directory.mkdir()
        # Stands in for `node scripts/related-tests.mjs`: the tests whose imports reach the changed files.
        node = bin_directory / "node"
        node.write_text('#!/bin/sh\nprintf "%s" "$FAKE_RELATED"\n')
        node.chmod(0o755)
        self.env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
        self.env["PATH"] = f"{bin_directory}:{os.environ['PATH']}"

    def select(self, refs, related=()):
        self.refs.write_text(refs)
        result = subprocess.run([sys.executable, str(SELECT), "--root", str(self.repository.root), "--refs", str(self.refs),
                                 "--out", str(self.out)], env=dict(self.env, FAKE_RELATED="".join(f"{test}\n" for test in related)),
                                text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=60)
        self.status = result.returncode
        return result

    def plan(self, name):
        return (self.out / name).read_text().split("\n")[:-1]

    def summary(self):
        return (self.out / "summary.txt").read_text()

    def test_agentd_tests_follow_imports_changed_tests_and_the_folder_of_process_tests(self):
        refs = self.repository.change({"agentd/src/host/a.ts": None, "agentd/src/domain/meetings.test.ts": None})
        self.select(refs, related=["src/host/a.test.ts"])
        self.assertEqual(self.plan("agentd-parallel.txt"), ["src/domain/meetings.test.ts", "src/host/a.test.ts"])
        # The Host's process test shares the changed folder; the gateway's does not, and the summary says so.
        self.assertEqual(self.plan("agentd-isolated.txt"), ["src/host/a-e2e.test.ts"])
        self.assertEqual(self.plan("agentd-serial.txt"), [])
        self.assertIn("1 of 2 tests that start real processes", self.summary())

    def test_a_file_every_daemon_loads_runs_every_process_test_and_keeps_the_server_suite_alone(self):
        self.select(self.repository.change({"agentd/src/server.ts": None}), related=["src/server.test.ts"])
        self.assertEqual(self.plan("agentd-isolated.txt"), ["src/gateway/g-e2e.test.ts", "src/host/a-e2e.test.ts"])
        self.assertEqual(self.plan("agentd-serial.txt"), ["src/server.test.ts"])
        self.assertEqual(self.plan("agentd-parallel.txt"), [])

    def test_a_contract_runs_the_tests_that_read_it_on_both_sides(self):
        self.select(self.repository.change({"contracts/meetings/notes.json": '{"a": 1}\n', "contracts/voice/turn.json": '{"a": 1}\n'}))
        self.assertEqual(self.plan("agentd-parallel.txt"), ["src/domain/meetings.test.ts"])
        self.assertEqual(self.plan("swift-suites.txt"), ["PickyVoiceContractTests"])
        self.assertEqual(self.plan("swift-action"), ["test"])

    def test_changed_gateway_code_runs_the_swift_suite_that_starts_the_built_gateway(self):
        # No Swift file changed. The suite launches agentd's gateway as the app does, so it is chosen across the languages.
        self.select(self.repository.change({"agentd/src/gateway/g.ts": None}))
        self.assertEqual(self.plan("swift-suites.txt"), ["PickyRemoteGatewayIntegrationTests"])
        self.assertEqual(self.plan("swift-action"), ["test"])
        self.assertTrue((self.out / "needs-gateway-build").exists())

        base = self.repository.git("rev-parse", "HEAD")
        self.select(self.repository.change({"agentd/src/host/a.ts": None}, remote=base))
        self.assertEqual(self.plan("swift-action"), ["none"])
        self.assertFalse((self.out / "needs-gateway-build").exists())

    def test_swift_suites_follow_the_types_a_changed_file_declares_or_extends(self):
        cases = {
            "a declared type": ({"Picky/Foo.swift": None}, ["PickyFooTests"]),
            # Bar.swift also extends PickyFoo. Its extension of String, which is not ours, chooses nothing.
            "an extended project type": ({"Picky/Bar.swift": None}, ["PickyBarTests", "PickyFooTests"]),
            "a helper of the tests": ({"PickyTests/Support.swift": None}, ["PickyBarTests"]),
            "a suite itself": ({"PickyTests/PickyCopyTests.swift": None}, ["PickyCopyTests"]),
        }
        for name, (changes, suites) in cases.items():
            with self.subTest(name):
                repository = self.repository
                base = repository.git("rev-parse", "HEAD")
                self.select(repository.change(changes, remote=base))
                self.assertEqual(self.plan("swift-suites.txt"), suites)

    def test_the_render_gallery_never_runs_on_a_push_and_the_summary_says_so(self):
        self.select(self.repository.change({"Picky/Foo.swift": None}))
        self.assertNotIn("PickyHubRenderGalleryTests", self.plan("swift-suites.txt"))
        self.assertIn("PickyHubRenderGalleryTests would be chosen", self.summary())

    def test_a_changed_string_runs_the_suites_that_name_its_key(self):
        catalog = {"strings": {"hub.title": {"ko": "모음"}, "hub.other": {"ko": "기타"}}}
        self.select(self.repository.change({"Picky/Resources/Localizable.xcstrings": json.dumps(catalog)}))
        self.assertEqual(self.plan("swift-suites.txt"), ["PickyCopyTests"])
        # The agentd test names the catalog file itself.
        self.assertEqual(self.plan("agentd-parallel.txt"), ["src/domain/catalog.test.ts"])

    def test_a_file_is_followed_by_name_only_where_a_test_spells_out_its_folder_too(self):
        # prompt.test.ts is about an AGENTS.md the product writes; only docs.test.ts reads this repository's file.
        self.repository.write("agentd/src/domain/prompt.test.ts", 'expect(seeded).toContain("release.md");\n')
        self.repository.write("agentd/src/domain/docs.test.ts", 'const runbook = read("runbook/release.md");\n')
        self.repository.write("runbook/release.md", "steps\n")
        base = self.repository.commit("more tests")
        self.select(self.repository.change({"runbook/release.md": None}, remote=base))
        self.assertEqual(self.plan("agentd-parallel.txt"), ["src/domain/docs.test.ts"])

    def test_a_change_no_rule_can_follow_is_reported_not_passed_over(self):
        self.select(self.repository.change({"pnpm-lock.yaml": "new lock\n", "Picky.xcodeproj/project.pbxproj": "// changed\n"}))
        summary = self.summary()
        self.assertIn("No test can be chosen for dependencies (pnpm-lock.yaml)", summary)
        self.assertIn("No test can be chosen for Xcode project or Swift packages", summary)
        # The project still has to build, and nothing claims that tests ran.
        self.assertEqual(self.plan("swift-action"), ["build"])
        self.assertIn("No agentd or Swift test runs for this push. That is not a pass", summary)

    def test_a_push_without_code_runs_no_test_and_says_so(self):
        for name, refs in {"docs only": self.repository.change({"docs/note.md": None}),
                           "a tag on a commit of main": f"refs/tags/1.0.0 {self.repository.base} refs/tags/1.0.0 {ZEROS}\n"}.items():
            with self.subTest(name):
                self.select(refs)
                self.assertEqual(self.status, 0)
                self.assertEqual(self.plan("swift-action"), ["none"])
                self.assertEqual(self.plan("agentd-parallel.txt") + self.plan("agentd-isolated.txt"), [])
                self.assertIn("No agentd or Swift test runs for this push", self.summary())

    def test_a_later_push_of_the_branch_counts_only_what_is_new(self):
        first = self.repository.change({"Picky/Foo.swift": None})
        pushed = first.split()[1]
        self.select(self.repository.change({"agentd/src/gateway/g.ts": None}, remote=pushed))
        self.assertEqual(self.plan("swift-action"), ["none"])
        self.assertEqual(self.plan("agentd-isolated.txt"), ["src/gateway/g-e2e.test.ts"])

    def test_an_unknown_range_asks_for_everything(self):
        head = self.repository.git("rev-parse", "HEAD")
        self.repository.git("update-ref", "-d", "refs/remotes/origin/main")
        for name, refs in {"nothing from git": "", "a new branch with no main to compare with": f"refs/heads/topic {head} refs/heads/topic {ZEROS}\n",
                           "a line that is not git's": "garbage\n"}.items():
            with self.subTest(name):
                self.select(refs)
                self.assertEqual(self.status, 3)


class PushRunnerTests(runner_tests.RunnerFixture):
    """`pre-push-checks.sh` as the hook runs it: git's lines on stdin, in a checkout with outgoing commits."""

    def setUp(self):
        super().setUp()
        self.repository = PushRepository(self.directory / "repo")
        self.env = {key: value for key, value in self.env.items() if not key.startswith("GIT_")}
        # The fixture's Xcode folder is not a real one, and on a Mac git is started through DEVELOPER_DIR.
        git = self.bin / "git"
        git.write_text(f'#!/bin/sh\nunset DEVELOPER_DIR\nexec "{shutil.which("git")}" "$@"\n')
        git.chmod(0o755)

    def push(self, refs, **environment):
        return subprocess.run(["bash", str(RUNNER)], cwd=self.repository.root, env=dict(self.env, **environment), input=refs,
                              text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=60)

    def tool_calls(self, tool):
        log = Path(f"{self.calls}.tools")
        return [line for line in log.read_text().splitlines() if line.startswith(f"{tool} ")] if log.exists() else []

    def swift_selections(self):
        return [[argument for argument in call["args"] if argument.startswith(("-only-testing:", "-skip-testing:"))]
                for call in self.xcode_calls() if "test" in call["args"]]

    def test_a_push_runs_the_chosen_suites_and_test_files_and_not_the_rest(self):
        result = self.push(self.repository.change({"Picky/Foo.swift": None, "agentd/src/host/a.test.ts": None}))
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertEqual(self.swift_selections(), [["-only-testing:PickyTests/PickyFooTests"]])
        vitest = [call for call in self.tool_calls("pnpm") if "vitest run" in call]
        self.assertEqual(vitest, ["pnpm --dir agentd exec vitest run src/host/a.test.ts"])
        self.assertNotIn("pnpm --dir agentd run test:ci", self.tool_calls("pnpm"))
        self.assertIn("Swift: 1 suites", result.stdout)
        # The guards and the typecheck are not narrowed.
        self.assertIn("▶ release helper tests", result.stdout)
        self.assertIn("pnpm --dir agentd run typecheck", self.tool_calls("pnpm"))

    def test_a_push_that_affects_no_test_builds_nothing_and_does_not_claim_the_tests_passed(self):
        result = self.push(self.repository.change({"docs/note.md": None}))
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertEqual(self.xcode_calls(), [])
        self.assertIn("No agentd or Swift test runs for this push. That is not a pass", result.stdout)
        self.assertNotIn("every local check passed", result.stdout)

    def test_a_swift_change_without_a_suite_still_compiles_the_suites(self):
        result = self.push(self.repository.change({"Picky.xcodeproj/project.pbxproj": "// changed\n"}))
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertEqual([call["args"][-1] for call in self.xcode_calls()], ["build-for-testing"])

    def test_everything_runs_when_asked_for_or_when_git_names_no_range(self):
        refs = self.repository.change({"docs/note.md": None})
        for name, (given, environment) in {"PICKY_PRE_PUSH_FULL=1": (refs, {"PICKY_PRE_PUSH_FULL": "1"}), "run by hand": ("", {})}.items():
            with self.subTest(name):
                Path(self.calls).unlink(missing_ok=True)
                Path(f"{self.calls}.tools").unlink(missing_ok=True)
                result = self.push(given, **environment)
                self.assertEqual(result.returncode, 0, result.stdout)
                self.assertEqual(self.swift_selections(), [["-skip-testing:PickyTests/PickyHubFocusPerformanceTests"]])
                self.assertIn("pnpm --dir agentd run test:ci", self.tool_calls("pnpm"))

    def test_a_push_whose_tests_cannot_be_chosen_stops_and_names_the_way_to_run_everything(self):
        result = self.push(self.repository.change({"agentd/src/host/a.ts": None}), FAKE_FAILING_ARGUMENT="related-tests.mjs")
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("PICKY_PRE_PUSH_FULL=1", result.stdout)
        self.assertEqual(self.xcode_calls(), [])

    def test_chosen_suites_that_run_no_test_fail_the_push(self):
        result = self.push(self.repository.change({"Picky/Foo.swift": None}), FAKE_EMPTY_RUN="1")
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("ran no test", result.stdout)


if __name__ == "__main__":
    unittest.main()
