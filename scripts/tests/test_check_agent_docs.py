"""The agent docs check stops plan files, dangling doc links, orphan docs, and a growing AGENTS.md."""

import importlib.util
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
_spec = importlib.util.spec_from_file_location("check_agent_docs", ROOT / "scripts/check-agent-docs.py")
check = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(check)


class RepoFixture(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        subprocess.run(["git", "init", "-q"], cwd=self.root, check=True)

    def write(self, path, text=""):
        target = self.root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
        subprocess.run(["git", "add", path], cwd=self.root, check=True)

    def files(self):
        return check.tracked_files(self.root)


class PlanFiles(RepoFixture):
    def test_new_plan_prd_archive_and_prototype_files_fail(self):
        for path in ["docs/sync-plan.md", "docs/bot-prd.md", "docs/archive/old.md", "docs/prototypes/x/README.md",
                     "design/proposals/idea.md", "docs/feature-implementation.md"]:
            self.write(path, "# x\n")
        failing = {e.split(":")[0] for e in check.plan_violations(self.files(), legacy=frozenset())}
        self.assertEqual(failing, {"docs/sync-plan.md", "docs/bot-prd.md", "docs/archive/old.md",
                                   "docs/prototypes/x/README.md", "design/proposals/idea.md",
                                   "docs/feature-implementation.md"})

    def test_decision_records_product_guides_and_legacy_entries_pass(self):
        self.write("docs/host-background-mode.md", "# x\n")
        self.write("docs/guides/en/plan-a-trip.md", "# x\n")
        self.write("docs/vault-plan.md", "# x\n")
        self.assertEqual(check.plan_violations(self.files(), legacy=frozenset({"docs/vault-plan.md"})), [])

    def test_a_legacy_entry_whose_file_is_gone_must_be_removed(self):
        errors = check.plan_violations(self.files(), legacy=frozenset({"docs/gone-plan.md"}))
        self.assertEqual(len(errors), 1)
        self.assertIn("docs/gone-plan.md", errors[0])


class DanglingReferences(RepoFixture):
    def test_a_comment_pointing_at_a_missing_doc_fails(self):
        self.write("agentd/src/a.ts", "// see docs/removed.md section 2\nexport const a = 1;\n")
        errors = check.dangling_doc_refs(self.files(), self.root, legacy=frozenset())
        self.assertEqual(errors, ["agentd/src/a.ts:1: points to docs/removed.md, which does not exist."])

    def test_markdown_links_to_missing_docs_fail_and_existing_ones_pass(self):
        self.write("docs/kept.md", "# kept\n")
        self.write("AGENTS.md", "- `docs/kept.md`\n- `docs/missing.md`\n")
        errors = check.dangling_doc_refs(self.files(), self.root, legacy=frozenset())
        self.assertEqual(errors, ["AGENTS.md:2: points to docs/missing.md, which does not exist."])

    def test_string_literals_placeholders_and_paths_relative_to_a_parent_folder_pass(self):
        self.write("agentd/src/b.test.ts", 'expect(path).toBe("docs/result.md");\n')
        self.write("tools/video/docs/films.md", "# films\n")
        self.write("tools/video/src/scenes.ts", "// timings from docs/films.md\n")
        self.write("runbook/x.md", "Read `<pi-package>/docs/sdk.md` and `docs/*.md`.\n")
        self.assertEqual(check.dangling_doc_refs(self.files(), self.root, legacy=frozenset()), [])


class UnreferencedDocs(RepoFixture):
    def test_a_doc_nobody_links_fails(self):
        self.write("docs/lonely.md", "# lonely\n")
        self.write("docs/linked.md", "# linked\n")
        self.write("AGENTS.md", "See `docs/linked.md`.\n")
        errors = check.unreferenced_docs(self.files(), self.root, legacy=frozenset())
        self.assertEqual([e.split(":")[0] for e in errors], ["docs/lonely.md"])

    def test_skill_files_linked_from_their_skill_and_readmes_of_linked_folders_pass(self):
        self.write(".agents/skills/demo/SKILL.md", "Read [the guide](references/guide.md).\n")
        self.write(".agents/skills/demo/references/guide.md", "# guide\n")
        self.write("docs/proto/README.md", "# proto\n")
        self.write("web/style.css", "/* ported from docs/proto/base.css */\n")
        self.write("AGENTS.md", "Skill `demo`.\n")
        self.assertEqual(check.unreferenced_docs(self.files(), self.root, legacy=frozenset()), [])


class Budget(RepoFixture):
    def test_agents_md_over_budget_fails(self):
        self.write("AGENTS.md", "x" * 101)
        self.assertEqual(len(check.budget_violations(self.root, budget=100)), 1)
        self.assertEqual(check.budget_violations(self.root, budget=101), [])


if __name__ == "__main__":
    unittest.main()
