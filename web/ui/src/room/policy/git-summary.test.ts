import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { changesTabCounts, compactWorkspacePath, gitRemoteOutcome, gitSummaryPresentation, parseGitSummary, type GitSummary } from "./git-summary";

/** The Host's `summary` document (contracts/repository/README.md). */
const repo = (overrides: Record<string, unknown> = {}): GitSummary => {
  const parsed = parseGitSummary({
    kind: "summary",
    repositoryName: "picky",
    branchName: "main",
    hasUncommittedChanges: true,
    insertions: 5,
    deletions: 1,
    branchDiff: { insertions: 19, deletions: 3 },
    aheadCount: 1,
    behindCount: 0,
    ...overrides,
  });
  if (!parsed) throw new Error("the document did not parse as a summary");
  return parsed;
};

describe("gitSummaryPresentation", () => {
  // parity: P03-029
  it("shows the branch total and the differing uncommitted subset, like the HUD details popover", () => {
    expect(gitSummaryPresentation(repo())).toEqual({
      repositoryName: "picky",
      branchLabel: "main",
      total: { pair: { insertions: "+19", deletions: "-3" }, isBranch: true },
      uncommitted: { insertions: "+5", deletions: "-1" },
      ahead: 1,
      behind: 0,
    });
  });

  it("drops the uncommitted subset when it equals the branch total", () => {
    const presentation = gitSummaryPresentation(repo({ branchDiff: { insertions: 5, deletions: 1 } }));
    expect(presentation?.uncommitted).toBeUndefined();
    expect(presentation?.total?.isBranch).toBe(true);
  });

  it("falls back to uncommitted counts when there is no base to measure the branch from", () => {
    const presentation = gitSummaryPresentation(repo({ branchDiff: undefined }));
    expect(presentation?.total).toEqual({ pair: { insertions: "+5", deletions: "-1" }, isBranch: false });
    expect(presentation?.uncommitted).toBeUndefined();
  });

  it("marks a dirty tree with no countable lines with an asterisk", () => {
    const presentation = gitSummaryPresentation(repo({ insertions: 0, deletions: 0, branchDiff: undefined }));
    expect(presentation?.branchLabel).toBe("main*");
    expect(presentation?.total).toBeUndefined();
  });

  it("hides everything Git-specific outside a repository or for an unreadable answer", () => {
    for (const data of [{ kind: "summary", error: { code: "notGitRepository" } }, { kind: "summary", error: { code: "folderMissing" } }, "garbage", null]) {
      const summary = parseGitSummary(data);
      expect(summary?.isGitRepo).toBe(false);
      expect(summary && gitSummaryPresentation(summary)).toBeUndefined();
    }
  });
});

describe("parseGitSummary", () => {
  it("returns null, the state of a failed query, for a question that failed for another reason", () => {
    for (const code of ["gitFailed", "resultTooLarge", "noBranchBase"]) {
      expect(parseGitSummary({ kind: "summary", error: { code } })).toBeNull();
    }
    expect(parseGitSummary({ kind: "summary", error: {} })).toBeNull();
  });

  it("reads a document that is not a Host summary as 'not a repository', not as a crash", () => {
    const old = parseGitSummary({
      isGitRepo: true,
      branchName: "main",
      uncommitted: { insertions: 5, deletions: 1 },
      aheadCount: 0,
      behindCount: 0,
    });
    expect(old?.isGitRepo).toBe(false);
  });

  it("maps the document's counts to what the phone shows", () => {
    expect(repo()).toEqual({
      isGitRepo: true,
      repositoryName: "picky",
      branchName: "main",
      hasUncommittedChanges: true,
      uncommitted: { insertions: 5, deletions: 1 },
      branch: { insertions: 19, deletions: 3 },
      aheadCount: 1,
      behindCount: 0,
    });
    expect(repo({ branchDiff: undefined }).branch).toBeUndefined();
  });

  // Every `summary` answer the Host's scenarios pin (the answers the Mac's chip reads): the phone shows the same numbers.
  const scenarios = new URL("../../../../../contracts/repository/scenarios/", import.meta.url);
  const answers = readdirSync(scenarios)
    .filter((name) => name.endsWith(".json"))
    .flatMap((name) => {
      const scenario = JSON.parse(readFileSync(new URL(name, scenarios), "utf8")) as { steps: Array<{ query?: { kind: string }; expect?: Record<string, unknown> }> };
      return scenario.steps.flatMap((step, index) => (step.query?.kind === "summary" && step.expect ? [{ name: `${name} step ${index}`, document: step.expect }] : []));
    });

  it("reads every recorded summary answer", () => {
    expect(answers.length).toBeGreaterThan(20);
    for (const { name, document } of answers) {
      const summary = parseGitSummary(document);
      if (document.error) {
        expect(summary?.isGitRepo, name).toBe(false);
        continue;
      }
      expect(summary, name).toMatchObject({
        isGitRepo: true,
        repositoryName: document.repositoryName,
        branchName: document.branchName,
        hasUncommittedChanges: document.hasUncommittedChanges,
        uncommitted: { insertions: document.insertions, deletions: document.deletions },
        aheadCount: document.aheadCount,
        behindCount: document.behindCount,
      });
      expect(summary?.branch, name).toEqual(document.branchDiff);
      expect(summary && gitSummaryPresentation(summary), name).toBeDefined();
    }
  });
});

describe("changesTabCounts", () => {
  it("gives each scope tab the summary pair it matches", () => {
    expect(changesTabCounts(repo())).toEqual({
      uncommitted: { insertions: "+5", deletions: "-1" },
      branch: { insertions: "+19", deletions: "-3" },
    });
  });

  it("leaves out a pair that is zero, and the branch pair when the repository has no base", () => {
    expect(changesTabCounts(repo({ insertions: 0, deletions: 0, branchDiff: undefined }))).toEqual({});
    expect(changesTabCounts(repo({ branchDiff: undefined }))).toEqual({ uncommitted: { insertions: "+5", deletions: "-1" } });
    expect(changesTabCounts(repo({ branchDiff: { insertions: 0, deletions: 0 } }))).toEqual({ uncommitted: { insertions: "+5", deletions: "-1" } });
  });

  it("shows no counts without a repository or a summary", () => {
    expect(changesTabCounts(null)).toEqual({});
    expect(changesTabCounts(parseGitSummary({ kind: "summary", error: { code: "notGitRepository" } }))).toEqual({});
  });
});

describe("gitRemoteOutcome", () => {
  it("reports a failed git, and says nothing for an end that is not known", () => {
    expect(gitRemoteOutcome({ ok: true, data: { outcome: "succeeded" } })).toBe("succeeded");
    expect(gitRemoteOutcome({ ok: true, data: { outcome: "failed" } })).toBe("failed");
    expect(gitRemoteOutcome({ ok: true, data: { outcome: "unknown" } })).toBe("unknown");
    expect(gitRemoteOutcome({ ok: true })).toBe("unknown");
    expect(gitRemoteOutcome({ ok: true, data: { outcome: "pushed" } })).toBe("unknown");
  });

  it("treats the phone's own wait running out as unknown, and a refusal or an offline Mac as what they are", () => {
    expect(gitRemoteOutcome({ ok: false, error: { code: "timeout" } })).toBe("unknown");
    expect(gitRemoteOutcome({ ok: false, error: { code: "macOffline" } })).toBe("macOffline");
    expect(gitRemoteOutcome({ ok: false, error: { code: "rejected" } })).toBe("failed");
    expect(gitRemoteOutcome({ ok: false, error: { code: "notFound" } })).toBe("failed");
  });
});
