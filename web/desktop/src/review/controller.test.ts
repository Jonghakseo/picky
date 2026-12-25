/** The loading rules of PickyTests/PickyReviewStoreTests.swift, on a repository service this file scripts. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReviewCommit } from "@ui/review/model/documents";
import { newSideLoading, toggleCollapsed, toggleViewed, viewedPaths } from "@ui/review/model/state";
import type { ReviewScope } from "@ui/review/model/types";
import type { CommandName, CommandOutcome } from "../../../client-core/src/page/protocol";
import { RecordedSource } from "../page/source";
import { filesRevision, ReviewController, timelineOf } from "./controller";

type Query = { kind: string; scope?: ReviewScope; branch?: string; path?: string; revision?: { hash: string }; repository?: object };
type Answer = object | "failed" | "silent" | undefined;

const commit = (hash: string, isInBase = false): ReviewCommit => ({ hash, shortHash: hash.slice(0, 2), subject: hash, author: "me", date: 1, isInBase, filesChanged: 1, additions: 1, deletions: 0 } as unknown as ReviewCommit);
const fileDiff = (path: string, text: string) => ({ path, status: "modified", isBinary: false, isTruncated: false, isUnreadable: false, additions: 1, deletions: 0, hunks: [{ header: "@@ -1 +1,2 @@", oldStart: 1, newStart: 1, lines: [" one", `+${text}`] }] });
const PROBE = { kind: "probe", root: "/work/shop", isGitRepository: true, branchName: "feat/x", baseRef: "origin/main", baseCommit: "b0" };

/** `answers` by kind; a function sees the query. A value of `held` waits until the test lets it go. */
class Repository {
  readonly asked: Query[] = [];
  readonly held: Array<{ query: Query; answer(): void }> = [];
  holds: (query: Query) => boolean = () => false;
  fingerprints: Record<string, string> = {};
  commits: ReviewCommit[] = [commit("c2"), commit("c1"), commit("b0", true)];
  branches = ["feat/x", "main", "other"];
  probe: Answer = PROBE;
  changed: Record<string, string[]> = { uncommitted: ["a.ts"], branch: ["a.ts", "b.ts"], c1: ["b.ts"], c2: ["a.ts"], other: ["o.ts"] };
  override: (query: Query) => Answer = () => undefined;
  readonly source = new RecordedSource({});

  constructor() {
    this.source.answer = (name, args) => this.answer(name, args);
  }

  sent(name: CommandName): unknown[] {
    return this.source.sent.filter((command) => command.name === name).map(({ args }) => args);
  }

  count(kind: string): number {
    return this.asked.filter((query) => query.kind === kind).length;
  }

  private answer(name: CommandName, args: unknown): CommandOutcome | Promise<CommandOutcome> | undefined {
    if (name === "repository.fingerprint") return { ok: true, value: { fingerprint: this.fingerprints[(args as { query: Query }).query.kind] ?? "f" } } as CommandOutcome;
    if (name === "review.load") return { ok: true, value: { saved: null, kept: null } } as CommandOutcome;
    if (name === "review.pins") return { ok: true, value: { branches: ["pinned"] } } as CommandOutcome;
    if (name !== "repository.query") return { ok: true, value: null } as CommandOutcome;
    const { query } = args as { query: Query };
    this.asked.push(query);
    if (!this.holds(query)) return this.outcome(query);
    return new Promise((resolve) => { this.held.push({ query, answer: () => resolve(this.outcome(query)) }); });
  }

  private outcome(query: Query): CommandOutcome {
    const document = this.override(query) ?? this.document(query);
    if (document === "silent") return { ok: false, error: { code: "noAnswer", message: "", uncertain: true } };
    return { ok: true, value: { document: document === "failed" ? { kind: query.kind, error: { code: "gitFailed" } } : document, fingerprint: "f", bytes: 1 } } as CommandOutcome;
  }

  private document({ kind, scope, branch, path, revision }: Query): Answer {
    const at = revision?.hash ?? "disk";
    switch (kind) {
      case "probe": return this.probe;
      case "commits": return { commits: branch === "other" ? [commit("o1")] : this.commits };
      case "commitHashes": return { hashes: this.commits.map(({ hash }) => hash) };
      case "branches": return { branches: this.branches.map((name) => ({ name, tipCommit: name, committerDate: 1 })) };
      case "workingTreeSummary": return { filesChanged: 1, additions: 1, deletions: 0 };
      case "files": return { paths: ["a.ts", "b.ts", `${at}.txt`], isTruncated: false };
      case "file": return { state: "text", lines: ["one", `${path} at ${at}`], isTruncated: false };
      default: {
        const key = scope!.kind === "commit" ? scope!.hash : scope!.kind;
        return { kind: "diff", oldSideCommit: `old-${key}`, files: (this.changed[key] ?? []).map((name) => fileDiff(name, key)) };
      }
    }
  }
}

