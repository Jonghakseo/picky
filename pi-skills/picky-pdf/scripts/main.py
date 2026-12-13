"""Picky's local PDF operations. Page numbers in all commands and results start at 1."""

import argparse
import json
import sys
from contextlib import contextmanager
from pathlib import Path
from xml.sax.saxutils import escape

from pypdf import PdfReader, PdfWriter


@contextmanager
def new_file(path):
    with path.open("xb") as stream:
        try:
            yield stream
        except BaseException:
            path.unlink(missing_ok=True)
            raise


def pages(spec, count):
    if count == 0:
        raise ValueError("The PDF has no pages.")
    if not spec:
        return range(1, count + 1)
    selected = []
    for part in spec.split(","):
        first, dash, last = part.partition("-")
        start, end = int(first), int(last if dash else first)
        if not 1 <= start <= end <= count:
            raise ValueError(f"Page range {part} is outside 1-{count} or reversed.")
        selected.extend(range(start, end + 1))
    return list(dict.fromkeys(selected))


def extract(args):
    import pdfplumber

    with pdfplumber.open(args.source) as doc:
        numbers = pages(args.pages, len(doc.pages))
        records = []
        for number in numbers:
            page = doc.pages[number - 1]
            text = page.extract_text() or ""
            record = {"page": number, "text": text, "noText": not text.strip()}
            if args.tables:
                settings = {"vertical_strategy": args.tables, "horizontal_strategy": args.tables}
                record["tables"] = [
                    {"bbox": table.bbox, "rows": table.extract()}
                    for table in page.find_tables(settings)
                ]
            records.append(record)
            page.close()
    return {"source": str(args.source), "pages": records}


def write_pdf(writer, path):
    with new_file(path) as stream:
        writer.write(stream)
    return str(path)


def merge(args):
    writer = PdfWriter()
    for source in args.sources:
        writer.append(str(source))
    return {"pages": len(writer.pages), "output": write_pdf(writer, args.output)}


def split(args):
    reader = PdfReader(args.source)
    numbers = pages(args.pages, len(reader.pages))
    if args.command == "select":
        writer = PdfWriter()
        for number in numbers:
            writer.add_page(reader.pages[number - 1])
        return {"pages": list(numbers), "output": write_pdf(writer, args.output)}
    args.output.mkdir()
    outputs = []
    for number in numbers:
        writer = PdfWriter()
        writer.add_page(reader.pages[number - 1])
        outputs.append(write_pdf(writer, args.output / f"page-{number:04}.pdf"))
    return {"outputs": outputs}


def render(args):
    import pypdfium2 as pdfium

    if not 36 <= args.dpi <= 300:
        raise ValueError("Choose a resolution from 36 to 300 dpi.")
    results = []
    scale = args.dpi / 72
    with pdfium.PdfDocument(str(args.source)) as doc:
        numbers = pages(args.pages, len(doc))
        if args.output:
            args.output.mkdir()
        for number in numbers:
            page = doc[number - 1]
            width, height = page.get_size()
            if width * height * scale * scale > 40_000_000:
                raise ValueError(f"Page {number} is too large to render. Reduce --dpi.")
            bitmap = page.render(scale=scale)
            image = bitmap.to_pil()
            record = {"page": number, "pixels": image.size,
                      "uniform": all(low == high for low, high in image.getextrema())}
            if args.output:
                path = args.output / f"page-{number:04}.png"
                with new_file(path) as stream:
                    image.save(stream, format="PNG")
                record["output"] = str(path)
            results.append(record)
            image.close()
            bitmap.close()
            page.close()
        return {"source": str(args.source), "pageCount": len(doc), "pages": results}


def register_font(font_path):
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.cidfonts import UnicodeCIDFont
    from reportlab.pdfbase.ttfonts import TTFont, TTFError

    candidates = [font_path] if font_path else [
        Path("/System/Library/Fonts/AppleSDGothicNeo.ttc"),
        Path("/System/Library/Fonts/Supplemental/AppleGothic.ttf"),
    ]
    for path in candidates:
        if not font_path and not path.is_file():
            continue
        try:
            pdfmetrics.registerFont(TTFont("PickyBody", str(path)))
            return "PickyBody", True
        except TTFError:
            if font_path:
                raise
    name = "HYSMyeongJo-Medium"
    pdfmetrics.registerFont(UnicodeCIDFont(name))
    return name, False


def create(args):
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer

    text = args.source.read_text(encoding="utf-8-sig")
    if not text.strip():
        raise ValueError("Provide a nonempty UTF-8 text file.")
    font, embedded = register_font(args.font)
    body = ParagraphStyle("body", fontName=font, fontSize=11, leading=18,
                          textColor=colors.HexColor("#223447"), wordWrap="CJK", spaceAfter=4)
    heading = ParagraphStyle("heading", parent=body, fontSize=21, leading=30,
                             textColor=colors.HexColor("#105B68"), spaceAfter=16)
    story = [Paragraph(escape(args.title), heading)] if args.title else []
    for i, section in enumerate(text.split("\f")):
        if i:
            story.append(PageBreak())
        for line in section.splitlines():
            story.append(Paragraph(escape(line), body) if line.strip() else Spacer(1, 8))

    def footer(canvas, document):
        canvas.setFont("Helvetica", 9)
        canvas.setFillColor(colors.HexColor("#506375"))
        canvas.drawRightString(A4[0] - 54, 32, str(document.page))

    with new_file(args.output) as stream:
        document = SimpleDocTemplate(stream, pagesize=A4, title=args.title or args.source.stem,
                                     leftMargin=54, rightMargin=54, topMargin=52, bottomMargin=52)
        document.build(story, onFirstPage=footer, onLaterPages=footer)
    return {"output": str(args.output), "font": font, "embeddedBodyFont": embedded}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name, action, help_text in (
        ("extract", extract, "Extract text and optional tables with source pages."),
        ("check", render, "Decode pages and flag uniform images for review."),
        ("render", render, "Save PNG previews in a new directory."),
        ("select", split, "Copy selected pages to one new PDF."),
        ("split", split, "Write individual PDFs in a new directory."),
        ("merge", merge, "Combine PDFs in the supplied order."),
        ("create", create, "Typeset a UTF-8 plain-text file as A4 pages."),
    ):
        command = commands.add_parser(name, help=help_text)
        command.set_defaults(action=action, output=None)
        if name == "merge":
            command.add_argument("sources", nargs="+", type=Path)
        else:
            command.add_argument("source", type=Path)
        if name not in ("merge", "create"):
            command.add_argument("--pages", help="1-based pages, e.g. 1,3-5 (default all)")
        if name != "check":
            command.add_argument("-o", "--output", type=Path, required=name != "extract")
        if name == "extract":
            command.add_argument("--tables", choices=["lines", "text"])
        if name in ("check", "render"):
            command.add_argument("--dpi", type=int, default=108)
        if name == "create":
            command.add_argument("--font", type=Path, help="TrueType font supporting the input language")
            command.add_argument("--title")
    args = parser.parse_args()
    try:
        result = args.action(args)
        if args.command == "extract" and args.output:
            with new_file(args.output) as stream:
                stream.write(json.dumps(result, ensure_ascii=False).encode("utf-8"))
            result = {"output": str(args.output), "pages": len(result["pages"])}
        print(json.dumps(result, ensure_ascii=False))
    except Exception as error:
        sys.exit(f"{args.command} failed: {error}")


if __name__ == "__main__":
    main()
