/** What the window says, sends and checks, with the Mac catalog's own copy. */
import { beforeAll, describe, expect, it } from "vitest";
import { setLocale } from "../../i18n";
import { reviewStrings } from "../../../tools/review-harness/strings.mjs";
import { anchorLabel, emptyDiffTitle, failureText, fileLineLabel, filesText, hiddenLabel, lineLabel, noLinesNotice, relativeDate, runText, scopeText, shortHashOf, truncatedDiffNotice, truncatedFileNotice, versionedAnchorLabel } from "../copy";
import { AnswerMemory, diffQuestion, hasChanges, type ChangeReads, type ShownContent } from "./change-check";
import { fileDiff, reviewDiff } from "./diff";
import { canSend, reviewMessage, sendBar } from "./message";
import { automaticDestination, effectiveScope, fileMenu, reviewWaitsForPickle, sidebarWidth, timelineHeight } from "./policies";
import { lineAnchor, UNCOMMITTED, type ReviewComment, type ReviewRepository } from "./types";
import { languageForPath } from "../syntax/languages";

beforeAll(() => {
  (globalThis as any).__STRINGS__ = reviewStrings();
  setLocale("en");
});

const comment = (text: string, anchor: Partial<Parameters<typeof lineAnchor>[0]> = {}, more: Partial<ReviewComment> = {}): ReviewComment =>
  ({ id: text, anchor: lineAnchor({ path: "a.swift", side: "new", startLine: 2, endLine: 2, ...anchor }), excerpt: "", text, isSent: false, ...more });
const shortHash = (hash: string): string => hash.slice(0, 7);
const message = (comments: ReviewComment[], overallNote = "", scope: Parameters<typeof reviewMessage>[0]["scope"] = UNCOMMITTED): string | undefined =>
  reviewMessage({ scopeText: "Changes since the last commit (HEAD)", scope, comments, overallNote, shortHash });

describe("the message to the Pickle", () => {
  // parity: P06-174, P06-086, P06-085
  it("lists comments by file in writing order, quoted, then the overall note", () => {
    expect(message([
      comment("Rename these", { path: "b.swift", startLine: 3, endLine: 4 }, { excerpt: "let x = 1\nlet y = 2" }),
      comment("Why remove?", { side: "old", startLine: 9, endLine: 9 }, { excerpt: "oldCall()" }),
      comment("Typo", { path: "b.swift", startLine: 20, endLine: 20 }),
      comment("Sent before", { path: "c.swift" }, { isSent: true }),
    ], "  Looks good otherwise  ")).toBe([
      "Here are 3 review comments on the changes. Please address each one.",
      "Reviewed: Changes since the last commit (HEAD)",
      "", "## b.swift", "- Lines 3\u20134: Rename these", "  > let x = 1", "  > let y = 2", "- Line 20: Typo", "  > ",
      "", "## a.swift", "- Line 9 (removed): Why remove?", "  > oldCall()",
      "", "Overall: Looks good otherwise",
    ].join("\n"));
  });

  // parity: P06-173
  it("is nothing without an unsent comment or a note", () => {
    expect(message([comment("done", {}, { isSent: true })], "  ")).toBeUndefined();
    expect(message([], "Ship it")).toContain("Overall: Ship it");
    expect([canSend(0, " ", { kind: "idle" }), canSend(1, "", { kind: "sending" }), canSend(0, "x", { kind: "failed", message: "" })]).toEqual([false, false, true]);
  });

  // parity: P06-175, P06-011
  it("names the version of a heading whenever another could be meant", () => {
    const mixed = message([comment("a", { side: "old", revision: { commit: "head111222" } }), comment("b", { revision: { commit: "abc1234def" } }), comment("c")])!;
    expect(mixed).toContain("## a.swift (as of commit head111)");
    expect(mixed).toContain("## a.swift (as of commit abc1234)");
    expect(mixed).toContain("## a.swift (current working tree)");
    expect(message([comment("c")])).toContain("## a.swift\n");
    expect(message([comment("c")], "", { kind: "commit", hash: "abc" })).toContain("(current working tree)");
    expect(message([comment("r", { path: "new.swift", sourcePath: "old.swift", side: "old", revision: { commit: "base1112" } })])).toContain("## old.swift (as of commit base111)");
  });

  // parity: P06-168, P06-169, P06-170, P07-144, P07-145, P07-155
  it("is announced by the bar, which keeps a failure while something is pending", () => {
    expect(sendBar(0, false, { kind: "idle" })).toEqual({ status: { kind: "hint" }, action: { kind: "writeOverallNote" } });
    expect(sendBar(2, true, { kind: "sending" })).toEqual({ status: { kind: "summary", text: "2 comments + overall comment" }, action: { kind: "send", isEnabled: false } });
    expect(sendBar(1, false, { kind: "idle" }).status).toEqual({ kind: "summary", text: "1 comment to send" });
    expect(sendBar(1, false, { kind: "failed", message: "offline" })).toEqual({ status: { kind: "failed", text: "offline" }, action: { kind: "send", isEnabled: true } });
    expect(sendBar(0, false, { kind: "failed", message: "offline" }).status.kind).toBe("hint");
  });

  // parity: P07-148
  it("waits only for a running or queued Pickle", () => {
    expect(["running", "queued", "completed", "waiting_for_input", undefined].map(reviewWaitsForPickle)).toEqual([true, true, false, false, false]);
  });
});

