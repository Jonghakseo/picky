#!/usr/bin/env python3
"""Compile the Hub guide Markdown sources into `Picky/Resources/hub-guides.json`.

Source of truth: `docs/guides/{en,ko}/<id>.md`, one file per guide and language.

    ---
    id: voice
    kind: guide
    level: starter
    publishedOn: 2026-10-12
    order: 1
    ---

    # Ask by voice

    Summary paragraph.

    ## 1

    Caption paragraph.

    ![alt text](../../../Picky/Resources/HubGuides/guide-voice-1-en.gif)

    ## 2
    ...

Usage:
    python3 tools/hub-guides/catalog.py                       # write the JSON
    python3 tools/hub-guides/catalog.py --check               # fail if stale or invalid, never writes
    python3 tools/hub-guides/catalog.py --allow-missing-media # skip media existence (render prep)

Every run also checks that `docs/guides/{en,ko}/README.md` lists each guide with its current title and summary.

Standard library only. The compiled list is ordered by the frontmatter `order`
field; `order` itself is not part of the JSON.
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import re
import sys
from pathlib import Path

LOCALES = ("en", "ko")
KINDS = ("guide", "update")
LEVELS = ("starter", "beginner", "intermediate", "advanced")
MEDIA_SUFFIXES = (".png", ".gif")
GUIDES_DIR = Path("docs/guides")
MEDIA_DIR = Path("Picky/Resources/HubGuides")
JSON_PATH = Path("Picky/Resources/hub-guides.json")

FRONTMATTER_KEYS = ("id", "kind", "level", "publishedOn", "order")
_SCALAR = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
_ID = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
_STEP_HEADING = re.compile(r"^## (\S.*)$", re.MULTILINE)
_STEP_BODY = re.compile(r"^(?P<caption>.+?)\n\n!\[(?P<alt>[^\]\n]*)\]\((?P<url>[^)\s]+)\)$", re.DOTALL)


class GuideCatalogError(ValueError):
    """A source file is malformed or inconsistent."""


def _fail(path: Path | str, message: str) -> GuideCatalogError:
    return GuideCatalogError(f"{path}: {message}")


def parse_frontmatter(text: str, path: Path | str) -> tuple[dict[str, str], str]:
    lines = text.split("\n")
    if lines[0] != "---":
        raise _fail(path, "file must start with a '---' frontmatter block")
    try:
        end = lines.index("---", 1)
    except ValueError:
        raise _fail(path, "frontmatter block is not closed with '---'") from None
    meta: dict[str, str] = {}
    for number, line in enumerate(lines[1:end], start=2):
        key, separator, value = line.partition(": ")
        if not separator or not key:
            raise _fail(path, f"line {number}: expected 'key: value'")
        if key not in FRONTMATTER_KEYS:
            raise _fail(path, f"line {number}: unknown frontmatter key '{key}'")
        if key in meta:
            raise _fail(path, f"line {number}: duplicate frontmatter key '{key}'")
        if not _SCALAR.match(value):
            raise _fail(path, f"line {number}: '{key}' must be a plain unquoted value")
        meta[key] = value
    return meta, "\n".join(lines[end + 1 :])


def _validate_meta(meta: dict[str, str], path: Path) -> dict:
    for key in ("id", "kind", "publishedOn", "order"):
        if key not in meta:
            raise _fail(path, f"missing frontmatter key '{key}'")
    if not _ID.match(meta["id"]):
        raise _fail(path, f"invalid id '{meta['id']}'")
    if meta["id"] != path.stem:
        raise _fail(path, f"id '{meta['id']}' must match the file name '{path.stem}'")
    if meta["kind"] not in KINDS:
        raise _fail(path, f"kind must be one of {', '.join(KINDS)}")
    if meta["kind"] == "guide" and "level" not in meta:
        raise _fail(path, "guides require a 'level'")
    if "level" in meta and meta["level"] not in LEVELS:
        raise _fail(path, f"level must be one of {', '.join(LEVELS)}")
    try:
        datetime.datetime.strptime(meta["publishedOn"], "%Y-%m-%d")
    except ValueError:
        raise _fail(path, "publishedOn must be a valid yyyy-MM-dd date") from None
    if not re.fullmatch(r"[1-9][0-9]*", meta["order"]):
        raise _fail(path, "order must be a positive integer")
    return {**meta, "order": int(meta["order"])}


def _media_name(url: str, path: Path, media_dir: Path, allow_missing_media: bool) -> str:
    if "://" in url or url.startswith(("/", "\\", "#", "?")) or "%" in url or "\\" in url:
        raise _fail(path, f"media must be a relative file path, got '{url}'")
    target = Path(os.path.normpath(path.parent / url))
    if target.parent != Path(os.path.normpath(media_dir)):
        raise _fail(path, f"media '{url}' must point directly into {MEDIA_DIR}")
    if target.suffix not in MEDIA_SUFFIXES:
        raise _fail(path, f"media '{target.name}' must be .png or .gif")
    if not allow_missing_media and not target.is_file():
        raise _fail(path, f"media file {MEDIA_DIR / target.name} does not exist")
    return target.name


def parse_guide(path: Path, media_dir: Path, allow_missing_media: bool = False) -> dict:
    """Parse one Markdown file into {meta, title, summary, steps: [{caption, media}]}."""
    text = path.read_text(encoding="utf-8")
    if "\r" in text:
        raise _fail(path, "use LF line endings")
    raw_meta, body = parse_frontmatter(text, path)
    meta = _validate_meta(raw_meta, path)

    parts = _STEP_HEADING.split(body)
    preamble = parts[0].strip("\n")
    head = re.fullmatch(r"# (?P<title>\S[^\n]*)\n\n(?P<summary>[^\n](?:[^\n]|\n(?!\n))*)", preamble)
    if not head:
        raise _fail(path, "expected '# Title', a blank line, then one summary paragraph before the first step")
    title, summary = head["title"].strip(), head["summary"].strip()
    if not title or not summary:
        raise _fail(path, "title and summary must not be empty")

    steps = []
    # split() with one capture group yields: preamble, heading, content, heading, content...
    headings, contents = parts[1::2], parts[2::2]
    if not headings:
        raise _fail(path, "a guide needs at least one '## 1' step")
    for index, (heading, content) in enumerate(zip(headings, contents), start=1):
        if heading != str(index):
            raise _fail(path, f"step headings must be '## {index}' in order, found '## {heading}'")
        match = _STEP_BODY.match(content.strip("\n"))
        if not match or not match["caption"].strip():
            raise _fail(path, f"step {index} must be one caption paragraph followed by one image line")
        if "\n\n" in match["caption"]:
            raise _fail(path, f"step {index} caption must be a single paragraph")
        media = _media_name(match["url"], path, media_dir, allow_missing_media)
        steps.append({"caption": match["caption"].strip(), "media": media})
    return {"meta": meta, "title": title, "summary": summary, "steps": steps}


def compile_catalog(root: Path, allow_missing_media: bool = False) -> list[dict]:
    """Return the `hub-guides.json` payload compiled from `docs/guides` under `root`."""
    root = Path(root)
    media_dir = root / MEDIA_DIR
    parsed: dict[str, dict[str, dict]] = {}
    for locale in LOCALES:
        directory = root / GUIDES_DIR / locale
        if not directory.is_dir():
            raise GuideCatalogError(f"{directory}: missing locale directory")
        for path in sorted(directory.glob("*.md")):
            if path.name == "README.md":  # GitHub directory index, not a guide
                continue
            parsed.setdefault(path.stem, {})[locale] = parse_guide(path, media_dir, allow_missing_media)

    entries = []
    for guide_id, by_locale in parsed.items():
        for locale in LOCALES:
            if locale not in by_locale:
                other = next(iter(by_locale))
                raise GuideCatalogError(f"{GUIDES_DIR / locale / (guide_id + '.md')}: missing translation of {GUIDES_DIR / other / (guide_id + '.md')}")
        en, ko = by_locale["en"], by_locale["ko"]
        if en["meta"] != ko["meta"]:
            raise GuideCatalogError(f"{guide_id}: frontmatter differs between en and ko")
        if len(en["steps"]) != len(ko["steps"]):
            raise GuideCatalogError(f"{guide_id}: en has {len(en['steps'])} steps, ko has {len(ko['steps'])}")
        meta = en["meta"]
        entry = {
            "id": meta["id"],
            "kind": meta["kind"],
            "title": {"en": en["title"], "ko": ko["title"]},
            "summary": {"en": en["summary"], "ko": ko["summary"]},
            "publishedOn": meta["publishedOn"],
            "steps": [
                {
                    "media": {"en": a["media"], "ko": b["media"]},
                    "caption": {"en": a["caption"], "ko": b["caption"]},
                }
                for a, b in zip(en["steps"], ko["steps"])
            ],
        }
        if "level" in meta:
            entry["level"] = meta["level"]
        entries.append((meta["order"], entry))

    orders = [order for order, _ in entries]
    duplicated = sorted({order for order in orders if orders.count(order) > 1})
    if duplicated:
        raise GuideCatalogError(f"duplicate order value(s): {', '.join(map(str, duplicated))}")
    return [entry for _, entry in sorted(entries, key=lambda pair: pair[0])]


_INDEX_LINE = re.compile(r"^- \[(?P<title>[^\]\n]+)\]\((?P<id>[a-z0-9-]+)\.md\): (?P<summary>.+?)\s*$", re.MULTILINE)


def check_indexes(root: Path, entries: list[dict]) -> None:
    """Each locale's README.md lists every guide as `- [title](id.md): summary`, with the guide's own words.

    The index is written by hand for GitHub readers, so it drifts when a guide is retitled. A locale
    without a README.md is not checked.
    """
    guides = {entry["id"]: entry for entry in entries if entry["kind"] == "guide"}
    for locale in LOCALES:
        path = Path(root) / GUIDES_DIR / locale / "README.md"
        if not path.is_file():
            continue
        listed = {match["id"]: (match["title"], match["summary"]) for match in _INDEX_LINE.finditer(path.read_text(encoding="utf-8"))}
        for guide_id, entry in guides.items():
            expected = (entry["title"][locale], entry["summary"][locale])
            if guide_id not in listed:
                raise _fail(path, f"guide '{guide_id}' is not listed; add '- [{expected[0]}]({guide_id}.md): {expected[1]}'")
            if listed[guide_id] != expected:
                raise _fail(path, f"entry for '{guide_id}' differs from {guide_id}.md; expected '- [{expected[0]}]({guide_id}.md): {expected[1]}'")
        unknown = sorted(set(listed) - set(guides))
        if unknown:
            raise _fail(path, f"lists guide(s) that do not exist: {', '.join(unknown)}")


def serialize(entries: list[dict]) -> str:
    """Match Swift's pretty-printed, key-sorted JSONEncoder output."""
    return json.dumps(entries, indent=2, ensure_ascii=False, sort_keys=True, separators=(",", " : ")) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--check", action="store_true", help="validate sources and fail if the JSON is stale; never writes")
    parser.add_argument("--allow-missing-media", action="store_true", help="skip media existence checks (render preparation)")
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[2], help=argparse.SUPPRESS)
    args = parser.parse_args(argv)

    try:
        entries = compile_catalog(args.root, allow_missing_media=args.allow_missing_media)
        check_indexes(args.root, entries)
    except GuideCatalogError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1

    target = args.root / JSON_PATH
    if args.check:
        try:
            current = json.loads(target.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as error:
            print(f"error: {JSON_PATH} is unreadable ({error}); run python3 tools/hub-guides/catalog.py", file=sys.stderr)
            return 1
        if current != entries:
            print(f"error: {JSON_PATH} is stale; run python3 tools/hub-guides/catalog.py", file=sys.stderr)
            return 1
        print(f"{JSON_PATH} is up to date ({len(entries)} entries)")
        return 0

    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(serialize(entries), encoding="utf-8")
    print(f"wrote {JSON_PATH} ({len(entries)} entries)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
