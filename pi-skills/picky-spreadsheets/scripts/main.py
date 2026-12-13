"""Read CSV/XLSX, build an editable report, export safe CSV, and inspect formulas."""

import argparse
import csv
import json
import re
import sys
import unicodedata
from contextlib import closing, contextmanager
from decimal import Decimal
from itertools import islice
from pathlib import Path

from openpyxl import Workbook, load_workbook
from openpyxl.chart import BarChart, Reference
from openpyxl.formula.tokenizer import Tokenizer, TokenizerError
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import column_index_from_string, get_column_letter


@contextmanager
def new_file(path, mode, **options):
    with path.open(mode, **options) as output:
        try:
            yield output
        except BaseException:
            path.unlink(missing_ok=True)
            raise


def csv_rows(args):
    delimiter = "\t" if args.source.suffix.lower() == ".tsv" else ","
    with args.source.open(encoding=args.encoding, newline="") as stream:
        yield from csv.reader(stream, delimiter=delimiter, strict=True)


def worksheet(book, name):
    if name is None:
        return book.worksheets[0]
    if name not in book.sheetnames:
        raise ValueError(f"Sheet {name!r} not found. Available sheets: {book.sheetnames}")
    return book[name]


def read(args):
    if min(args.start, args.rows, args.columns) < 1:
        raise ValueError("Row numbers and preview dimensions must be positive.")
    preview = {"source": str(args.source), "startRow": args.start}
    if args.source.suffix.lower() in (".csv", ".tsv"):
        rows = islice(csv_rows(args), args.start - 1, args.start - 1 + args.rows)
        preview["rows"] = [row[:args.columns] for row in rows]
    else:
        with closing(load_workbook(args.source, read_only=True, data_only=args.values)) as book:
            sheet = worksheet(book, args.sheet)
            preview.update(sheets=book.sheetnames, sheet=sheet.title, bounds=sheet.calculate_dimension(force=True))
            preview["rows"] = list(sheet.iter_rows(
                min_row=args.start, max_row=min(sheet.max_row, args.start + args.rows - 1),
                max_col=min(sheet.max_column, args.columns), values_only=True,
            ))
    return preview


def number(text, coordinate):
    if not text.strip():
        return None
    if not re.fullmatch(r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)", text.strip()):
        raise ValueError(f"{coordinate} needs a plain decimal number. Check separators, labels and units.")
    value = Decimal(text.strip())
    if len(value.as_tuple().digits) > 15 or value.adjusted() < -307:
        raise ValueError(f"{coordinate} exceeds Excel numeric precision. Keep this column as text.")
    return value


def create(args):
    rows = csv_rows(args)
    header = next(rows, [])
    if not header or len(header) > 16384:
        raise ValueError("Supply a header row with 1 to 16384 columns.")
    columns = {get_column_letter(i) for i in range(1, len(header) + 1)}
    numeric = set(args.number + args.sum)
    if args.chart:
        numeric.add(args.chart)
    requested = numeric | ({args.categories} if args.chart else set())
    if not requested <= columns:
        raise ValueError(f"Missing column(s): {sorted(requested - columns)}")
    book = Workbook()
    sheet = book.active
    sheet.title = args.sheet or "Report"
    if len(sheet.title) > 31:
        raise ValueError("Excel sheet titles must be at most 31 characters.")
    widths = [8] * len(header)
    head_fill = PatternFill("solid", fgColor="155968")
    head_font = Font(bold=True, color="FFFFFF")
    band = PatternFill("solid", fgColor="EFF6F7")
    totals = {column: Decimal(0) for column in args.sum}

    def add_row(index, fields):
        if len(fields) != len(header):
            raise ValueError(f"Row {index} has {len(fields)} fields. Expected {len(header)}.")
        for offset, raw in enumerate(fields):
            if len(raw) > 32767:
                raise ValueError(f"Row {index}, column {offset + 1} exceeds Excel's text limit.")
            cell = sheet.cell(index, offset + 1)
            column = cell.column_letter
            if index > 1 and column in numeric:
                cell.value = number(raw, cell.coordinate)
                cell.number_format = "#,##0.00"
                if column in totals and cell.value is not None:
                    totals[column] += cell.value
            else:
                # CSV is data. Even a string starting with "=" must stay literal in the workbook.
                cell.value = raw
                cell.data_type = "s"
            if index == 1:
                cell.font = head_font
                cell.fill = head_fill
            elif index % 2 == 0:
                cell.fill = band
            width = sum(2 if unicodedata.east_asian_width(c) in "WF" else 1 for c in raw)
            widths[offset] = min(55, max(widths[offset], width + 4))
            if width > 50 or "\n" in raw:
                cell.alignment = Alignment(wrap_text=True, vertical="top")

    add_row(1, header)
    for index, row in enumerate(rows, 2):
        add_row(index, row)
    end = sheet.max_row
    if end == 1:
        raise ValueError("At least one data row is required.")
    sheet.freeze_panes = "A2"
    sheet.auto_filter.ref = sheet.dimensions
    sheet.row_dimensions[1].height = 24
    for index, width in enumerate(widths, 1):
        sheet.column_dimensions[get_column_letter(index)].width = width
    for column in totals:
        cell = sheet[f"{column}{end + 1}"]
        cell.value = f"=SUM({column}2:{column}{end})"
        cell.font = Font(bold=True, color="155968")
        cell.number_format = "#,##0.00"
    if args.chart:
        series = column_index_from_string(args.chart)
        categories = column_index_from_string(args.categories)
        chart = BarChart()
        chart.title = header[series - 1]
        chart.legend = None
        chart.add_data(Reference(sheet, min_col=series, min_row=1, max_row=end), titles_from_data=True)
        chart.set_categories(Reference(sheet, min_col=categories, min_row=2, max_row=end))
        sheet.add_chart(chart, get_column_letter(len(header) + 2) + "2")
    with new_file(args.output, "xb") as stream:
        book.save(stream)
    return {"output": str(args.output), "sheet": sheet.title, "dataRows": end - 1,
            "expectedSums": {key: str(value) for key, value in totals.items()}}


