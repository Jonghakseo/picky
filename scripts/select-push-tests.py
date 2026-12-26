#!/usr/bin/env python3
"""Choose the tests a push runs on this Mac from what the push changes.

  scripts/select-push-tests.py --refs FILE --out DIR

The full set runs on GitHub for every commit on main and for every release
(.github/workflows/full-checks.yml, scripts/release-full-checks.py). A push runs
the guards, typecheck and lint always, and only the tests chosen here. Nothing
here proves a test is unaffected: the rules follow the ways tests are known to
depend on files, and what they cannot see is said in the summary, not hidden.

FILE holds git's pre-push lines. Exit 3 means the outgoing range is unknown and
the caller runs everything.

agentd tests (agentd/, vitest):
  1. a changed test file;
  2. tests whose imports reach a changed file (agentd/scripts/related-tests.mjs);
  3. tests that start real processes (e2e, integration) reach their code without
     importing it: they run when a changed source is in their own folder tree,
     and all of them when a file directly in agentd/src changed, which every
     daemon loads;
  4. tests that read a changed file they cannot import: a contracts/ folder
     (also through a helper that names it), or another file whose name and
     folder the test itself spells out.

Swift tests (PickyTests, chosen as whole suites):
  1. suites in a changed test file;
  2. suites in a test file that names a type a changed Swift file declares or
     extends;
  3. suites in a test file that names a changed contracts/ folder, a changed
     string catalog key, or another changed file by name;
  4. the suite that starts the built agentd gateway, when the gateway's code
     changed. It is the only check of what the app and that process agree on.
  The two render galleries and the focus performance suite never run on a push.

DIR receives: agentd-parallel.txt, agentd-isolated.txt, agentd-serial.txt (test
files, relative to agentd/, for the three phases of test:ci), swift-action
(none, build or test), swift-suites.txt, needs-gateway-build (present when the
suite that starts the built gateway is chosen), and summary.txt.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys

UNKNOWN_RANGE = 3
ZERO = re.compile(r"^0+$")

# Files that change what every test runs on. No rule can name the tests they affect.
NO_BASIS = (
    ("dependencies", re.compile(r"^(pnpm-lock\.yaml|pnpm-workspace\.yaml|package\.json|agentd/package\.json|patches/.*)$")),
    ("test or compiler settings", re.compile(r"^agentd/(vitest\.config\.[cm]?[jt]s|tsconfig[^/]*\.json|src/__tests__/setup\.ts)$")),
    ("Xcode project or Swift packages", re.compile(r"^(Picky\.xcodeproj/.*|.*Package\.(swift|resolved)|.*\.xcconfig|.*\.entitlements|Picky/Info\.plist)$")),
)

AGENTD_TEST = re.compile(r"\.test\.tsx?$")
# The same split as `test:ci` in agentd/package.json: phase two, capped workers.
AGENTD_ISOLATED = re.compile(r"(e2e\.test\.ts|\.integration\.test\.ts|(^|/)async-control\.test\.ts)$")
# Phase three, one file at a time.
AGENTD_SERIAL = {"src/session-supervisor.test.ts", "src/server.test.ts"}

SWIFT_ROOTS = ("Picky/", "PickyTests/", "Packages/")
# CI only: about 155s and 43s of offscreen rendering, and the isolated-VM performance contract.
SWIFT_NEVER_ON_PUSH = {"PickyHubRenderGalleryTests", "PickyThemeLiveRenderTests", "PickyHubFocusPerformanceTests"}
GATEWAY_SUITE = "PickyRemoteGatewayIntegrationTests"
# What agentd/dist/gateway/main.js is built from: the gateway, what it shares with the phone, and the files every daemon loads.
GATEWAY_CODE = re.compile(r"^agentd/src/(gateway/|remote/|[^/]+\.ts$)")
SWIFT_DECLARATION = re.compile(
    r"^(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:public|internal|private|fileprivate|final|open|nonisolated|indirect)\s+)*"
    r"(struct|class|enum|actor|protocol|extension|typealias)\s+([A-Za-z_][A-Za-z0-9_]*)", re.M)
SWIFT_TOP_LEVEL_FUNCTION = re.compile(r"^(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:private|fileprivate|nonisolated)\s+)*func\s+([A-Za-z_][A-Za-z0-9_]{7,})", re.M)
WORD = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
STRING_CATALOG = "Picky/Resources/Localizable.xcstrings"
# Names too common to say which test reads the file.
GENERIC_NAMES = {"index.ts", "main.ts", "types.ts", "schema.ts", "handlers.ts", "README.md", "package.json", "Info.plist"}


def git(root: Path, *arguments: str) -> str:
    return subprocess.run(["git", "-C", str(root), *arguments], check=True, capture_output=True, text=True).stdout


def outgoing_ranges(root: Path, refs: Path) -> list[tuple[str, str]] | None:
    """(base, head) of every ref the push updates; None when one cannot be worked out."""
    lines = [line.split() for line in refs.read_text().splitlines() if line.strip()]
    if not lines:
        return None
    ranges = []
    for fields in lines:
        if len(fields) != 4:
            return None
        _, local_sha, _, remote_sha = fields
        if ZERO.match(local_sha):
            continue
        try:
            known = not ZERO.match(remote_sha) and subprocess.run(
                ["git", "-C", str(root), "cat-file", "-e", f"{remote_sha}^{{commit}}"], capture_output=True).returncode == 0
            # A new branch or tag, or a remote commit this checkout never fetched: what it adds over main.
            base = remote_sha if known else git(root, "merge-base", local_sha, "origin/main").strip()
        except subprocess.CalledProcessError:
            return None
        ranges.append((base, local_sha))
    return ranges


def changed_files(root: Path, ranges: list[tuple[str, str]]) -> list[str]:
    changed: set[str] = set()
    for base, head in ranges:
        # A rename counts as a removal and an addition: both names can be what a test depends on.
        changed.update(filter(None, git(root, "diff", "--name-only", "--no-renames", base, head).splitlines()))
    return sorted(changed)


def tracked(root: Path, *patterns: str) -> list[str]:
    return [path for path in git(root, "ls-files", "--", *patterns).splitlines() if (root / path).is_file()]


def read(root: Path, path: str) -> str:
    try:
        return (root / path).read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def names_contracts_folder(text: str, folder: str) -> bool:
    """`contracts/<folder>` or path parts such as ("contracts", "<folder>")."""
    return "contracts" in text and (
        re.search(rf"contracts/{re.escape(folder)}\b", text) is not None or f'"{folder}"' in text or f"'{folder}'" in text)


def mention_of(path: str) -> tuple[str, str] | None:
    """What a test would have to spell out to be reading this file: its name and the folder it is in.

    The name alone is not enough. `AGENTS.md` and `SKILL.md` are also things the product writes, and tests about
    those say nothing about this repository's files of that name."""
    folder, _, name = path.rpartition("/")
    if name in GENERIC_NAMES or len(name) < 8 or (not folder and name.endswith(".md")):
        return None
    return name, folder.rsplit("/", 1)[-1]


