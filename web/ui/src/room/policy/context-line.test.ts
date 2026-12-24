import { describe, expect, it } from "vitest";

import { contextLine, folderName, runJustEnded } from "./context-line";
import type { GitSummary } from "./git-summary";

function summary(overrides: Partial<GitSummary> = {}): GitSummary {
  return {
    isGitRepo: true,
    repositoryName: "picky",
    branchName: "feat/menu",
    hasUncommittedChanges: false,
    uncommitted: { insertions: 0, deletions: 0 },
    aheadCount: 0,
    behindCount: 0,
    ...overrides,
  };
}

describe("the line under the header", () => {
  // parity: P03-002, P03-007
  it("reads repository and branch, with the uncommitted counts beside them", () => {
    const line = contextLine(summary({ hasUncommittedChanges: true, uncommitted: { insertions: 19, deletions: 3 } }), "/Users/me/picky");
    expect(line).toEqual({ workspace: "picky", branch: "feat/menu", uncommitted: { insertions: "+19", deletions: "-3" }, ahead: 0, behind: 0 });
  });

  // parity: P03-008
  it("marks a dirty branch with * only when no line count shows the change", () => {
    expect(contextLine(summary({ hasUncommittedChanges: true }), undefined)?.branch).toBe("feat/menu*");
    expect(contextLine(summary({ hasUncommittedChanges: true, uncommitted: { insertions: 2, deletions: 0 } }), undefined)?.branch).toBe("feat/menu");
  });

  // parity: P03-010
  it("shows no chip for a clean tree and carries the ahead and behind counts", () => {
    const line = contextLine(summary({ aheadCount: 2, behindCount: 1 }), undefined);
    expect(line).toMatchObject({ ahead: 2, behind: 1 });
    expect(line?.uncommitted).toBeUndefined();
  });

  // parity: P03-002
  it("falls back to the folder's name when the folder is not a repository", () => {
    expect(contextLine({ ...summary(), isGitRepo: false }, "/Users/me/notes/")).toEqual({ workspace: "notes", ahead: 0, behind: 0 });
    expect(contextLine(null, "/Users/me/notes")).toEqual({ workspace: "notes", ahead: 0, behind: 0 });
  });

  it("has nothing to show without a repository or a folder", () => {
    expect(contextLine(null, undefined)).toBeNull();
    expect(contextLine(null, "/")).toBeNull();
  });

  it("names a folder by its last component", () => {
    expect(folderName("/Users/me/work/app")).toBe("app");
    expect(folderName("  ")).toBeUndefined();
  });
});

describe("when the summary is asked for again", () => {
  it("asks once a run ends, and not on any other change", () => {
    expect(runJustEnded("running", "completed")).toBe(true);
    expect(runJustEnded("queued", "failed")).toBe(true);
    expect(runJustEnded("running", "waiting_for_input")).toBe(true);
    expect(runJustEnded("running", "running")).toBe(false);
    expect(runJustEnded("completed", "completed")).toBe(false);
    expect(runJustEnded("completed", "running")).toBe(false);
    expect(runJustEnded(undefined, "completed")).toBe(false);
  });
});
