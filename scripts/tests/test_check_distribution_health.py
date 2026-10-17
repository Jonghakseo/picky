"""The distribution health check must fail on the two 2026-10-17 outages.

1. A picky.day deploy made dl.picky.day answer 404 HTML for every key.
2. The newest stable update zip carried a __MACOSX tree Sparkle cannot install.

A local HTTP server stands in for GitHub, dl.picky.day, and picky.day.
"""

from __future__ import annotations

import http.server
import io
from pathlib import Path
import subprocess
import sys
import threading
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/check-distribution-health.py"


def update_zip(extra: dict[str, bytes] | None = None) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("Picky.app/Contents/Info.plist", "<plist/>")
        archive.writestr("Picky.app/Contents/MacOS/Picky", b"\0" * 4096)
        for name, data in (extra or {}).items():
            archive.writestr(name, data)
    return buffer.getvalue()


def appcast(base: str, items: list[tuple[str, int, str, int]]) -> bytes:
    rows = "".join(
        f'<item><sparkle:channel>{channel}</sparkle:channel><sparkle:version>{build}</sparkle:version>'
        f'<sparkle:shortVersionString>0.0.{build}</sparkle:shortVersionString>'
        f'<enclosure url="{base}{path}" length="{length}" type="application/octet-stream"/></item>'
        for channel, build, path, length in items)
    return (f'<?xml version="1.0"?><rss xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle">'
            f'<channel>{rows}</channel></rss>').encode()


class Handler(http.server.BaseHTTPRequestHandler):
    routes: dict[str, tuple[int, dict[str, str], bytes]] = {}

    def log_message(self, *args):
        pass

    def respond(self, include_body: bool):
        status, headers, body = self.routes.get(self.path, (404, {"Content-Type": "text/html"}, b"<html>404</html>"))
        byte_range = self.headers.get("Range")
        if byte_range and status == 200:
            start, end = (int(v) for v in byte_range.removeprefix("bytes=").split("-"))
            body, status = body[start:end + 1], 206
        self.send_response(status)
        for key, value in headers.items():
            self.send_header(key, value)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if include_body:
            self.wfile.write(body)

    def do_GET(self):
        self.respond(True)

    def do_HEAD(self):
        self.respond(False)


class DistributionHealthTests(unittest.TestCase):
    def setUp(self):
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"
        self.good_zip = update_zip()

    def publish(self, stable_zip: bytes, dl_down: bool = False):
        zips = {"/gh/stable.zip": stable_zip, "/gh/beta.zip": self.good_zip,
                "/dl/stable.zip": stable_zip, "/dl/beta.zip": self.good_zip}
        routes = {path: (200, {"Content-Type": "application/zip"}, data) for path, data in zips.items()}
        for host in ("gh", "dl"):
            feed = appcast(self.base, [("stable", 10, f"/{host}/stable.zip", len(stable_zip)),
                                       ("beta", 11, f"/{host}/beta.zip", len(self.good_zip))])
            routes[f"/{host}/appcast.xml"] = (200, {"Content-Type": "application/octet-stream"}, feed)
        routes["/dl/latest.json"] = (200, {"Content-Type": "application/json"},
                                     f'{{"build": "10", "dmg": "{self.base}/dl/Picky.dmg"}}'.encode())
        routes["/dl/Picky.dmg"] = (200, {"Content-Type": "application/x-apple-diskimage"}, b"dmg")
        routes["/site/"] = (200, {"Content-Type": "text/html"}, b"<html>site</html>")
        routes["/site/Picky.dmg"] = (302, {"Location": f"{self.base}/dl/Picky.dmg"}, b"")
        if dl_down:
            routes = {path: route for path, route in routes.items() if not path.startswith("/dl/")}
        Handler.routes = routes

    def run_check(self, github_feed: bool = True):
        feed_args = ["--github-feed", f"{self.base}/gh/appcast.xml"] if github_feed else []
        return subprocess.run(
            [sys.executable, str(SCRIPT), *feed_args,
             "--r2-feed", f"{self.base}/dl/appcast.xml", "--dl-base", f"{self.base}/dl", "--site", f"{self.base}/site"],
            capture_output=True, text=True, timeout=120)

    def test_default_checks_only_r2_when_the_github_feed_is_unreachable(self):
        self.publish(self.good_zip)
        Handler.routes = {path: route for path, route in Handler.routes.items() if not path.startswith("/gh/")}
        result = self.run_check(github_feed=False)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertNotIn("github", result.stdout)

    def test_healthy_distribution_passes(self):
        self.publish(self.good_zip)
        result = self.run_check()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_download_host_answering_404_fails(self):
        self.publish(self.good_zip, dl_down=True)
        result = self.run_check()
        self.assertEqual(result.returncode, 1)
        self.assertIn("FAIL r2 feed answers", result.stdout)
        self.assertIn("FAIL Picky.dmg downloads", result.stdout)

    def test_published_zip_with_macosx_tree_fails(self):
        self.publish(update_zip({"__MACOSX/Picky.app/Contents/._Info.plist": b"x"}))
        result = self.run_check()
        self.assertEqual(result.returncode, 1)
        self.assertRegex(result.stdout, r"FAIL r2 stable .* zip layout")


if __name__ == "__main__":
    unittest.main()
