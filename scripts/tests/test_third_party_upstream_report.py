"""The weekly upstream report reads every release of a busy monorepo since the last review, not only the newest 100."""

import json
import os
import stat
import subprocess
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/third-party-upstream-report.mjs"
REPO = "trycua/cua"  # cua-driver in third-party/watchlist.json, tagPrefix cua-driver-rs-v
KEY = f"github:{REPO}"

# A stand-in for the GitHub CLI. It answers the last review issue and serves release pages from fixture files, and
# logs every endpoint it is asked for.
FAKE_GH = """#!/usr/bin/env python3
import json, os, sys
from urllib.parse import parse_qs, urlparse
fixtures = os.environ["FAKE_GH_DIR"]
args = sys.argv[1:]
with open(os.path.join(fixtures, "calls.log"), "a") as log:
    log.write(" ".join(args) + "\\n")
if args[:2] == ["issue", "list"]:
    print(open(os.path.join(fixtures, "issues.json")).read())
elif args[:1] == ["api"] and urlparse(args[1]).path == "repos/trycua/cua/releases":
    page = parse_qs(urlparse(args[1]).query).get("page", ["1"])[0]
    path = os.path.join(fixtures, f"releases-{page}.json")
    print(open(path).read() if os.path.exists(path) else "[]")
else:
    sys.exit(f"unexpected gh call: {args}")
"""

NOW = datetime(2026, 12, 19, 12, tzinfo=timezone.utc)


def iso(moment):
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def releases(count, step_hours=4):
    """Newest first, like the GitHub API. Every third release belongs to another package of the monorepo."""
    out = []
    for index in range(count):
        published = NOW - timedelta(hours=step_hours * index)
        tag = f"cua-driver-rs-v0.{999 - index}.0" if index % 3 else f"cua-agent-v0.{999 - index}.0"
        out.append({"tag_name": tag, "name": tag, "draft": False, "prerelease": True, "published_at": iso(published),
                    "html_url": f"https://github.com/{REPO}/releases/tag/{tag}"})
    return out


class TaggedMonorepoReleases(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name)
        gh = self.dir / "bin/gh"
        gh.parent.mkdir()
        gh.write_text(FAKE_GH)
        gh.chmod(gh.stat().st_mode | stat.S_IXUSR)

    def run_report(self, since, all_releases):
        if since is None:
            issues = []  # no earlier review: the baseline is the pinned release
        else:
            state = {"upstreams": {KEY: {"since": iso(since)}}}
            issues = [{"number": 7, "body": f"<!-- third-party-review-state: {json.dumps(state)} -->"}]
        (self.dir / "issues.json").write_text(json.dumps(issues))
        for page in range(0, len(all_releases), 100):
            (self.dir / f"releases-{page // 100 + 1}.json").write_text(json.dumps(all_releases[page:page + 100]))
        out = self.dir / "report.json"
        env = {**os.environ, "PATH": f"{self.dir / 'bin'}{os.pathsep}{os.environ['PATH']}", "FAKE_GH_DIR": str(self.dir)}
        result = subprocess.run(["node", str(SCRIPT), "--repo", REPO, "--out", str(out)], cwd=ROOT, env=env,
                                capture_output=True, text=True, timeout=60)
        report = json.loads(out.read_text())
        (record,) = [r for r in report["upstreams"] if r["key"] == KEY]
        calls = (self.dir / "calls.log").read_text().splitlines()
        self.report = report
        self.stdout = result.stdout
        return result, record, [c for c in calls if "/releases" in c]

    def test_releases_older_than_the_first_page_are_reported(self):
        # 250 releases four hours apart reach back about 41 days; the last review was 25 days ago.
        since = NOW - timedelta(days=25)
        all_releases = releases(250)
        result, record, release_calls = self.run_report(since, all_releases)

        expected = sorted(r["tag_name"] for r in all_releases
                          if r["tag_name"].startswith("cua-driver-rs-v") and r["published_at"] > iso(since))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("error", record)
        self.assertEqual(sorted(item["id"] for item in record["items"]), expected)
        self.assertGreater(len(expected), 66)  # more than the prefixed releases on the first page
        # It stops at the page that reaches the baseline instead of reading every page.
        self.assertEqual(len(release_calls), 2, release_calls)

    def test_a_recent_baseline_reads_one_page(self):
        since = NOW - timedelta(days=3)
        result, record, release_calls = self.run_report(since, releases(250))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(record["items"]), 12)  # 18 releases in 3 days, two thirds prefixed
        self.assertEqual(len(release_calls), 1, release_calls)

    def test_without_an_earlier_review_it_reads_back_to_the_pinned_release(self):
        pinned = json.loads((ROOT / "third-party/watchlist.json").read_text())
        (version,) = [e["version"] for e in pinned["entries"] if e["id"] == "cua-driver"]
        all_releases = releases(250)
        all_releases[150]["tag_name"] = f"cua-driver-rs-v{version}"
        result, record, release_calls = self.run_report(None, all_releases)

        expected = sorted(r["tag_name"] for r in all_releases[:150] if r["tag_name"].startswith("cua-driver-rs-v"))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(record["baseline"], all_releases[150]["published_at"])
        self.assertEqual(sorted(item["id"] for item in record["items"]), expected)
        self.assertEqual(len(release_calls), 2, release_calls)

    def test_hitting_the_page_cap_is_reported_and_keeps_the_old_state(self):
        # 1,100 releases four hours apart reach back about 183 days; the last review was 200 days ago.
        since = NOW - timedelta(days=200)
        result, record, release_calls = self.run_report(since, releases(1100))

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(release_calls), 10, release_calls[-1])
        self.assertEqual(record["truncated"]["oldestRead"], iso(NOW - timedelta(hours=4 * 999)))
        self.assertIn("Incomplete: read 1000 releases", self.stdout)
        state = json.loads(self.report["nextStateComment"].split("third-party-review-state: ", 1)[1].rsplit(" -->", 1)[0])
        self.assertEqual(state["upstreams"][KEY]["since"], iso(since))

    def test_a_complete_read_advances_the_state(self):
        since = NOW - timedelta(days=25)
        self.run_report(since, releases(250))
        state = json.loads(self.report["nextStateComment"].split("third-party-review-state: ", 1)[1].rsplit(" -->", 1)[0])
        self.assertEqual(state["upstreams"][KEY]["since"], self.report["generatedAt"])


if __name__ == "__main__":
    unittest.main()