let repository: Repository;
let review: ReviewController;
const beeps: string[] = [];
const said: string[] = [];
const make = (): ReviewController => new ReviewController({ source: repository.source, sessionId: "a", layout: { layout: "unified", wrapsLines: false }, copyText: () => {}, beep: () => beeps.push("beep"), say: (text) => said.push(text) });
const now = () => review.state.peek();
const diffPaths = () => now().review.diff?.files.map(({ path }) => path);
/** Everything that does not wait for the test is answered. */
const settle = async (): Promise<void> => { for (let turn = 0; turn < 60; turn += 1) await Promise.resolve(); };
const release = async (kind: string): Promise<void> => {
  const held = repository.held.splice(0);
  repository.holds = () => false;
  for (const question of held) if (question.query.kind === kind) question.answer(); else repository.held.push(question);
  await settle();
};

beforeEach(() => {
  vi.useFakeTimers();
  repository = new Repository();
  review = make();
  beeps.length = 0;
  said.length = 0;
});
afterEach(() => {
  review.release();
  vi.useRealTimers();
});

describe("where a window opens", () => {
  // parity: P06-002, P06-003, P07-018
  it("shows the uncommitted changes or the whole branch when asked, else what has changes, else the files", async () => {
    await review.open("/work/shop", "uncommitted");
    expect([now().review.mode, now().review.scope]).toEqual(["changes", { kind: "uncommitted" }]);
    await review.open("/work/shop", "branch");
    expect([now().review.scope, diffPaths()]).toEqual([{ kind: "branch" }, ["a.ts", "b.ts"]]);
    await review.open("/work/shop", undefined);
    expect(now().review.scope).toEqual({ kind: "uncommitted" });
    repository.changed.uncommitted = [];
    await review.open("/work/shop", undefined);
    expect([now().review.mode, now().review.scope]).toEqual(["changes", { kind: "branch" }]);
    repository.changed.branch = [];
    await review.open("/work/shop", undefined);
    expect(now().review.mode).toBe("files");
    // Asked for, an empty diff is still what shows.
    await review.open("/work/shop", "uncommitted");
    expect([now().review.mode, diffPaths()]).toEqual(["changes", []]);
  });

  // parity: P06-003, P06-004, P07-018
  it("never shows a branch without a base, and opens today's files where nothing changed", async () => {
    repository.probe = { ...PROBE, baseRef: undefined, baseCommit: undefined };
    await review.open("/work/shop", "branch");
    expect([now().review.mode, now().review.scope, diffPaths()]).toEqual(["changes", { kind: "uncommitted" }, ["a.ts"]]);
    repository.changed.uncommitted = [];
    // A commit was left open; nothing on disk differs, and the branch's own changes cannot be told.
    review.actions.selectScope({ kind: "commit", hash: "c1" }, false);
    await settle();
    await review.open("/work/shop", undefined);
    expect([now().review.mode, now().review.scope, filesRevision(now()), now().listing]).toEqual(["files", { kind: "uncommitted" }, "workingTree", { state: "loaded", value: { paths: ["a.ts", "b.ts", "disk.txt"], isTruncated: false } }]);
    expect(repository.asked.some(({ scope }) => scope?.kind === "branch")).toBe(false);
  });

  // parity: P07-022, P06-003
  it("goes straight to the files of a folder outside Git, and asks nothing about Git", async () => {
    repository.probe = { kind: "probe", root: "/work/plain", isGitRepository: false };
    await review.open("/work/plain", undefined);
    expect([now().review.mode, now().listing.state, now().repository]).toEqual(["files", "loaded", { state: "loaded", value: { root: "/work/plain", isGitRepository: false } }]);
    expect(repository.asked.map(({ kind }) => kind)).toEqual(["probe", "files"]);
  });

  // parity: P06-017, P06-019
  it("asks the Host for everything, and after the probe with what the probe found", async () => {
    const facts = { isGitRepository: true, baseRef: "origin/main", baseCommit: "b0" };
    // The Pickle's folder is one inside the repository.
    await review.open("/work/shop/src", "uncommitted");
    review.actions.openFile("a.ts");
    review.setActive(true);
    await settle();
    const questions = [...repository.sent("repository.query"), ...repository.sent("repository.fingerprint")] as Array<{ cwd: string; query: Query }>;
    const probes = questions.filter(({ query }) => query.kind === "probe");
    expect(probes.map(({ cwd, query }) => [cwd, query])).toEqual(Array(2).fill(["/work/shop/src", { kind: "probe" }]));
    const others = questions.filter(({ query }) => query.kind !== "probe");
    expect([...new Set(others.map(({ query }) => query.kind))].sort()).toEqual(["branches", "commitHashes", "commits", "diff", "file", "files", "workingTreeSummary"]);
    for (const { cwd, query } of others) expect([cwd, query.repository], query.kind).toEqual(["/work/shop", facts]);
    // Nothing else is asked of anybody: a page runs no git.
    expect([...new Set(repository.source.sent.map(({ name }) => name))].filter((name) => !name.startsWith("review."))).toEqual(["repository.query", "repository.fingerprint"]);
  });

  // parity: P06-021, P06-022, P07-021
  it("shows an empty Files view without an error for a Pickle without a folder that is there", async () => {
    for (const cwd of [undefined, "  ", "relative/folder", "~/shop"]) {
      review = make();
      await review.open(cwd, undefined);
      expect([now().review.mode, now().repository, now().listing], String(cwd)).toEqual(["files", { state: "loaded", value: undefined }, { state: "loaded", value: { paths: [], isTruncated: false } }]);
    }
    expect(repository.asked).toEqual([]);
    repository.probe = { kind: "probe", error: { code: "folderMissing" } };
    await review.open("/work/gone", "uncommitted");
    expect([now().review.mode, now().repository.state, now().diff.state]).toEqual(["files", "loaded", "loading"]);
    for (const cwd of ["C:\\work\\shop", "\\\\server\\share\\shop", "c:/work"]) await review.open(cwd, undefined);
    expect(repository.count("probe")).toBe(4);
  });

  // parity: P06-020, P07-023, P23-244
  it("says that Picky did not answer, keeps the viewer, and leaves nothing of what was read before", async () => {
    review.unreachable();
    expect([now().diff, now().listing, now().commits]).toEqual(Array(3).fill({ state: "failed", failure: "hostUnavailable" }));
    await review.open("/work/shop", undefined);
    await review.actions.openFile("a.ts");
    await settle();
    expect(now().branches.state).toBe("loaded");
    repository.probe = "silent";
    await review.refresh();
    expect([now().review.mode, now().review.diff, now().workingTree, now().branches.state]).toEqual(["files", undefined, undefined, "loading"]);
    expect([now().repository, now().diff, now().listing, now().commits]).toEqual(Array(4).fill({ state: "failed", failure: "hostUnavailable" }));
    repository.probe = PROBE;
    await review.refresh();
    expect([now().review.mode, now().diff.state, now().listing.state]).toEqual(["files", "loaded", "loaded"]);
  });

  // parity: P06-025
  it("goes on without branches, summary, list or file that cannot be read", async () => {
    repository.override = ({ kind }) => (["branches", "workingTreeSummary", "files", "file"].includes(kind) ? "failed" : undefined);
    await review.open("/work/shop", "uncommitted");
    review.actions.openFile("a.ts");
    await settle();
    expect([now().branches, now().workingTree, now().listing, now().review.openFile?.content]).toEqual([{ state: "loaded", value: [] }, undefined, { state: "loaded", value: { paths: [], isTruncated: false } }, { state: "unreadable" }]);
    expect(diffPaths()).toEqual(["a.ts"]);
  });
});

