#!/usr/bin/env -S uv run --quiet --script
# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Captions of the feature films' narration, as WebVTT.

    audio/captions.py --lang ko --out ../../picky-day/public/film        # feature-<film>-ko.vtt for every film
    audio/captions.py --lang en --out /tmp/captions a c

The words and their times come from src/features/cues.<lang>.json, the sheet the films read,
so a caption shows while its sentence is spoken. A line of several sentences becomes one
caption per sentence. What the user says or presses is on screen, not spoken, and has no
caption. The films bake no subtitles in (docs/feature-films.md, section 3): this file is for
the site's player and for upload.
"""
from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

PROJECT = Path(__file__).parent.parent
PIECE = re.compile(r"[^,.?!]+[,.?!]*")
GAP = 0.08  # a caption leaves this long before the next one comes
TAIL = 0.45  # how long the last caption of a line stays after its last word


def clock(seconds: float) -> str:
    millis = round(max(0.0, seconds) * 1000)
    return f"{millis // 3600000:02d}:{millis // 60000 % 60:02d}:{millis // 1000 % 60:02d}.{millis % 1000:03d}"


def sentences(line: dict) -> list[tuple[float, str]]:
    """Each sentence of a line with the time its first phrase starts.

    The cue sheet cuts a line into phrases at the same marks as here (, . ? !), so piece n of
    the text is phrase n. When the counts differ (a take the sheet could not align), the
    whole line is one caption.
    """
    text, phrases = line["text"], line.get("phrases") or []
    pieces = [piece.strip() for piece in PIECE.findall(text) if piece.strip()]
    if len(pieces) != len(phrases):
        return [(line["start"], text)]
    out: list[tuple[float, str]] = []
    start, words = None, []
    for piece, phrase in zip(pieces, phrases):
        if start is None:
            start = phrase["at"]
        words.append(piece)
        if piece[-1] in ".?!":
            out.append((start, " ".join(words)))
            start, words = None, []
    if words:
        out.append((start if start is not None else line["start"], " ".join(words)))
    return out


def captions(film: list[dict]) -> str:
    cues: list[tuple[float, float, str]] = []
    for line in film:
        if not line.get("seconds") or not line.get("text"):
            continue
        end = line.get("end") or line["start"] + line["seconds"]
        parts = sentences(line)
        for index, (start, text) in enumerate(parts):
            stop = parts[index + 1][0] - GAP if index + 1 < len(parts) else end + TAIL
            cues.append((start, stop, text))
    # A caption never runs into the next line's.
    rows = ["WEBVTT", ""]
    for index, (start, stop, text) in enumerate(cues):
        if index + 1 < len(cues):
            stop = min(stop, cues[index + 1][0] - GAP)
        rows += [f"{clock(start)} --> {clock(stop)}", text, ""]
    return "\n".join(rows)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("films", nargs="*", help="film ids (default: every film of the sheet)")
    parser.add_argument("--lang", default="ko")
    parser.add_argument("--out", required=True, help="folder for feature-<film>-<lang>.vtt")
    args = parser.parse_args()
    sheet = json.loads((PROJECT / f"src/features/cues.{args.lang}.json").read_text(encoding="utf-8"))
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    for film in args.films or list(sheet["films"]):
        path = out / f"feature-{film}-{args.lang}.vtt"
        path.write_text(captions(sheet["films"][film]), encoding="utf-8")
        print(path)


if __name__ == "__main__":
    main()
