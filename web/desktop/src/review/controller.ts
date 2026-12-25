/**
 * What the review window shows and when it reads it. Port of the loading, navigation and saving half of
 * Picky/HUD/Review/PickyReviewStore.swift; what the reader does to the rows is `@ui/review/model/state`.
 *
 * Three counters keep a late answer out: `session` (a load, a refresh, or the window closing), `navigation` (where the reader went
 * themselves, which a load that began before never undoes), and one for each thing that is read.
 */
import { signal, type ReadonlySignal } from "@preact/signals";
import { currentLocale, t } from "@ui/i18n";
import { scopeText, shortHashOf } from "@ui/review/copy";
import { CHANGE_CHECK_MS } from "@ui/review/model/change-check";
import type { ReviewBranch, ReviewCommit } from "@ui/review/model/documents";
import { reviewMessage, type SendState } from "@ui/review/model/message";
import { automaticDestination, effectiveScope, type FileAction } from "@ui/review/model/policies";
import * as model from "@ui/review/model/state";
import { buildTimeline, defaultRows, scopeForRows, timelineSelection, TIMELINE_SETTLE_MS, WORKING_TREE_ID, type Timeline, type WorkingTreeSummary } from "@ui/review/model/timeline";
import {
  BRANCH, diffNumbering, namedCommits, revisionKey, sameRevision, sameScope, scopeKey, scopeRevision, supportsBranchScope, UNCOMMITTED,
  type DiffLayout, type FileListing, type ReviewComment, type ReviewDiff, type ReviewRepository, type ReviewScope, type Revision,
} from "@ui/review/model/types";
import type { Loaded, ReviewWindowActions } from "@ui/review/ReviewWindow";
import type { DocumentWindow, SettingChange } from "../../../client-core/src/page/protocol";
import type { PageSource } from "../page/source";
import { kept, ReadCancelled, ReadFailed, ReviewReads, type ReadSequence } from "./reads";

export type ReviewShow = Extract<DocumentWindow, { kind: "review" }>["show"];

/** The settings a new window starts with. Another one that is open keeps its own. */
export interface ReviewLayout {
  layout: DiffLayout;
  wrapsLines: boolean;
  sidebarWidth?: number;
  timelineHeight?: number;
}

export interface ReviewPageState {
  repository: Loaded<ReviewRepository | undefined>;
  review: model.ReviewState;
  /** Why `review.diff` is absent. */
  diff: Loaded<undefined>;
  commits: Loaded<readonly ReviewCommit[]>;
  branches: Loaded<readonly ReviewBranch[]>;
  workingTree?: WorkingTreeSummary | undefined;
  viewedBranch?: string | undefined;
  /** The version the reader picked for the Files viewer; without it that follows the newest end of the pick. */
  filesPoint?: Revision | undefined;
  listing: Loaded<FileListing>;
  pinned: readonly string[];
  hasNewChanges: boolean;
  overallNote: string;
  sendState: SendState;
  sidebarWidth?: number | undefined;
  timelineHeight?: number | undefined;
}

export interface ReviewHost {
  source: PageSource;
  sessionId: string;
  layout: ReviewLayout;
  copyText(text: string): void;
  beep(): void;
  /** A line at the foot of the window. */
  say(text: string): void;
}

/** What stays between two windows of one Pickle until Picky quits (`releaseLoadedContent` leaves it alone). */
interface Kept {
  mode: model.ReviewState["mode"];
  scope: ReviewScope;
  viewed: Array<[path: string, fingerprint: string]>;
  collapsed: string[];
  sent: ReviewComment[];
  openPath?: string;
  draft?: model.ReviewState["draft"];
  draftText: string;
}

const LOADING = { state: "loading" } as const;
const loaded = <Value>(value: Value): Loaded<Value> => ({ state: "loaded", value });
const failed = (error: ReadFailed) => ({ state: "failed", failure: error.failure }) as const;
/** Typing in a comment's editor is put aside once it pauses this long. */
const KEEP_AFTER_MS = 300;

export const filesRevision = ({ filesPoint, review }: Pick<ReviewPageState, "filesPoint" | "review">): Revision => filesPoint ?? scopeRevision(review.scope);

const valueOf = <Value>(held: Loaded<Value>): Value | undefined => (held.state === "loaded" ? held.value : undefined);

export function timelineOf({ commits, viewedBranch, workingTree, repository }: ReviewPageState): Timeline {
  const baseRef = valueOf(repository)?.baseRef;
  return buildTimeline({ commits: valueOf(commits) ?? [], includesWorkingTree: viewedBranch === undefined, ...(workingTree ? { summary: workingTree } : {}), ...(baseRef === undefined ? {} : { baseRef }) });
}