describe("what is read while the reader goes on", () => {
  // parity: P07-020
  it("never moves the reader back, nor fills the window with a late answer", async () => {
    repository.holds = ({ kind }) => kind === "commits";
    const opening = review.open("/work/shop", "uncommitted");
    await settle();
    review.actions.openFile("b.ts");
    review.actions.selectScope({ kind: "commit", hash: "c1" }, false);
    await settle();
    expect([now().review.mode, now().review.scope, now().review.openFile?.content]).toMatchObject(["files", { kind: "commit", hash: "c1" }, { lines: ["one", "b.ts at c1"] }]);
    await release("commits");
    await opening;
    expect([now().review.mode, now().review.scope, diffPaths(), now().review.openFile?.path]).toEqual(["files", { kind: "commit", hash: "c1" }, ["b.ts"], "b.ts"]);
    // Asked for again while the reader was already somewhere else.
    repository.holds = ({ kind }) => kind === "probe";
    const again = review.open("/work/shop", "uncommitted");
    review.actions.selectScope({ kind: "commit", hash: "c2" }, false);
    await settle();
    await release("probe");
    await again;
    expect([now().review.mode, now().review.scope, diffPaths()]).toEqual(["files", { kind: "commit", hash: "c2" }, ["a.ts"]]);
    // The diff of a pick that was left arrives after the one that is wanted.
    repository.holds = ({ kind, scope }) => kind === "diff" && scope?.kind === "branch";
    review.actions.selectScope({ kind: "branch" }, false);
    await settle();
    review.actions.selectScope({ kind: "commit", hash: "c2" }, false);
    await settle();
    await release("diff");
    expect([now().review.scope, diffPaths()]).toEqual([{ kind: "commit", hash: "c2" }, ["a.ts"]]);
  });

  // parity: P06-024, P07-024
  it("says nothing about a question that something newer replaced", async () => {
    const outcomes: AbortSignal[] = [];
    const command = repository.source.command.bind(repository.source);
    vi.spyOn(repository.source, "command").mockImplementation(((name: CommandName, args: never, signal?: AbortSignal) => {
      const query = (args as { query?: Query }).query;
      if (name !== "repository.query" || query?.kind !== "diff" || outcomes.length > 0) return command(name, args);
      outcomes.push(signal!);
      return new Promise((resolve) => signal!.addEventListener("abort", () => resolve({ ok: false, error: { code: "cancelled", message: "", uncertain: false } })));
    }) as never);
    const first = review.open("/work/shop", "uncommitted");
    await settle();
    expect(now().diff.state).toBe("loading");
    const second = review.refresh();
    expect(outcomes[0]!.aborted).toBe(true);
    await Promise.all([first, second]);
    expect([now().diff.state, now().repository.state, diffPaths()]).toEqual(["loaded", "loaded", ["a.ts"]]);
  });

  // parity: P07-020
  it("keeps nothing of an automatic entry that the reader overtook", async () => {
    repository.holds = ({ kind }) => kind === "diff";
    const opening = review.open("/work/shop", undefined);
    await settle();
    expect(repository.held.map(({ query }) => query.scope)).toEqual([{ kind: "uncommitted" }]);
    repository.holds = () => false;
    review.actions.selectScope({ kind: "commit", hash: "c1" }, false);
    await settle();
    await release("diff");
    await opening;
    expect([now().review.mode, now().review.scope, diffPaths()]).toEqual(["changes", { kind: "commit", hash: "c1" }, ["b.ts"]]);
    // The late answer is not what the next visit shows: the files changed since.
    repository.changed.uncommitted = ["later.ts"];
    review.actions.selectScope({ kind: "uncommitted" }, false);
    await settle();
    expect(diffPaths()).toEqual(["later.ts"]);
    // The same for a pick that was left while it loaded.
    repository.holds = ({ kind }) => kind === "diff";
    review.actions.selectScope({ kind: "commit", hash: "c2" }, false);
    await settle();
    repository.holds = () => false;
    review.actions.selectScope({ kind: "uncommitted" }, false);
    await settle();
    await release("diff");
    expect(diffPaths()).toEqual(["later.ts"]);
    repository.changed.c2 = ["rewritten.ts"];
    review.actions.selectScope({ kind: "commit", hash: "c2" }, false);
    await settle();
    expect(diffPaths()).toEqual(["rewritten.ts"]);
  });

  // parity: P07-026
  it("shows a pick again from the window's own memory, and reads all of it again after a refresh", async () => {
    await review.open("/work/shop", "uncommitted");
    review.actions.selectScope({ kind: "commit", hash: "c1" }, false);
    await settle();
    const before = repository.count("diff");
    review.actions.selectScope({ kind: "uncommitted" }, false);
    expect(repository.count("diff")).toBe(before);
    await settle();
    expect([diffPaths(), repository.count("diff")]).toEqual([["a.ts"], before]);
    review.actions.openFile("a.ts");
    review.actions.selectFilesRevision({ commit: "c1" });
    await settle();
    const lists = repository.count("files");
    review.actions.selectFilesRevision("workingTree");
    await settle();
    expect([now().listing, repository.count("files")]).toMatchObject([{ value: { paths: ["a.ts", "b.ts", "disk.txt"] } }, lists]);
    await review.refresh();
    expect(repository.count("diff")).toBe(before + 1);
  });

  // parity: P07-056, P07-060, P06-008
  it("takes everything of the pick before away at once, and Files back to the newest end", async () => {
    await review.open("/work/shop", "uncommitted");
    review.actions.openFile("a.ts");
    review.actions.selectFilesRevision({ commit: "c1" });
    await settle();
    expect(now().review.openFile?.content).toMatchObject({ lines: ["one", "a.ts at c1"] });
    repository.holds = () => true;
    review.actions.selectScope({ kind: "commit", hash: "c2" }, false);
    await settle();
    expect([now().review.diff, now().diff.state, now().listing.state, now().review.openFile, filesRevision(now())]).toEqual([undefined, "loading", "loading", { path: "a.ts", revision: { commit: "c2" } }, { commit: "c2" }]);
    await release("diff");
    await settle();
    expect(diffPaths()).toEqual(["a.ts"]);
  });

  // parity: P07-059
  it("shows the files of a row, keeps the pick, and follows the pick again from its newest end", async () => {
    await review.open("/work/shop", "uncommitted");
    review.actions.selectScope({ kind: "range", from: "c1", to: "c2" }, false);
    review.actions.openFile("a.ts");
    await settle();
    review.actions.selectFilesRevision({ commit: "c1" });
    await settle();
    expect([now().review.scope, filesRevision(now()), now().listing, now().review.openFile?.content]).toMatchObject([{ kind: "range", from: "c1", to: "c2" }, { commit: "c1" }, { value: { paths: ["a.ts", "b.ts", "c1.txt"] } }, { lines: ["one", "a.ts at c1"] }]);
    review.actions.selectFilesRevision({ commit: "c2" });
    await settle();
    expect([filesRevision(now()), now().filesPoint, now().review.openFile?.content]).toMatchObject([{ commit: "c2" }, undefined, { lines: ["one", "a.ts at c2"] }]);
    review.actions.selectScope({ kind: "uncommitted" }, false);
    await settle();
    expect([filesRevision(now()), now().review.openFile?.content]).toMatchObject(["workingTree", { lines: ["one", "a.ts at disk"] }]);
  });

  // parity: P07-054
  it("waits until a pick rests before it reads it", async () => {
    await review.open("/work/shop", "uncommitted");
    const before = repository.count("diff");
    for (const hash of ["c2", "c1", "c2"]) {
      review.actions.selectScope({ kind: "commit", hash }, true);
      await vi.advanceTimersByTimeAsync(100);
    }
    expect([now().review.scope, repository.count("diff")]).toEqual([{ kind: "commit", hash: "c2" }, before]);
    await vi.advanceTimersByTimeAsync(60);
    expect([diffPaths(), repository.count("diff")]).toEqual([["a.ts"], before + 1]);
  });

  // parity: P07-083
  it("keeps the old text while the same version is read again", async () => {
    await review.open("/work/shop", "uncommitted");
    review.actions.openFile("a.ts");
    await settle();
    const text = now().review.openFile?.content;
    const list = now().listing;
    repository.holds = ({ kind }) => kind === "file" || kind === "files";
    const refreshing = review.refresh();
    await settle();
    expect([now().review.openFile?.content === text, now().listing === list]).toEqual([true, true]);
    await release("files");
    await release("file");
    await refreshing;
    expect(now().review.openFile?.content).toBe(text);
  });
});

