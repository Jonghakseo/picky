#!/usr/bin/env python3
"""Keep agent-facing docs small, reachable, and pointing at files that exist.

Rules (each one replaced a paragraph of prose in AGENTS.md):

1. No new plan, PRD, archive, or prototype files. Git history is the archive and
   GitHub issues hold unfinished work. Docs that predate this check are listed
   in LEGACY_DOCS; the list may only shrink, and its entries are exempt from
   rules 1 and 3 only.
2. Links point at things that exist. In every tracked Markdown file and in code
   comments, a path under a docs root (`docs/`, `design/`, `runbook/`,
   `.agents/`) must exist. In Markdown, every local link target (`[x](../a.md)`,
   resolved from the file's folder) must exist, and a `#heading` anchor into a
   Markdown file must name one of its headings. A deleted or renamed doc or
   section fails here instead of leaving a dangling pointer.
3. Every Markdown file under docs/, design/, runbook/, and .agents/skills/ is
   referenced by some other tracked file. A doc nobody links is never opened.
4. AGENTS.md stays within AGENTS_MD_BUDGET_BYTES. It is loaded into every
   session; a blinded ablation (2026-12-11) found that a 14 KB router with a
   feature index scored no better than a 3-line root file, so feature write-ups
   belong in code, tests, or a linked doc.

Run: python3 scripts/check-agent-docs.py
"""

from __future__ import annotations

import re
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

AGENTS_MD_BUDGET_BYTES = 7_000

# Docs that predate this check: plans and prototypes that still hold unfinished work
# with no GitHub issue yet (kept on the owner's decision, 2026-12-11), and decision
# records with a plan-like name. They are exempt from rules 1-3. Shrink only; never add.
LEGACY_DOCS = frozenset({
    ".agents/skills/picky-swift-ui-mockup/references/quick-input-bubble/README.md",
    ".agents/skills/picky-swift-ui-mockup/references/thinking-panel/README.md",
    ".agents/skills/picky-swift-ui-mockup/references/vault/README.md",
    "design/proposals/meeting-ux-2026-11.md",
    "design/proposals/messenger-ux-2026-10.md",
    "docs/account-services-plan.md",
    "docs/archive/cross-daemon-session-ownership.md",
    "docs/archive/curated-plugins-expansion-plan.md",
    "docs/archive/design/AUDIT-findings-2026-07-14.md",
    "docs/archive/design/AUDIT-findings-2026-07-18.md",
    "docs/archive/visual-narration-segment-plan.md",
    "docs/armed-pickle-response-presentation-plan.md",
    "docs/device-control-design.md",
    "docs/device-control-plan.md",
    "docs/docky-rename-plan.md",
    "docs/github-connector-plan.md",
    "docs/harness-upgrade-plan.md",
    "docs/i18n-remediation-plan.md",
    "docs/inbox-plan.md",
    "docs/local-macos-vm-ideas.md",
    "docs/main-agent-name-design.md",
    "docs/meeting-mode-implementation.md",
    "docs/meeting-mode-plan.md",
    "docs/memory-dreaming-archive-plan.md",
    "docs/multi-platform-plan.md",
    "docs/multi-terminal-control-plan.md",
    "docs/picky-b-messenger-ux-spec.md",
    "docs/picky-grok-bot-port-prd-b.md",
    "docs/picky-local-computer-design.md",
    "docs/picky-task-routing-plan.md",
    "docs/prototypes/picky-ask-question/README.md",
    "docs/prototypes/picky-b-messenger/README.md",
    "docs/prototypes/picky-design-review/README.md",
    "docs/prototypes/picky-remote-pwa/README.md",
    "docs/prototypes/picky-remote-pwa/new-strings.md",
    "docs/prototypes/picky-update-card/README.md",
    "docs/release-readiness-checklist.md",
    "docs/remote-messenger-plan.md",
    "docs/remote-pwa-implementation.md",
    "docs/remote-pwa-plan.md",
    "docs/super-harness-plan.md",
    "docs/ui-customization-plan.md",
    "docs/vault-implementation.md",
    "docs/vault-plan.md",
    "docs/virtual-meeting-implementation.md",
    "docs/virtual-meeting-plan.md",
})

LEGACY_DOCS_CEILING = 46  # lower it when a legacy doc goes; the list may never grow