export class ReviewController {
  readonly actions: ReviewWindowActions;
  private readonly held;
  private readonly reads: ReviewReads;
  private cwd: string | undefined;
  private session = 0;
  private navigation = 0;
  private tokens = { diff: 0, file: 0, listing: 0, commits: 0 };
  private isLoading = false;
  private main?: ReadSequence;
  private readonly diffs = new Map<string, ReviewDiff>();
  private readonly listings = new Map<string, FileListing>();
  /** Which versions `listing` and the open file hold or are loading. */
  private listingRevision?: Revision | undefined;
  private openRevision?: Revision | undefined;
  private pinnedRoot?: string;
  private checking?: { timer: ReturnType<typeof setInterval>; now?: ReadSequence | undefined };
  private settling?: ReturnType<typeof setTimeout>;
  private keeping?: ReturnType<typeof setTimeout> | undefined;
  /** What the store has, as it was sent; undefined while a save is owed. */
  private saved: string | undefined;
  private isDiscarded = false;

  constructor(private readonly host: ReviewHost) {
    const { layout, wrapsLines, sidebarWidth, timelineHeight } = host.layout;
    this.reads = new ReviewReads(host.source, host.sessionId);
    this.held = signal<ReviewPageState>({
      repository: LOADING, review: { ...model.INITIAL_STATE, layout, wrapsLines }, diff: LOADING, commits: LOADING, branches: LOADING, listing: LOADING, pinned: [], hasNewChanges: false, overallNote: "",
      sendState: { kind: "idle" }, sidebarWidth, timelineHeight,
    });
    this.saved = JSON.stringify(this.unsent());
    this.actions = {
      setState: (next) => this.setReview(next),
      refresh: () => void this.refresh(),
      selectScope: (scope, settles) => void this.selectScope(scope, settles),
      selectBranch: (name) => void this.selectBranch(name),
      selectFilesRevision: (revision) => void this.selectFilesRevision(revision),
      openFile: (path) => void this.openFile(path),
      readNewSide: (path) => void this.readNewSide(path),
      togglePin: (branch) => this.togglePin(branch),
      setSidebarWidth: (width) => { this.change({ sidebarWidth: width }); this.saveSetting("reviewSidebarWidth", width ?? null); },
      setTimelineHeight: (height) => { this.change({ timelineHeight: height }); this.saveSetting("reviewTimelineHeight", height ?? null); },
      setOverallNote: (overallNote) => { this.change({ overallNote }); this.afterUnsentChanged(); },
      send: (note) => void this.send(note),
      fileAction: (action, path) => void this.fileAction(action, path),
      copyText: (text) => host.copyText(text),
      beep: () => host.beep(),
    };
  }

  get state(): ReadonlySignal<ReviewPageState> {
    return this.held;
  }

  /** Unsent work of an earlier run, and what the last window of this Pickle left. Before the first `open`. */
  async restore(): Promise<void> {
    const { source, sessionId } = this.host;
    const outcome = await source.command("review.load", { sessionId });
    if (!outcome.ok) return;
    const { saved } = outcome.value;
    const left = outcome.value.kept as Kept | null;
    const { review } = this.held.peek();
    const unsent = (saved?.comments ?? []).map((comment): ReviewComment => ({ ...comment, isSent: false }));
    this.change({
      overallNote: saved?.overallNote ?? "",
      review: {
        ...review, comments: [...(left?.sent ?? []), ...unsent],
        ...(left ? { mode: left.mode, scope: left.scope, viewed: new Map(left.viewed), collapsedPaths: new Set(left.collapsed), draftText: left.draftText } : {}),
        ...(left?.openPath === undefined ? {} : { openFile: { path: left.openPath, revision: scopeRevision(left.scope) } }),
        ...(left?.draft ? { draft: left.draft } : {}),
      },
    });
    this.saved = JSON.stringify(this.unsent());
  }

  /* Loading ---------------------------------------------------------------------------------------------------------------- */

  /** The window was asked for. Every request reads Git again and is about the Pickle's own branch. */
  open(cwd: string | undefined, show: ReviewShow): Promise<void> {
    this.cwd = cwd;
    if (this.held.peek().viewedBranch !== undefined) this.change({ viewedBranch: undefined, commits: LOADING });
    return this.load(show === undefined ? undefined : { kind: show }, false);
  }

