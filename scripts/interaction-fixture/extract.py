#!/usr/bin/env python3
"""Copies single declarations out of Swift files whose other contents need SwiftUI or settings.

usage, at the repository root: extract.py <spec>...   spec = path::declaration start (the text the line begins with)
The text is copied unchanged, so the harness still compiles the app's own source.
"""
import sys

def cut(source, start):
    begin = source.index("\n" + start) + 1
    depth, i, in_string, seen = 0, begin, False, False
    while i < len(source):
        c = source[i]
        if source.startswith("//", i) and not in_string:
            i = source.index("\n", i)
            continue
        if c == '"' and source[i - 1] != "\\":
            in_string = not in_string
        elif not in_string and c == "{":
            depth += 1; seen = True
        elif not in_string and c == "}":
            depth -= 1
            if seen and depth == 0:
                return source[begin:i + 1]
        i += 1
    raise SystemExit(f"no end for {start}")

print("import CoreGraphics\nimport Foundation\n")
for spec in sys.argv[1:]:
    path, start = spec.split("::", 1)
    print(f"// {path}")
    print(cut(open(path, encoding="utf8").read(), start), "\n")
