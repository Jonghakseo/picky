import { describe, expect, it } from "vitest";
import { numberedHunk, reviewDiff, fileDiff } from "./diff";
import { draftAnchor } from "./draft-anchor";
import * as review from "./state";
import { lineAnchor, UNCOMMITTED, type DiffLine, type FileDiff, type ReviewDiff, type ReviewScope } from "./types";

let ids = 0;
const newId = (): string => `id${(ids += 1)}`;
const HEAD = "head";
const text = Array.from({ length: 60 }, (_, index) => `line ${index + 1}`);
const ctx = (line: number): DiffLine => ({ kind: "context", oldNumber: line, newNumber: line, text: text[line - 1]! });

/** Line 10 was edited in place; 13 unchanged lines follow line 7. */
const app = (added = "line 10"): FileDiff => fileDiff({
  path: "src/app.ts", status: "modified",
  hunks: [numberedHunk("@@ -7,7 +7,7 @@", [ctx(7), ctx(8), ctx(9), { kind: "deletion", oldNumber: 10, newNumber: 0, text: "old" }, { kind: "addition", oldNumber: 0, newNumber: 10, text: added }, ctx(11), ctx(12), ctx(13)])],
});
const readme = fileDiff({ path: "README.md", status: "modified", hunks: [numberedHunk("@@ -1 +1 @@", [{ kind: "deletion", oldNumber: 1, newNumber: 0, text: "a" }, { kind: "addition", oldNumber: 0, newNumber: 1, text: "b" }])] });
const lock = fileDiff({ path: "yarn.lock", status: "added", hunks: [numberedHunk("@@ -0,0 +1 @@", [{ kind: "addition", oldNumber: 0, newNumber: 1, text: "x" }])] });
const diffOf = (files: FileDiff[], scope: ReviewScope = UNCOMMITTED, base = HEAD): ReviewDiff => reviewDiff(scope, files, base);
const opened = review.receiveDiff(review.INITIAL_STATE, diffOf([app(), readme, lock]));
const rowTypes = (state: review.ReviewState): string[] => review.snapshotOf(state).segments.flatMap((segment) => segment.rows.map((row) => row.type));
const edited = draftAnchor({ path: "src/app.ts" }, [app().hunks[0]!.lines[4]!])!;

