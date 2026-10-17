#!/usr/bin/env python3
"""Pick old beta releases to delete from R2 and drop them from the appcast.

R2 lifecycle rules only expire objects by age, which could delete the newest
beta that the feed still points at. Releases are pruned by count instead, by
scripts/prune-r2-betas.sh after every publish:

  select --keep N TAG...      print the beta tags to delete (all but the newest N)
  drop --appcast FILE TAG...  remove appcast items whose enclosure lives under
                              releases/<TAG>/ and rewrite FILE

``drop`` refuses to remove the newest item of any channel, so a bad tag list
can never leave installed builds without an update target.
"""

from __future__ import annotations

import argparse
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

SPARKLE_NS = "http://www.andymatuschak.org/xml-namespaces/sparkle"
SPARKLE = f"{{{SPARKLE_NS}}}"
ET.register_namespace("sparkle", SPARKLE_NS)
BETA_TAG = re.compile(r"^(\d+)\.(\d+)\.(\d+)-beta\.(\d+)$")


class PruneError(ValueError):
    pass


def beta_tags_to_delete(tags: list[str], keep: int) -> list[str]:
    if keep < 1:
        raise PruneError("keep must be at least 1")
    betas = sorted(
        (tag for tag in set(tags) if BETA_TAG.match(tag)),
        key=lambda tag: tuple(int(part) for part in BETA_TAG.match(tag).groups()),
    )
    return betas[:-keep] if len(betas) > keep else []


def _item_tag(item: ET.Element) -> str | None:
    enclosure = item.find("enclosure")
    url = enclosure.get("url", "") if enclosure is not None else ""
    match = re.search(r"/releases/([^/]+)/[^/]+$", url)
    return match.group(1) if match else None


def _item_channel(item: ET.Element) -> str:
    text = (item.findtext(f"{SPARKLE}channel") or "").strip().lower()
    return text or "stable"


def _item_build(item: ET.Element) -> int:
    return int((item.findtext(f"{SPARKLE}version") or "0").strip())


def drop_tags(tree: ET.ElementTree, tags: set[str]) -> list[str]:
    channel = tree.getroot().find("channel")
    if channel is None:
        raise PruneError("appcast missing <channel>")
    items = channel.findall("item")
    newest: dict[str, ET.Element] = {}
    for item in items:
        name = _item_channel(item)
        if name not in newest or _item_build(item) > _item_build(newest[name]):
            newest[name] = item
    doomed = [item for item in items if _item_tag(item) in tags]
    for item in doomed:
        if newest.get(_item_channel(item)) is item:
            raise PruneError(
                f"refusing to drop the newest {_item_channel(item)} item ({_item_tag(item)}, build {_item_build(item)})"
            )
    for item in doomed:
        channel.remove(item)
    return [f"{_item_tag(item)} ({_item_channel(item)} {_item_build(item)})" for item in doomed]


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    select = sub.add_parser("select")
    select.add_argument("--keep", type=int, required=True)
    select.add_argument("tags", nargs="*")
    drop = sub.add_parser("drop")
    drop.add_argument("--appcast", type=Path, required=True)
    drop.add_argument("tags", nargs="+")
    args = parser.parse_args(argv)
    try:
        if args.command == "select":
            for tag in beta_tags_to_delete(args.tags, args.keep):
                print(tag)
            return 0
        tree = ET.parse(args.appcast)
        for line in drop_tags(tree, set(args.tags)):
            print(f"dropped {line}", file=sys.stderr)
        ET.indent(tree, space="  ")
        tree.write(args.appcast, encoding="utf-8", xml_declaration=True)
        return 0
    except PruneError as error:
        print(f"prune-r2-betas: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