describe("wording", () => {
  // parity: P06-086, P06-050, P06-110
  it("reads lines and ranges with their side and version", () => {
    const removed = lineAnchor({ path: "a", side: "old", startLine: 5, endLine: 9, revision: { commit: "abc1234def" } });
    expect(anchorLabel(removed)).toBe("Lines 5\u20139 (removed)");
    expect(versionedAnchorLabel(removed, shortHash)).toBe("Lines 5\u20139 (removed), as of commit abc1234");
    expect(lineLabel({ kind: "context", oldNumber: 3, newNumber: 4, text: "x" }, "old")).toBe("Line 3: x");
    expect(lineLabel({ kind: "deletion", oldNumber: 3, newNumber: 0, text: "x" })).toBe("Line 3 removed: x");
    expect(fileLineLabel(7, "x", "modified", 2)).toBe("Line 7 modified: x, 2 lines removed above");
  });

  // parity: P06-047, P06-048, P07-084, P06-067
  it("says why lines are missing", () => {
    const file = (more: object) => fileDiff({ path: "a", status: "modified", hunks: [], ...more });
    expect(noLinesNotice(file({ isUnreadable: true, status: "renamed" }))).toBe("Couldn't read this file");
    expect(noLinesNotice(file({ oldMode: "100644", newMode: "100755", status: "renamed" }))).toBe("Only the file mode changed (100644 \u2192 100755)");
    expect(noLinesNotice(file({ status: "renamed" }))).toBe("Renamed without changing its content");
    expect(noLinesNotice(file({ status: "added", newMode: "100644" }))).toBe("Empty file");
    expect([truncatedDiffNotice(), truncatedFileNotice()]).toEqual(["Large file: showing the first 1 MB", "Large file: showing the first 2.1 MB"]);
    expect([hiddenLabel({ first: 1, last: 1, oldOffset: 0 }), hiddenLabel({ first: 1, oldOffset: 0 })]).toEqual(["1 hidden line", "More lines below"]);
  });

  // parity: P07-034, P07-035
  it("describes scopes with Git's own short hashes and names another branch", () => {
    const short = shortHashOf([{ hash: "abcdef0123456", shortHash: "abcdef01" }]);
    expect(scopeText({ kind: "commit", hash: "abcdef0123456" }, { shortHash: short })).toBe("Changes in commit abcdef01");
    expect(scopeText({ kind: "range", from: "1234567890" }, { shortHash: short })).toBe("Changes from commit 1234567 through uncommitted changes");
    expect(scopeText({ kind: "branch" }, { shortHash: short, baseRef: "origin/main", viewedBranch: "x" })).toBe("x branch: Changes since branching from origin/main");
    expect(filesText({ commit: "1234567890" }, { shortHash: short })).toBe("Files as of commit 1234567");
  });

  // parity: P07-025, P06-023, P07-069
  it("explains failures and empty diffs without internal names", () => {
    expect(failureText("resultTooLarge")).toBe("Too large to load at once. Pick a smaller view, such as a single commit.");
    expect(failureText("notGitRepository")).toBe("This folder is not a Git repository");
    expect(failureText("noBranchBase")).toBe("Can't show the whole branch: no base branch (origin/HEAD, origin/main, origin/master) was found");
    expect(failureText("gitFailed")).toBe("Could not load changes: git could not answer");
    expect(failureText("folderMissing")).toBe("Could not load changes: the folder no longer exists");
    expect(failureText("unreadableAnswer")).toBe("Could not load changes: the answer from Picky's background service could not be read");
    expect(failureText("hostUnavailable")).toBe("Picky didn't answer, so this couldn't be loaded. Refresh to try again.");
    expect(emptyDiffTitle({ kind: "range", from: "a" })).toBe("No files changed in these commits");
  });

  // parity: P06-139, P07-055
  it("dates and counts in short words", () => {
    const now = Date.UTC(2026, 0, 2);
    expect(relativeDate(now / 1000 - 7_300, now)).toBe("2 hr. ago");
    const node = (hash: string) => ({ id: hash, commit: { hash, shortHash: hash, subject: "", author: "", date: 0, isInBase: false, filesChanged: 0, additions: 0, deletions: 0 } });
    expect(runText([0, 2], { nodes: [{ id: "working-tree" }, node("a"), node("b")], isTruncated: false })).toBe("2 commits + uncommitted");
  });
});

