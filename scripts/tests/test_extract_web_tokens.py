"""The web apps' design token guard: web/ui/tools/extract-tokens.py.

Each test runs the real script in a scratch copy of the repository layout (the script, the Swift sources, and
the committed files), changes a Swift source the way a Mac design change would, and reads what the guard reports.
"""

import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT = "web/ui/tools/extract-tokens.py"
TOKENS = "web/ui/src/styles/tokens.css"
DESKTOP_CSS = "web/ui/src/styles/desktop-tokens.css"
DESKTOP_TS = "web/ui/src/desktop/tokens/hud.ts"
THEME_TS = "web/ui/src/desktop/theme-tokens.ts"
SOURCES = [
    "Picky/DesignSystem.swift",
    "Picky/Theme/PickyColorToken.swift",
    "Picky/HUD/PickyHUDTypography.swift",
]
# What the desktop pages' tokens are read from, whole folders included.
COPIED = [
    "web/ui/tools", TOKENS, DESKTOP_CSS, "web/ui/src/desktop/tokens", THEME_TS, "Picky/DesignSystem.swift", "Picky/PickyToggleStyles.swift",
    "Picky/Theme", "Picky/HUD", "Picky/Hub", "Picky/QuickInput", "Picky/Overlay/PickyFloatingChromeSurface.swift",
    "Picky/App/Settings/PickySettings.swift",
]
LAYOUT = "Picky/HUD/PickyHUDLayoutPolicy.swift"
HUB_THEME = "Picky/Hub/PickyHubTheme.swift"


class ExtractWebTokensTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        for relative in COPIED:
            source, target = REPO_ROOT / relative, self.root / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            if source.is_dir():
                shutil.copytree(source, target, ignore=shutil.ignore_patterns("__pycache__"))
            else:
                shutil.copyfile(source, target)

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

    # ---- the desktop pages' tokens

    def assert_problem(self, *expected: str) -> None:
        """Both modes refuse, name the problem, and leave the committed files alone."""
        before = {path: (self.root / path).read_text() for path in (DESKTOP_CSS, DESKTOP_TS, THEME_TS)}
        for arguments in [(), ("--check",)]:
            result = self.run_script(*arguments)
            self.assertEqual(result.returncode, 1, arguments)
            for text in expected:
                self.assertIn(text, result.stderr)
        self.assertEqual(before, {path: (self.root / path).read_text() for path in before})

    def test_a_changed_hud_or_hub_constant_fails_the_check_for_css_and_code(self) -> None:
        self.edit(LAYOUT, r"static let detailWidth: CGFloat = [\d.]+", "static let detailWidth: CGFloat = 455")
        self.edit(HUB_THEME, r"static let sidebarWidth: CGFloat = [\d.]+", "static let sidebarWidth: CGFloat = 205")

        result = self.run_script("--check")

        self.assertEqual(result.returncode, 1)
        self.assertIn(f"{DESKTOP_CSS} is out of date", result.stderr)
        self.assertIn(f"{DESKTOP_TS} is out of date", result.stderr)
        self.assertIn(f"Run: python3 {SCRIPT}", result.stderr)
        self.assertIn("+  --picky-hud-dock-layout-detail-width: 455px;", result.stderr)
        # The default card takes its width from it, in another file.
        self.assertIn("+  --picky-hud-card-size-default-width: 455px;", result.stderr)
        self.assertIn("+  --picky-hub-layout-sidebar-width: 205px;", result.stderr)

    def test_a_changed_dock_size_reaches_that_size_only(self) -> None:
        self.edit(LAYOUT, r"case \.large: 200", "case .large: 210")

        self.assertEqual(self.run_script().returncode, 0)

        css = (self.root / DESKTOP_CSS).read_text()
        small, large = (css.split(f'[data-dock-size="{size}"] {{')[1].split("}")[0] for size in ("s", "l"))
        self.assertIn("--picky-hud-dock-list-width: 210px;", large)
        self.assertIn("--picky-hud-dock-handle-notch-width: 60px;", large)  # 30% of it, at most 60
        self.assertIn("--picky-hud-dock-list-width: 112px;", small)

    def test_a_new_named_constant_becomes_a_token_by_itself(self) -> None:
        self.edit(
            LAYOUT, r"(\n\s*)static let detailWidth",
            r"\g<1>static let probeWidth: CGFloat = 2 * DS.Spacing.space3"
            r"\g<1>static let probeDelay: Duration = .milliseconds(120)"
            r"\g<1>static var probeTitle: CGFloat { PickyHUDTypography.Size.body + 2 }"
            r"\g<1>static var probeTint: Color { DS.Colors.accent.opacity(0.3) }\g<0>",
        )

        result = self.run_script()

        self.assertEqual(result.returncode, 0, result.stderr)
        css, code = (self.root / DESKTOP_CSS).read_text(), (self.root / DESKTOP_TS).read_text()
        self.assertIn("--picky-hud-dock-layout-probe-width: 24px;", css)
        self.assertIn("--picky-hud-dock-layout-probe-delay: 120ms;", css)
        self.assertIn("--picky-hud-dock-layout-probe-title: calc(((13 * var(--hud-font-scale)) + 2) * 1px);", css)
        self.assertIn("--picky-hud-dock-layout-probe-tint: color-mix(in srgb, var(--ds-color-accent) 30%, transparent);", css)
        self.assertIn("probeWidth: 24,", code)
        self.assertIn("probeDelay: 120,", code)
        self.assertIn("probeTitle: (fontScale: number) => (13 * fontScale) + 2,", code)

    def test_a_constant_the_script_cannot_read_is_named_instead_of_guessed(self) -> None:
        self.edit(LAYOUT, r"(\n\s*)static let detailWidth", r"\g<1>static let probe: CGFloat = NSScreen.main!.frame.width\g<0>")
        self.assert_problem("PickyHUDDockLayout.probe", "EXCLUDED")

    def test_an_animation_or_shadow_without_a_name_is_refused(self) -> None:
        view = "Picky/HUD/Dock/PickyHUDDockChrome.swift"
        self.edit(view, r"\.easeOut\(duration: 0\.15\)", ".easeOut(duration: 0.17)")
        self.edit(view, r"\.shadow\(color: \.black\.opacity\(0\.12\), radius: 8, y: 3\)", ".shadow(color: .black.opacity(0.2), radius: 9, y: 3)")
        self.assert_problem(
            "PickyHUDDockPinRibbon draws .easeOut(duration: 0.17)",
            "PickyHUDDockChrome draws .shadow(color: .black.opacity(0.2), radius: 9, y: 3)",
            "which Swift no longer draws",
        )

    def test_a_new_theme_color_reaches_the_theme_table(self) -> None:
        self.edit(
            SOURCES[1], r"(\n\s*)(\.init\(\.hubBrand,)",
            r'\g<1>.init(.hubProbe, "hub.probe", .hub, .following(.hubAction, alpha: 0.5), .fill, "Probe"),\g<0>',
        )
        self.assert_problem("hubProbe is drawn by no color")

        self.edit(HUB_THEME, r"(\n\s*)static var brand: Color", r"\g<1>static var probe: Color { .themed(.hubProbe) }\g<0>")
        self.assertEqual(self.run_script().returncode, 0)
        self.assertIn(
            '"hub.probe": { variable: "--picky-hub-color-probe", light: { follows: "hub.action", alpha: 0.5 }',
            (self.root / THEME_TS).read_text())


if __name__ == "__main__":
    unittest.main()
