"""picky.day must not enable Cloudflare Previews.

With `previews: true` the picky-day Worker claims a `*.picky.day` wildcard
that also captures dl.picky.day, the R2 host behind the Sparkle feed and every
download. On 2026-10-17 that made all of them return 404. The deployed
`domains` setting is the contract here, so this reads the config the deploy
uses. scripts/check-distribution-health.py catches the outage itself after a
deploy; this catches the setting before it is pushed.
"""

from pathlib import Path
import re
import unittest

CONFIG = Path(__file__).resolve().parents[2] / "picky-day/cloudflare.config.ts"


class PickyDayDomainsTests(unittest.TestCase):
    def test_previews_stay_disabled_on_picky_day(self):
        source = re.sub(r"//[^\n]*", "", CONFIG.read_text())
        domains = re.search(r"domains\s*:\s*\[(.*?)\]", source, re.S)
        self.assertIsNotNone(domains, "domains not found in picky-day/cloudflare.config.ts")
        self.assertNotRegex(domains.group(1), r"previews\s*:\s*true",
                            "Cloudflare Previews on picky.day capture dl.picky.day; keep previews: false")


if __name__ == "__main__":
    unittest.main()