describe("a diff arriving", () => {
  // parity: P07-071, P06-045
  it("folds what is generated, more than 800 lines long or viewed before, and leaves the rest open", () => {
    expect([...opened.collapsedPaths]).toEqual(["yarn.lock"]);
    const long = (path: string, count: number) => fileDiff({ path, status: "added", hunks: [numberedHunk(`@@ -0,0 +1,${count} @@`, Array.from({ length: count }, (_, index) => ({ kind: "addition", oldNumber: 0, newNumber: index + 1, text: "x" })))] });
    // A mark without a fold, as the reader leaves one by opening a viewed file again.
    const viewed = { ...review.INITIAL_STATE, viewed: review.toggleViewed(opened, "README.md").viewed };
    expect(viewed.collapsedPaths.size).toBe(0);
    expect([...review.receiveDiff(viewed, diffOf([app(), readme, long("801.ts", 801), long("800.ts", 800)])).collapsedPaths].sort()).toEqual(["801.ts", "README.md"]);
    // One the window already showed keeps how the reader left it.
    const reopened = review.toggleCollapsed(opened, "yarn.lock");
    expect(review.receiveDiff(reopened, diffOf([app("line ten"), readme, lock])).collapsedPaths.size).toBe(0);
  });

  // parity: P07-029
  it("again with the same content keeps the state itself, so no row moves", () => {
    const folded = review.toggleCollapsed(opened, "README.md");
    expect(review.receiveDiff(folded, diffOf([lock, app(), readme]))).toBe(folded);
  });

  // parity: P06-055, P07-073
  it("keeps viewed files folded, and unmarking opens them", () => {
    const viewed = review.toggleViewed(opened, "src/app.ts");
    expect(viewed.collapsedPaths.has("src/app.ts")).toBe(true);
    expect(review.viewedCount(viewed)).toBe(1);
    const back = review.toggleViewed(viewed, "src/app.ts");
    expect(back.collapsedPaths.has("src/app.ts")).toBe(false);
    expect(review.viewedCount(back)).toBe(0);
  });

  // parity: P07-074, P06-056
  it("brings a viewed file back when it changed, and remembers the marks of files it does not have", () => {
    const viewed = review.toggleViewed(review.toggleViewed(opened, "src/app.ts"), "README.md");
    const again = review.receiveDiff(viewed, diffOf([app("edited again"), readme]));
    expect([...review.viewedPaths(again)]).toEqual(["README.md"]);
    expect(again.collapsedPaths.has("src/app.ts")).toBe(false);
    const without = review.receiveDiff(viewed, diffOf([lock]));
    expect(review.viewedCount(without)).toBe(0);
    const returned = review.receiveDiff(without, diffOf([app(), readme]));
    expect(review.viewedCount(returned)).toBe(2);
    expect(returned.collapsedPaths.has("README.md")).toBe(true);
  });

  // parity: P07-134
  it("of another scope leaves nothing of the old one, and closes an editor without text", () => {
    const { state } = review.beginDraft(opened, edited, "", newId);
    const next = review.dropDiff(state, { kind: "branch" });
    expect([next.diff, next.draft, rowTypes(next)]).toEqual([undefined, undefined, []]);
    expect(review.dropDiff({ ...state, draftText: "keep me" }, { kind: "branch" }).draft).toBeDefined();
  });
});

describe("hidden lines and previews", () => {
  const content = { state: "text", lines: text, isTruncated: false } as const;

  // parity: P07-077, P06-064
  it("are revealed once the page has read the file after the change", () => {
    expect(review.needsNewSide(opened, "src/app.ts")).toBe(true);
    const loading = review.newSideLoading(opened, "src/app.ts");
    expect(review.needsNewSide(loading, "src/app.ts")).toBe(false);
    expect(review.revealLines(loading, "src/app.ts", 1, "all")).toBe(loading);
    const { state, isStale } = review.receiveNewSide(loading, "src/app.ts", content);
    expect(isStale).toBe(false);
    const revealed = review.revealLines(state, "src/app.ts", 1, "all");
    expect(review.snapshotOf(revealed).files[0]!.hunks[0]!.lines).toHaveLength(14);
    const below = review.revealLines(revealed, "src/app.ts", 14, "down");
    expect(review.snapshotOf(below).gaps.get(0)?.below).toEqual({ first: 34, last: 60, oldOffset: 0 });
    // parity: P07-079
    expect(review.receiveDiff(below, diffOf([app("other")])).revealed.size).toBe(0);
  });

  // parity: P06-065, P07-078
  it("offer nothing and ask for a refresh when the file changed since the diff", () => {
    const { state, isStale } = review.receiveNewSide(opened, "src/app.ts", { ...content, lines: text.with(8, "edited") });
    expect(isStale).toBe(true);
    expect(review.snapshotOf(state).gaps.get(0)).toBeUndefined();
    expect(review.receiveNewSide(opened, "src/app.ts", { state: "unreadable" }).isStale).toBe(false);
    // One that is too long to be read whole says nothing about a change, or every refresh with its preview open would mark the button.
    expect(review.receiveNewSide(opened, "src/app.ts", { ...content, isTruncated: true })).toMatchObject({ isStale: false, state: { newSides: new Map([["src/app.ts", { state: "unavailable" }]]) } });
    // A commit's files cannot change, so there is nothing to refresh.
    const commit = review.receiveDiff(review.INITIAL_STATE, diffOf([app()], { kind: "commit", hash: "c" }));
    expect(review.receiveNewSide(commit, "src/app.ts", { ...content, lines: [] }).isStale).toBe(false);
  });

  // parity: P06-058, P06-069, P06-070, P07-080
  it("show a Markdown file rendered, with its loading and unavailable states", () => {
    expect(review.setPreview(opened, "src/app.ts", true)).toBe(opened);
    const on = review.setPreview(opened, "README.md", true);
    const preview = (state: review.ReviewState) => [...review.snapshotOf(state).previews.values()][0];
    expect(preview(on)).toEqual({ state: "loading" });
    expect(rowTypes(on)).toContain("preview");
    expect(preview(review.receiveNewSide(on, "README.md", { state: "text", lines: ["b", "c"], isTruncated: false }).state)).toEqual({ state: "text", markdown: "b\nc" });
    expect(preview(review.receiveNewSide(on, "README.md", { state: "missing" }).state)).toEqual({ state: "unavailable" });
    expect(review.canPreview(fileDiff({ ...readme, status: "deleted" }))).toBe(false);
  });
});

