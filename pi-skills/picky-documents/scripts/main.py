"""Create, inspect and review local Word files without opening Word."""

import argparse
import json
from copy import deepcopy
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path

from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Mm, Pt, RGBColor
from docx.text.paragraph import Paragraph
from docx.text.run import Run


def create(blocks):
    if not isinstance(blocks, list) or not blocks:
        raise ValueError("Expected a nonempty list of document blocks")
    doc = Document()
    section = doc.sections[0]
    section.page_width, section.page_height = Mm(210), Mm(297)
    section.top_margin = section.bottom_margin = Mm(24)
    section.left_margin = section.right_margin = Mm(25)
    normal = doc.styles["Normal"]
    normal.font.size = Pt(11)
    normal.font.color.rgb = RGBColor.from_string("1E3145")
    normal.paragraph_format.space_after = Pt(8)
    normal.paragraph_format.line_spacing = 1.25
    for block in blocks:
        if isinstance(block, str):
            doc.add_paragraph(block)
            continue
        if not isinstance(block, dict) or len(block) != 1:
            raise ValueError("Each block needs one heading, list, table or paragraph")
        kind, value = next(iter(block.items()))
        if kind in ("title", "heading", "subheading"):
            doc.add_heading(value, level=("title", "heading", "subheading").index(kind))
        elif kind in ("bullets", "numbered") and isinstance(value, list):
            for item in value:
                doc.add_paragraph(item, style="List Bullet" if kind == "bullets" else "List Number")
        elif kind == "table" and isinstance(value, list):
            if not value or not value[0] or any(not isinstance(row, list) or len(row) != len(value[0]) for row in value):
                raise ValueError("Provide a rectangular table with a header row")
            table = doc.add_table(rows=len(value), cols=len(value[0]))
            table.style = "Light Shading Accent 1"
            for row, cells in zip(table.rows, value):
                for cell, text in zip(row.cells, cells):
                    cell.text = str(text)
        else:
            raise ValueError(f"Invalid document block: {kind}")
    return doc


def paragraphs(doc):
    # Iterate once in reading order, including table cells without duplicating merged cells.
    return [Paragraph(p, doc) for p in doc.element.body.xpath(".//w:p")]


def inspect(doc):
    items = []
    for index, p in enumerate(paragraphs(doc), 1):
        # python-docx omits tracked insertions from Paragraph.text.
        visible = p._p.xpath("./w:r | ./w:hyperlink/w:r | ./w:ins/w:r")
        items.append({"paragraph": index, "style": p.style.name,
                      "text": "".join(Run(r, p).text for r in visible)})
    return {
        "paragraphs": items,
        "tables": len(doc.tables),
        "comments": [{"author": c.author, "text": c.text} for c in doc.comments],
        "revisions": [{"type": node.tag.split("}")[-1], "author": node.get(qn("w:author")),
                       "text": "".join(t.text or "" for t in node.iter(qn("w:t"), qn("w:delText")))}
                      for node in doc.element.body.xpath(".//w:ins | .//w:del")],
    }


def replacement_runs(p, find, replacement):
    # Replace a single literal span, even when Word has split it into several runs.
    if not find or not isinstance(find, str) or not isinstance(replacement, str):
        raise ValueError("Provide a nonempty find string and a replacement string")
    if p._p.xpath("./w:ins | ./w:del | ./w:hyperlink | .//w:fldChar | .//w:fldSimple"):
        raise ValueError("This paragraph has fields, links or revisions. Use a targeted script.")
    runs = p.runs
    text = "".join(r.text for r in runs)
    start = text.find(find)
    if start < 0 or text.find(find, start + 1) >= 0:
        raise ValueError(f"Expected exactly one match for {find!r} in the selected paragraph")
    end = start + len(find)
    affected = []
    offset = 0
    for run in runs:
        limit = offset + len(run.text)
        if offset < end and limit > start:
            if any(c.tag not in {qn("w:t"), qn("w:rPr")} for c in run._r):
                raise ValueError("Replacement would affect a non-text run")
            if affected and affected[-1][0]._r.getnext() is not run._r:
                raise ValueError("Replacement would cross a bookmark or another markup boundary")
            affected.append((run, max(0, start - offset), min(len(run.text), end - offset)))
        offset = limit
    return affected


def fragment(run, text):
    node = deepcopy(run._r)
    Run(node, run._parent).text = text
    return node


def change_text(p, change, author, next_id, track):
    replacement = change["replace"]
    affected = replacement_runs(p, change["find"], replacement)
    first, start, _ = affected[0]
    last, _, end = affected[-1]
    insert = first._r.addprevious
    if start:
        insert(fragment(first, first.text[:start]))
    if track:
        def revision(tag):
            element = OxmlElement(tag)
            element.set(qn("w:id"), str(next(next_id)))
            element.set(qn("w:author"), author)
            element.set(qn("w:date"), datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))
            insert(element)
            return element

        deletion = revision("w:del")
        for run, left, right in affected:
            deleted = fragment(run, run.text[left:right])
            for node in deleted.xpath("./w:t"):
                node.tag = qn("w:delText")
            deletion.append(deleted)
    if replacement:
        added = fragment(first, replacement)
        if track:
            revision("w:ins").append(added)
        else:
            insert(added)
    if end < len(last.text):
        insert(fragment(last, last.text[end:]))
    for run, _, _ in affected:
        p._p.remove(run._r)


def edit(doc, changes, author, track):
    from itertools import count

    if not isinstance(changes, list) or not changes:
        raise ValueError("Provide at least one edit")
    items = paragraphs(doc)
    ids = [int(x) for x in doc.element.xpath(".//@w:id") if x.isdigit()]
    next_id = count(max(ids, default=0) + 1)
    for change in changes:
        index = change["paragraph"]
        if type(index) is not int or not 1 <= index <= len(items):
            raise ValueError(f"Unknown paragraph {index}")
        p = items[index - 1]
        if change.get("comment"):
            if not p.runs:
                raise ValueError("A comment needs an existing text run")
            doc.add_comment(p.runs, text=change["comment"], author=author, initials="")
        if "replace" in change:
            change_text(p, change, author, next_id, track)
        elif not change.get("comment"):
            raise ValueError("Provide replace and find, or a comment")
    return doc


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("inspect").add_argument("source", type=Path)
    for command in ("create", "edit"):
        action = commands.add_parser(command)
        if command == "edit":
            action.add_argument("source", type=Path)
            action.add_argument("--author", default="Picky")
            action.add_argument("--track", action="store_true")
        action.add_argument("spec", type=Path)
        action.add_argument("output", type=Path)
    args = parser.parse_args()
    if args.command == "inspect":
        return inspect(Document(args.source))
    data = json.loads(args.spec.read_text(encoding="utf-8"))
    doc = create(data) if args.command == "create" else edit(Document(args.source), data, args.author, args.track)
    if args.output.suffix.lower() != ".docx":
        raise ValueError("Output must be a new .docx file")
    buffer = BytesIO()
    doc.save(buffer)
    result = inspect(Document(buffer))
    with args.output.open("xb") as output:
        output.write(buffer.getbuffer())
    return {"path": str(args.output.resolve()), "paragraphs": len(result["paragraphs"]),
            "tables": result["tables"], "comments": len(result["comments"]), "revisions": len(result["revisions"])}


if __name__ == "__main__":
    try:
        print(json.dumps(main(), ensure_ascii=False))
    except Exception as exc:
        raise SystemExit(f"DOCX: {exc}")