def names_file(text: str, mention: tuple[str, str]) -> bool:
    name, folder = mention
    return name in text and (not folder or folder in text)


def changed_catalog_keys(root: Path, ranges: list[tuple[str, str]]) -> set[str]:
    keys: set[str] = set()
    for base, head in ranges:
        versions = []
        for revision in (base, head):
            try:
                versions.append(json.loads(git(root, "show", f"{revision}:{STRING_CATALOG}")).get("strings", {}))
            except (subprocess.CalledProcessError, ValueError):
                versions.append({})
        before, after = versions
        keys.update(key for key in before.keys() | after.keys() if before.get(key) != after.get(key))
    return keys


# --- agentd -----------------------------------------------------------------

def related_agentd_tests(root: Path, sources: list[str]) -> list[str]:
    if not sources:
        return []
    result = subprocess.run(["node", "scripts/related-tests.mjs", *sources], cwd=root / "agentd", capture_output=True, text=True)
    if result.returncode != 0:
        raise SystemExit(f"select-push-tests: could not follow agentd imports:\n{result.stderr.strip() or result.stdout.strip()}")
    return [line.strip() for line in result.stdout.splitlines() if line.strip()]


def process_test_folder(test: str) -> str:
    return re.sub(r"/__tests__$", "", test.rsplit("/", 1)[0])


