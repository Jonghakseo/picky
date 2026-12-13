"""Build, inspect and update PowerPoint presentations on this Mac."""

import argparse
import json
import math
import unicodedata
from io import BytesIO
from itertools import combinations
from pathlib import Path

from PIL import Image
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE_TYPE
from pptx.util import Pt


INK = "12283E"
ACCENT = "007367"


def format_text(p, text, size, color=INK, bold=False):
    p.text = str(text)
    p.font.size = Pt(size)
    p.font.bold = bold
    p.font.color.rgb = RGBColor.from_string(color)
    p.line_spacing = 1.12


def box(slide, x, y, w, h, lines, size, color=INK, bold=False):
    frame = slide.shapes.add_textbox(Pt(x), Pt(y), Pt(w), Pt(h)).text_frame
    frame.auto_size = None
    frame.word_wrap = True
    frame.margin_left = frame.margin_right = frame.margin_top = frame.margin_bottom = 0
    for index, line in enumerate(lines):
        p = frame.add_paragraph() if index else frame.paragraphs[0]
        format_text(p, line, size, color, bold)
        if index:
            p.space_before = Pt(14)


def add_table(slide, rows):
    if not isinstance(rows, list) or not rows or not rows[0] or any(
        not isinstance(row, list) or len(row) != len(rows[0]) for row in rows
    ):
        raise ValueError("Provide a rectangular table with a header row")
    height = min(310, len(rows) * 46)
    table = slide.shapes.add_table(len(rows), len(rows[0]), Pt(56), Pt(150), Pt(848), Pt(height)).table
    for r, row in enumerate(rows):
        for c, text in enumerate(row):
            cell = table.cell(r, c)
            cell.fill.solid()
            cell.fill.fore_color.rgb = RGBColor.from_string(ACCENT if not r else "F0F5F8" if r % 2 else "FFFFFF")
            format_text(cell.text_frame.paragraphs[0], text, 17, "FFFFFF" if not r else INK, r == 0)


def create(spec, base):
    deck = Presentation()
    deck.slide_width, deck.slide_height = Pt(960), Pt(540)
    if not isinstance(spec, list) or not spec:
        raise ValueError("Expected a nonempty array of slides")
    for index, item in enumerate(spec, 1):
        slide = deck.slides.add_slide(deck.slide_layouts[6])
        title = item["title"]
        if not isinstance(title, str) or not title.strip():
            raise ValueError("Each slide needs a title")
        cover = not any(k in item for k in ("body", "table", "image"))
        if cover:
            slide.background.fill.solid()
            slide.background.fill.fore_color.rgb = RGBColor.from_string(INK)
            box(slide, 56, 138, 848, 134, [title], 48, "FFFFFF", True)
            if item.get("subtitle"):
                box(slide, 58, 284, 844, 136, [item["subtitle"]], 25, "9DEADB")
        else:
            if "subtitle" in item or ("table" in item and ("image" in item or "body" in item)):
                raise ValueError("Use title with subtitle, table, or body and optional image")
            box(slide, 56, 45, 848, 90, [title], 34, INK, True)
            if "table" in item:
                add_table(slide, item["table"])
            if "body" in item:
                if not isinstance(item["body"], list) or not item["body"]:
                    raise ValueError("body must contain an array of paragraphs")
                box(slide, 56, 150, 420 if "image" in item else 848, 310, item["body"], 23)
            if "image" in item:
                path = base / item["image"]
                width = 395 if "body" in item else 848
                with Image.open(path) as image:
                    scale = min(width / image.width, 310 / image.height)
                    w, h = image.width * scale, image.height * scale
                slide.shapes.add_picture(str(path), Pt(904 - (width + w) / 2), Pt(305 - h / 2), Pt(w), Pt(h))
        box(slide, 56, 492, 160, 24, [f"{index:02}   /   {len(spec):02}"], 13, "9DEADB" if cover else ACCENT, True)
        if item.get("notes"):
            slide.notes_slide.notes_text_frame.text = item["notes"]
    return deck


def estimate_height(frame, width):
    # Theme fonts, line breaking and autofit need a renderer. Estimate only.
    width = max(1, width - frame.margin_left.pt - frame.margin_right.pt)
    total = frame.margin_top.pt + frame.margin_bottom.pt
    for p in frame.paragraphs:
        lengths = [(r.font.size or p.font.size or Pt(18)).pt for r in p.runs]
        size = max(lengths, default=18)
        for line in p.text.split("\v"):
            em = sum(1 if unicodedata.east_asian_width(c) in ("F", "W") else 0.55 for c in line)
            total += max(1, math.ceil(size * em / width)) * size * 1.18
        total += (p.space_before or Pt(0)).pt + (p.space_after or Pt(0)).pt
    return total


