#!/usr/bin/env python3
"""Check that installed Picky builds can still find and fetch their updates.

Exit 1 if any public distribution endpoint is broken. Checks:

- https://dl.picky.day/appcast.xml returns XML with a newest stable and beta
  item (with --github-feed, the GitHub `auto-update` archive feed is checked
  too and must agree on those builds; off by default because the repository
  is private and every install reads only R2);
- each newest enclosure answers 200 with the advertised length, and its zip
  layout passes scripts/sparkle-update-zip.py (read through HTTP Range
  requests, so only the zip directory is downloaded);
- https://dl.picky.day/latest.json and Picky.dmg match the newest stable item;
- https://picky.day/ answers 200 and /Picky.dmg redirects to dl.picky.day.

On 2026-10-17 a picky.day site deploy made every dl.picky.day URL return 404
and a release shipped a zip Sparkle could not install; both passed unnoticed.
Run this after every release publish and every picky.day deploy.
"""

from __future__ import annotations

import argparse
import io
import json
import runpy
import sys
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from dataclasses import dataclass
from pathlib import Path

SPARKLE_NS = "http://www.andymatuschak.org/xml-namespaces/sparkle"
USER_AGENT = "PickyDistributionHealth"
ZIP_PROBLEMS = runpy.run_path(str(Path(__file__).with_name("sparkle-update-zip.py")))["zip_problems"]
CHANNELS = ("stable", "beta")


@dataclass(frozen=True)
class Item:
    build: int
    version: str
    channel: str
    url: str
    length: int


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def request(url: str, method: str = "GET", headers: dict | None = None, follow: bool = True):
    req = urllib.request.Request(url, method=method, headers={"User-Agent": USER_AGENT, **(headers or {})})
    opener = urllib.request.build_opener() if follow else urllib.request.build_opener(NoRedirect)
    try:
        return opener.open(req, timeout=60)
    except urllib.error.HTTPError as error:
        return error