def plan_agentd(root: Path, changed: list[str], notes: list[str]) -> dict[str, list[str]]:
    tests = [path[len("agentd/"):] for path in tracked(root, "agentd/*.test.ts", "agentd/*.test.tsx")]
    known = set(tests)
    chosen: dict[str, str] = {}

    def choose(test: str, why: str) -> None:
        if test in known:
            chosen.setdefault(test, why)

    inside = [path[len("agentd/"):] for path in changed if path.startswith("agentd/")]
    existing = [path for path in inside if (root / "agentd" / path).is_file()]
    for path in existing:
        if AGENTD_TEST.search(path):
            choose(path, "changed")

    # Files the import graph cannot see: a contract is found by its folder name, also in a helper the tests import,
    # which is then followed like a changed source. Any other file counts only where a test itself names it.
    named: list[str] = []
    folders = sorted({path.split("/")[1] for path in changed if path.startswith("contracts/") and path.count("/") >= 2})
    mentions = sorted({mention for path in changed if not re.search(r"^agentd/.*\.(tsx?|mjs|js)$", path)
                       and (mention := mention_of(path))})
    if folders or mentions:
        for path in tracked(root, "agentd/src/*.ts", "agentd/src/*.tsx", "agentd/web/*.ts", "agentd/web/*.tsx"):
            text = read(root, path)
            relative = path[len("agentd/"):]
            is_test = AGENTD_TEST.search(relative) is not None
            if any(names_contracts_folder(text, folder) for folder in folders):
                if is_test:
                    choose(relative, "reads a changed contract")
                else:
                    named.append(relative)
            elif is_test and any(names_file(text, mention) for mention in mentions):
                choose(relative, "names a changed file")

    sources = [path for path in existing if not AGENTD_TEST.search(path)]
    for test in related_agentd_tests(root, sorted(set(sources + named))):
        choose(test, "imports a changed file")

    # Tests that start real processes run code they never import.
    process_tests = [test for test in tests if AGENTD_ISOLATED.search(test)]
    code = [path for path in sources if re.match(r"^src/.*\.(tsx?|mjs|js)$", path) and "/__tests__/" not in path]
    if any(path.count("/") == 1 for path in code):
        for test in process_tests:
            choose(test, "starts a daemon; a file every daemon loads changed")
    else:
        for test in process_tests:
            folder = process_test_folder(test)
            for path in code:
                source_folder = path.rsplit("/", 1)[0]
                if f"{source_folder}/".startswith(f"{folder}/") or f"{folder}/".startswith(f"{source_folder}/"):
                    choose(test, "starts processes from a changed folder")
                    break
        left = [test for test in process_tests if test not in chosen]
        if code and left:
            notes.append(f"agentd: {len(left)} of {len(process_tests)} tests that start real processes are outside the changed folders and run on GitHub only.")

    phases: dict[str, list[str]] = {"parallel": [], "isolated": [], "serial": []}
    for test in sorted(chosen):
        phases["serial" if test in AGENTD_SERIAL else "isolated" if AGENTD_ISOLATED.search(test) else "parallel"].append(test)
    reasons: dict[str, int] = {}
    for why in chosen.values():
        reasons[why] = reasons.get(why, 0) + 1
    phases["reasons"] = [f"{count} {why}" for why, count in sorted(reasons.items(), key=lambda item: -item[1])]
    phases["total"] = [str(len(tests))]
    return phases


# --- Swift --------------------------------------------------------------------

def swift_declarations(text: str) -> list[tuple[str, str, str]]:
    """(kind, name, body) of every declaration that starts at the left margin; the body ends at the next lone `}` there."""
    found = []
    for match in SWIFT_DECLARATION.finditer(text):
        end = re.search(r"^\}", text[match.end():], re.M)
        found.append((match.group(1), match.group(2), text[match.start():match.end() + (end.end() if end else len(text))]))
    return found


def swift_suites(text: str) -> list[str]:
    suites = []
    for kind, name, body in swift_declarations(text):
        if kind in {"protocol", "typealias"}:
            continue
        if "@Test" in body or re.search(r"\bfunc test[A-Z_]", body) or "@Suite" in body.split("\n", 1)[0]:
            suites.append(name)
    return suites