  async refresh(): Promise<void> {
    // Before the first request there is nothing to read again.
    if (this.session > 0) await this.load(this.held.peek().review.scope, true);
  }

  /** Nothing answers: there is no connection to ask over yet. */
  unreachable(): void {
    if (this.isLoading || this.session > 0) return;
    this.fail(new ReadFailed("hostUnavailable"));
  }

  /** Without a `scope` the window opens where there is something to see. */
  private async load(scope: ReviewScope | undefined, keepsMode: boolean): Promise<void> {
    const session = this.begin();
    const reads = (this.main = this.reads.sequence("load"));
    this.change({ hasNewChanges: false });
    this.isLoading = true;
    try {
      await this.loadAll({ scope, keepsMode, navigation: this.navigation, isCurrent: () => session === this.session }, reads);
    } catch (error) {
      if (!(error instanceof ReadCancelled)) throw error;
    } finally {
      if (session === this.session) this.isLoading = false;
      reads.finished();
    }
  }

  private async loadAll({ scope, keepsMode, navigation, isCurrent }: { scope: ReviewScope | undefined; keepsMode: boolean; navigation: number; isCurrent: () => boolean }, reads: ReadSequence): Promise<void> {
    const { cwd } = this;
    if (cwd === undefined || cwd.trim() === "") return this.showNoFolder();
    let repository: ReviewRepository | undefined;
    try {
      repository = await this.reads.probe(cwd, reads);
    } catch (error) {
      if (error instanceof ReadFailed && isCurrent()) this.fail(error);
      return;
    }
    if (!isCurrent()) return;
    if (!repository) return this.showNoFolder();
    this.change({ repository: loaded(repository) });

    // Where the reader went while Git was working wins over where the request pointed.
    if (scope) {
      if (navigation === this.navigation) {
        this.setScope(effectiveScope(scope, repository));
        if (!keepsMode) this.setMode("changes");
      }
    } else {
      const { destination, found } = await this.automatic(repository, reads);
      if (!isCurrent()) return;
      if (navigation === this.navigation) {
        for (const diff of found) this.diffs.set(scopeKey(diff.scope), diff);
        this.setMode(destination.mode);
        if (destination.mode === "changes") this.setScope(destination.scope);
        // This entry opens the current files, not a commit left open earlier.
        else if (scopeRevision(this.held.peek().review.scope) !== "workingTree") this.setScope(UNCOMMITTED);
      }
    }
    if (repository.isGitRepository) {
      await this.loadHistory(repository, reads, isCurrent);
      if (!isCurrent()) return;
      await this.loadDiff(this.held.peek().review.scope, repository, reads);
      if (!isCurrent()) return;
    }
    await this.loadListing(repository, reads);
    if (!isCurrent()) return;
    const { review } = this.held.peek();
    if (review.openFile) await this.loadOpenFile(review.openFile.path, repository, reads);
    else if (review.mode === "files" && review.diff?.files[0]) await this.openFile(review.diff.files[0].path);
  }

  /** Pins, branches, commits and the summary of the working tree, and what of the pick they no longer have. */
  private async loadHistory(repository: ReviewRepository, reads: ReadSequence, isCurrent: () => boolean): Promise<void> {
    if (this.pinnedRoot !== repository.root) {
      const outcome = await this.host.source.command("review.pins", { root: repository.root });
      if (!isCurrent()) return;
      this.pinnedRoot = repository.root;
      if (outcome.ok) this.change({ pinned: outcome.value.branches });
    }
    const branches = await this.reads.branches(repository, reads);
    if (!isCurrent()) return;
    this.change({ branches: loaded(kept(branches, valueOf(this.held.peek().branches))) });
    // A branch that was deleted, or is now the one checked out here, gives way to this Pickle's own.
    const { viewedBranch } = this.held.peek();
    if (viewedBranch !== undefined && (viewedBranch === repository.branchName || !branches.some(({ name }) => name === viewedBranch))) {
      this.change({ viewedBranch: undefined, commits: LOADING });
      this.setScope(effectiveScope(BRANCH, repository));
    }
    await this.loadCommits(repository, reads);
    if (!isCurrent()) return;
    if (this.held.peek().viewedBranch === undefined) {
      const workingTree = await this.reads.workingTree(repository, reads);
      if (!isCurrent()) return;
      this.change({ workingTree });
    }
    const state = this.held.peek();
    const history = valueOf(state.commits);
    // Only a history that was read says that a commit is gone.
    if (!history) return;
    const { scope } = state.review;
    const timeline = timelineOf(state);
    if (!namedCommits(scope).every((hash) => history.some((commit) => commit.hash === hash)) || !timelineSelection(scope, timeline)) {
      const next = scope.kind === "commit" && state.viewedBranch === undefined ? (history[0] ? { kind: "commit", hash: history[0].hash } as const : UNCOMMITTED) : this.defaultScope(repository);
      if (next) this.setScope(next);
    }
    const { filesPoint } = this.held.peek();
    if (filesPoint && !timeline.nodes.some(({ id }) => id === (filesPoint === "workingTree" ? WORKING_TREE_ID : filesPoint.commit))) this.setFilesPoint(undefined);
  }

