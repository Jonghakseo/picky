#!/usr/bin/env python3
"""Install a candidate Sparkle update onto an older Picky with Sparkle itself.

The release gate for "does the update actually install". It takes the signed
candidate update zip, picks a published Picky build older than the candidate
from the given feed (the build users are upgrading from), and runs Sparkle's
own `sparkle` command-line updater against a throwaway copy of that app, fed by
a one-item appcast served on 127.0.0.1. The gate passes only when Sparkle exits
0 and the copy now carries the candidate build with a valid code signature.

0.17.0 (build 2188) passed every other release check and still failed on every
install (Sparkle error 4005). This gate reproduces that failure.

The `sparkle` CLI is not shipped in Sparkle's binary releases, so it is built
once from the Sparkle source tag that matches the app's Package.resolved and
cached under ~/Library/Caches/Picky/sparkle-cli/<version>/.

Sparkle writes `SULastCheckTime` into the app's defaults domain, which the
user's running Picky shares; the gate restores that key afterwards.
"""

from __future__ import annotations

import argparse
import functools
import http.server
import json
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
import threading
import urllib.request
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from xml.sax.saxutils import escape

SPARKLE_NS = "http://www.andymatuschak.org/xml-namespaces/sparkle"
ROOT = Path(__file__).resolve().parents[1]
DEFAULT_PACKAGE_RESOLVED = ROOT / "Picky.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved"
CACHE_ROOT = Path.home() / "Library/Caches/Picky/sparkle-cli"
DEVELOPER_DIR = "/Applications/Xcode.app/Contents/Developer"
USER_AGENT = "PickyReleaseInstallSmoke"
LAST_CHECK_KEY = "SULastCheckTime"


@dataclass(frozen=True)
class FeedItem:
    build: int
    version: str
    channel: str
    url: str


def log(message: str) -> None:
    print(f"sparkle-install-smoke: {message}", flush=True)


def feed_items(xml_text: str) -> list[FeedItem]:
    items = []
    for item in ET.fromstring(xml_text).iter("item"):
        build = item.findtext(f"{{{SPARKLE_NS}}}version")
        enclosure = item.find("enclosure")
        if build is None or enclosure is None or not build.strip().isdigit():
            continue
        items.append(FeedItem(
            build=int(build),
            version=item.findtext(f"{{{SPARKLE_NS}}}shortVersionString") or "",
            # Items without a channel are stable (docs/auto-update.md).
            channel=(item.findtext(f"{{{SPARKLE_NS}}}channel") or "stable").strip(),
            url=enclosure.get("url", ""),
        ))
    return items


def baseline_item(items: list[FeedItem], channel: str, candidate_build: int) -> FeedItem:
    """Newest published build on the channel that is older than the candidate.

    On a --publish-only rerun the feed already lists the candidate, so the
    candidate itself is never chosen as the starting point.
    """
    older = [i for i in items if i.channel == channel and i.build < candidate_build]
    if not older:
        raise SystemExit(f"no published {channel} build older than {candidate_build} in the feed")
    return max(older, key=lambda i: i.build)


def sparkle_pin(package_resolved: Path) -> tuple[str, str | None]:
    """(version, revision) of the Sparkle package the app is built with."""
    pins = json.loads(package_resolved.read_text())["pins"]
    for pin in pins:
        if pin["identity"] == "sparkle":
            return pin["state"]["version"], pin["state"].get("revision")
    raise SystemExit(f"Sparkle is not pinned in {package_resolved}")


