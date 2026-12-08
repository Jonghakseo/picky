import importlib.util
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT_PATH = REPO_ROOT / "scripts" / "lint-ui-design-tokens.py"
spec = importlib.util.spec_from_file_location("lint_ui_design_tokens", SCRIPT_PATH)
lint_ui_design_tokens = importlib.util.module_from_spec(spec)
assert spec.loader is not None
sys.modules[spec.name] = lint_ui_design_tokens
spec.loader.exec_module(lint_ui_design_tokens)

FIXTURE_ROOT = Path(__file__).parent / "fixtures" / "ui-design-tokens"


class UIDesignTokenLintTests(unittest.TestCase):
    def copy_fixture(self, fixture_name: str, destination: Path, relative_path: str = "Picky/HUD/Example.swift") -> Path:
        target = destination / relative_path
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(FIXTURE_ROOT / fixture_name, target)
        return target

    def commit_current_tree(self, root: Path) -> str:
        def git(*arguments: str) -> str:
            result = subprocess.run(
                ["git", "-C", str(root), "-c", "commit.gpgsign=false", *arguments],
                check=True,
                capture_output=True,
                text=True,
            )
            return result.stdout.strip()

        git("init", "--quiet")
        git("config", "user.email", "picky-tests@example.invalid")
        git("config", "user.name", "Picky Tests")
        git("add", ".")
        git("commit", "--quiet", "--allow-empty", "-m", "baseline fixture")
        return git("rev-parse", "HEAD")

    def baseline_for(self, root: Path) -> Path:
        baseline = root / "baseline.json"
        baseline_commit = self.commit_current_tree(root)
        lint_ui_design_tokens.write_baseline(root, baseline, baseline_commit, scan_roots=("Picky/HUD",))
        return baseline

    def empty_baseline_for(self, root: Path) -> Path:
        baseline = root / "baseline.json"
        baseline_commit = self.commit_current_tree(root)
        lint_ui_design_tokens.write_baseline(root, baseline, baseline_commit, scan_roots=())
        return baseline

    def test_legacy_entry_passes(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.copy_fixture("legacy.swift", root)
            baseline = self.baseline_for(root)

            self.assertEqual(lint_ui_design_tokens.lint(root, baseline, scan_roots=("Picky/HUD",)), [])

    def test_new_raw_value_fails_with_category_and_suggestion(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.copy_fixture("legacy.swift", root)
            baseline = self.baseline_for(root)
            self.copy_fixture("new-raw.swift", root)

            failures = lint_ui_design_tokens.lint(root, baseline, scan_roots=("Picky/HUD",))

            self.assertEqual(len(failures), 1)
            self.assertIn("new raw padding", failures[0])
            self.assertIn("DS.Spacing.space1...space8", failures[0])

    def test_duplicate_occurrences_are_counted_by_ordinal(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.copy_fixture("duplicate.swift", root)
            baseline = self.baseline_for(root)
            target = root / "Picky" / "HUD" / "Example.swift"
            target.write_text(target.read_text(encoding="utf-8") + "\nText(\"third\").padding(4)\n", encoding="utf-8")

            document = json.loads(baseline.read_text(encoding="utf-8"))
            self.assertEqual([entry["ordinal"] for entry in document["entries"]], [1, 2])
            self.assertEqual(len(lint_ui_design_tokens.lint(root, baseline, scan_roots=("Picky/HUD",))), 1)

    def test_moved_legacy_lines_pass(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.copy_fixture("legacy.swift", root)
            baseline = self.baseline_for(root)
            target = root / "Picky" / "HUD" / "Example.swift"
            target.write_text("\n\n" + target.read_text(encoding="utf-8"), encoding="utf-8")

            self.assertEqual(lint_ui_design_tokens.lint(root, baseline, scan_roots=("Picky/HUD",)), [])

    def test_changed_raw_value_fails(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.copy_fixture("legacy.swift", root)
            baseline = self.baseline_for(root)
            self.copy_fixture("changed.swift", root)

            failures = lint_ui_design_tokens.lint(root, baseline, scan_roots=("Picky/HUD",))

            self.assertEqual(len(failures), 1)
            self.assertIn("new raw cornerRadius", failures[0])

    def test_valid_component_exception_passes(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.copy_fixture("valid-exception.swift", root)
            baseline = self.baseline_for(root)
            self.copy_fixture("valid-exception.swift", root)
            target = root / "Picky" / "HUD" / "Example.swift"
            target.write_text(target.read_text(encoding="utf-8").replace(".padding(4)", ".padding(5)"), encoding="utf-8")

            self.assertEqual(lint_ui_design_tokens.lint(root, baseline, scan_roots=("Picky/HUD",)), [])

    def test_empty_or_generic_exception_reason_fails(self):
        for fixture_name in ("empty-exception.swift", "generic-exception.swift"):
            with self.subTest(fixture_name=fixture_name), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                self.copy_fixture(fixture_name, root)
                baseline = self.empty_baseline_for(root)

                failures = lint_ui_design_tokens.lint(root, baseline, scan_roots=("Picky/HUD",))

                self.assertEqual(len(failures), 1)
                self.assertIn("invalid design-token-exception: reason", failures[0])

    def test_files_mode_checks_a_mockup_outside_the_scan_roots_without_a_baseline(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            mockup = root / ".agents" / "mockup" / "Proposal.swift"
            mockup.parent.mkdir(parents=True)
            mockup.write_text(
                "Text(\"a\").padding(.top, 51)\n"
                "Text(\"b\").padding(DS.Spacing.space2)\n"
                "Text(\"c\").padding(24) // design-token-exception: gallery canvas margin around the scene\n"
            )

            failures = lint_ui_design_tokens.lint_files(root, [mockup])

            self.assertEqual(len(failures), 1)
            self.assertIn(".agents/mockup/Proposal.swift:1: raw padding", failures[0])

    def test_semantic_token_usage_passes(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.copy_fixture("semantic.swift", root)
            baseline = self.empty_baseline_for(root)

            self.assertEqual(lint_ui_design_tokens.lint(root, baseline, scan_roots=("Picky/HUD",)), [])

    def test_write_baseline_reads_declared_commit_not_current_raw_values(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.copy_fixture("legacy.swift", root)
            baseline = self.baseline_for(root)
            original_document = json.loads(baseline.read_text(encoding="utf-8"))
            baseline_commit = original_document["baselineCommit"]
            self.copy_fixture("new-raw.swift", root)

            lint_ui_design_tokens.write_baseline(root, baseline, baseline_commit, scan_roots=("Picky/HUD",))

            document = json.loads(baseline.read_text(encoding="utf-8"))
            self.assertEqual(document["entries"], original_document["entries"])
            self.assertEqual(len(lint_ui_design_tokens.lint(root, baseline, scan_roots=("Picky/HUD",))), 1)

    def test_verify_baseline_rejects_modified_document(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.copy_fixture("legacy.swift", root)
            baseline = self.baseline_for(root)
            document = json.loads(baseline.read_text(encoding="utf-8"))
            document["entries"] = []
            baseline.write_text(json.dumps(document), encoding="utf-8")

            with self.assertRaisesRegex(ValueError, "Baseline provenance mismatch"):
                lint_ui_design_tokens.verify_baseline(root, baseline, document["baselineCommit"])

    def test_write_baseline_rejects_missing_declared_commit(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.copy_fixture("legacy.swift", root)
            self.commit_current_tree(root)

            with self.assertRaisesRegex(ValueError, "Unable to resolve baseline commit"):
                lint_ui_design_tokens.write_baseline(root, root / "baseline.json", "does-not-exist", scan_roots=("Picky/HUD",))

    def test_moved_file_keeps_its_baseline_coverage_through_an_alias(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.copy_fixture("legacy.swift", root)
            baseline = self.baseline_for(root)
            moved = "Picky/HUD/Dock/Example.swift"
            (root / moved).parent.mkdir(parents=True, exist_ok=True)
            (root / "Picky" / "HUD" / "Example.swift").rename(root / moved)
            aliases = {moved: "Picky/HUD/Example.swift"}

            self.assertEqual(lint_ui_design_tokens.lint(root, baseline, ("Picky/HUD",), aliases), [])
            self.assertEqual(lint_ui_design_tokens.check_aliases(root, baseline, aliases), [])
            # Without the alias the same legacy values would be rejected as new,
            # which is what makes the alias load-bearing rather than cosmetic.
            self.assertNotEqual(lint_ui_design_tokens.lint(root, baseline, ("Picky/HUD",), {}), [])

    def test_aliases_never_reach_the_committed_baseline_document(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.copy_fixture("legacy.swift", root)
            baseline = self.baseline_for(root)
            commit = json.loads(baseline.read_text(encoding="utf-8"))["baselineCommit"]
            moved = "Picky/HUD/Dock/Example.swift"
            (root / moved).parent.mkdir(parents=True, exist_ok=True)
            (root / "Picky" / "HUD" / "Example.swift").rename(root / moved)

            lint_ui_design_tokens.verify_baseline(root, baseline, commit)

    def test_check_aliases_rejects_a_stale_entry(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.copy_fixture("legacy.swift", root)
            baseline = self.baseline_for(root)

            missing_source = lint_ui_design_tokens.check_aliases(
                root, baseline, {"Picky/HUD/Dock/Gone.swift": "Picky/HUD/Example.swift"}
            )
            unknown_target = lint_ui_design_tokens.check_aliases(
                root, baseline, {"Picky/HUD/Example.swift": "Picky/HUD/NeverRecorded.swift"}
            )

            self.assertEqual(len(missing_source), 1)
            self.assertIn("no longer exists", missing_source[0])
            self.assertEqual(len(unknown_target), 1)
            self.assertIn("never recorded", unknown_target[0])

    def test_check_aliases_rejects_a_file_the_guard_no_longer_scans(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.copy_fixture("legacy.swift", root)
            baseline = self.baseline_for(root)
            moved = "Picky/Elsewhere/Example.swift"
            (root / moved).parent.mkdir(parents=True, exist_ok=True)
            (root / "Picky" / "HUD" / "Example.swift").rename(root / moved)
            aliases = {moved: "Picky/HUD/Example.swift"}

            # The file exists and the baseline knows its old path, so the two
            # original checks pass. What is gone is the guard's reach: nothing
            # under Picky/HUD is read any more, so the legacy values in the
            # moved file would never be reported again.
            self.assertEqual(lint_ui_design_tokens.lint(root, baseline, ("Picky/HUD",), aliases), [])

            failures = lint_ui_design_tokens.check_aliases(root, baseline, aliases, ("Picky/HUD",))

            self.assertEqual(len(failures), 1)
            self.assertIn("SCAN_ROOTS", failures[0])

    def test_repository_scan_roots_and_aliases_are_current(self):
        missing_roots = [root for root in lint_ui_design_tokens.SCAN_ROOTS if not (REPO_ROOT / root).exists()]

        self.assertEqual(missing_roots, [], "A scan root disappeared; moved UI files would silently leave the guard.")
        self.assertEqual(
            lint_ui_design_tokens.check_aliases(
                REPO_ROOT,
                REPO_ROOT / lint_ui_design_tokens.BASELINE_PATH,
                lint_ui_design_tokens.BASELINE_PATH_ALIASES,
            ),
            [],
        )


if __name__ == "__main__":
    unittest.main()