PLAN_PATH = re.compile(
    r"(^|/)(archive|archives|prototypes?|plans?|proposals)/"
    r"|(^|/)[^/]*(-plan|-prd|-prd-[a-z]|-spec|-implementation|-design|-checklist)\.md$"
    r"|(^|/)(prd|plan)-[^/]*\.md$",
    re.IGNORECASE,
)

# Product content, legal text, and generated fixtures are not agent instructions.
PLAN_EXEMPT = re.compile(
    r"^(docs/guides/|picky-day/src/content/|PickyTests/Fixtures/|licenses/|agentd/vendor/"
    r"|tools/launch-video/studio/|contracts/|e2e/scenarios/)"
)

DOC_ROOTS = ("docs/", "design/", "runbook/", ".agents/")
REACHABILITY_EXEMPT = re.compile(r"^(docs/guides/|docs/user-manual\.md$)")

# A path under a docs root, written from the repository root or from a parent folder
# (`tools/video/docs/films.md`). It names a file or a folder; only `.md` names are checked.
PATH_REF = re.compile(r"(?<![\w./-])((?:docs|design|runbook|\.agents)/[A-Za-z0-9_./-]*[A-Za-z0-9_/-])(?!\.?[\w/-])")
# Inside a skill folder, a skill names its own files from the skill folder (`references/x.md`).
SKILL_LOCAL_REF = re.compile(r"(?<![\w./-])([A-Za-z0-9_][A-Za-z0-9_./-]*\.md)(?!\.?[\w/-])")
SKILL_DIR = re.compile(r"^(\.agents/skills/[^/]+)/")
SKIPPED_SOURCES = ("agentd/vendor/",)
UNCHECKED_SOURCES = ("agentd/vendor/", "picky-day/src/content/")

# A Markdown link or image: `[text](target)` or `[text](target "title")`.
MARKDOWN_LINK = re.compile(r"(?<!\])!?\[[^\]\n]*\]\(\s*<?([^)\s>]+)>?(?:\s+\"[^\"]*\")?\s*\)")
EXTERNAL_TARGET = re.compile(r"^([a-z][a-z0-9+.-]*:|/|\{|\$|%)", re.IGNORECASE)
HEADING = re.compile(r"^ {0,3}#{1,6}\s+(.*?)\s*#*\s*$")
SETEXT_UNDERLINE = re.compile(r"^ {0,3}(=+|-+)\s*$")
FENCE = re.compile(r"^ {0,3}(```|~~~)")

COMMENT_LINE = re.compile(r"^\s*(//|#(\s|$)|\*|/\*|<!--|-- )")


@dataclass(frozen=True)
class DocRef:
    """One place a file points at another tracked file or folder."""
    line: int
    target: str           # as written
    resolved: str | None  # the tracked file or folder it names, or None when nothing matches
    anchor: str           # `#heading` of a Markdown link, else ""
    kind: str             # "link" (Markdown link) or "path" (a path written in text)
    checked: bool         # whether a missing target is an error


@dataclass(frozen=True)
class Tree:
    files: frozenset[str]
    directories: frozenset[str]

    @classmethod
    def of(cls, files: list[str]) -> "Tree":
        directories = {"/".join(f.split("/")[:i]) for f in files for i in range(1, f.count("/") + 1)}
        return cls(frozenset(files), frozenset(directories))

    def find(self, candidate: str) -> str | None:
        path = normpath(candidate)
        if path in self.files or path in self.directories:
            return path
        return None


def normpath(path: str) -> str:
    parts: list[str] = []
    for part in path.split("/"):
        if part in ("", "."):
            continue
        if part == ".." and parts:
            parts.pop()
        else:
            parts.append(part)
    return "/".join(parts)


def ancestors(directory: str) -> list[str]:
    parts = directory.split("/") if directory else []
    return ["/".join(parts[:i]) for i in range(len(parts), 0, -1)]


def github_slug(heading: str) -> str:
    text = re.sub(r"`([^`]*)`", r"\1", heading)
    text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"<[^>]+>", "", text).strip().lower()
    text = "".join(ch for ch in text if ch.isalnum() or ch in " -_")
    return text.replace(" ", "-")


def markdown_lines(text: str, keep_inline_code: bool = False):
    """Yield (line number, line) outside fenced code blocks. Inline code is removed unless asked to keep it."""
    in_fence = False
    for line_no, line in enumerate(text.splitlines(), start=1):
        if FENCE.match(line):
            in_fence = not in_fence
            continue
        if not in_fence:
            yield line_no, line if keep_inline_code else re.sub(r"`[^`]*`", "", line)


