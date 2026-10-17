import importlib.util
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

SCRIPT_PATH = Path(__file__).resolve().parents[1] / "prune-r2-betas.py"
spec = importlib.util.spec_from_file_location("prune_r2_betas", SCRIPT_PATH)
prune = importlib.util.module_from_spec(spec)
assert spec.loader is not None
spec.loader.exec_module(prune)

S = "{http://www.andymatuschak.org/xml-namespaces/sparkle}"
FEED = """<?xml version='1.0' encoding='utf-8'?>
<rss xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle" version="2.0"><channel>
<item><sparkle:channel>beta</sparkle:channel><sparkle:version>2198</sparkle:version>
  <enclosure url="https://dl.picky.day/releases/0.17.1-beta.1/a-update.zip" /></item>
<item><sparkle:channel>stable</sparkle:channel><sparkle:version>2198</sparkle:version>
  <enclosure url="https://dl.picky.day/releases/0.17.1/a-update.zip" /></item>
<item><sparkle:channel>beta</sparkle:channel><sparkle:version>2188</sparkle:version>
  <enclosure url="https://dl.picky.day/releases/0.17.0-beta.1/a-update.zip" /></item>
<item><sparkle:channel>beta</sparkle:channel><sparkle:version>2183</sparkle:version>
  <enclosure url="https://dl.picky.day/releases/0.16.2-beta.1/a-update.zip" /></item>
</channel></rss>
"""


class SelectTests(unittest.TestCase):
    def test_keeps_the_newest_betas_by_version_and_ignores_stable_tags(self):
        tags = ["0.9.0-beta.10", "0.15.0", "0.10.0-beta.1", "0.9.0-beta.2", "0.17.1", "0.10.0-beta.3"]

        self.assertEqual(prune.beta_tags_to_delete(tags, keep=2), ["0.9.0-beta.2", "0.9.0-beta.10"])

    def test_nothing_to_delete_when_at_or_under_the_limit(self):
        self.assertEqual(prune.beta_tags_to_delete(["0.17.0-beta.1", "0.17.1-beta.1"], keep=3), [])

    def test_rejects_keeping_zero(self):
        with self.assertRaises(prune.PruneError):
            prune.beta_tags_to_delete(["0.17.0-beta.1"], keep=0)


class DropTests(unittest.TestCase):
    def run_drop(self, *tags):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "appcast.xml"
            path.write_text(FEED, encoding="utf-8")
            status = prune.main(["drop", "--appcast", str(path), *tags])
            items = ET.parse(path).getroot().findall("./channel/item")
            return status, [(i.findtext(f"{S}channel"), i.findtext(f"{S}version")) for i in items]

    def test_removes_only_items_of_the_dropped_tags(self):
        status, items = self.run_drop("0.16.2-beta.1")

        self.assertEqual(status, 0)
        self.assertEqual(items, [("beta", "2198"), ("stable", "2198"), ("beta", "2188")])

    def test_refuses_to_drop_the_newest_item_of_a_channel_and_leaves_the_feed(self):
        status, items = self.run_drop("0.16.2-beta.1", "0.17.1-beta.1")

        self.assertEqual(status, 1)
        self.assertEqual(len(items), 4)


if __name__ == "__main__":
    unittest.main()