class RangeFile(io.RawIOBase):
    """Seekable read-only view of a remote file through HTTP Range requests."""

    def __init__(self, url: str, size: int):
        self.url, self.size, self.pos = url, size, 0
        self.cache: dict[int, bytes] = {}

    def readable(self) -> bool:
        return True

    def seekable(self) -> bool:
        return True

    def tell(self) -> int:
        return self.pos

    def seek(self, offset: int, whence: int = 0) -> int:
        self.pos = {0: offset, 1: self.pos + offset, 2: self.size + offset}[whence]
        return self.pos

    def read(self, n: int = -1) -> bytes:
        end = self.size if n is None or n < 0 else min(self.size, self.pos + n)
        if self.pos >= end:
            return b""
        chunk = 1 << 20
        out = bytearray()
        for block in range(self.pos // chunk, (end - 1) // chunk + 1):
            if block not in self.cache:
                start = block * chunk
                response = request(self.url, headers={"Range": f"bytes={start}-{min(self.size, start + chunk) - 1}"})
                if response.status != 206:
                    raise OSError(f"range request answered {response.status}")
                self.cache[block] = response.read()
            out += self.cache[block]
        offset = self.pos - (self.pos // chunk) * chunk
        data = bytes(out[offset:offset + (end - self.pos)])
        self.pos = end
        return data


class Report:
    def __init__(self) -> None:
        self.failures: list[str] = []

    def check(self, ok: bool, label: str, detail: str = "") -> bool:
        print(f"{'ok  ' if ok else 'FAIL'} {label}{f' ({detail})' if detail else ''}", flush=True)
        if not ok:
            self.failures.append(label)
        return ok


def newest_items(xml_text: str) -> dict[str, Item]:
    newest: dict[str, Item] = {}
    for node in ET.fromstring(xml_text).iter("item"):
        enclosure = node.find("enclosure")
        build = (node.findtext(f"{{{SPARKLE_NS}}}version") or "").strip()
        if enclosure is None or not build.isdigit():
            continue
        item = Item(int(build), node.findtext(f"{{{SPARKLE_NS}}}shortVersionString") or "",
                    (node.findtext(f"{{{SPARKLE_NS}}}channel") or "stable").strip(),
                    enclosure.get("url", ""), int(enclosure.get("length", "0") or 0))
        if item.channel not in newest or item.build > newest[item.channel].build:
            newest[item.channel] = item
    return newest


def check_feed(report: Report, name: str, url: str) -> dict[str, Item]:
    response = request(url)
    body = response.read()
    # Sparkle ignores Content-Type (GitHub serves application/octet-stream), so
    # judge by status and whether the body parses as an appcast.
    if not report.check(response.status == 200, f"{name} feed answers", f"{response.status} {url}"):
        return {}
    try:
        newest = newest_items(body.decode())
    except (ET.ParseError, UnicodeDecodeError) as error:
        report.check(False, f"{name} feed parses as XML", str(error)[:120])
        return {}
    for channel in CHANNELS:
        report.check(channel in newest, f"{name} feed lists a {channel} item")
    return newest


def check_enclosure(report: Report, label: str, item: Item, app_name: str, layout: bool = True) -> None:
    response = request(item.url, method="HEAD")
    size = int(response.headers.get("Content-Length", "0") or 0)
    if not report.check(response.status == 200 and size == item.length,
                        f"{label} zip downloads", f"{response.status}, {size} bytes, feed says {item.length}"):
        return
    if not layout:
        return
    try:
        problems = ZIP_PROBLEMS(RangeFile(response.geturl(), size), app_name)
    except (OSError, zipfile.BadZipFile) as error:
        report.check(False, f"{label} zip layout", str(error))
        return
    report.check(not problems, f"{label} zip layout installs with Sparkle", "; ".join(problems))


def run(args: argparse.Namespace) -> int:
    report = Report()
    feeds = {"github": check_feed(report, "github", args.github_feed) if args.github_feed else {},
             "r2": check_feed(report, "r2", args.r2_feed)}
    checked_urls: set[str] = set()
    for channel in CHANNELS:
        github, r2 = feeds["github"].get(channel), feeds["r2"].get(channel)
        if github and r2:
            report.check(github.build == r2.build, f"{channel} build matches across feeds",
                         f"github {github.build}, r2 {r2.build}")
        for name, item in (("github", github), ("r2", r2)):
            if item and item.url not in checked_urls:
                checked_urls.add(item.url)
                check_enclosure(report, f"{name} {channel} {item.version} ({item.build})", item, args.app_name,
                                layout=not args.skip_zip_layout)

    latest = request(f"{args.dl_base}/latest.json")
    stable = feeds["r2"].get("stable")
    if report.check(latest.status == 200, "latest.json answers", str(latest.status)):
        try:
            data = json.loads(latest.read())
            ok = stable is not None and str(data.get("build")) == str(stable.build)
            report.check(ok, "latest.json matches the newest stable",
                         f"latest.json {data.get('build')}, feed {stable.build if stable else '-'}")
            dmg = request(data.get("dmg", ""), method="HEAD")
            report.check(dmg.status == 200, "latest.json dmg downloads", str(dmg.status))
        except (ValueError, AttributeError) as error:
            report.check(False, "latest.json parses", str(error))
    dmg = request(f"{args.dl_base}/Picky.dmg", method="HEAD")
    report.check(dmg.status == 200 and "diskimage" in dmg.headers.get("Content-Type", ""),
                 "Picky.dmg downloads", f"{dmg.status} {dmg.headers.get('Content-Type', '')}")

    site = request(f"{args.site}/")
    report.check(site.status == 200, "site answers", f"{site.status} {args.site}/")
    redirect = request(f"{args.site}/Picky.dmg", method="HEAD", follow=False)
    location = redirect.headers.get("Location", "")
    report.check(redirect.status in (301, 302, 307, 308) and location.startswith(args.dl_base),
                 "site /Picky.dmg redirects to the download host", f"{redirect.status} {location}")

    if report.failures:
        print(f"\n{len(report.failures)} distribution check(s) failed. Follow runbook/rollback.md.", file=sys.stderr)
        return 1
    print("\nall distribution checks passed")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    # The GitHub archive feed needs authentication once the repo is private;
    # pass a reachable URL to compare it with R2.
    parser.add_argument("--github-feed", default="")
    parser.add_argument("--r2-feed", default="https://dl.picky.day/appcast.xml")
    parser.add_argument("--dl-base", default="https://dl.picky.day")
    parser.add_argument("--site", default="https://picky.day")
    parser.add_argument("--app-name", default="Picky")
    parser.add_argument("--skip-zip-layout", action="store_true",
                        help="only check that zips answer with the right size (for frequent monitoring; "
                             "published zips are immutable and their layout is checked at release)")
    return run(parser.parse_args(argv))


if __name__ == "__main__":
    sys.exit(main())
