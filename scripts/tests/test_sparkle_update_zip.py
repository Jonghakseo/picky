"""Sparkle update zips must extract to a single <App>.app, even from files with xattrs.

0.17.0 (build 2188) was zipped with `ditto --sequesterRsrc` from files carrying
`com.apple.provenance`; extraction left an empty `__MACOSX/Picky.app` that
Sparkle installed instead of the real bundle.
"""

from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/sparkle-update-zip.py"
DITTO = Path("/usr/bin/ditto")


@unittest.skipUnless(sys.platform == "darwin" and DITTO.exists(), "needs macOS ditto")
class SparkleUpdateZipTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.app = self.directory / "export/Picky.app"
        (self.app / "Contents/MacOS").mkdir(parents=True)
        (self.app / "Contents/Info.plist").write_text("<plist/>")
        executable = self.app / "Contents/MacOS/Picky"
        executable.write_text("#!/bin/sh\n")
        executable.chmod(0o755)
        (self.app / "Contents/Resources").mkdir()
        (self.app / "Contents/Resources/link").symlink_to("../MacOS/Picky")
        # Locally built files carry xattrs; any xattr makes --sequesterRsrc
        # write the AppleDouble tree.
        for path in (executable, self.app / "Contents/Info.plist"):
            subprocess.run(["/usr/bin/xattr", "-w", "com.picky.test", "1", str(path)], check=True)

    def run_script(self, *args):
        return subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True)

    def extract(self, zip_path):
        target = self.directory / "extracted"
        shutil.rmtree(target, ignore_errors=True)
        target.mkdir()
        subprocess.run([str(DITTO), "-x", "-k", str(zip_path), str(target)], check=True)
        return target

    def test_create_extracts_to_a_single_app_bundle(self):
        zip_path = self.directory / "Picky-update.zip"
        result = self.run_script("create", "--app", str(self.app), "--output", str(zip_path))
        self.assertEqual(result.returncode, 0, result.stderr)

        extracted = self.extract(zip_path)
        self.assertEqual(sorted(p.name for p in extracted.iterdir()), ["Picky.app"])
        self.assertTrue((extracted / "Picky.app/Contents/MacOS/Picky").stat().st_mode & 0o111)
        self.assertTrue((extracted / "Picky.app/Contents/Resources/link").is_symlink())

    def test_verify_rejects_the_0_17_0_zip_layout(self):
        zip_path = self.directory / "sequestered.zip"
        subprocess.run([str(DITTO), "-c", "-k", "--sequesterRsrc", "--keepParent", "Picky.app", str(zip_path)],
                       cwd=self.app.parent, check=True)
        result = self.run_script("verify", str(zip_path))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("__MACOSX", result.stderr)

    def test_create_refuses_a_path_that_is_not_an_app_bundle(self):
        result = self.run_script("create", "--app", str(self.directory), "--output", str(self.directory / "x.zip"))
        self.assertNotEqual(result.returncode, 0)


if __name__ == "__main__":
    unittest.main()