  /** Where a branch opens: this Pickle's whole branch, or another one's new commits. Undefined while its commits are not known. */
  private defaultScope(repository: ReviewRepository): ReviewScope | undefined {
    const state = this.held.peek();
    if (state.viewedBranch === undefined) return effectiveScope(BRANCH, repository);
    const timeline = timelineOf(state);
    const rows = defaultRows(timeline);
    return rows && scopeForRows(rows, timeline);
  }

  private async automatic(repository: ReviewRepository, reads: ReadSequence): Promise<{ destination: ReturnType<typeof automaticDestination>; found: ReviewDiff[] }> {
    const quietly = async (scope: ReviewScope): Promise<ReviewDiff | undefined> => {
      try {
        return await this.reads.diff(repository, scope, reads, currentLocale(), this.held.peek().review.diff);
      } catch (error) {
        if (error instanceof ReadCancelled) throw error;
        return undefined;
      }
    };
    const supportsBranch = supportsBranchScope(repository);
    const uncommitted = repository.isGitRepository ? await quietly(UNCOMMITTED) : undefined;
    const branch = supportsBranch && !uncommitted?.files.length ? await quietly(BRANCH) : undefined;
    const destination = automaticDestination({
      isGitRepository: repository.isGitRepository, supportsBranchScope: supportsBranch,
      ...(uncommitted ? { uncommittedIsEmpty: uncommitted.files.length === 0 } : {}), ...(branch ? { branchIsEmpty: branch.files.length === 0 } : {}),
    });
    return { destination, found: [uncommitted, branch].filter((diff) => diff !== undefined) };
  }

  private async loadCommits(repository: ReviewRepository, reads: ReadSequence): Promise<void> {
    const isCurrent = this.reading("commits");
    const { viewedBranch: branch, commits: before } = this.held.peek();
    if (before.state !== "loaded") this.change({ commits: LOADING });
    try {
      const commits = await this.reads.commits(repository, branch, reads);
      if (isCurrent()) this.change({ commits: loaded(kept(commits, valueOf(before))) });
    } catch (error) {
      if (error instanceof ReadFailed && isCurrent()) this.change({ commits: failed(error) });
      else if (!(error instanceof ReadFailed)) throw error;
    }
  }

  private async loadDiff(scope: ReviewScope, repository: ReviewRepository, reads: ReadSequence): Promise<void> {
    const isCurrent = this.reading("diff");
    const known = this.diffs.get(scopeKey(scope));
    if (known) return this.showDiff(known);
    const { review } = this.held.peek();
    const shown = sameScope(review.diff?.scope, scope) ? review.diff : undefined;
    if (!shown) this.change({ review: model.dropDiff(review, scope), diff: LOADING });
    try {
      const diff = await this.reads.diff(repository, scope, reads, currentLocale(), shown);
      if (!isCurrent() || !sameScope(this.held.peek().review.scope, scope)) return;
      this.diffs.set(scopeKey(scope), diff);
      this.showDiff(diff);
    } catch (error) {
      if (!(error instanceof ReadFailed)) throw error;
      if (isCurrent() && sameScope(this.held.peek().review.scope, scope)) this.change({ review: model.dropDiff(this.held.peek().review, scope), diff: failed(error) });
    }
  }

  private showDiff(diff: ReviewDiff): void {
    const { review } = this.held.peek();
    // Two empty diffs look the same whatever they compare.
    const before = !review.diff || sameScope(review.diff.scope, diff.scope) ? review : model.dropDiff(review, diff.scope);
    // The reads begin here and not where the diff is drawn: a pick made in between would be undone.
    const { state, toRead } = model.previewsLoading(model.receiveDiff(before, diff));
    this.change({ review: state, diff: loaded(undefined) });
    for (const path of toRead) void this.readNewSide(path);
  }

