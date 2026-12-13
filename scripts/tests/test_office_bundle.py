"""Opt-in: exercise real PyPI installation into a disposable Mac home."""
import fcntl
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


@unittest.skipUnless(sys.platform == 'darwin' and os.getenv('TEST_OFFICE_INSTALL'), 'requires macOS and PyPI')
class BundleTests(unittest.TestCase):
    def test_independent_installations(self):
        with tempfile.TemporaryDirectory() as folder:
            home = Path(folder).resolve()
            bundle = home / 'pi-skills'
            subprocess.run([Path(__file__).resolve().parents[1] / 'bundle-skills.sh', bundle], check=True)
            probe = home / 'test script.py'
            probe.write_text('import sys, importlib\nimportlib.import_module(sys.argv[1])\nprint(sys.prefix)')
            prefixes = set()
            for skill, module in [('spreadsheets', 'openpyxl'), ('documents', 'docx'),
                                  ('presentations', 'pptx'), ('pdf', 'pdfplumber')]:
                with self.subTest(skill=skill):
                    installed = home / ('picky-' + skill)
                    (bundle / installed.name).rename(installed)
                    runner = installed / 'run.py'
                    self.assertFalse(runner.is_symlink())
                    cmd = [sys.executable, '-I', runner]
                    env = dict(os.environ, HOME=str(home))
                    custom = [*cmd, '--python', probe, module]
                    with subprocess.Popen(custom, stdout=subprocess.PIPE, env=env) as first:
                        subprocess.run([*cmd, '--help'], env=env, check=True, stdout=subprocess.DEVNULL)
                        prefix = Path(first.communicate()[0].decode().strip())
                        self.assertEqual(first.returncode, 0)
                    self.assertTrue(prefix.is_relative_to(home))
                    self.assertNotIn(prefix, prefixes)
                    prefixes.add(prefix)
                    marker = prefix / 'reused'
                    marker.touch()
                    subprocess.run(custom, env=env, check=True)
                    self.assertTrue(marker.exists())
                    if skill == 'spreadsheets':
                        stale = prefix.parent / ('a' * 20)
                        stale.mkdir()
                        stale.with_suffix('.lock').touch()
                        (stale / '.ready').touch()
                        os.utime(stale / '.ready', (1, 1))
                        os.utime(prefix / '.ready', (1, 1))
                        with (stale / '.ready').open('rb') as lease:
                            fcntl.flock(lease, fcntl.LOCK_SH)
                            subprocess.run(custom, env=env, check=True)
                            self.assertTrue(stale.exists())
                        self.assertGreater((prefix / '.ready').stat().st_mtime, 1)
                        subprocess.run(custom, env=env, check=True)
                        self.assertFalse(stale.exists())
                        self.assertFalse(stale.with_suffix('.lock').exists())
                        (prefix / '.ready').unlink()
                        subprocess.run(custom, env=env, check=True)
                        self.assertFalse(marker.exists())
                        pins = installed / 'requirements.txt'
                        pins.write_text('openpyxl==3.1.5 --hash=sha256:' + '0' * 64 + '\n')
                        rejected = subprocess.run(custom, env=env, capture_output=True, text=True)
                        self.assertNotEqual(rejected.returncode, 0)
                        self.assertIn('DO NOT MATCH THE HASHES', rejected.stderr)


if __name__ == '__main__':
    unittest.main()
