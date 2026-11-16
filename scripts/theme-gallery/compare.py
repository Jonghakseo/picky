#!/usr/bin/env python3
"""Compares two folders of gallery renders pixel by pixel.

  scripts/theme-gallery/compare.py <before> <after> [--diff <folder>] [--ignore <file>] [--top N]

Prints one block per PNG that differs: how many pixels, the box they lie in, and the most common
color changes (before -> after). Under a probe theme (distinct-theme.py) a color change names the
token that drew the pixel before and the one that draws it now. `--diff` writes, for each differing
PNG, the "after" picture with every changed pixel painted magenta. `--ignore` names a file with one
relative path per line that is left out (scenes that differ between two renders of the same code,
such as a greeting that reads the clock).

Exits 0 when nothing differs, 1 when something does, 2 when the folders do not hold the same files.
Needs Pillow and numpy.
"""
import argparse
import sys
from pathlib import Path

import numpy as np
from PIL import Image


def load(path: Path) -> np.ndarray:
    return np.asarray(Image.open(path).convert("RGBA"))


def hex_color(packed: int) -> str:
    red, green, blue, alpha = packed & 255, packed >> 8 & 255, packed >> 16 & 255, packed >> 24 & 255
    return "#%02X%02X%02X" % (red, green, blue) + ("" if alpha == 255 else "%02X" % alpha)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    parser.add_argument("--diff", type=Path)
    parser.add_argument("--ignore", type=Path)
    parser.add_argument("--top", type=int, default=6)
    arguments = parser.parse_args()

    ignored = {line.strip() for line in arguments.ignore.read_text().split("\n") if line.strip()} if arguments.ignore else set()
    before = {str(path.relative_to(arguments.before)) for path in arguments.before.rglob("*.png")} - ignored
    after = {str(path.relative_to(arguments.after)) for path in arguments.after.rglob("*.png")} - ignored
    status = 0
    for name in sorted(before - after):
        print(f"only before: {name}")
        status = 2
    for name in sorted(after - before):
        print(f"only after:  {name}")
        status = 2

    differing = 0
    for name in sorted(before & after):
        first, second = load(arguments.before / name), load(arguments.after / name)
        if first.shape != second.shape:
            print(f"{name}: size {first.shape[1]}x{first.shape[0]} -> {second.shape[1]}x{second.shape[0]}")
            differing += 1
            continue
        changed = (first != second).any(axis=2)
        count = int(changed.sum())
        if count == 0:
            continue
        differing += 1
        rows, columns = np.where(changed)
        box = (int(columns.min()), int(rows.min()), int(columns.max()) + 1, int(rows.max()) + 1)
        print(f"{name}: {count} pixels of {changed.size} differ, in x {box[0]}..{box[2]} y {box[1]}..{box[3]}")
        packed_first = first[changed].view(np.uint32).reshape(-1).astype(np.uint64)
        packed_second = second[changed].view(np.uint32).reshape(-1).astype(np.uint64)
        pairs, counts = np.unique(packed_first << np.uint64(32) | packed_second, return_counts=True)
        for index in np.argsort(-counts)[: arguments.top]:
            pair = int(pairs[index])
            print(f"    {hex_color(pair >> 32)} -> {hex_color(pair & 0xFFFFFFFF)}  x{int(counts[index])}")
        if arguments.diff:
            marked = second.copy()
            marked[changed] = (255, 0, 255, 255)
            target = arguments.diff / name
            target.parent.mkdir(parents=True, exist_ok=True)
            Image.fromarray(marked).save(target)

    total = len(before & after)
    print(f"{differing} of {total} PNGs differ" + (f" ({len(ignored)} ignored)" if ignored else ""))
    return status or (1 if differing else 0)


if __name__ == "__main__":
    sys.exit(main())
