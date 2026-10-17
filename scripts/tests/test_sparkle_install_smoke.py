"""Which published build the install gate upgrades from.

The gate installs the candidate over the newest published build of the same
channel that is older than the candidate. A --publish-only rerun finds the
candidate already in the feed, and it must not pick it as the starting point.
The real Sparkle install itself runs in scripts/release-local.sh.
"""

from pathlib import Path
import runpy
import unittest

ROOT = Path(__file__).resolve().parents[2]
SMOKE = runpy.run_path(str(ROOT / "scripts/sparkle-install-smoke.py"))

FEED = """<?xml version="1.0"?>
<rss xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle"><channel>
<item><sparkle:channel>beta</sparkle:channel><sparkle:version>2198</sparkle:version>
  <enclosure url="https://example/2198-beta.zip" length="1"/></item>
<item><sparkle:channel>stable</sparkle:channel><sparkle:version>2188</sparkle:version>
  <enclosure url="https://example/2188-stable.zip" length="1"/></item>
<item><sparkle:channel>beta</sparkle:channel><sparkle:version>2188</sparkle:version>
  <enclosure url="https://example/2188-beta.zip" length="1"/></item>
<item><sparkle:version>2097</sparkle:version>
  <enclosure url="https://example/2097-legacy.zip" length="1"/></item>
</channel></rss>"""


class BaselineSelectionTests(unittest.TestCase):
    def baseline(self, channel, candidate):
        return SMOKE["baseline_item"](SMOKE["feed_items"](FEED), channel, candidate)

    def test_rerun_skips_the_already_published_candidate(self):
        self.assertEqual(self.baseline("beta", 2198).url, "https://example/2188-beta.zip")

    def test_stays_on_the_candidate_channel(self):
        self.assertEqual(self.baseline("stable", 2198).url, "https://example/2188-stable.zip")

    def test_items_without_a_channel_count_as_stable(self):
        self.assertEqual(self.baseline("stable", 2188).url, "https://example/2097-legacy.zip")

    def test_no_older_build_stops_the_gate(self):
        with self.assertRaises(SystemExit):
            self.baseline("beta", 2188)


if __name__ == "__main__":
    unittest.main()