  private async loadListing(repository: ReviewRepository, reads: ReadSequence): Promise<void> {
    const isCurrent = this.reading("listing");
    const revision = filesRevision(this.held.peek());
    const known = this.listings.get(revisionKey(revision));
    // The old list stays while the same files are read again; another version's would mislead.
    const shown = sameRevision(this.listingRevision, revision) ? valueOf(this.held.peek().listing) : undefined;
    this.listingRevision = revision;
    if (known) return this.change({ listing: loaded(known) });
    if (!shown) this.change({ listing: LOADING });
    const listing = await this.reads.files(repository, revision, reads, shown);
    if (!isCurrent()) return;
    this.listings.set(revisionKey(revision), listing);
    this.change({ listing: loaded(listing) });
  }

  private async loadOpenFile(path: string, repository: ReviewRepository, reads: ReadSequence): Promise<void> {
    const isCurrent = this.reading("file");
    const revision = filesRevision(this.held.peek());
    const { openFile } = this.held.peek().review;
    const shown = openFile?.path === path && sameRevision(this.openRevision, revision) ? openFile.content : undefined;
    this.openRevision = revision;
    if (!shown) this.changeReview({ openFile: { path, revision } });
    const content = await this.reads.file(repository, path, revision, reads, shown);
    if (isCurrent() && content !== shown) this.changeReview({ openFile: { path, revision, content } });
  }

  /** The Files viewer follows the pick, and reads only while it shows. */
  private async reloadFiles(repository: ReviewRepository, reads: ReadSequence): Promise<void> {
    if (this.held.peek().review.mode !== "files") return;
    const revision = filesRevision(this.held.peek());
    if (!sameRevision(this.listingRevision, revision)) await this.loadListing(repository, reads);
    const { mode, openFile } = this.held.peek().review;
    if (mode === "files" && openFile && !sameRevision(this.openRevision, filesRevision(this.held.peek()))) await this.loadOpenFile(openFile.path, repository, reads);
  }

  /** Says whether an answer is still wanted: nothing newer reads the same thing, and nothing began anew. */
  private reading(what: keyof ReviewController["tokens"]): () => boolean {
    const token = (this.tokens[what] += 1);
    const { session } = this;
    return () => session === this.session && token === this.tokens[what];
  }

  private begin(): number {
    this.main?.cancel();
    this.diffs.clear();
    this.listings.clear();
    clearTimeout(this.settling);
    return (this.session += 1);
  }

  private showNoFolder(): void {
    this.setMode("files");
    this.change({ repository: loaded(undefined), listing: loaded({ paths: [], isTruncated: false }) });
  }

  /** The mode stays where the reader had it, and nothing of the repository before stays on the timeline. */
  private fail(error: ReadFailed): void {
    this.change({ repository: failed(error), review: model.dropDiff(this.held.peek().review, this.held.peek().review.scope), diff: failed(error), listing: failed(error), commits: failed(error), branches: LOADING, workingTree: undefined });
  }

  /* Where the reader goes ---------------------------------------------------------------------------------------------------- */

  /** A step of the reader's own: reads with its own sequence, and ends quietly when something newer took over. */
  private async step(run: (repository: ReviewRepository, reads: ReadSequence) => Promise<void>): Promise<void> {
    this.navigation += 1;
    const repository = valueOf(this.held.peek().repository);
    if (!repository) return;
    const reads = this.reads.sequence("load");
    // A refresh or the window closing ends it as well.
    const main = this.main?.signal;
    const end = (): void => reads.cancel();
    main?.addEventListener("abort", end, { once: true });
    try {
      await run(repository, reads);
    } catch (error) {
      if (!(error instanceof ReadCancelled)) throw error;
    } finally {
      main?.removeEventListener("abort", end);
      reads.finished();
    }
  }

  async selectScope(scope: ReviewScope, settles: boolean): Promise<void> {
    const { repository, review, viewedBranch } = this.held.peek();
    const known = valueOf(repository);
    if (!known || sameScope(review.scope, scope) || !sameScope(effectiveScope(scope, known), scope)) return;
    // Only this Pickle's own branch has a working tree in this folder.
    if (viewedBranch !== undefined && scopeRevision(scope) === "workingTree") return;
    clearTimeout(this.settling);
    this.changeReview(model.closeEmptyDraft(review));
    this.setScope(scope);
    await this.step(async (repository, reads) => {
      const { session } = this;
      const isCurrent = (): boolean => session === this.session && sameScope(this.held.peek().review.scope, scope);
      // The diff that is on its way belongs to another pick.
      this.tokens.diff += 1;
      if (settles) await new Promise<void>((resolve) => { this.settling = setTimeout(resolve, TIMELINE_SETTLE_MS); });
      if (!isCurrent()) return;
      await this.loadDiff(scope, repository, reads);
      if (isCurrent()) await this.reloadFiles(repository, reads);
    });
  }