describe("where the window opens and how wide it is", () => {
  const repository = (more: Partial<ReviewRepository> = {}): ReviewRepository => ({ root: "/r", isGitRepository: true, baseRef: "origin/main", baseCommit: "abc", ...more });

  // parity: P06-003, P07-018
  it("lands on what has something to show", () => {
    const found = { isGitRepository: true, uncommittedIsEmpty: true, supportsBranchScope: true, branchIsEmpty: true };
    expect(automaticDestination({ ...found, isGitRepository: false })).toEqual({ mode: "files" });
    expect(automaticDestination({ ...found, uncommittedIsEmpty: false })).toEqual({ mode: "changes", scope: { kind: "uncommitted" } });
    expect(automaticDestination({ ...found, branchIsEmpty: false })).toEqual({ mode: "changes", scope: { kind: "branch" } });
    expect(automaticDestination(found)).toEqual({ mode: "files" });
    // Without a base there is no branch to show, whatever was loaded for one.
    expect(automaticDestination({ ...found, supportsBranchScope: false, branchIsEmpty: false })).toEqual({ mode: "files" });
    const { uncommittedIsEmpty: _unread, ...unread } = found;
    expect(automaticDestination({ ...unread, branchIsEmpty: false })).toEqual({ mode: "changes", scope: { kind: "branch" } });
  });

  // parity: P06-004, P07-017
  it("falls back to uncommitted changes where a scope cannot be had", () => {
    expect(effectiveScope({ kind: "branch" }, repository())).toEqual({ kind: "branch" });
    expect(effectiveScope({ kind: "branch" }, repository({ baseCommit: undefined }))).toEqual({ kind: "uncommitted" });
    for (const scope of [{ kind: "commit", hash: "a" }, { kind: "range", from: "a" }, { kind: "range", from: "a", to: "b" }] as const) {
      expect(effectiveScope(scope, repository({ isGitRepository: false }))).toEqual({ kind: "uncommitted" });
      expect(effectiveScope(scope, repository())).toBe(scope);
    }
  });

  // parity: P07-042, P07-044, P06-137
  it("keeps room for the viewer and the file tree", () => {
    expect([sidebarWidth(undefined, 1180), sidebarWidth(50, 1180), sidebarWidth(900, 1180), sidebarWidth(600, 760)]).toEqual([300, 200, 640, 340]);
    expect([timelineHeight(50, 600), timelineHeight(590, 600), timelineHeight(300, 600)]).toEqual([120, 440, 300]);
  });

  // parity: P06-144
  it("offers a deleted file's folder instead of the file", () => {
    expect(fileMenu({ isFolder: false, isKnownMissing: true })).toEqual([{ action: "openInDefaultApp", isEnabled: false }, { action: "revealFolderInFinder", isEnabled: true }, { action: "copyPath", isEnabled: true }]);
    expect(fileMenu({ isFolder: true, isKnownMissing: false }).map((entry) => entry.action)).toEqual(["revealInFinder", "copyPath"]);
  });

  // parity: P07-120
  it("knows a file's grammar by its extension or name", () => {
    const cases: [string, string | undefined][] = [["a/Store.swift", "swift"], ["b.mjs", "javascript"], ["c.mts", "typescript"], ["d.tsx", "tsx"], ["Localizable.xcstrings", "json"], ["Package.resolved", "json"], [".zshrc", "bash"], ["Cargo.lock", "toml"],
      ["docker/Dockerfile.dev", "dockerfile"], ["ios/Podfile", "ruby"], ["App/Web.config", "xml"], ["buffer.h", "objc"], ["guide.mdx", "markdown"], ["tools/settings.config", undefined], ["Makefile", undefined], [".gitignore", undefined], ["notes.txt", undefined]];
    for (const [path, language] of cases) expect(languageForPath(path), path).toBe(language);
  });
});

