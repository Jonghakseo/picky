"""Installed builds keep updating and finding their secrets only while the app keeps its identity.

Changing the bundle identifier, the logging subsystem, the Keychain service
names, the Sparkle feed or public key, or the default signing settings breaks
updates or stored secrets for every installed build (or forces signing on every
developer). AGENTS.md states this as an invariant; this test holds it.
"""

import plistlib
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

BUNDLE_IDENTIFIER = "com.jonghakseo.picky"
FEED_URL = "https://dl.picky.day/appcast.xml"
SPARKLE_PUBLIC_KEY = "2uvHqgzUGmmkNqQ+BWcySWRHCL4GeHQB7HgZKlvgBgE="


class DistributionIdentityTests(unittest.TestCase):
    def test_sparkle_feed_and_key_stay_pinned(self):
        info = plistlib.loads((ROOT / "Picky/Info.plist").read_bytes())
        self.assertEqual(info["SUFeedURL"], FEED_URL)
        self.assertEqual(info["SUPublicEDKey"], SPARKLE_PUBLIC_KEY)

    def test_app_bundle_identifier_stays_pinned(self):
        project = (ROOT / "Picky.xcodeproj/project.pbxproj").read_text(encoding="utf-8")
        identifiers = set(re.findall(r"PRODUCT_BUNDLE_IDENTIFIER = ([^;]+);", project))
        self.assertIn(BUNDLE_IDENTIFIER, identifiers)
        self.assertTrue(all(i == BUNDLE_IDENTIFIER or i.startswith(BUNDLE_IDENTIFIER + ".") for i in identifiers), identifiers)

    def test_logging_subsystem_stays_pinned(self):
        logger = (ROOT / "Picky/Feedback/PickyLogger.swift").read_text(encoding="utf-8")
        self.assertIn(f'static let subsystem = "{BUNDLE_IDENTIFIER}"', logger)

    def test_keychain_services_stay_pinned(self):
        # Installed builds look their stored secrets, Vault values, and keys up under these names.
        for path, service in [
            ("Picky/App/Settings/PickySecretStore.swift", f"{BUNDLE_IDENTIFIER}.secrets"),
            ("Picky/Companion/AzureOpenAI/AzureOpenAIKeychainStore.swift", f"{BUNDLE_IDENTIFIER}.azure-openai"),
            ("Picky/Vault/PickyVaultValueStore.swift", f"{BUNDLE_IDENTIFIER}.vault"),
        ]:
            source = (ROOT / path).read_text(encoding="utf-8")
            self.assertIn(f'static let service = "{service}"', source, path)

    def test_default_builds_do_not_sign(self):
        settings = {}
        for line in (ROOT / "Signing.xcconfig").read_text(encoding="utf-8").splitlines():
            match = re.match(r"\s*([A-Z_]+)\s*=\s*(.*?)\s*$", line)
            if match:
                settings[match.group(1)] = match.group(2)
        self.assertEqual(settings.get("PICKY_CODE_SIGNING_ALLOWED"), "NO")
        self.assertEqual(settings.get("PICKY_DEVELOPMENT_TEAM", ""), "")
        project = (ROOT / "Picky.xcodeproj/project.pbxproj").read_text(encoding="utf-8")
        self.assertNotRegex(project, r"CODE_SIGNING_ALLOWED = YES;")
        self.assertNotRegex(project, r"DEVELOPMENT_TEAM = [A-Z0-9]{10};")


if __name__ == "__main__":
    unittest.main()