def inspect(deck):
    slides, warnings = [], []
    for index, slide in enumerate(deck.slides, 1):
        content, regions = [], []
        for shape in slide.shapes:
            item = {"shape": shape.shape_id, "name": shape.name}
            label = f"slide {index}, shape {shape.shape_id}"
            x, y, w, h = shape.left, shape.top, shape.width, shape.height
            if min(x, y) < 0 or x + w > deck.slide_width or y + h > deck.slide_height:
                warnings.append(f"{label} extends past the slide")
            if shape.has_table:
                table = shape.table
                item["table"] = [[cell.text for cell in row.cells] for row in table.rows]
                for row in table.rows:
                    if any(not cell.is_spanned and not cell.is_merge_origin and
                           estimate_height(cell.text_frame, col.width.pt) > row.height.pt + 2
                           for col, cell in zip(table.columns, row.cells)):
                        warnings.append(f"{label} has a row that may overflow")
                        break
            elif shape.has_text_frame and shape.text:
                item["paragraphs"] = [p.text for p in shape.text_frame.paragraphs]
                if estimate_height(shape.text_frame, w.pt) > h.pt + 2:
                    warnings.append(f"{label} text may overflow")
            if "paragraphs" in item or shape.has_table or shape.has_chart or shape.shape_type == MSO_SHAPE_TYPE.PICTURE:
                regions.append((shape.shape_id, x, y, x + w, y + h))
            content.append(item)
        for a, b in combinations(regions, 2):
            if min(a[3], b[3]) > max(a[1], b[1]) + Pt(2) and min(a[4], b[4]) > max(a[2], b[2]) + Pt(2):
                warnings.append(f"slide {index}, shapes {a[0]} and {b[0]} overlap")
        notes = slide.notes_slide.notes_text_frame if slide.has_notes_slide else None
        slides.append({"slide": index, "shapes": content, "notes": notes.text if notes else ""})
    return {"slides": slides, "warnings": warnings}


def edit(deck, changes):
    if not isinstance(changes, list) or not changes:
        raise ValueError("Provide at least one edit")
    for change in changes:
        index = change["slide"]
        if type(index) is not int or not 1 <= index <= len(deck.slides):
            raise ValueError(f"Unknown slide {index}")
        slide = deck.slides[index - 1]
        shape = next((s for s in slide.shapes if s.shape_id == change["shape"]), None)
        if shape is None:
            raise ValueError(f"Unknown shape on slide {index}")
        if shape.has_table:
            row, col = change["cell"]
            if not (1 <= row <= len(shape.table.rows) and 1 <= col <= len(shape.table.columns)):
                raise ValueError("Invalid cell coordinates")
            frame = shape.table.cell(row - 1, col - 1).text_frame
        else:
            frame = shape.text_frame
        number = change.get("paragraph", 1)
        if type(number) is not int or not 1 <= number <= len(frame.paragraphs):
            raise ValueError(f"Unknown paragraph {number}")
        p = frame.paragraphs[number - 1]
        runs = p.runs
        text = "".join(run.text for run in runs)
        if p.text != text:
            raise ValueError("A paragraph with fields or soft breaks needs a targeted script")
        find = change["find"]
        start = text.find(find)
        if not find or start < 0 or text.find(find, start + 1) >= 0:
            raise ValueError("Expected a unique literal match in the selected paragraph")
        offset = 0
        for run in runs:
            limit = offset + len(run.text)
            if start < limit and offset < start + len(find):
                prefix = run.text[:max(start - offset, 0)]
                suffix = run.text[start + len(find) - offset:]
                run.text = prefix + (change["replace"] if start >= offset else "") + suffix
            offset = limit
    return deck


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("inspect").add_argument("source", type=Path)
    for command in ("create", "edit"):
        action = commands.add_parser(command)
        if command == "edit":
            action.add_argument("source", type=Path)
        action.add_argument("spec", type=Path)
        action.add_argument("output", type=Path)
    args = parser.parse_args()
    if args.command == "inspect":
        return inspect(Presentation(args.source))
    data = json.loads(args.spec.read_text(encoding="utf-8"))
    deck = create(data, args.spec.parent) if args.command == "create" else edit(Presentation(args.source), data)
    if args.output.suffix.lower() != ".pptx":
        raise ValueError("Output must be a new .pptx file")
    buffer = BytesIO()
    deck.save(buffer)
    result = inspect(Presentation(buffer))
    with args.output.open("xb") as output:
        output.write(buffer.getbuffer())
    return {"path": str(args.output.resolve()), "slides": len(result["slides"]), "warnings": result["warnings"]}


if __name__ == "__main__":
    try:
        print(json.dumps(main(), ensure_ascii=False))
    except Exception as exc:
        raise SystemExit(f"PPTX: {exc}")