  async selectBranch(name: string): Promise<void> {
    const { repository, viewedBranch } = this.held.peek();
    const known = valueOf(repository);
    const next = name === known?.branchName ? undefined : name;
    if (known?.isGitRepository && next !== viewedBranch) await this.step((repository, reads) => this.showBranch(next, repository, reads));
  }

  private async showBranch(branch: string | undefined, repository: ReviewRepository, reads: ReadSequence): Promise<void> {
    this.tokens.commits += 1;
    this.setFilesPoint(undefined);
    this.change({ viewedBranch: branch, commits: LOADING, review: model.closeEmptyDraft(this.held.peek().review) });
    const { session } = this;
    const isCurrent = (): boolean => session === this.session && this.held.peek().viewedBranch === branch;
    await this.loadCommits(repository, reads);
    if (!isCurrent()) return;
    if (branch === undefined) {
      const workingTree = await this.reads.workingTree(repository, reads);
      if (!isCurrent()) return;
      this.change({ workingTree });
    }
    const target = this.defaultScope(repository);
    if (!target) {
      const { commits, review } = this.held.peek();
      if (commits.state === "failed") this.change({ review: model.dropDiff(review, review.scope), diff: commits });
      // It vanished while it loaded: no other branch's diff may stay under its name.
      else if (branch !== undefined) await this.showBranch(undefined, repository, reads);
      return;
    }
    this.setScope(target);
    await this.loadDiff(target, repository, reads);
    if (isCurrent() && sameScope(this.held.peek().review.scope, target)) await this.reloadFiles(repository, reads);
  }

  /** Another version for the Files viewer. The pick of the changes stays. */
  async selectFilesRevision(revision: Revision): Promise<void> {
    const state = this.held.peek();
    const next = sameRevision(scopeRevision(state.review.scope), revision) ? undefined : revision;
    if (!valueOf(state.repository)?.isGitRepository || (next === undefined ? state.filesPoint === undefined : sameRevision(next, state.filesPoint))) return;
    this.setFilesPoint(next);
    await this.step((repository, reads) => this.reloadFiles(repository, reads));
  }

  async openFile(path: string): Promise<void> {
    const revision = filesRevision(this.held.peek());
    const isOpen = this.held.peek().review.openFile?.path === path && sameRevision(this.openRevision, revision);
    this.setMode("files");
    if (!isOpen) this.changeReview({ openFile: { path, revision } });
    await this.step(async (repository, reads) => {
      await Promise.all([
        isOpen ? undefined : this.loadOpenFile(path, repository, reads),
        sameRevision(this.listingRevision, revision) ? undefined : this.loadListing(repository, reads),
      ]);
    });
    this.keepSoon();
  }

  private async readNewSide(path: string): Promise<void> {
    const { repository, review: { diff } } = this.held.peek();
    const known = valueOf(repository);
    if (!known || !diff) return;
    const reads = this.reads.sequence("load");
    const content = await this.reads.file(known, path, diffNumbering(diff).newSide, reads);
    reads.finished();
    const { review } = this.held.peek();
    if (review.diff !== diff || review.newSides.get(path)?.state !== "loading") return;
    const answer = model.receiveNewSide(review, path, content);
    this.change({ review: answer.state, ...(answer.isStale ? { hasNewChanges: true } : {}) });
  }

  /** The window changed what it shows: a viewer, a fold, a comment. */
  private setReview(next: model.ReviewState): void {
    const { review: before } = this.held.peek();
    this.change({ review: next });
    if (next.layout !== before.layout) this.saveSetting("reviewDiffLayout", next.layout);
    if (next.wrapsLines !== before.wrapsLines) this.saveSetting("reviewWrapsLines", next.wrapsLines);
    if (next.comments !== before.comments) this.afterUnsentChanged();
    if (next.mode !== before.mode) {
      this.navigation += 1;
      // Once the click that did it has also said which file it is for.
      if (next.mode === "files") queueMicrotask(() => void this.step((repository, reads) => this.reloadFiles(repository, reads)));
    }
    this.keepSoon();
  }

  private togglePin(branch: string): void {
    const { pinned, repository } = this.held.peek();
    const next = pinned.includes(branch) ? pinned.filter((name) => name !== branch) : [...pinned, branch];
    this.change({ pinned: next });
    const root = valueOf(repository)?.root ?? this.pinnedRoot;
    if (root !== undefined) void this.host.source.command("review.setPins", { root, branches: next });
  }

