"""Check what package-signed-app.sh prints when xcodebuild fails, without building Picky."""
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


REPO = Path(__file__).resolve().parents[2]
NOISE = "CompileSwift normal arm64 /fixture/Noise.swift"
WARNING = "/fixture/Source.swift:3:1: warning: deprecated call"
ERROR = "/fixture/Source.swift:9:5: error: cannot find 'missing' in scope"


@unittest.skipUnless(sys.platform == "darwin", "requires the macOS packaging toolchain")
class PackageBuildOutputTests(unittest.TestCase):
    def test_failed_build_shows_errors_and_distinct_warnings_but_keeps_noise_in_the_log(self):
        with tempfile.TemporaryDirectory(prefix="PickyPackageOutput") as temporary:
            root = Path(temporary)
            scripts = root / "scripts"
            scripts.mkdir()
            for name in ("package-signed-app.sh", "release-version-policy.py"):
                shutil.copy2(REPO / "scripts" / name, scripts / name)
            shutil.copytree(REPO / "scripts/lib", scripts / "lib")
            (root / "agentd").mkdir()
            (root / "agentd/package.json").write_text("{}")
            (root / "Picky.xcodeproj").mkdir()
            shutil.copy2(REPO / "Picky.xcodeproj/project.pbxproj", root / "Picky.xcodeproj/project.pbxproj")
            tools = root / "tools"
            tools.mkdir()
            builder = tools / "xcodebuild"
            builder.write_text(f'''#!/bin/sh
for i in 1 2 3 4 5; do echo "{NOISE}"; echo "{WARNING}"; done
echo "{ERROR}"
echo "** BUILD FAILED **"
exit 65
''')
            builder.chmod(0o755)
            build = root / "build"
            environment = {key: value for key, value in os.environ.items()
                           if not key.startswith("PICKY_")}
            environment.update({
                "PATH": str(tools) + ":" + environment["PATH"],
                "DEVELOPER_DIR": "/Applications/Xcode.app/Contents/Developer",
                "PICKY_PACKAGE_BUILD_DIR": str(build),
                "PICKY_BUNDLE_ID": "org.picky.fixture.output",
                "PICKY_MARKETING_VERSION": "1.0.0",
                "PICKY_PACKAGE_AGENTD": "0",
                "PICKY_SKIP_NODE_BUNDLE": "1",
                "PICKY_CREATE_ZIP": "0",
                "PICKY_CLEAN": "0",
            })

            result = subprocess.run(["bash", str(scripts / "package-signed-app.sh")],
                                    env=environment, capture_output=True, text=True)

            output = result.stdout + result.stderr
            self.assertEqual(result.returncode, 65, output)
            self.assertIn(ERROR, output)
            self.assertEqual(output.count(WARNING), 1, output)
            self.assertNotIn(NOISE, output)
            log = build / "xcodebuild.log"
            self.assertIn(str(log), output)
            self.assertEqual(log.read_text().count(NOISE), 5)

    def test_clean_build_refuses_to_delete_the_shared_agent_cache(self):
        with tempfile.TemporaryDirectory(prefix="PickyPackageShared") as temporary:
            root = Path(temporary)
            scripts = root / "scripts"
            scripts.mkdir()
            for name in ("package-signed-app.sh", "release-version-policy.py"):
                shutil.copy2(REPO / "scripts" / name, scripts / name)
            shutil.copytree(REPO / "scripts/lib", scripts / "lib")
            # A throwaway home: the script must never be pointed at the real cache from a test.
            home = root / "home"
            shared = home / "Library/Caches/Picky/AgentDD"
            shared.mkdir(parents=True)
            marker = shared / "info.plist"
            marker.write_text("kept")
            environment = {key: value for key, value in os.environ.items()
                           if not key.startswith("PICKY_")}
            environment.update({
                "HOME": str(home),
                "DEVELOPER_DIR": "/Applications/Xcode.app/Contents/Developer",
                "PICKY_PACKAGE_BUILD_DIR": str(root / "build"),
                "PICKY_DERIVED_DATA_PATH": str(shared),
            })

            result = subprocess.run(["bash", str(scripts / "package-signed-app.sh")],
                                    env=environment, capture_output=True, text=True)

            output = result.stdout + result.stderr
            self.assertEqual(result.returncode, 1, output)
            self.assertIn("shared agent cache", output)
            self.assertEqual(marker.read_text(), "kept")


if __name__ == "__main__":
    unittest.main()