describe("the change check", () => {
  const repository: ReviewRepository = { root: "/r", isGitRepository: true, branchName: "f" };
  const diff = reviewDiff(UNCOMMITTED, []);
  const shown: ShownContent = { repository, scope: UNCOMMITTED, filesRevision: "workingTree", diff, commits: [{ hash: "c1", shortHash: "c1", subject: "", author: "", date: 0, isInBase: false, filesChanged: 0, additions: 0, deletions: 0 }] };
  const same: ChangeReads = { probe: async () => repository, commitHashes: async () => ["c1"], diffChanged: async () => false, listingChanged: async () => false, fileChanged: async () => false };
  const fails = async (): Promise<never> => { throw new Error("host gone"); };

  // parity: P07-032, P06-028
  it("reports what a refresh would show, and nothing for a read that failed", async () => {
    const check = (reads: Partial<ChangeReads>, more: Partial<ShownContent> = {}) => hasChanges({ ...shown, ...more }, { ...same, ...reads });
    expect(await check({})).toBe(false);
    expect(await check({ probe: async () => undefined })).toBe(true);
    expect(await check({ probe: async () => ({ ...repository, branchName: "g" }) })).toBe(true);
    expect(await check({ commitHashes: async () => ["c2", "c1"] })).toBe(true);
    expect(await check({ diffChanged: async () => true })).toBe(true);
    expect(await check({ probe: fails })).toBe(false);
    expect(await check({ commitHashes: fails, diffChanged: fails })).toBe(false);
    // A commit's own diff never changes; the list and the open file count only while Files shows them.
    expect(await check({ diffChanged: async () => true }, { scope: { kind: "commit", hash: "c1" } })).toBe(false);
    expect(await check({ listingChanged: async () => true })).toBe(false);
    expect(await check({ listingChanged: async () => true }, { listing: { paths: [], isTruncated: false } })).toBe(true);
    expect(await check({ fileChanged: async () => true }, { openFile: { path: "a", content: { state: "binary" } } })).toBe(true);
  });

  // parity: P06-027, P06-029
  it("trusts a fingerprint only for the very answer on screen", () => {
    const memory = new AnswerMemory();
    const question = diffQuestion("/r", UNCOMMITTED);
    memory.remember("diff", question, "f1", diff);
    expect(memory.fingerprint("diff", question, diff)).toBe("f1");
    expect(memory.fingerprint("diff", question, reviewDiff(UNCOMMITTED, []))).toBeUndefined();
    expect(memory.fingerprint("diff", diffQuestion("/r", { kind: "branch" }), diff)).toBeUndefined();
    memory.clear();
    expect(memory.fingerprint("diff", question, diff)).toBeUndefined();
  });
});