def heading_anchors(text: str) -> set[str]:
    anchors: set[str] = set()
    counts: dict[str, int] = {}
    previous: tuple[int, str] | None = None
    # Headings keep their inline code: GitHub builds the slug from the text inside the backticks.
    for line_no, line in markdown_lines(text, keep_inline_code=True):
        heading = None
        match = HEADING.match(line)
        if match:
            heading = match.group(1)
        elif (SETEXT_UNDERLINE.match(line) and previous and previous[0] == line_no - 1
              and previous[1].strip() and not HEADING.match(previous[1])):
            heading = previous[1].strip()  # `Title` underlined with `===` or `---`
        previous = (line_no, line)
        if heading is None:
            continue
        slug = github_slug(heading)
        seen = counts.get(slug, 0)
        anchors.add(slug if seen == 0 else f"{slug}-{seen}")
        counts[slug] = seen + 1
    anchors.update(re.findall(r'<a\s+(?:name|id)="([^"]+)"', text))
    return anchors


def doc_references(path: str, text: str, tree: Tree) -> list[DocRef]:
    """Every pointer from `path` to a tracked file or folder. The three link rules read only this,
    so what counts as a link, and how a relative path is resolved, is decided here alone."""
    refs: list[DocRef] = []
    base = path.rsplit("/", 1)[0] if "/" in path else ""
    is_markdown = path.endswith((".md", ".mdc"))

    if path.endswith(".md"):
        for line_no, line in markdown_lines(text):
            for match in MARKDOWN_LINK.finditer(line):
                target = match.group(1)
                if EXTERNAL_TARGET.match(target):
                    continue
                file_part, _, anchor = target.partition("#")
                file_part = file_part.split("?", 1)[0]
                resolved = tree.find(f"{base}/{file_part}") if file_part else path
                refs.append(DocRef(line_no, target, resolved, anchor, "link", True))

    if any(r in text for r in DOC_ROOTS):
        for line_no, line in enumerate(text.splitlines(), start=1):
            # In code, only comments point at docs; string literals are often test data.
            checked = is_markdown or bool(COMMENT_LINE.match(line))
            for match in PATH_REF.finditer(line):
                ref = match.group(1)
                if any(ch in ref for ch in "*<>{}$"):
                    continue
                resolved = tree.find(ref) or next(
                    (found for d in ancestors(base) if (found := tree.find(f"{d}/{ref}"))), None)
                refs.append(DocRef(line_no, ref, resolved, "", "path", checked and ref.endswith(".md")))

    skill = SKILL_DIR.match(path)
    if skill:
        for line_no, line in enumerate(text.splitlines(), start=1):
            for match in SKILL_LOCAL_REF.finditer(line):
                ref = match.group(1)
                resolved = tree.find(f"{skill.group(1)}/{ref}") or tree.find(f"{base}/{ref}")
                if resolved:
                    refs.append(DocRef(line_no, ref, resolved, "", "path", False))
    return refs


def tracked_files(root: Path = ROOT) -> list[str]:
    out = subprocess.run(
        ["git", "-c", "core.quotepath=off", "ls-files", "-z"],
        cwd=root, check=True, capture_output=True,
    ).stdout.decode("utf-8")
    return [p for p in out.split("\0") if p]


def is_text(path: str) -> bool:
    return path.endswith((
        ".md", ".mdc", ".ts", ".tsx", ".js", ".mjs", ".cjs", ".swift", ".sh", ".py",
        ".json", ".yml", ".yaml", ".astro", ".txt", ".xcconfig", ".toml", ".css", ".html",
    ))


def read(root: Path, path: str) -> str:
    try:
        return (root / path).read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return ""


def all_references(files: list[str], root: Path) -> dict[str, list[DocRef]]:
    tree = Tree.of(files)
    return {
        path: doc_references(path, read(root, path), tree)
        for path in files
        if is_text(path) and not path.startswith(SKIPPED_SOURCES)
    }