describe("what a viewer draws from", () => {
  // parity: P06-016
  it("is one value that nothing which happens later changes", () => {
    const { state } = review.beginDraft({ ...opened, comments: [{ id: "c", anchor: edited, excerpt: "", text: "t", isSent: false }] }, edited, "", newId);
    const snapshot = review.snapshotOf(state);
    const before = structuredClone({ segments: snapshot.segments, files: snapshot.files.map(({ path, hunks }) => [path, hunks.map(({ lines }) => lines)]), comments: snapshot.comments, draft: snapshot.draft });
    expect(rowTypes(state).filter((type) => type === "comment" || type === "draft")).toEqual(["comment", "draft"]);
    const later = review.deleteComment(review.receiveDiff({ ...state, draftText: "x" }, diffOf([readme])), "c");
    expect(review.snapshotOf(later).segments).not.toEqual(snapshot.segments);
    expect({ segments: snapshot.segments, files: snapshot.files.map(({ path, hunks }) => [path, hunks.map(({ lines }) => lines)]), comments: snapshot.comments, draft: snapshot.draft }).toEqual(before);
  });
});

describe("comments", () => {
  // parity: P06-073, P06-080, P07-136
  it("are written, edited and kept when an edit is emptied", () => {
    const { state, outcome } = review.beginDraft(opened, edited, "line 10", newId);
    expect(outcome).toBe("opened");
    expect(rowTypes(state).filter((type) => type === "draft")).toHaveLength(1);
    const saved = review.submitDraft(state, "  Why?  ", newId);
    expect(saved.comments).toMatchObject([{ text: "Why?", excerpt: "line 10", isSent: false }]);
    const editing = review.beginEditing(saved, saved.comments[0]!.id, newId).state;
    expect(editing.draftText).toBe("Why?");
    expect(rowTypes(editing)).not.toContain("comment");
    expect(review.submitDraft(editing, "Because", newId).comments[0]!.text).toBe("Because");
    expect(review.submitDraft(editing, " ", newId).comments[0]!.text).toBe("Why?");
    expect(review.submitDraft(state, " ", newId).comments).toEqual([]);
    expect(review.commentCount(saved, "src/app.ts")).toBe(1);
  });

  // parity: P06-010
  it("on removed lines remember the commit that numbered them", () => {
    const removed = draftAnchor({ path: "src/app.ts" }, [app().hunks[0]!.lines[3]!])!;
    const saved = review.submitDraft(review.beginDraft(opened, removed, "", newId).state, "why remove?", newId);
    expect(saved.comments[0]!.anchor.revision).toEqual({ commit: HEAD });
    // HEAD moved: the line belongs to the old one and does not slide onto another.
    expect(review.commentCount(review.receiveDiff(saved, diffOf([app("x")], UNCOMMITTED, "next")), "src/app.ts")).toBe(0);
  });

  // parity: P06-081, P07-132
  it("never replace an editor on screen that holds text", () => {
    const typing = { ...review.beginDraft(opened, edited, "", newId).state, draftText: "half a thought" };
    expect(review.beginDraft(typing, { ...edited, startLine: 11, endLine: 11 }, "", newId)).toEqual({ state: typing, outcome: "blocked" });
    const saved = { ...typing, comments: [{ id: "other", anchor: edited, excerpt: "", text: "t", isSent: false }] };
    expect(review.beginEditing(saved, "other", newId).outcome).toBe("blocked");
  });

  // parity: P07-133
  it.each([
    ["its file was folded", (state: review.ReviewState) => review.toggleCollapsed(state, "src/app.ts")],
    ["the other viewer is showing", (state: review.ReviewState) => ({ ...state, mode: "files" as const, openFile: { path: "README.md", revision: "workingTree" as const } })],
    ["another scope is showing", (state: review.ReviewState) => review.receiveDiff(state, diffOf([readme], { kind: "commit", hash: "c" }))],
  ])("save the text of an editor that is out of view because %s", (_, hide) => {
    const typing = { ...review.beginDraft(opened, edited, "", newId).state, draftText: "half a thought" };
    const { state, outcome } = review.beginDraft(hide(typing), lineAnchor({ path: "README.md", side: "new", startLine: 1, endLine: 1 }), "", newId);
    expect(outcome).toBe("opened");
    expect(state.comments).toMatchObject([{ text: "half a thought" }]);
  });

  // parity: P07-137, P07-138
  it("are deleted at once while unsent, with the editor that was editing them", () => {
    const saved = review.submitDraft(review.beginDraft(opened, edited, "", newId).state, "t", newId);
    const { id } = saved.comments[0]!;
    const gone = review.deleteComment(review.beginEditing(saved, id, newId).state, id);
    expect([gone.comments, gone.draft]).toEqual([[], undefined]);
    const sent = review.markDelivered(saved, saved.comments);
    expect(review.deleteComment(sent, id)).toBe(sent);
    expect(review.beginEditing(sent, id, newId).outcome).toBe("none");
  });

  // parity: P07-154
  it("reworded during a send stay pending, and an open edit of a delivered one becomes a new comment", () => {
    const saved = review.submitDraft(review.beginDraft(opened, edited, "", newId).state, "first", newId);
    const { id } = saved.comments[0]!;
    const reworded = review.submitDraft(review.beginEditing(saved, id, newId).state, "second", newId);
    expect(review.pendingComments(review.markDelivered(reworded, saved.comments))).toHaveLength(1);
    const editing = review.markDelivered(review.beginEditing(saved, id, newId).state, saved.comments);
    expect(editing.draft).toMatchObject({ anchor: edited });
    expect(editing.draft?.editingCommentId).toBeUndefined();
    expect(review.submitDraft(editing, "later thought", newId).comments.map((comment) => [comment.text, comment.isSent])).toEqual([["first", true], ["later thought", false]]);
  });

  // parity: P06-108, P06-009, P07-139, P06-008
  it("written in Files count in the version shown there and appear in the matching diff", () => {
    const files = { ...opened, mode: "files" as const, openFile: { path: "src/app.ts", revision: "workingTree" as const, content: { state: "text" as const, lines: text, isTruncated: false } } };
    const saved = review.submitDraft(review.beginDraft(files, lineAnchor({ path: "src/app.ts", side: "new", startLine: 10, endLine: 10 }), "", newId).state, "here", newId);
    expect(rowTypes(saved).filter((type) => type === "comment")).toHaveLength(1);
    expect(rowTypes({ ...saved, mode: "changes" })).toContain("comment");
    const old = { ...files, openFile: { ...files.openFile, revision: { commit: "c" } } };
    expect(review.beginDraft(old, edited, "", newId).state.draft?.anchor.revision).toEqual({ commit: "c" });
  });
});
