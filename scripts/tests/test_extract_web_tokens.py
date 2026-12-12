"""The phone web app's tokens.css guard: agentd/web/tools/extract-tokens.py.

Each test runs the real script in a scratch copy of the repository layout (the script, the three Swift
sources, and the committed tokens.css), changes a Swift source the way a Mac design change would, and
reads what the guard reports.
"""

import re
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

    def edit(self, relative: str, pattern: str, replacement: str) -> None:
        """Rewrite the first match of a shape (not a current value), so a Mac design change keeps this test valid."""
        path = self.root / relative
        text, count = re.subn(pattern, replacement, path.read_text(), count=1)
        self.assertEqual(count, 1, pattern)
        path.write_text(text)

    def test_committed_tokens_match_the_swift_sources(self) -> None:
        result = self.run_script("--check")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, "")

    def test_a_changed_swift_color_fails_the_check_and_names_the_fix(self) -> None:
        self.edit(
            "Picky/Theme/PickyColorToken.swift",
            r'(\.init\(\.accentText,[^\n]*?\.fixed\(light: ")#[0-9A-Fa-f]{6}',
            r"\g<1>#123456",
        )

        result = self.run_script("--check")

        self.assertEqual(result.returncode, 1)
        self.assertIn(f"Run: python3 {SCRIPT}", result.stderr)
        self.assertIn("+  --ds-color-accent-text: #123456;", result.stderr)
        # link follows accentText, and the user's link follows link.
        self.assertIn("+  --ds-color-link: #123456;", result.stderr)
        self.assertIn("+  --ds-color-user-bubble-link: #123456;", result.stderr)

    def test_regenerating_after_a_swift_change_makes_the_check_pass(self) -> None:
        self.edit("Picky/DesignSystem.swift", r"static let space1: CGFloat = [\d.]+", "static let space1: CGFloat = 5")

        self.assertEqual(self.run_script().returncode, 0)

        self.assertEqual(self.run_script("--check").returncode, 0)
        self.assertIn("--ds-space-1: 5px;", (self.root / TOKENS).read_text())

    def test_a_token_without_a_css_value_fails_both_modes_and_leaves_the_file(self) -> None:
        self.edit(
            "Picky/DesignSystem.swift",
            r"(\n\s*)static let overlayCursorBlue",
            r"\g<1>static var mystery: Color { Color(nsColor: .systemRed) }\g<0>",
        )
        before = (self.root / TOKENS).read_text()

        for arguments in [(), ("--check",)]:
            result = self.run_script(*arguments)
            self.assertEqual(result.returncode, 1, arguments)
            self.assertIn("DS.Colors.mystery", result.stderr)
            self.assertIn("EXCLUDED", result.stderr)
        self.assertEqual((self.root / TOKENS).read_text(), before)

    def test_declarations_with_modifiers_and_attributes_are_read(self) -> None:
        self.edit(
            SOURCES[0],
            r"(\n\s*)static let overlayCursorBlue",
            r'\g<1>public static var publicBlue: Color { Color(hex: "#123456") }'
            r'\g<1>@MainActor static var actorBlue: Color { Color(hex: "#234567") }\g<0>',
        )
        self.edit(
            SOURCES[2],
            r"(\n\s*)static var body: Font",
            r"\g<1>public static var publicBody: Font { .system(size: Size.body, weight: .bold) }\g<0>",
        )

        self.assertEqual(self.run_script().returncode, 0)

        tokens = (self.root / TOKENS).read_text()
        self.assertIn("--ds-color-public-blue: #123456;", tokens)
        self.assertIn("--ds-color-actor-blue: #234567;", tokens)
        self.assertIn("--hud-type-public-body: 700 var(--hud-size-body)", tokens)

    def test_a_static_declaration_the_script_cannot_read_fails_the_check(self) -> None:
        cases = {
            "color array": (SOURCES[0], "DS.Colors.ramp", r'static let ramp: [Color] = [Color(hex: "#123456")]'),
            "optional color": (SOURCES[0], "DS.Colors.maybe", "static var maybe: Color? { nil }"),
            "getter on the next line": (SOURCES[0], "DS.Colors.split", "static var split: Color\n        { .white }"),
            "typography of another type": (SOURCES[2], "PickyHUDTypography.tracking", "static var tracking: CGFloat { 0.2 }"),
        }
        anchors = {SOURCES[0]: "static let overlayCursorBlue", SOURCES[2]: "static var body: Font"}
        originals = {path: (self.root / path).read_text() for path in anchors}
        for name, (path, label, declaration) in cases.items():
            with self.subTest(name):
                for original_path, text in originals.items():
                    (self.root / original_path).write_text(text)
                self.edit(path, rf"(\n\s*){re.escape(anchors[path])}", rf"\g<1>{declaration}\g<0>")

                result = self.run_script("--check")

                self.assertEqual(result.returncode, 1)
                self.assertIn(label, result.stderr)
                self.assertIn("EXCLUDED", result.stderr)

    def test_a_theme_default_the_script_cannot_reproduce_fails_the_check(self) -> None:
        cases = {
            "unknown default": (r'(\.init\(\.link, "link", \.\w+, )\.following\([^)]*\)', r"\g<1>.blended(.accentText, .surface1)"),
            "unknown following argument": (r'(\.init\(\.link, "link", \.\w+, )\.following\([^)]*\)', r"\g<1>.following(.accentText, mix: 0.3)"),
            "hex with alpha": (r'(\.init\(\.link, "link", \.\w+, )\.following\([^)]*\)', r'\g<1>.fixed(light: "#3B82F62E", dark: "#3B82F62E")'),
        }
        original = (self.root / SOURCES[1]).read_text()
        for name, (pattern, replacement) in cases.items():
            with self.subTest(name):
                (self.root / SOURCES[1]).write_text(original)
                self.edit(SOURCES[1], pattern, replacement)

                result = self.run_script("--check")

                self.assertEqual(result.returncode, 1)
                self.assertIn("link", result.stderr)
                self.assertIn("EXCLUDED", result.stderr)


if __name__ == "__main__":
    unittest.main()
