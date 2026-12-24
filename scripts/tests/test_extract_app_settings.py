"""The guard that keeps agentd's app settings catalog equal to the Mac app's settings: scripts/extract-app-settings.mjs.

Each test runs the real script in a scratch copy of the repository layout, changes a Swift source the way a Mac change
would, and reads what the guard reports.
"""

import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT = "scripts/extract-app-settings.mjs"
FOLDER = "agentd/src/features/app-settings"
SETTINGS = "Picky/App/Settings/PickySettings.swift"


def swift_sources() -> list[str]:
    """Every Swift file the script names."""
    return sorted(set(re.findall(r'"(Picky/[\w/+-]+\.swift)"', (REPO_ROOT / SCRIPT).read_text())))


class ExtractAppSettingsTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        shutil.copytree(REPO_ROOT / "scripts/architecture-rules", self.root / "scripts/architecture-rules")
        shutil.copytree(REPO_ROOT / FOLDER, self.root / FOLDER)
        for relative in [SCRIPT, *swift_sources()]:
            target = self.root / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(REPO_ROOT / relative, target)

    def tearDown(self) -> None:
        self.temp.cleanup()

    def run_script(self, *arguments: str) -> subprocess.CompletedProcess:
        return subprocess.run(["node", str(self.root / SCRIPT), *arguments], cwd=self.root, capture_output=True, text=True, check=False)

    def edit(self, relative: str, old: str, new: str) -> None:
        path = self.root / relative
        text = path.read_text()
        self.assertIn(old, text)
        path.write_text(text.replace(old, new, 1))

    def catalog(self) -> str:
        return (self.root / FOLDER / "catalog.generated.ts").read_text()

    def test_the_committed_catalog_matches_the_swift_sources(self) -> None:
        result = self.run_script("--check")
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_a_changed_default_fails_the_check_and_the_run_it_names_brings_it_in(self) -> None:
        self.edit(SETTINGS, "            screenshotQuality: .onePointFive,", "            screenshotQuality: .double,")
        checked = self.run_script("--check")
        self.assertEqual(checked.returncode, 1)
        self.assertIn("node scripts/extract-app-settings.mjs", checked.stderr)
        self.assertEqual(self.run_script().returncode, 0)
        self.assertIn('screenshotQuality: "double"', self.catalog())
        self.assertEqual(self.run_script("--check").returncode, 0)

    def test_a_changed_cli_entry_or_enum_value_fails_the_check(self) -> None:
        self.edit("Picky/App/Settings/PickySettingsCLIExposure.swift", "Show or hide the Picky cursor.", "Show or hide the cursor.")
        self.assertEqual(self.run_script("--check").returncode, 1)
        self.edit("Picky/App/Settings/PickySettingsCLIExposure.swift", "Show or hide the cursor.", "Show or hide the Picky cursor.")
        self.edit("Picky/DeviceControl/PickyDeviceControlSettings.swift", "case fifteenMinutes = 15", "case fifteenMinutes = 20")
        self.assertEqual(self.run_script("--check").returncode, 1)

    def test_a_new_key_needs_an_owner_and_a_type_the_script_knows(self) -> None:
        self.edit(SETTINGS, "        case onboardingProgress\n    }", "        case onboardingProgress\n        case brandNew\n    }")
        self.edit(SETTINGS, "    var onboardingProgress: PickyOnboardingProgress\n", "    var onboardingProgress: PickyOnboardingProgress\n    var brandNew: PickyBrandNew\n")
        result = self.run_script()
        self.assertEqual(result.returncode, 1)
        self.assertIn("brandNew has no owner", result.stderr)
        self.assertIn("PickyBrandNew", result.stderr)

    def test_a_rule_written_by_hand_blocks_until_someone_accepts_the_new_swift(self) -> None:
        self.edit("Picky/App/Settings/PickyRemoteAccessSettings.swift", "portRange.contains(value) ? value : defaultPort", "min(value, 65535)")
        for arguments in (["--check"], []):
            result = self.run_script(*arguments)
            self.assertEqual(result.returncode, 1)
            self.assertIn("clampedPort", result.stderr)
            self.assertIn("shapes.ts", result.stderr)
        self.assertEqual(self.run_script("--accept-rules").returncode, 0)
        self.assertEqual(self.run_script("--check").returncode, 0)

    def test_a_comment_or_indentation_in_a_rule_changes_nothing(self) -> None:
        self.edit("Picky/App/Settings/PickyRemoteAccessSettings.swift", "        portRange.contains(value)", "          // Loopback only.\n          portRange.contains(value)")
        self.assertEqual(self.run_script("--check").returncode, 0)


if __name__ == "__main__":
    unittest.main()
