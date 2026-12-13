"""Exercise both authoring commands on real files, without an Office installation."""

import json
import subprocess
import sys
import tempfile
import unittest
from importlib.util import find_spec
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile

SKILLS = Path(__file__).resolve().parents[2] / "pi-skills"


class OfficeAuthoringTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)

    def spec(self, data):
        target = self.root / "input.json"
        target.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        return target

    def invoke(self, name, *args, success=True):
        command = SKILLS / ("picky-" + name) / "scripts" / "main.py"
        result = subprocess.run([sys.executable, "-I", command, *args], cwd=self.root, capture_output=True, text=True)
        if success:
            self.assertEqual(result.returncode, 0, result.stderr)
            return json.loads(result.stdout)
        self.assertNotEqual(result.returncode, 0)

    @unittest.skipUnless(find_spec("docx"), "Requires python-docx 1.2")
    def test_docx_create_and_review_preserves_source_and_records_comment_and_revisions(self):
        from docx import Document

        source = self.root / "제안서.docx"
        target = self.root / "검토본.docx"
        spec = self.spec([{"title": "검토"}, {"table": [["의견"], ["확인"]]}])
        self.invoke("documents", "create", spec, source)
        doc = Document(source)
        self.assertEqual(doc.tables[0].cell(1, 0).text, "확인")
        self.assertEqual(doc.paragraphs[0].style.name, "Title")
        p = doc.add_paragraph()
        p.add_run("새 기능").bold = True
        p.add_run(" 출시 예정").italic = True
        doc.save(source)
        before = source.read_bytes()
        edits = self.spec([{"paragraph": 4, "find": "기능 출시", "replace": "제품 공개", "comment": "검토 요청"}])
        self.invoke("documents", "edit", source, edits, target, "--track", "--author", "작성자")
        self.assertEqual(source.read_bytes(), before)
        reviewed = self.invoke("documents", "inspect", target)
        self.assertEqual(reviewed["paragraphs"][-1]["text"], "새 제품 공개 예정")
        self.assertEqual(reviewed["comments"], [{"author": "작성자", "text": "검토 요청"}])
        with ZipFile(target) as package:
            xml = ElementTree.fromstring(package.read("word/document.xml"))
        ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
        self.assertEqual("".join(t.text for t in xml.findall(".//w:del/w:r/w:delText", ns)), "기능 출시")
        self.assertEqual(xml.findtext(".//w:ins/w:r/w:t", namespaces=ns), "제품 공개")
        self.assertIsNotNone(xml.find(".//w:ins/w:r/w:rPr/w:b", ns))
        self.assertIsNotNone(xml.find(".//w:commentRangeStart", ns))
        self.assertTrue(any(r.italic and r.text == " 예정" for r in Document(target).paragraphs[-1].runs))

    @unittest.skipUnless(find_spec("docx"), "Requires python-docx 1.2")
    def test_ambiguous_word_change_and_overwrite_leave_the_original_untouched(self):
        source = self.root / "draft.docx"
        target = self.root / "review.docx"
        spec = self.spec(["cost and cost"])
        self.invoke("documents", "create", spec, source)
        before = source.read_bytes()
        self.invoke("documents", "create", spec, source, success=False)
        edits = self.spec([{"paragraph": 1, "find": "cost", "replace": "price"}])
        self.invoke("documents", "edit", source, edits, target, success=False)
        self.assertFalse(target.exists())
        self.assertEqual(source.read_bytes(), before)

    @unittest.skipUnless(find_spec("pptx"), "Requires python-pptx")
    def test_pptx_table_edit_leaves_speaker_notes_and_formatting_intact(self):
        from pptx import Presentation

        source = self.root / "브리핑.pptx"
        target = self.root / "수정본.pptx"
        spec = self.spec([{"title": "회의"}, {"title": "일정", "table": [["항목", "상태"], ["제품", "대기"]], "notes": "질문"}])
        self.invoke("presentations", "create", spec, source)
        before = source.read_bytes()
        result = self.invoke("presentations", "inspect", source)
        self.assertEqual(result["warnings"], [])
        shape = next(s for s in result["slides"][1]["shapes"] if "table" in s)
        changes = self.spec([{"slide": 2, "shape": shape["shape"], "cell": [2, 2], "find": "대기", "replace": "완료"}])
        self.invoke("presentations", "edit", source, changes, target)
        self.assertEqual(source.read_bytes(), before)
        slide = Presentation(target).slides[1]
        table = next(s.table for s in slide.shapes if s.has_table)
        self.assertEqual(table.cell(1, 1).text, "완료")
        self.assertTrue(table.cell(0, 1).text_frame.paragraphs[0].font.bold)
        self.assertEqual(slide.notes_slide.notes_text_frame.text, "질문")

    @unittest.skipUnless(find_spec("pptx"), "Requires python-pptx")
    def test_pptx_inspection_warns_of_overlap_overflow_and_off_slide_content(self):
        from pptx import Presentation
        from pptx.util import Pt

        source = self.root / "crowded.pptx"
        deck = Presentation()
        slide = deck.slides.add_slide(deck.slide_layouts[6])
        slide.shapes.add_textbox(Pt(-8), 0, Pt(200), Pt(35)).text = "Title"
        slide.shapes.add_textbox(Pt(10), 0, Pt(220), Pt(35)).text = "길게 작성한 설명" * 40
        deck.save(source)
        warnings = self.invoke("presentations", "inspect", source)["warnings"]
        for issue in ("extends past", "overlap", "overflow"):
            self.assertTrue(any(issue in message for message in warnings), warnings)


if __name__ == "__main__":
    unittest.main()