describe("branches and history", () => {
  // parity: P07-019, P06-127
  it("shows another branch, and any new request returns to the Pickle's own", async () => {
    await review.open("/work/shop", "uncommitted");
    expect(now().pinned).toEqual(["pinned"]);
    review.actions.selectBranch("other");
    await settle();
    expect([now().viewedBranch, now().review.scope, timelineOf(now()).nodes.map(({ id }) => id)]).toEqual(["other", { kind: "commit", hash: "o1" }, ["o1"]]);
    // Another branch has no working tree here.
    review.actions.selectScope({ kind: "uncommitted" }, false);
    await settle();
    expect(now().review.scope).toEqual({ kind: "commit", hash: "o1" });
    await review.open("/work/shop", "uncommitted");
    expect([now().viewedBranch, now().review.scope, timelineOf(now()).nodes.length]).toEqual([undefined, { kind: "uncommitted" }, 3]);
  });

  // parity: P07-057
  it("shows another branch's new commits, or its newest commit, and only reads", async () => {
    await review.open("/work/shop", "uncommitted");
    const lists: Record<string, ReviewCommit[]> = { other: [commit("o2"), commit("o1"), commit("b0", true)], main: [commit("m2", true), commit("m1", true)] };
    repository.override = ({ kind, branch }) => (kind === "commits" && branch ? { commits: lists[branch]! } : undefined);
    for (const [branch, nodes, scope] of [["other", ["o2", "o1"], { kind: "range", from: "o1", to: "o2" }], ["main", ["m2", "m1"], { kind: "commit", hash: "m2" }]] as const) {
      review.actions.selectBranch(branch);
      await settle();
      expect([now().viewedBranch, timelineOf(now()).nodes.map(({ id }) => id), now().review.scope]).toEqual([branch, nodes, scope]);
      expect(repository.asked.filter(({ kind }) => kind === "commits").at(-1)!.branch).toBe(branch);
    }
    expect(repository.sent("repository.remote" as CommandName)).toEqual([]);
  });

  // parity: P07-027
  it("goes back to its own branch when the one it shows was deleted or is checked out here now", async () => {
    for (const change of [() => { repository.branches = ["feat/x", "main"]; }, () => { repository.probe = { ...PROBE, branchName: "other" }; }]) {
      repository = new Repository();
      review = make();
      await review.open("/work/shop", "uncommitted");
      review.actions.selectBranch("other");
      await settle();
      expect(now().viewedBranch).toBe("other");
      change();
      await review.refresh();
      expect([now().viewedBranch, now().review.scope, now().commits.state]).toEqual([undefined, { kind: "branch" }, "loaded"]);
    }
  });

  // parity: P07-058, P23-244
  it("returns when a branch vanished while it loaded, and says why when its commits cannot be read", async () => {
    await review.open("/work/shop", "uncommitted");
    repository.override = ({ kind, branch }) => (kind === "commits" && branch === "other" ? { commits: [] } : undefined);
    review.actions.selectBranch("other");
    await settle();
    expect([now().viewedBranch, now().review.scope]).toEqual([undefined, { kind: "branch" }]);
    repository.override = ({ kind, branch }) => (kind === "commits" && branch === "other" ? "failed" : undefined);
    review.actions.selectBranch("other");
    await settle();
    expect([now().viewedBranch, now().diff, now().review.diff]).toEqual(["other", { state: "failed", failure: "gitFailed" }, undefined]);
  });

  // parity: P07-028
  it("replaces a commit that left the history, but not because the history could not be read", async () => {
    await review.open("/work/shop", "uncommitted");
    review.actions.selectScope({ kind: "commit", hash: "c1" }, false);
    await settle();
    repository.override = ({ kind }) => (kind === "commits" ? "failed" : undefined);
    repository.commits = [commit("c9"), commit("b0", true)];
    await review.refresh();
    expect(now().review.scope).toEqual({ kind: "commit", hash: "c1" });
    repository.override = () => undefined;
    await review.refresh();
    expect(now().review.scope).toEqual({ kind: "commit", hash: "c9" });
    repository.commits = [commit("d2"), commit("d1"), commit("b0", true)];
    await review.refresh();
    review.actions.selectScope({ kind: "range", from: "d1", to: "d2" }, false);
    await settle();
    repository.commits = [commit("e1"), commit("b0", true)];
    await review.refresh();
    expect(now().review.scope).toEqual({ kind: "branch" });
  });

  // parity: P07-065
  it("stores the pins of the repository as they are changed: a new one last, an unpinned one gone", async () => {
    await review.open("/work/shop", "uncommitted");
    review.actions.togglePin("main");
    review.actions.togglePin("pinned");
    expect(repository.sent("review.setPins")).toEqual([{ root: "/work/shop", branches: ["pinned", "main"] }, { root: "/work/shop", branches: ["main"] }]);
  });
});