def plan_swift(root: Path, changed: list[str], ranges: list[tuple[str, str]], notes: list[str]) -> tuple[str, list[str], list[str]]:
    """(action, suites, reasons). action: none, build (compile the tests, run none) or test."""
    relevant = [path for path in changed if path.startswith(SWIFT_ROOTS) or path.startswith("Picky.xcodeproj/")
                or path.endswith(".xcconfig")]
    contract_folders = sorted({path.split("/")[1] for path in changed if path.startswith("contracts/") and path.count("/") >= 2})
    if not changed:
        return "none", [], []

    test_files = tracked(root, "PickyTests/*.swift")
    texts = {path: read(root, path) for path in test_files}
    suites_of = {path: swift_suites(text) for path, text in texts.items()}
    chosen: dict[str, str] = {}

    def choose_file(path: str, why: str) -> None:
        for suite in suites_of.get(path, []):
            chosen.setdefault(suite, why)

    for path in relevant:
        if path in suites_of:
            choose_file(path, "changed")
    if any(GATEWAY_CODE.match(path) and not AGENTD_TEST.search(path) for path in changed):
        if any(GATEWAY_SUITE in suites for suites in suites_of.values()):
            chosen.setdefault(GATEWAY_SUITE, "starts the changed gateway")

    # Types a changed Swift file declares, and project types it extends.
    changed_swift = [path for path in relevant if path.endswith(".swift") and (root / path).is_file()]
    names: set[str] = set()
    extended: set[str] = set()
    for path in changed_swift:
        text = read(root, path)
        for kind, name, _ in swift_declarations(text):
            (extended if kind == "extension" else names).add(name)
        if path.startswith("PickyTests/"):
            names.update(SWIFT_TOP_LEVEL_FUNCTION.findall(text))
    if extended - names:
        owned: set[str] = set()
        for path in tracked(root, "Picky/*.swift", "Packages/*.swift", "PickyTests/*.swift"):
            owned.update(name for kind, name, _ in swift_declarations(read(root, path)) if kind != "extension")
        names |= extended & owned

    # Files a test can only read by name.
    catalog_keys = changed_catalog_keys(root, ranges) if STRING_CATALOG in changed else set()
    mentions = sorted({mention for path in changed if not path.endswith(".swift") and path != STRING_CATALOG
                       and (mention := mention_of(path))})
    quoted_keys = {f'"{key}"' for key in catalog_keys}

    contract_sources: set[str] = set()
    if contract_folders:
        for path in tracked(root, "Picky/*.swift"):
            if any(names_contracts_folder(read(root, path), folder) for folder in contract_folders):
                contract_sources.update(name for kind, name, _ in swift_declarations(read(root, path)) if kind != "extension")

    for path, text in texts.items():
        words = set(WORD.findall(text))
        if names & words:
            choose_file(path, "names a changed type")
        elif contract_sources & words or any(names_contracts_folder(text, folder) for folder in contract_folders):
            choose_file(path, "reads a changed contract")
        elif quoted_keys and any(key in text for key in quoted_keys):
            choose_file(path, "names a changed string key")
        elif any(names_file(text, mention) for mention in mentions):
            choose_file(path, "names a changed file")

    held = sorted(set(chosen) & SWIFT_NEVER_ON_PUSH)
    if held:
        notes.append(f"Swift: {', '.join(held)} would be chosen but never run on a push; they run on GitHub only.")
    suites = sorted(set(chosen) - SWIFT_NEVER_ON_PUSH)
    reasons: dict[str, int] = {}
    for suite in suites:
        reasons[chosen[suite]] = reasons.get(chosen[suite], 0) + 1
    if STRING_CATALOG in changed and not catalog_keys:
        notes.append(f"Swift: {STRING_CATALOG} changed, but no key did; no test is chosen for it.")
    if not suites:
        if not relevant:
            return "none", [], []
        notes.append("Swift: no suite could be chosen for this change. The tests are only compiled here; the suite runs on GitHub.")
        return "build", [], []
    return "test", suites, [f"{count} {why}" for why, count in sorted(reasons.items(), key=lambda item: -item[1])]


# --- Output -----------------------------------------------------------------

def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--refs", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    options = parser.parse_args()
    root = options.root.resolve()

    ranges = outgoing_ranges(root, options.refs)
    if ranges is None:
        print("select-push-tests: the outgoing range is unknown; run everything.", file=sys.stderr)
        return UNKNOWN_RANGE
    changed = changed_files(root, ranges)
    notes: list[str] = []
    for label, pattern in NO_BASIS:
        hits = [path for path in changed if pattern.match(path)]
        if hits:
            shown = ", ".join(hits[:3]) + (f" and {len(hits) - 3} more" if len(hits) > 3 else "")
            notes.append(f"No test can be chosen for {label} ({shown}). Only GitHub's full checks cover this change.")

    agentd = plan_agentd(root, changed, notes)
    action, suites, swift_reasons = plan_swift(root, changed, ranges, notes)

    options.out.mkdir(parents=True, exist_ok=True)
    for phase in ("parallel", "isolated", "serial"):
        (options.out / f"agentd-{phase}.txt").write_text("".join(f"{test}\n" for test in agentd[phase]))
    (options.out / "swift-action").write_text(f"{action}\n")
    (options.out / "swift-suites.txt").write_text("".join(f"{suite}\n" for suite in suites))
    if GATEWAY_SUITE in suites:
        (options.out / "needs-gateway-build").touch()
    else:
        (options.out / "needs-gateway-build").unlink(missing_ok=True)

    agentd_count = sum(len(agentd[phase]) for phase in ("parallel", "isolated", "serial"))
    lines = [f"Tests chosen for this push ({len(changed)} changed files). The full set runs on GitHub for main and for releases."]
    if agentd_count:
        lines.append(f"  agentd: {agentd_count} of {agentd['total'][0]} test files ({'; '.join(agentd['reasons'])})")
    else:
        lines.append("  agentd: no test file chosen")
    if action == "test":
        lines.append(f"  Swift: {len(suites)} suites ({'; '.join(swift_reasons)})")
    elif action == "build":
        lines.append("  Swift: the app and its tests are compiled; no suite runs")
    else:
        lines.append("  Swift: nothing to build or test")
    if not agentd_count and action != "test":
        lines.append("  No agentd or Swift test runs for this push. That is not a pass of those tests: GitHub's full checks decide.")
    lines.extend(f"  ⚠️ {note}" for note in notes)
    (options.out / "summary.txt").write_text("\n".join(lines) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