def ensure_sparkle_cli(version: str, revision: str | None = None) -> Path:
    cache = CACHE_ROOT / version
    cli = cache / "dd/Build/Products/Release/sparkle.app/Contents/MacOS/sparkle"
    if cli.is_file():
        return cli
    log(f"building the sparkle CLI from Sparkle {version} (one-time, cached in {cache})")
    shutil.rmtree(cache, ignore_errors=True)
    cache.mkdir(parents=True)
    source = cache / "src"
    subprocess.run(["git", "-c", "advice.detachedHead=false", "clone", "-q", "--depth", "1", "--branch", version,
                    "https://github.com/sparkle-project/Sparkle.git", str(source)], check=True)
    head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=source, capture_output=True, text=True,
                          check=True).stdout.strip()
    if revision and head != revision:
        shutil.rmtree(cache, ignore_errors=True)
        raise SystemExit(f"Sparkle tag {version} is {head}, but Package.resolved pins {revision}")
    subprocess.run(["git", "submodule", "update", "--init", "--depth", "1", "-q"], cwd=source, check=True)
    env = dict(os.environ, DEVELOPER_DIR=os.environ.get("PICKY_DEVELOPER_DIR", DEVELOPER_DIR))
    result = subprocess.run(
        ["xcodebuild", "-project", "Sparkle.xcodeproj", "-scheme", "sparkle-cli", "-configuration", "Release",
         "-derivedDataPath", str(cache / "dd"), "CODE_SIGN_IDENTITY=-", "CODE_SIGNING_REQUIRED=NO", "build"],
        cwd=source, env=env, capture_output=True, text=True)
    if result.returncode != 0 or not cli.is_file():
        sys.stderr.write(result.stdout[-4000:] + result.stderr[-4000:])
        raise SystemExit("could not build the sparkle CLI")
    return cli


def plist_value(app: Path, key: str) -> str:
    with open(app / "Contents/Info.plist", "rb") as file:
        return str(plistlib.load(file).get(key, ""))


def read_last_check(domain: str) -> datetime | None:
    result = subprocess.run(["defaults", "export", domain, "-"], capture_output=True)
    if result.returncode != 0:
        return None
    value = plistlib.loads(result.stdout).get(LAST_CHECK_KEY)
    return value if isinstance(value, datetime) else None


def restore_last_check(domain: str, saved: datetime | None) -> None:
    # Touch only this key; rewriting the whole domain could drop values the
    # running app wrote meanwhile.
    if saved is None:
        subprocess.run(["defaults", "delete", domain, LAST_CHECK_KEY], capture_output=True)
        return
    stamp = saved.replace(tzinfo=saved.tzinfo or timezone.utc).astimezone(timezone.utc)
    subprocess.run(["defaults", "write", domain, LAST_CHECK_KEY, "-date",
                    stamp.strftime("%Y-%m-%d %H:%M:%S +0000")], check=True)


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args) -> None:  # noqa: D401 - silence per-request logs
        pass


def serve(directory: Path) -> tuple[http.server.ThreadingHTTPServer, int]:
    handler = functools.partial(QuietHandler, directory=str(directory))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, server.server_address[1]


def appcast(item_url: str, args: argparse.Namespace) -> str:
    return f"""<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:sparkle="{SPARKLE_NS}">
<channel><title>Picky install smoke</title>
<item><title>{escape(args.version)}</title>
<sparkle:channel>{escape(args.channel)}</sparkle:channel>
<sparkle:version>{args.build}</sparkle:version>
<sparkle:shortVersionString>{escape(args.version)}</sparkle:shortVersionString>
<enclosure url="{escape(item_url)}" sparkle:edSignature="{escape(args.ed_signature)}" length="{args.length}" type="application/octet-stream"/>
</item></channel></rss>
"""


def download(url: str, target: Path) -> None:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=120) as response, open(target, "wb") as out:
        shutil.copyfileobj(response, out)