  private async fileAction(action: FileAction, path: string): Promise<void> {
    const { source, sessionId } = this.host;
    const outcome = await source.command("review.file", { sessionId, path, action: action === "copyPath" ? "resolve" : action === "openInDefaultApp" ? "open" : "reveal" });
    if (!outcome.ok) return this.host.say(outcome.error.code === "noShell" ? t("desktop.hub.needsApp") : t("hud.markdownLink.cannotOpen"));
    const { path: found, outside } = outcome.value;
    if (outside) return;
    if (found === null) this.host.beep();
    else if (action === "copyPath") this.host.copyText(found);
  }

  /* Changes since the last load ------------------------------------------------------------------------------------------------ */

  /** The window came to the front or left it. In front it looks for changes now and every few seconds; it never reloads by itself. */
  setActive(isActive: boolean): void {
    if (isActive === (this.checking !== undefined)) return;
    if (!isActive) {
      clearInterval(this.checking!.timer);
      this.checking!.now?.cancel();
      this.checking = undefined;
      return;
    }
    this.checking = { timer: setInterval(() => void this.check(), CHANGE_CHECK_MS) };
    void this.check();
  }

  private async check(): Promise<void> {
    const { checking, cwd, session } = this;
    const state = this.held.peek();
    const repository = valueOf(state.repository);
    if (!checking || checking.now || state.hasNewChanges || this.isLoading || cwd === undefined || !repository) return;
    const { review, viewedBranch } = state;
    const isFiles = review.mode === "files";
    const [commits, listing] = [valueOf(state.commits), isFiles ? valueOf(state.listing) : undefined];
    const reads = (checking.now = this.reads.sequence("check"));
    try {
      const changed = await this.reads.hasChanges({
        repository, scope: review.scope, filesRevision: filesRevision(state), ...(viewedBranch === undefined ? {} : { viewedBranch }),
        // While a pick settles the diff on screen is still the one before.
        ...(review.diff && sameScope(review.diff.scope, review.scope) ? { diff: review.diff } : {}), ...(commits ? { commits } : {}), ...(listing ? { listing } : {}),
        ...(isFiles && review.openFile?.content ? { openFile: { path: review.openFile.path, content: review.openFile.content } } : {}),
      }, cwd, reads, currentLocale());
      reads.finished(changed);
      const now = this.held.peek().review;
      // A refresh, another pick or the other viewer since then answers it.
      if (changed && session === this.session && now.mode === review.mode && sameScope(now.scope, review.scope)) this.change({ hasNewChanges: true });
    } catch (error) {
      if (!(error instanceof ReadCancelled)) throw error;
    } finally {
      if (checking.now === reads) checking.now = undefined;
    }
  }

  /* Unsent work --------------------------------------------------------------------------------------------------------------- */

  /**
   * Sends what is pending now. The reader may go on writing while it is on its way, so only the comments and the note that were in the
   * message count as sent.
   */
  async send(note: string): Promise<void> {
    const state = this.held.peek();
    if (state.sendState.kind === "sending") return;
    if (note !== state.overallNote) this.actions.setOverallNote(note);
    const outgoing = model.pendingComments(state.review);
    const text = reviewMessage({ scopeText: this.scopeName(), scope: state.review.scope, comments: outgoing, overallNote: note, shortHash: this.shortHash() });
    if (text === undefined) return;
    this.change({ sendState: { kind: "sending" } });
    const { source, sessionId } = this.host;
    const outcome = await source.command("session.send", { sessionId, kind: "followUp", text, aside: true, ...(outgoing.length > 0 ? { reviewComments: outgoing.length } : {}) });
    if (!outcome.ok) {
      this.change({ sendState: { kind: "failed", message: outcome.error.uncertain ? t("desktop.review.sendUncertain") : outcome.error.message } });
      return this.forgetFailureOfNothing();
    }
    const now = this.held.peek();
    this.change({ sendState: { kind: "idle" }, review: model.markDelivered(now.review, outgoing), ...(now.overallNote === note ? { overallNote: "" } : {}) });
    this.afterUnsentChanged();
    this.keepSoon();
  }

  scopeName(): string {
    const { review, repository, viewedBranch } = this.held.peek();
    const baseRef = valueOf(repository)?.baseRef;
    return scopeText(review.scope, { shortHash: this.shortHash(), ...(baseRef === undefined ? {} : { baseRef }), ...(viewedBranch === undefined ? {} : { viewedBranch }) });
  }

