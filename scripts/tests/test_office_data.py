"""End-to-end file contracts for Picky's optional local PDF and spreadsheet skills."""

import csv
import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path


SKILLS = Path(__file__).resolve().parents[2] / "pi-skills"


class OfficeCommandTest(unittest.TestCase):
    def setUp(self):
        workspace = tempfile.TemporaryDirectory(prefix="Picky office ")
        self.addCleanup(workspace.cleanup)
        self.folder = Path(workspace.name)

    def invoke(self, *args, success=True):
        entry = SKILLS / self.skill / "scripts" / "main.py"
        result = subprocess.run([sys.executable, str(entry), *args], cwd=self.folder,
                                text=True, capture_output=True, timeout=45)
        if not success:
            self.assertNotEqual(result.returncode, 0)
            return result
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)


@unittest.skipUnless(all(importlib.util.find_spec(module) for module in
                         ("pypdf", "pdfplumber", "pypdfium2", "PIL", "reportlab")),
                     "requires the optional PDF skill dependencies")
class PdfTests(OfficeCommandTest):
    skill = "picky-pdf"

    def test_korean_text_survives_splitting_and_merging_in_requested_order(self):
        from PIL import Image
        from pypdf import PdfReader

        source = self.folder / "보고서 원문.txt"
        source.write_text("원본 & 검토\n첫번째\f두번째", encoding="utf-8")
        report = self.folder / "보고서.pdf"
        self.invoke("create", source, "--title", "검토용", "-o", report)
        self.assertEqual(len(PdfReader(report).pages), 2)
        self.invoke("split", report, "-o", "parts")
        self.invoke("merge", "parts/page-0002.pdf", "parts/page-0001.pdf", "-o", "joined.pdf")
        data = self.invoke("extract", "joined.pdf")
        self.assertEqual([p["page"] for p in data["pages"]], [1, 2])
        self.assertIn("두번째", data["pages"][0]["text"])
        self.assertIn("첫번째", data["pages"][1]["text"])
        self.invoke("select", "joined.pdf", "--pages", "2", "-o", "only.pdf")
        self.assertEqual(len(PdfReader(self.folder / "only.pdf").pages), 1)
        self.invoke("render", "only.pdf", "-o", "pages")
        with Image.open(self.folder / "pages/page-0001.png") as image:
            self.assertNotEqual(image.convert("L").getextrema(), (255, 255))
        original = report.read_bytes()
        self.invoke("select", report, "--pages", "1", "-o", report, success=False)
        self.assertEqual(report.read_bytes(), original)

    def test_extract_finds_table_on_requested_source_page_and_flags_blank_page(self):
        from reportlab.pdfgen.canvas import Canvas

        source = self.folder / "quote.pdf"
        canvas = Canvas(str(source), pagesize=(300, 200))
        canvas.showPage()
        canvas.grid([20, 120, 220], [60, 110, 160])
        for x, y, text in [(30, 130, "Item"), (130, 130, "Price"), (30, 80, "Desk"), (130, 80, "350")]:
            canvas.drawString(x, y, text)
        canvas.save()
        self.invoke("extract", source, "--tables", "lines", "--pages", "2", "-o", "data.json")
        data = json.loads((self.folder / "data.json").read_text(encoding="utf-8"))
        self.assertEqual(data["source"], str(source))
        self.assertEqual([p["page"] for p in data["pages"]], [2])
        self.assertEqual(data["pages"][0]["tables"][0]["rows"], [["Item", "Price"], ["Desk", "350"]])
        checks = self.invoke("check", source)
        self.assertEqual([p["uniform"] for p in checks["pages"]], [True, False])
        self.invoke("select", source, "--pages", "3", "-o", "invalid.pdf", success=False)
        self.assertFalse((self.folder / "invalid.pdf").exists())


@unittest.skipUnless(importlib.util.find_spec("openpyxl"), "requires the optional spreadsheet skill dependencies")
class SpreadsheetTests(OfficeCommandTest):
    skill = "picky-spreadsheets"

    def test_report_keeps_ids_and_untrusted_text_literal_and_calculates_expected_total(self):
        from openpyxl import load_workbook

        source = self.folder / "매출.csv"
        source.write_text("코드,금액,설명\n0007,120.30,=1+1\n0022,-20,  @SUM(A1)\n", encoding="utf-8-sig")
        report = self.folder / "매출.xlsx"
        result = self.invoke("create", source, "--sheet", "매출", "--sum", "B", "--chart", "B", "-o", report)
        self.assertEqual(result["expectedSums"], {"B": "100.30"})
        sheet = load_workbook(report)["매출"]
        self.assertEqual(sheet["A2"].value, "0007")
        self.assertEqual(sheet["B2"].value, 120.30)
        self.assertEqual((sheet["C2"].value, sheet["C2"].data_type), ("=1+1", "s"))
        self.assertEqual(sheet["B4"].value, "=SUM(B2:B3)")
        self.assertEqual(sheet.freeze_panes, "A2")
        self.assertEqual(sheet.auto_filter.ref, "A1:C3")
        with zipfile.ZipFile(report) as package:
            self.assertTrue(any(name.startswith("xl/charts/chart") for name in package.namelist()))
        checks = self.invoke("check", report)
        self.assertFalse(checks["recalculated"])
        self.assertEqual(checks["formulas"], 1)
        self.assertEqual(checks["uncachedOrBlank"], 1)
        self.assertEqual(self.invoke("read", report, "--start", "3", "--rows", "1")["rows"][0][1], -20)
        self.invoke("export", report, "-o", "safe.csv")
        with (self.folder / "safe.csv").open(encoding="utf-8-sig", newline="") as stream:
            rows = list(csv.reader(stream))
        self.assertEqual(rows[1][2], "'=1+1")
        self.assertEqual(rows[2][2], "'  @SUM(A1)")
        self.assertEqual(rows[2][1], "-20")
        self.assertEqual(rows[3][1], "'=SUM(B2:B3)")
        original = source.read_bytes()
        self.invoke("export", report, "-o", source, success=False)
        self.assertEqual(source.read_bytes(), original)

    def test_check_reports_broken_formula_and_cell_errors_by_sheet_and_address(self):
        from openpyxl import Workbook

        doc = Workbook()
        doc.active["A1"] = '=IF(1,"#REF!","")'
        sheet = doc.create_sheet("검토")
        sheet["A2"] = "=#REF!+1"
        sheet["B2"] = "=SUM(A1:A2"
        sheet["C2"] = "#DIV/0!"
        doc.save(self.folder / "broken.xlsx")
        result = self.invoke("check", "broken.xlsx", success=False)
        problems = json.loads(result.stdout)["issues"]
        self.assertEqual([(item["sheet"], item["cell"]) for item in problems],
                         [("검토", "A2"), ("검토", "B2"), ("검토", "C2")])

    def test_rejects_ambiguous_numeric_data_instead_of_silently_dropping_a_row(self):
        source = self.folder / "sales.tsv"
        source.write_text("name\tamount\nItem\t1,00\n", encoding="utf-8")
        result = self.invoke("create", source, "--sum", "B", "-o", "new.xlsx", success=False)
        self.assertIn("B2", result.stderr)
        self.assertFalse((self.folder / "new.xlsx").exists())


if __name__ == "__main__":
    unittest.main()
