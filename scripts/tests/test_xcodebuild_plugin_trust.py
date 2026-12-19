"""Every scripted or documented Picky build must pass -skipPackagePluginValidation.

SwiftTerm 1.19.0 and later attach a SwiftPM build-tool plugin
(SwiftTermBuildInfoPlugin) to the SwiftTerm target. Xcode refuses to run an
untrusted plugin, so an xcodebuild that builds Picky.xcodeproj without the flag
stops at "Validate plug-in" and the build fails. We decided to trust the plugin;
this guard keeps every script, CI path, and copy-paste example from losing it.
"""

import re
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FLAG = "-skipPackagePluginValidation"
SCANNED_SUFFIXES = {".sh", ".py", ".yml", ".yaml", ".md"}
# Historical plans and archives record what ran at the time, and the script
# tests replace xcodebuild with a stub that never builds.
EXCLUDED = (
    re.compile(r"^docs/archive/"),
    re.compile(r"-plan\.md$"),
    re.compile(r"^scripts/tests/"),
    re.compile(r"^\.agents/skills/[^/]+/tests/"),
)
ARRAY_EXPANSION = re.compile(r'"\$\{(\w+)\[@\]\}"')


def logical_lines(text):
    """Joins backslash-continued shell lines so one command is one string."""
    joined, pending = [], ""
    for line in text.splitlines():
        if line.rstrip().endswith("\\"):
            pending += line.rstrip()[:-1] + " "
            continue
        joined.append(pending + line)
        pending = ""
    if pending:
        joined.append(pending)
    return joined


def array_body(text, name):
    match = re.search(rf"^\s*{name}=\((.*?)^\s*\)", text, re.MULTILINE | re.DOTALL)
    return match.group(1) if match else ""


def picky_builds_missing_flag(text):
    """Returns the xcodebuild commands that build Picky.xcodeproj without the flag."""
    missing = []
    for line in logical_lines(text):
        for match in re.finditer(r"\bxcodebuild\b", line):
            command = line[match.start():]
            arguments = command
            for array in ARRAY_EXPANSION.findall(command):
                arguments += " " + array_body(text, array)
            builds_picky = "Picky.xcodeproj" in arguments or re.search(r'-project\s+"\$\{PROJECT_PATH\}"', arguments)
            if builds_picky and FLAG not in arguments:
                missing.append(command.strip())
    return missing


def scanned_files():
    tracked = subprocess.run(["git", "ls-files"], cwd=ROOT, check=True, capture_output=True, text=True).stdout
    untracked = subprocess.run(["git", "ls-files", "--others", "--exclude-standard"], cwd=ROOT,
                               check=True, capture_output=True, text=True).stdout
    for path in sorted(set((tracked + untracked).splitlines())):
        if Path(path).suffix not in SCANNED_SUFFIXES or any(rule.search(path) for rule in EXCLUDED):
            continue
        file = ROOT / path
        if file.is_file():
            yield path, file.read_text(encoding="utf-8", errors="replace")


class XcodebuildPluginTrustTests(unittest.TestCase):
    def test_every_scripted_and_documented_picky_build_trusts_package_plugins(self):
        offenders = [f"{path}: {command}" for path, text in scanned_files()
                     for command in picky_builds_missing_flag(text)]
        self.assertEqual(offenders, [], f"add {FLAG} to these xcodebuild commands:\n" + "\n".join(offenders))

    def test_detector_reads_continued_lines_and_argument_arrays(self):
        self.assertEqual(picky_builds_missing_flag(
            'xcodebuild -project Picky.xcodeproj -scheme Picky \\\n  -derivedDataPath "$DD" build\n'),
            ['xcodebuild -project Picky.xcodeproj -scheme Picky    -derivedDataPath "$DD" build'])
        self.assertEqual(picky_builds_missing_flag(
            f'xcodebuild -project Picky.xcodeproj -scheme Picky \\\n  {FLAG} build\n'), [])
        arrays = 'ARGS=(\n  -project "${PROJECT_PATH}"\n  build\n)\nxcodebuild "${ARGS[@]}" > log\n'
        self.assertEqual(picky_builds_missing_flag(arrays), ['xcodebuild "${ARGS[@]}" > log'])
        self.assertEqual(picky_builds_missing_flag(arrays.replace("  build\n", f"  {FLAG}\n  build\n")), [])
        # Commands that do not build the Picky project are out of scope.
        self.assertEqual(picky_builds_missing_flag("xcodebuild -version\npgrep -x xcodebuild\n"), [])


if __name__ == "__main__":
    unittest.main()