def run(args: argparse.Namespace) -> int:
    candidate_zip = args.zip.resolve()
    with tempfile.TemporaryDirectory(prefix="picky-install-smoke.") as temp_name:
        temp = Path(temp_name)
        app_parent = temp / "installed"
        app_parent.mkdir()
        if args.baseline_zip:
            baseline_zip = args.baseline_zip.resolve()
            log(f"baseline: {baseline_zip.name}")
        else:
            request = urllib.request.Request(args.baseline_feed, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(request, timeout=60) as response:
                item = baseline_item(feed_items(response.read().decode()), args.channel, args.build)
            log(f"baseline: {item.channel} {item.version} ({item.build}) from {args.baseline_feed}")
            baseline_zip = temp / "baseline.zip"
            download(item.url, baseline_zip)
        subprocess.run(["/usr/bin/ditto", "-x", "-k", str(baseline_zip), str(app_parent)], check=True)
        app = app_parent / f"{args.app_name}.app"
        if not app.is_dir():
            raise SystemExit(f"baseline zip has no {args.app_name}.app")
        baseline_build = int(plist_value(app, "CFBundleVersion"))
        if baseline_build >= args.build:
            raise SystemExit(f"baseline build {baseline_build} is not older than candidate {args.build}")
        bundle_id = plist_value(app, "CFBundleIdentifier")

        www = temp / "www"
        www.mkdir()
        os.symlink(candidate_zip, www / "update.zip")
        server, port = serve(www)
        (www / "appcast.xml").write_text(appcast(f"http://127.0.0.1:{port}/update.zip", args))

        if args.sparkle_cli:
            cli = args.sparkle_cli
        elif args.sparkle_version:
            cli = ensure_sparkle_cli(args.sparkle_version)
        else:
            cli = ensure_sparkle_cli(*sparkle_pin(args.package_resolved))
        saved = read_last_check(bundle_id)
        try:
            log(f"installing {args.version} ({args.build}) over build {baseline_build} with {cli}")
            result = subprocess.run(
                [str(cli), str(app), "--check-immediately", "--channels", args.channel,
                 "--feed-url", f"http://127.0.0.1:{port}/appcast.xml", "--user-agent-name", USER_AGENT],
                capture_output=True, text=True, timeout=args.timeout)
        finally:
            server.shutdown()
            restore_last_check(bundle_id, saved)
        output = "\n".join(line for line in (result.stdout + result.stderr).splitlines() if "%)" not in line)
        installed = int(plist_value(app, "CFBundleVersion") or 0)
        if result.returncode != 0 or installed != args.build:
            sys.stderr.write(output[-4000:] + "\n")
            log(f"FAILED: sparkle exit {result.returncode}, installed build {installed}, expected {args.build}")
            return 1
        verify = subprocess.run(["/usr/bin/codesign", "--verify", "--deep", "--strict", str(app)],
                                capture_output=True, text=True)
        if verify.returncode != 0:
            sys.stderr.write(verify.stderr)
            log("FAILED: the installed app does not pass codesign --verify --deep --strict")
            return 1
        log(f"ok: build {baseline_build} -> {installed} installed by Sparkle and passes codesign")
        return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--zip", type=Path, required=True, help="signed candidate update zip")
    parser.add_argument("--ed-signature", required=True)
    parser.add_argument("--length", type=int, required=True)
    parser.add_argument("--build", type=int, required=True, help="candidate CFBundleVersion")
    parser.add_argument("--version", required=True, help="candidate marketing version")
    parser.add_argument("--channel", choices=["stable", "beta"], required=True)
    parser.add_argument("--app-name", default="Picky")
    baseline = parser.add_mutually_exclusive_group(required=True)
    baseline.add_argument("--baseline-feed", help="appcast to pick the older published build from")
    baseline.add_argument("--baseline-zip", type=Path, help="older update zip to install over")
    parser.add_argument("--sparkle-cli", type=Path, help="prebuilt sparkle CLI (skips the cached build)")
    parser.add_argument("--sparkle-version", help="Sparkle tag for the CLI (default: from Package.resolved)")
    parser.add_argument("--package-resolved", type=Path, default=DEFAULT_PACKAGE_RESOLVED)
    parser.add_argument("--timeout", type=int, default=900)
    return run(parser.parse_args(argv))


if __name__ == "__main__":
    sys.exit(main())