describe("changes since the last load", () => {
  // parity: P06-026, P07-030, P07-031
  it("looks at once and every 10 seconds while the window is in front, and only marks the refresh button", async () => {
    await review.open("/work/shop", "uncommitted");
    review.setActive(true);
    await settle();
    expect(repository.count("commitHashes")).toBe(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect([repository.count("commitHashes"), now().hasNewChanges]).toEqual([2, false]);
    // What the window shows is known by its fingerprint: the diff itself is not read again.
    expect([repository.count("diff"), repository.sent("repository.fingerprint").length]).toEqual([1, 2]);
    const { diff } = now().review;
    repository.fingerprints.diff = "another";
    await vi.advanceTimersByTimeAsync(10_000);
    expect([now().hasNewChanges, now().review.diff === diff]).toEqual([true, true]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(repository.count("commitHashes")).toBe(3);
    await review.refresh();
    expect(now().hasNewChanges).toBe(false);
    review.setActive(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(repository.count("commitHashes")).toBe(3);
  });

  // parity: P07-030
  it("stops looking when the window closes in front", async () => {
    await review.open("/work/shop", "uncommitted");
    review.setActive(true);
    await settle();
    expect(repository.count("probe")).toBe(2);
    review.release();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(repository.count("probe")).toBe(2);
  });

  // parity: P06-027
  it("compares fingerprints only for the last answer of each kind, and the whole answer for anything else", async () => {
    await review.open("/work/shop", "uncommitted");
    review.setActive(true);
    await settle();
    const counts = () => [repository.count("diff"), repository.sent("repository.fingerprint").length];
    expect(counts()).toEqual([1, 1]);
    // Another pick's diff took the place of the first one, which the window shows again from its own memory.
    review.actions.selectScope({ kind: "commit", hash: "c1" }, false);
    await settle();
    review.actions.selectScope({ kind: "uncommitted" }, false);
    await settle();
    expect(counts()).toEqual([2, 1]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect([...counts(), now().hasNewChanges]).toEqual([3, 1, false]);
    // That full answer is the last one now, and the same as the one on screen.
    await vi.advanceTimersByTimeAsync(10_000);
    expect([...counts(), now().hasNewChanges]).toEqual([3, 2, false]);
    // Without a fingerprint to trust, a changed answer is found by its content.
    review.actions.selectScope({ kind: "commit", hash: "c1" }, false);
    review.actions.selectScope({ kind: "uncommitted" }, false);
    await settle();
    await review.refresh();
    review.actions.selectScope({ kind: "commit", hash: "c1" }, false);
    await settle();
    review.actions.selectScope({ kind: "uncommitted" }, false);
    await settle();
    repository.changed.uncommitted = ["a.ts", "new.ts"];
    await vi.advanceTimersByTimeAsync(10_000);
    expect(now().hasNewChanges).toBe(true);
  });

  // parity: P06-028
  it("counts a list or an open file that has to be read whole and cannot be as changed, and no other silence", async () => {
    await review.open("/work/shop", "uncommitted");
    review.actions.openFile("a.ts");
    await settle();
    const fingerprint = repository.source.answer!;
    // Remembered answers are asked for by fingerprint, and none comes.
    repository.source.answer = (name, args) => (name === "repository.fingerprint" ? { ok: false, error: { code: "noAnswer", message: "", uncertain: true } } : fingerprint(name, args));
    review.setActive(true);
    await settle();
    expect([repository.sent("repository.fingerprint").length, now().hasNewChanges]).toEqual([3, false]);
    review.setActive(false);
    // Another version took the place of the remembered list.
    review.actions.selectFilesRevision({ commit: "c1" });
    await settle();
    review.actions.selectFilesRevision("workingTree");
    await settle();
    repository.override = ({ kind }) => (kind === "files" ? "silent" : undefined);
    review.setActive(true);
    await settle();
    expect(now().hasNewChanges).toBe(true);
    review.setActive(false);
    repository.override = () => undefined;
    await review.refresh();
    expect(now().hasNewChanges).toBe(false);
    // The same for the open file: b.ts took the place of a.ts, which the window shows again.
    const { openFile } = now().review;
    review.actions.openFile("b.ts");
    await settle();
    review.actions.setState({ ...now().review, openFile });
    repository.override = ({ kind }) => (kind === "file" ? "silent" : undefined);
    review.setActive(true);
    await settle();
    expect([repository.asked.at(-1), now().hasNewChanges]).toMatchObject([{ kind: "file", path: "a.ts" }, true]);
  });

  // parity: P06-029
  it("reads in full again after the window closed", async () => {
    await review.open("/work/shop", "uncommitted");
    review.release();
    const before = repository.count("diff");
    review.setActive(true);
    await settle();
    expect([repository.count("diff"), repository.sent("repository.fingerprint")]).toEqual([before + 1, []]);
  });

  it("marks nothing when the check itself fails, and forgets an answer about what is no longer shown", async () => {
    await review.open("/work/shop", "uncommitted");
    repository.probe = "silent";
    review.setActive(true);
    await settle();
    expect(now().hasNewChanges).toBe(false);
    repository.probe = { ...PROBE, branchName: "renamed" };
    repository.holds = ({ kind }) => kind === "probe";
    await vi.advanceTimersByTimeAsync(10_000);
    review.actions.selectScope({ kind: "commit", hash: "c1" }, false);
    await settle();
    await release("probe");
    expect(now().hasNewChanges).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(now().hasNewChanges).toBe(true);
  });
});

describe("unsent work", () => {
  const comment = { id: "c", anchor: { path: "a.ts", side: "new", startLine: 2, endLine: 2, revision: "workingTree" }, excerpt: "x", text: "Why?", isSent: false } as const;
  const wire = { id: "c", anchor: comment.anchor, excerpt: "x", text: "Why?" };
  const write = () => review.actions.setState({ ...now().review, comments: [comment] });

  // parity: P07-141
  it("is saved as soon as it is written, and the send counts its comments", async () => {
    await review.open("/work/shop", "uncommitted");
    write();
    review.actions.setOverallNote("Close");
    expect(repository.sent("review.save")).toEqual([{ sessionId: "a", comments: [wire], overallNote: "" }, { sessionId: "a", comments: [wire], overallNote: "Close" }]);
    review.actions.send("Close");
    await settle();
    expect(repository.sent("session.send")).toMatchObject([{ sessionId: "a", kind: "followUp", reviewComments: 1, text: expect.stringContaining("Why?") }]);
    expect([now().review.comments[0]!.isSent, now().overallNote, now().sendState]).toEqual([true, "", { kind: "idle" }]);
    expect(repository.sent("review.save").at(-1)).toEqual({ sessionId: "a", comments: [], overallNote: "" });
  });

  it("stays pending after a send that failed, and what is written meanwhile is not taken for sent", async () => {
    await review.open("/work/shop", "uncommitted");
    write();
    const answer = repository.source.answer!;
    let finish!: (outcome: CommandOutcome) => void;
    repository.source.answer = (name, args) => (name === "session.send" ? new Promise((resolve) => { finish = resolve; }) : answer(name, args));
    review.actions.send("");
    finish({ ok: false, error: { code: "archived", message: "It is archived.", uncertain: false } });
    await settle();
    expect([now().sendState, now().review.comments[0]!.isSent]).toEqual([{ kind: "failed", message: "It is archived." }, false]);
    review.actions.send("");
    review.actions.setState({ ...now().review, comments: [{ ...comment, text: "Why, again?" }] });
    review.actions.setOverallNote("later");
    finish({ ok: true, value: null });
    await settle();
    expect([now().review.comments[0], now().overallNote]).toEqual([{ ...comment, text: "Why, again?" }, "later"]);
  });

  it("that could not be saved is saved when the connection is back", async () => {
    const answer = repository.source.answer!;
    repository.source.answer = (name, args) => (name === "review.save" ? { ok: false, error: { code: "notConnected", message: "", uncertain: false } } : answer(name, args));
    write();
    await settle();
    repository.source.answer = answer;
    await review.save();
    await review.save();
    expect(repository.sent("review.save")).toHaveLength(2);
  });

  // parity: P07-011
  it("and the marks of a review are there in the next window, while what was read is read anew", async () => {
    await review.open("/work/shop", "branch");
    review.actions.setState(toggleCollapsed(toggleViewed(now().review, "a.ts"), "b.ts"));
    review.actions.setState({ ...now().review, previewPaths: new Set(["a.md"]) });
    write();
    review.actions.openFile("b.ts");
    await settle();
    review.flush();
    const [view] = repository.sent("review.keep").slice(-1) as Array<{ view: unknown }>;
    const saved = repository.sent("review.save").at(-1);
    review.release();
    const answer = repository.source.answer!;
    // As client-core hands it back: through JSON.
    repository.source.answer = (name, args) => (name === "review.load" ? { ok: true, value: JSON.parse(JSON.stringify({ saved, kept: view!.view })) } : answer(name, args));
    review = make();
    await review.restore();
    expect([now().review.diff, now().review.openFile?.content, now().commits.state, now().branches.state, [...now().review.previewPaths]]).toEqual([undefined, undefined, "loading", "loading", []]);
    await review.open("/work/shop", "branch");
    expect([[...viewedPaths(now().review)], [...now().review.collapsedPaths].sort(), now().review.comments, now().review.openFile?.path]).toEqual([["a.ts"], ["a.ts", "b.ts"], [comment], "b.ts"]);
    // Nothing the reader restored is written back as new.
    expect(repository.sent("review.save")).toHaveLength(1);
  });

  // parity: P07-013
  it("of a deleted Pickle is not saved any more, whatever a closing sheet still writes", async () => {
    await review.open("/work/shop", "uncommitted");
    review.discard();
    write();
    review.actions.setOverallNote("typed in the sheet");
    review.flush();
    expect([repository.sent("review.save"), repository.sent("review.keep")]).toEqual([[], []]);
  });
});

describe("what the window asks of the computer", () => {
  // parity: P07-078, P07-080
  it("reads a changed file once for a click, from the side the diff ends on, and marks a stale one", async () => {
    await review.open("/work/shop", "uncommitted");
    const ask = async (path: string) => {
      review.actions.setState(newSideLoading(now().review, path));
      review.actions.readNewSide(path);
      await settle();
    };
    // Its first line is not the one the diff was made from.
    repository.override = ({ kind }) => (kind === "file" ? { state: "text", lines: ["edited"], isTruncated: false } : undefined);
    await ask("a.ts");
    expect([now().review.newSides.get("a.ts"), now().hasNewChanges, repository.asked.at(-1)]).toMatchObject([{ state: "unavailable" }, true, { kind: "file", path: "a.ts" }]);
    expect(repository.asked.at(-1)!.revision).toBeUndefined();
    repository.override = () => undefined;
    // A commit's file is read as of that commit, and there is nothing newer to refresh to.
    await review.refresh();
    review.actions.selectScope({ kind: "commit", hash: "c1" }, false);
    await settle();
    await ask("b.ts");
    expect([now().review.newSides.get("b.ts"), now().hasNewChanges, repository.asked.at(-1)!.revision]).toMatchObject([{ state: "unavailable" }, false, { kind: "commit", hash: "c1" }]);
    repository.changed.uncommitted = ["c.ts"];
    repository.override = ({ kind }) => (kind === "file" ? { state: "text", lines: ["one", "uncommitted", "more"], isTruncated: false } : undefined);
    await review.refresh();
    review.actions.selectScope({ kind: "uncommitted" }, false);
    await settle();
    await ask("c.ts");
    expect([now().review.newSides.get("c.ts"), now().hasNewChanges]).toEqual([{ state: "text", lines: ["one", "uncommitted", "more"] }, false]);
  });

  it("beeps for a file that is gone and says when nothing could open it", async () => {
    const answer = repository.source.answer!;
    const files: Record<string, CommandOutcome> = {
      gone: { ok: true, value: { path: null } }, outside: { ok: true, value: { path: null, outside: true } }, there: { ok: true, value: { path: "/work/shop/there" } },
      refused: { ok: false, error: { code: "internal", message: "Windows would run this file instead of opening it.", uncertain: false } },
    };
    repository.source.answer = (name, args) => (name === "review.file" ? files[(args as { path: string }).path] : answer(name, args));
    for (const path of ["there", "outside", "gone", "refused"]) {
      review.actions.fileAction("openInDefaultApp", path);
      await settle();
    }
    expect([beeps.length, said.length]).toEqual([1, 1]);
    review.actions.fileAction("revealFolderInFinder", "there");
    expect(repository.sent("review.file").at(-1)).toEqual({ sessionId: "a", path: "there", action: "reveal" });
  });

  it("keeps the reader's layout for the next window", () => {
    review.actions.setState({ ...now().review, layout: "split" });
    review.actions.setState({ ...now().review, wrapsLines: true });
    review.actions.setSidebarWidth(420);
    review.actions.setSidebarWidth(undefined);
    review.actions.setTimelineHeight(200);
    expect(repository.sent("settings.change")).toEqual([["reviewDiffLayout", "split"], ["reviewWrapsLines", true], ["reviewSidebarWidth", 420], ["reviewSidebarWidth", null], ["reviewTimelineHeight", 200]].map(([name, value]) => ({ changes: [{ path: [name], value }] })));
  });
});