def plan_violations(files: list[str], legacy: frozenset[str] = LEGACY_DOCS) -> list[str]:
    errors = []
    for path in files:
        if not path.endswith(".md") or PLAN_EXEMPT.match(path):
            continue
        if PLAN_PATH.search(path) and path not in legacy:
            errors.append(
                f"{path}: plan/PRD/archive/prototype docs are not tracked. Put unfinished work in a GitHub issue, "
                "decisions in the commit message or a short decision record, and behavior in code and tests."
            )
    if len(legacy) > LEGACY_DOCS_CEILING:
        errors.append(f"LEGACY_DOCS has {len(legacy)} entries, above its ceiling of {LEGACY_DOCS_CEILING}; it may only shrink.")
    for path in sorted(legacy - set(files)):
        errors.append(f"{path}: listed in LEGACY_DOCS but gone; remove it from the list.")
    return errors


def broken_markdown_links(files: list[str], root: Path = ROOT, refs: dict[str, list[DocRef]] | None = None) -> list[str]:
    refs = all_references(files, root) if refs is None else refs
    anchor_cache: dict[str, set[str]] = {}
    errors = []
    for path, found in refs.items():
        if path.startswith(UNCHECKED_SOURCES):
            continue
        for ref in found:
            if ref.kind != "link":
                continue
            if ref.resolved is None:
                errors.append(f"{path}:{ref.line}: links to {ref.target}, which does not exist.")
            elif ref.anchor and ref.resolved.endswith(".md") and ref.resolved in refs:
                anchors = anchor_cache.setdefault(ref.resolved, heading_anchors(read(root, ref.resolved)))
                if ref.anchor.lower() not in anchors:
                    errors.append(f"{path}:{ref.line}: links to {ref.target}, but {ref.resolved} has no heading #{ref.anchor}.")
    return errors


def dangling_doc_refs(files: list[str], root: Path = ROOT, refs: dict[str, list[DocRef]] | None = None) -> list[str]:
    refs = all_references(files, root) if refs is None else refs
    return [
        f"{path}:{ref.line}: points to {ref.target}, which does not exist."
        for path, found in refs.items() if not path.startswith(UNCHECKED_SOURCES)
        for ref in found if ref.kind == "path" and ref.checked and ref.resolved is None
    ]


def unreferenced_docs(files: list[str], root: Path = ROOT, legacy: frozenset[str] = LEGACY_DOCS,
                      refs: dict[str, list[DocRef]] | None = None) -> list[str]:
    refs = all_references(files, root) if refs is None else refs
    # What each doc is reached through, from files other than itself.
    reached: set[str] = set()
    folders_reached: set[str] = set()
    for path, found in refs.items():
        for ref in found:
            if ref.resolved and ref.resolved != path:
                reached.add(ref.resolved)
                folders_reached.update(ancestors(ref.resolved))
            elif ref.resolved is None and ref.kind == "path":
                # `ported from docs/proto/base.css`: the file is gone or untracked, the folder still is.
                folders_reached.update(ancestors(normpath(ref.target).rsplit("/", 1)[0]))
    candidates = [
        p for p in files
        if p.endswith(".md") and p.startswith(DOC_ROOTS) and not REACHABILITY_EXEMPT.match(p) and p not in legacy
    ]
    errors = []
    for doc in candidates:
        parts = doc.split("/")
        # A skill's SKILL.md is found by its folder, not by a link, so it is not checked here.
        if doc.startswith(".agents/skills/") and parts[-1] == "SKILL.md":
            continue
        if doc in reached:
            continue
        # A folder's README is reached through any link into the folder.
        if parts[-1] == "README.md" and len(parts) > 1 and "/".join(parts[:-1]) in folders_reached:
            continue
        errors.append(f"{doc}: no tracked file links to it. Link it from AGENTS.md or the doc that owns the topic, or delete it.")
    return errors


def budget_violations(root: Path = ROOT, budget: int = AGENTS_MD_BUDGET_BYTES) -> list[str]:
    size = len(read(root, "AGENTS.md").encode("utf-8"))
    if size > budget:
        return [
            f"AGENTS.md: {size} bytes, over the {budget}-byte budget. It is a router loaded in every session: "
            "point to the code, test, or doc that owns the topic instead of describing it here."
        ]
    return []


def main() -> int:
    files = tracked_files()
    refs = all_references(files, ROOT)
    errors = (plan_violations(files) + dangling_doc_refs(files, refs=refs) + broken_markdown_links(files, refs=refs)
              + unreferenced_docs(files, refs=refs) + budget_violations())
    for error in errors:
        print(f"error: {error}", file=sys.stderr)
    if errors:
        print(f"Agent docs check failed with {len(errors)} error(s).", file=sys.stderr)
        return 1
    print("Agent docs check passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
