"""The phone web app's tokens.css guard: agentd/web/tools/extract-tokens.py.

Each test runs the real script in a scratch copy of the repository layout (the script, the three Swift
sources, and the committed tokens.css), changes a Swift source the way a Mac design change would, and
reads what the guard reports.
"""

import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT = "agentd/web/tools/extract-tokens.py"
TOKENS = "agentd/web/src/styles/tokens.css"
SOURCES = [
    "Picky/DesignSystem.swift",
    "Picky/Theme/PickyColorToken.swift",
    "Picky/HUD/PickyHUDTypography.swift",
]


class ExtractWebTokensTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        for relative in [SCRIPT, TOKENS, *SOURCES]:
            target = self.root / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(REPO_ROOT / relative, target)

    def tearDown(self) -> None:
        self.temp.cleanup()

    def run_script(self, *arguments: str) -> subprocess.CompletedProcess:
        return subprocess.run(
            [sys.executable, str(self.root / SCRIPT), *arguments],
            cwd=self.root,
            capture_output=True,
            text=True,
            check=False,
        )

    def edit(self, relative: str, old: str, new: str) -> None:
        path = self.root / relative
        text = path.read_text()
        self.assertIn(old, text)
        path.write_text(text.replace(old, new, 1))

    def test_committed_tokens_match_the_swift_sources(self) -> None:
        result = self.run_script("--check")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, "")

    def test_a_changed_swift_color_fails_the_check_and_names_the_fix(self) -> None:
        self.edit(
            "Picky/Theme/PickyColorToken.swift",
            '.init(.accentText, "accentText", .action, .fixed(light: "#1D4ED8", dark: "#60A5FA")',
            '.init(.accentText, "accentText", .action, .fixed(light: "#123456", dark: "#60A5FA")',
        )

        result = self.run_script("--check")

        self.assertEqual(result.returncode, 1)
        self.assertIn(f"Run: python3 {SCRIPT}", result.stderr)
        self.assertIn("+  --ds-color-accent-text: #123456;", result.stderr)
        # link follows accentText, and the user's link follows link.
        self.assertIn("+  --ds-color-link: #123456;", result.stderr)
        self.assertIn("+  --ds-color-user-bubble-link: #123456;", result.stderr)

    def test_regenerating_after_a_swift_change_makes_the_check_pass(self) -> None:
        self.edit("Picky/DesignSystem.swift", "static let space1: CGFloat = 4", "static let space1: CGFloat = 5")

        self.assertEqual(self.run_script().returncode, 0)

        self.assertEqual(self.run_script("--check").returncode, 0)
        self.assertIn("--ds-space-1: 5px;", (self.root / TOKENS).read_text())

    def test_a_token_without_a_css_value_fails_both_modes_and_leaves_the_file(self) -> None:
        self.edit(
            "Picky/DesignSystem.swift",
            "static let overlayCursorBlue",
            "static var mystery: Color { Color(nsColor: .systemRed) }\n        static let overlayCursorBlue",
        )
        before = (self.root / TOKENS).read_text()

        for arguments in [(), ("--check",)]:
            result = self.run_script(*arguments)
            self.assertEqual(result.returncode, 1, arguments)
            self.assertIn("DS.Colors.mystery", result.stderr)
            self.assertIn("EXCLUDED", result.stderr)
        self.assertEqual((self.root / TOKENS).read_text(), before)

    def test_a_theme_token_the_script_cannot_read_fails_the_check(self) -> None:
        self.edit(
            "Picky/Theme/PickyColorToken.swift",
            ".following(.accentText), .text(.body, in: .hud)",
            ".blended(.accentText, .surface1), .text(.body, in: .hud)",
        )

        result = self.run_script("--check")

        self.assertEqual(result.returncode, 1)
        self.assertIn("link", result.stderr)


if __name__ == "__main__":
    unittest.main()