  private shortHash(): (hash: string) => string {
    return shortHashOf(valueOf(this.held.peek().commits) ?? []);
  }

  private unsent() {
    const { review, overallNote } = this.held.peek();
    return { comments: model.pendingComments(review).map(({ isSent: _isSent, ...comment }) => ({ ...comment, anchor: writable(comment.anchor) })), overallNote };
  }

  private afterUnsentChanged(): void {
    this.forgetFailureOfNothing();
    void this.save();
  }

  /** With nothing pending any more an earlier failure is about nothing. */
  private forgetFailureOfNothing(): void {
    const { sendState, review, overallNote } = this.held.peek();
    if (sendState.kind === "failed" && model.pendingComments(review).length === 0 && overallNote.trim() === "") this.change({ sendState: { kind: "idle" } });
  }

  /** Also called when the connection is back: what could not be saved is still owed. */
  async save(): Promise<void> {
    if (this.isDiscarded) return;
    const work = this.unsent();
    const text = JSON.stringify(work);
    if (text === this.saved) return;
    this.saved = text;
    const outcome = await this.host.source.command("review.save", { sessionId: this.host.sessionId, ...work });
    if (!outcome.ok && this.saved === text) this.saved = undefined;
  }

  private keepSoon(): void {
    clearTimeout(this.keeping);
    this.keeping = setTimeout(() => this.keep(), KEEP_AFTER_MS);
  }

  private keep(): void {
    clearTimeout(this.keeping);
    this.keeping = undefined;
    if (this.isDiscarded) return;
    const { mode, scope, viewed, collapsedPaths, comments, openFile, draft, draftText } = this.held.peek().review;
    const view: Kept = { mode, scope, viewed: [...viewed], collapsed: [...collapsedPaths], sent: comments.filter(({ isSent }) => isSent), draftText, ...(openFile ? { openPath: openFile.path } : {}), ...(draft ? { draft } : {}) };
    void this.host.source.command("review.keep", { sessionId: this.host.sessionId, view: view as unknown as Record<string, unknown> });
  }

  /** The window loses the keyboard or closes, or Picky quits: nothing waits for a timer. */
  flush(): void {
    void this.save();
    if (this.keeping !== undefined) this.keep();
  }

  /** The Pickle was deleted: nothing is saved for it any more, whatever a closing sheet still writes. */
  discard(): void {
    this.isDiscarded = true;
    this.release();
  }

  /** The window closed. */
  release(): void {
    this.setActive(false);
    this.begin();
    this.main = undefined;
    this.reads.release();
  }

  /* State -------------------------------------------------------------------------------------------------------------------- */

  private change(change: Partial<ReviewPageState>): void {
    this.held.value = { ...this.held.peek(), ...change };
  }

  private changeReview(change: Partial<model.ReviewState>): void {
    this.change({ review: { ...this.held.peek().review, ...change } });
  }

  private setMode(mode: model.ReviewState["mode"]): void {
    if (this.held.peek().review.mode !== mode) this.changeReview({ mode });
  }

  /** A new pick moves the Files viewer back to its newest end. */
  private setScope(scope: ReviewScope): void {
    if (sameScope(this.held.peek().review.scope, scope)) return;
    const before = filesRevision(this.held.peek());
    this.change({ filesPoint: undefined, review: { ...this.held.peek().review, scope } });
    this.dropFilesOfAnother(before);
  }

  private setFilesPoint(filesPoint: Revision | undefined): void {
    const before = filesRevision(this.held.peek());
    this.change({ filesPoint });
    this.dropFilesOfAnother(before);
  }

  /** Text and tree of the version before go at once, so nothing is shown, numbered or quoted under the wrong one. */
  private dropFilesOfAnother(before: Revision): void {
    const revision = filesRevision(this.held.peek());
    if (sameRevision(before, revision)) return;
    this.tokens.listing += 1;
    this.tokens.file += 1;
    this.listingRevision = undefined;
    this.openRevision = undefined;
    const { review } = this.held.peek();
    this.change({ listing: LOADING, ...(review.openFile ? { review: { ...review, openFile: { path: review.openFile.path, revision } } } : {}) });
  }

  private saveSetting(name: string, value: unknown): void {
    const change: SettingChange = { path: [name], value };
    void this.host.source.command("settings.change", { changes: [change] });
  }
}

const writable = ({ path, sourcePath, side, startLine, endLine, revision }: ReviewComment["anchor"]) => ({ path, ...(sourcePath === undefined ? {} : { sourcePath }), side, startLine, endLine, revision: revision === "workingTree" ? revision : { commit: revision.commit } });