def safe_field(value):
    if isinstance(value, str):
        key = unicodedata.normalize("NFKC", value).lstrip(" \t\r\n\v\f\ufeff")
        if key.startswith(("=", "+", "-", "@")) or value.startswith(("\t", "\r", "\n")):
            return "'" + value
    return value


def export(args):
    with closing(load_workbook(args.source, read_only=True, data_only=args.values)) as book:
        sheet = worksheet(book, args.sheet)
        with new_file(args.output, "x", encoding="utf-8-sig", newline="") as stream:
            writer = csv.writer(stream, quoting=csv.QUOTE_ALL)
            for row in sheet.iter_rows(values_only=True):
                writer.writerow(safe_field(value) for value in row)
        return {"output": str(args.output), "sheet": sheet.title, "cachedValues": args.values}


def formula_issue(expression):
    if not isinstance(expression, str):
        return None  # Array and data table formulas are not ordinary A1 expressions.
    try:
        tokens = Tokenizer(expression).items
    except (TokenizerError, IndexError) as error:
        return str(error)
    if not tokens:
        return "Empty formula"
    depth = 0
    for token in tokens:
        if token.subtype == "ERROR" or (token.subtype == "RANGE" and "#REF!" in token.value.upper()):
            return token.value
        if token.subtype == "OPEN":
            depth += 1
        elif token.subtype == "CLOSE":
            depth -= 1
            if depth < 0:
                break
    if depth:
        return "Unbalanced formula"
    if tokens[-1].type == "OPERATOR-INFIX":
        return "Missing operand"
    return None


def check(args):
    issues = []
    formulas = missing = 0
    with closing(load_workbook(args.source, read_only=True)) as source, \
            closing(load_workbook(args.source, read_only=True, data_only=True)) as cached:
        for sheet in source.worksheets:
            for row, values in zip(sheet.rows, cached[sheet.title].rows):
                for cell, value in zip(row, values):
                    issue = None
                    if cell.data_type == "f":
                        formulas += 1
                        issue = formula_issue(cell.value)
                        if value.value is None:
                            missing += 1
                    if value.data_type == "e":
                        issue = value.value
                    if issue:
                        issues.append({"sheet": sheet.title, "cell": cell.coordinate, "error": str(issue)})
    return {"sheets": source.sheetnames, "formulas": formulas, "uncachedOrBlank": missing,
            "recalculated": False, "issues": issues}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name, action, help_text in (
        ("read", read, "Preview CSV, TSV or one sheet of an XLSX file."),
        ("create", create, "Convert CSV or TSV with a header to a new XLSX report."),
        ("export", export, "Export one worksheet to a new UTF-8 CSV, protecting formula-like text."),
        ("check", check, "Find common formula and cached cell errors without recalculation."),
    ):
        command = commands.add_parser(name, help=help_text)
        command.set_defaults(action=action)
        command.add_argument("source", type=Path)
        if name != "check":
            command.add_argument("--sheet")
        if name in ("create", "export"):
            command.add_argument("-o", "--output", type=Path, required=True)
        if name in ("read", "create"):
            command.add_argument("--encoding", default="utf-8-sig", help="CSV/TSV input encoding")
        if name in ("read", "export"):
            command.add_argument("--values", action="store_true", help="Use cached formula results (can be missing or stale)")
        if name == "read":
            command.add_argument("--start", type=int, default=1)
            command.add_argument("--rows", type=int, default=25)
            command.add_argument("--columns", type=int, default=20)
        if name == "create":
            command.add_argument("--number", action="append", type=str.upper, default=[], help="Numeric column letter, repeatable")
            command.add_argument("--sum", action="append", type=str.upper, default=[], help="Numeric column to sum, repeatable")
            command.add_argument("--chart", type=str.upper, help="Column letter for bar chart values")
            command.add_argument("--categories", type=str.upper, default="A", help="Chart labels column (default A)")
    args = parser.parse_args()
    try:
        result = args.action(args)
        print(json.dumps(result, default=str, ensure_ascii=False))
        if result.get("issues"):
            sys.exit(1)
    except Exception as error:
        sys.exit(f"{args.command} failed: {error}")


if __name__ == "__main__":
    main()
