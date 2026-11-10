"""Hub guide Markdown sources compile into the JSON the app bundles."""

import importlib.util
import io
import json
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
_spec = importlib.util.spec_from_file_location("hub_guide_catalog", ROOT / "tools/hub-guides/catalog.py")
catalog = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(catalog)

MEDIA = "../../../Picky/Resources/HubGuides"


def guide_markdown(guide_id="voice", *, kind="guide", level="starter", order=1, title="Title", summary="Summary.",
                   captions=("First.", "Second."), language="en", media=None, date="2026-10-12"):
    front = [f"id: {guide_id}", f"kind: {kind}"]
    if level:
        front.append(f"level: {level}")
    front += [f"publishedOn: {date}", f"order: {order}"]
    steps = []
    for number, caption in enumerate(captions, start=1):
        url = media(number) if media else f"{MEDIA}/guide-{guide_id}-{number}-{language}.gif"
        steps.append(f"## {number}\n\n{caption}\n\n![{title} ({number})]({url})")
    return "---\n" + "\n".join(front) + f"\n---\n\n# {title}\n\n{summary}\n\n" + "\n\n".join(steps) + "\n"


class CatalogFixture(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        (self.root / "Picky/Resources/HubGuides").mkdir(parents=True)

    def write_guide(self, language, guide_id="voice", **options):
        directory = self.root / "docs/guides" / language
        directory.mkdir(parents=True, exist_ok=True)
        (directory / f"{guide_id}.md").write_text(guide_markdown(guide_id, language=language, **options), encoding="utf-8")

    def write_pair(self, guide_id="voice", ko_options=None, **options):
        self.write_guide("en", guide_id, **options)
        self.write_guide("ko", guide_id, **{**options, "title": "제목", "summary": "요약.", "captions": ("하나.", "둘."),
                                           **(ko_options or {})})

    def add_media(self, *names):
        for name in names:
            (self.root / "Picky/Resources/HubGuides" / name).write_bytes(b"x")

    def compile(self, **kwargs):
        return catalog.compile_catalog(self.root, allow_missing_media=kwargs.pop("allow_missing_media", True), **kwargs)


class CompileCatalogTests(CatalogFixture):
    def test_pair_compiles_to_the_app_json_shape(self):
        self.write_pair()
        self.assertEqual(self.compile(), [{
            "id": "voice", "kind": "guide", "level": "starter", "publishedOn": "2026-10-12",
            "title": {"en": "Title", "ko": "제목"},
            "summary": {"en": "Summary.", "ko": "요약."},
            "steps": [
                {"media": {"en": "guide-voice-1-en.gif", "ko": "guide-voice-1-ko.gif"},
                 "caption": {"en": "First.", "ko": "하나."}},
                {"media": {"en": "guide-voice-2-en.gif", "ko": "guide-voice-2-ko.gif"},
                 "caption": {"en": "Second.", "ko": "둘."}},
            ],
        }])

    def test_entries_follow_order_and_updates_need_no_level(self):
        self.write_pair("later", order=5)
        self.write_pair("news", order=2, kind="update", level=None)
        entries = self.compile()
        self.assertEqual([entry["id"] for entry in entries], ["news", "later"])
        self.assertNotIn("level", entries[0])
        self.assertNotIn("order", entries[0])

    def test_text_is_preserved_exactly(self):
        caption = "Press **Return** & send <now>: it's `fine` (really) — 한국어 포함."
        self.write_pair(captions=(caption,), summary="A [link](x) stays literal.", ko_options={"captions": ("하나.",)})
        entry = self.compile()[0]
        self.assertEqual(entry["steps"][0]["caption"]["en"], caption)
        self.assertEqual(entry["summary"]["en"], "A [link](x) stays literal.")

    def test_missing_media_fails_unless_allowed(self):
        self.write_pair()
        with self.assertRaisesRegex(catalog.GuideCatalogError, "does not exist"):
            self.compile(allow_missing_media=False)
        self.add_media(*(f"guide-voice-{n}-{lang}.gif" for n in (1, 2) for lang in ("en", "ko")))
        self.assertEqual(len(self.compile(allow_missing_media=False)), 1)

    def assertRejected(self, pattern):
        return self.assertRaisesRegex(catalog.GuideCatalogError, pattern)

    def test_missing_translation_is_rejected(self):
        self.write_guide("en")
        (self.root / "docs/guides/ko").mkdir(parents=True)
        with self.assertRejected("missing translation"):
            self.compile()

    def test_conflicting_metadata_is_rejected(self):
        self.write_pair(ko_options={"level": "advanced"})
        with self.assertRejected("frontmatter differs"):
            self.compile()

    def test_step_count_mismatch_is_rejected(self):
        self.write_pair(ko_options={"captions": ("하나.",)})
        with self.assertRejected("2 steps, ko has 1"):
            self.compile()

    def test_duplicate_order_is_rejected(self):
        self.write_pair("a", order=1)
        self.write_pair("b", order=1)
        with self.assertRejected("duplicate order"):
            self.compile()

    def test_id_must_match_file_name(self):
        self.write_pair()
        for language in ("en", "ko"):
            path = self.root / f"docs/guides/{language}/voice.md"
            path.write_text(path.read_text(encoding="utf-8").replace("id: voice", "id: other"), encoding="utf-8")
        with self.assertRejected("must match the file name"):
            self.compile()

    def test_invalid_step_numbering_is_rejected(self):
        self.write_pair()
        for language in ("en", "ko"):
            path = self.root / f"docs/guides/{language}/voice.md"
            path.write_text(path.read_text(encoding="utf-8").replace("## 2", "## 3"), encoding="utf-8")
        with self.assertRejected("must be '## 2'"):
            self.compile()

    def test_unknown_key_and_invalid_values_are_rejected(self):
        cases = [
            ("author: me", "unknown frontmatter key"),
            ("level: expert", "level must be one of"),
            ("order: 0", "positive integer"),
            ("publishedOn: 2026-13-40", "valid yyyy-MM-dd"),
        ]
        for line, pattern in cases:
            with self.subTest(line=line):
                self.write_pair()
                for language in ("en", "ko"):
                    path = self.root / f"docs/guides/{language}/voice.md"
                    text = guide_markdown("voice", language=language)
                    key = line.split(":")[0]
                    lines = [l for l in text.split("\n") if not l.startswith(f"{key}:")]
                    lines.insert(1, line)
                    path.write_text("\n".join(lines), encoding="utf-8")
                with self.assertRejected(pattern):
                    self.compile()

    def test_quoted_frontmatter_values_are_rejected(self):
        self.write_pair()
        path = self.root / "docs/guides/en/voice.md"
        path.write_text(path.read_text(encoding="utf-8").replace("kind: guide", 'kind: "guide"'), encoding="utf-8")
        with self.assertRejected("plain unquoted"):
            self.compile()

    def test_guide_without_level_is_rejected(self):
        self.write_pair(level=None)
        with self.assertRejected("require a 'level'"):
            self.compile()

    def test_empty_title_summary_and_caption_are_rejected(self):
        for options, pattern in [({"title": ""}, "expected '# Title'"),
                                 ({"summary": ""}, "expected '# Title'"),
                                 ({"captions": ("", "Second.")}, "one caption paragraph")]:
            with self.subTest(options=options):
                self.write_guide("en", **options)
                self.write_guide("ko")
                with self.assertRejected(pattern):
                    self.compile()

    def test_multi_paragraph_summary_and_caption_are_rejected(self):
        self.write_guide("en", summary="One.\n\nTwo.")
        self.write_guide("ko")
        with self.assertRejected("expected '# Title'"):
            self.compile()
        self.write_guide("en", captions=("One.\n\nTwo.", "Second."))
        with self.assertRejected("single paragraph"):
            self.compile()

    def test_unsafe_media_urls_are_rejected(self):
        cases = [
            "https://example.com/guide-voice-1-en.gif",
            "/Picky/Resources/HubGuides/guide-voice-1-en.gif",
            f"{MEDIA}/../Other/guide-voice-1-en.gif",
            "../../../README.png",
            f"{MEDIA}/sub/guide-voice-1-en.gif",
            f"{MEDIA}/guide-voice-1-en.webp",
            f"{MEDIA}/guide%2Fvoice.gif",
        ]
        for url in cases:
            with self.subTest(url=url):
                self.write_guide("en", captions=("First.",), media=lambda n, url=url: url)
                self.write_guide("ko", captions=("하나.",))
                with self.assertRaises(catalog.GuideCatalogError):
                    self.compile()

    def test_png_media_is_accepted(self):
        self.write_pair(captions=("First.",), media=lambda n: f"{MEDIA}/guide-voice-{n}.png",
                        ko_options={"captions": ("하나.",)})
        self.assertEqual(self.compile()[0]["steps"][0]["media"]["en"], "guide-voice-1.png")


class CommandLineTests(CatalogFixture):
    def run_cli(self, *args):
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            status = catalog.main(["--root", str(self.root), "--allow-missing-media", *args])
        return status, out.getvalue(), err.getvalue()

    @property
    def output(self):
        return self.root / "Picky/Resources/hub-guides.json"

    def test_generate_then_check_roundtrip(self):
        self.write_pair()
        self.assertEqual(self.run_cli()[0], 0)
        self.assertEqual(json.loads(self.output.read_text(encoding="utf-8")), self.compile())
        self.assertEqual(self.run_cli("--check")[0], 0)

    def test_check_detects_stale_json_without_writing(self):
        self.write_pair()
        self.run_cli()
        before = self.output.read_text(encoding="utf-8")
        self.write_pair(ko_options={"captions": ("바뀐 설명.", "둘.")})
        status, _, err = self.run_cli("--check")
        self.assertEqual(status, 1)
        self.assertIn("stale", err)
        self.assertEqual(self.output.read_text(encoding="utf-8"), before)

    def test_check_does_not_create_missing_json_and_ignores_formatting(self):
        self.write_pair()
        self.assertEqual(self.run_cli("--check")[0], 1)
        self.assertFalse(self.output.exists())
        self.output.write_text(json.dumps(self.compile()), encoding="utf-8")  # compact formatting
        self.assertEqual(self.run_cli("--check")[0], 0)

    def write_index(self, language, *lines):
        (self.root / "docs/guides" / language / "README.md").write_text("# Guides\n\n" + "\n".join(lines) + "\n", encoding="utf-8")

    def test_index_must_repeat_each_guide_title_and_summary(self):
        self.write_pair()
        self.write_index("en", "- [Title](voice.md): Summary.")
        self.write_index("ko", "- [제목](voice.md): 요약.")
        self.assertEqual(self.run_cli()[0], 0)
        self.write_index("ko", "- [옛 제목](voice.md): 요약.")
        status, _, err = self.run_cli("--check")
        self.assertEqual(status, 1)
        self.assertIn("differs from voice.md", err)

    def test_index_must_list_every_guide_and_nothing_else(self):
        self.write_pair()
        self.write_index("en")
        status, _, err = self.run_cli()
        self.assertEqual(status, 1)
        self.assertIn("'voice' is not listed", err)
        self.write_index("en", "- [Title](voice.md): Summary.", "- [Gone](gone.md): Removed.")
        status, _, err = self.run_cli()
        self.assertEqual(status, 1)
        self.assertIn("do not exist: gone", err)

    def test_invalid_sources_fail_without_touching_json(self):
        self.write_guide("en")
        (self.root / "docs/guides/ko").mkdir(parents=True)
        self.output.write_text("[]\n", encoding="utf-8")
        status, _, err = self.run_cli()
        self.assertEqual(status, 1)
        self.assertIn("missing translation", err)
        self.assertEqual(self.output.read_text(encoding="utf-8"), "[]\n")


class RepositoryCatalogTests(unittest.TestCase):
    """The committed JSON must be exactly what the committed Markdown compiles to."""

    def test_committed_json_matches_markdown_and_media_exist(self):
        entries = catalog.compile_catalog(ROOT)
        committed = json.loads((ROOT / "Picky/Resources/hub-guides.json").read_text(encoding="utf-8"))
        self.assertEqual(committed, entries, "run: python3 tools/hub-guides/catalog.py")
        catalog.check_indexes(ROOT, entries)
        self.assertGreater(len(entries), 0)


if __name__ == "__main__":
    unittest.main()
