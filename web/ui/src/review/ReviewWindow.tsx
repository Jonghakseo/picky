/**
 * The review window: toolbar, sidebar, the changes or files viewer, and the bar that sends the review to the Pickle.
 * Port of `PickyReviewWindowView`. It draws from the values it is given: the page asks the Host, keeps `state`, saves unsent
 * work and answers the actions that need the shell.
 */
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { emptyDiffTitle, failureText, filesText, scopeText, shortHashOf, t } from "./copy";
import { changeMarks, NO_MARKS } from "./model/change-marks";
import type { LoadFailure, ReviewBranch, ReviewCommit } from "./model/documents";
import { changedLines, findMatches, NO_MATCHES, openFileLines, stepMatch, type FindResult } from "./model/find";
import { reviewMessage, type SendState } from "./model/message";
import { fileMenu, sidebarWidth, SIDEBAR_WIDTH, timelineHeight, TIMELINE_HEIGHT, type FileAction } from "./model/policies";
import type { RowCache } from "./model/rows";
import * as review from "./model/state";
import { branchPicker, buildTimeline, scopeForRows, timelineSelection, WORKING_TREE_ID, type PickleFolder, type WorkingTreeSummary } from "./model/timeline";
import { sameRevision, sameScope, scopeRevision, supportsBranchScope, type FileListing, type ReviewMode, type ReviewRepository, type ReviewScope, type Revision } from "./model/types";
import type { SyntaxSource } from "./syntax/spans";
import type { ReviewViewport } from "./view/viewport";
import { ContextMenu, EmptyState, IconButton, Loading, ResizeHandle, SegmentedControl, type MenuEntry } from "./components/controls";
import { FilePane } from "./components/FilePane";
import { FindBar } from "./components/FindBar";
import { GitPanel, MiddleCut } from "./components/GitPanel";
import { SendBar, SendSheet } from "./components/Sending";
import { Sidebar } from "./components/Sidebar";
import { Viewer, type ReadingPlace, type ScrollRequest, type ViewerActions } from "./components/Viewer";

export type Loaded<Value> = { readonly state: "loading" } | { readonly state: "failed"; readonly failure: LoadFailure } | { readonly state: "loaded"; readonly value: Value };

export interface ReviewWindowProps {
  readonly title: string;
  readonly cwd?: string;
  /** `value` is undefined for a Pickle without a folder, or one whose folder is gone. */
  readonly repository: Loaded<ReviewRepository | undefined>;
  readonly state: review.ReviewState;
  /** Why `state.diff` is absent. */
  readonly diffState: Loaded<undefined>;
  readonly commits: Loaded<readonly ReviewCommit[]>;
  readonly branches: Loaded<readonly ReviewBranch[]>;
  readonly workingTree?: WorkingTreeSummary;
  /** Another local branch than the one checked out here. */
  readonly viewedBranch?: string;
  /** The version the Files viewer shows. */
  readonly filesRevision: Revision;
  readonly listing: Loaded<FileListing>;
  readonly pinnedBranches: readonly string[];
  readonly otherPickles: readonly PickleFolder[];
  readonly hasNewChanges: boolean;
  readonly overallNote: string;
  readonly sendState: SendState;
  readonly isPickleRunning: boolean;
  /** What the reader dragged to; absent uses the defaults. */
  readonly sidebarWidth?: number;
  readonly timelineHeight?: number;
  readonly fontScale: number;
  readonly syntax?: SyntaxSource;
  readonly renderMarkdown: (markdown: string) => JSX.Element;
  readonly actions: ReviewWindowActions;
  /** For tests and tools. */
  readonly onViewport?: (viewport: ReviewViewport) => void;
}

export interface ReviewWindowActions {
  /** The next view state. The page keeps it, saves unsent comments, and hands it back. */
  setState(state: review.ReviewState): void;
  refresh(): void;
  /** `settles`: load the diff only once the pick has rested for `TIMELINE_SETTLE_MS`. */
  selectScope(scope: ReviewScope, settles: boolean): void;
  selectBranch(name: string): void;
  /** The version the Files viewer shows, picked on the timeline. */
  selectFilesRevision(revision: Revision): void;
  /** Shows a file in the Files viewer: the page loads it, and the list with it when its version is another one. */
  openFile(path: string): void;
  /** Reads a changed file's new side and answers with `receiveNewSide`. */
  readNewSide(path: string): void;
  togglePin(branch: string): void;
  setSidebarWidth(width: number | undefined): void;
  setTimelineHeight(height: number | undefined): void;
  setOverallNote(note: string): void;
  send(note: string): void;
  /** Needs the shell: the default app, the file manager, the clipboard. A path relative to the repository root. */
  fileAction(action: FileAction, path: string): void;
  copyText(text: string): void;
  /** The system's warning sound. */
  beep(): void;
}

let ids = 0;
const newId = (): string => globalThis.crypto?.randomUUID?.() ?? `review-${(ids += 1)}`;

interface FindState {
  readonly isOpen: boolean;
  readonly query: string;
  readonly result: FindResult;
  readonly focusToken: number;
  readonly revealToken: number;
}

export function ReviewWindow(props: ReviewWindowProps): JSX.Element {
  const { state, actions, filesRevision } = props;
  const repository = props.repository.state === "loaded" ? props.repository.value : undefined;
  const isGit = repository?.isGitRepository === true;
  const cache = useRef<RowCache>(new Map());
  // The open file is no part of what Changes draws: its text may still arrive there, and is no other set of rows.
  const drawnFile = state.mode === "files" ? state.openFile : undefined;
  const snapshot = useMemo(() => review.snapshotOf(state, cache.current), [state.mode, state.layout, state.wrapsLines, state.scope, state.diff, drawnFile, state.collapsedPaths, state.viewed, state.previewPaths, state.revealed, state.newSides, state.comments, state.draft]);
  const update = (change: (state: review.ReviewState) => review.ReviewState): void => {
    const next = change(latest.current);
    if (next === latest.current) return;
    latest.current = next;
    actions.setState(next);
  };
  // Two changes before the page answers build on each other.
  const latest = useRef(state);
  latest.current = state;

  const places = useRef<Record<ReviewMode, ReadingPlace>>({ changes: { top: 0, codeX: 0 }, files: { top: 0, codeX: 0 } });
  // Another scope's list, or one read again after none, starts at the top: a place kept over other rows lands in the middle.
  const placedIn = useRef(state.diff?.scope);
  if (!sameScope(placedIn.current, state.diff?.scope)) places.current.changes = { top: 0, codeX: 0 };
  placedIn.current = state.diff?.scope;
  const [request, setRequest] = useState<ScrollRequest>();
  const [reportedPath, setCurrentPath] = useState<string>();
  // A diff that arrived without the current file makes its first one current; an empty one leaves none (`apply(diff:)`).
  const currentPath = !state.diff || state.diff.files.some((file) => file.path === reportedPath) ? reportedPath : state.diff.files[0]?.path;
  // The viewer may have said meanwhile which file is at its top.
  useLayoutEffect(() => setCurrentPath((known) => (known === reportedPath ? currentPath : known)), [state.diff]);
  const topLine = useRef(1);
  const [draftFocus, setDraftFocus] = useState<{ token: number; how: "inPlace" | "whole" }>();
  const [isSending, setSending] = useState(false);
  const [menu, setMenu] = useState<{ entries: MenuEntry[]; x: number; y: number }>();
  const [dragged, setDragged] = useState<{ sidebar?: number; timeline?: number }>({});
  const root = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 1180, height: 700 });
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry!.contentRect.width, height: entry!.contentRect.height }));
    observer.observe(root.current!);
    return () => observer.disconnect();
  }, []);
  // Counted apart from the request, which is dropped once it was carried out: the next one never repeats a number.
  const requests = useRef(0);
  const ask = (path: string, line?: number): void => setRequest({ token: (requests.current += 1), path, ...(line === undefined ? {} : { line }) });

  const commits = props.commits.state === "loaded" ? props.commits.value : [];
  const shortHash = useMemo(() => shortHashOf(commits), [commits]);
  const named = { shortHash, ...(repository?.baseRef === undefined ? {} : { baseRef: repository.baseRef }), ...(props.viewedBranch === undefined ? {} : { viewedBranch: props.viewedBranch }) };
  const scopeName = scopeText(state.scope, named);
  const path = state.openFile?.path;
  const files = state.diff?.files ?? [];
  const openDiffFile = path === undefined ? undefined : review.diffFile(state, path);
  // Marks only fit when the diff's new side is the version shown.
  const marks = useMemo(() => (state.diff && sameRevision(scopeRevision(state.diff.scope), filesRevision) ? changeMarks(openDiffFile) : NO_MARKS), [state.diff, openDiffFile, filesRevision]);

  // Moving between the viewers

  const showChanges = (target: string, line?: number): void => {
    update((known) => review.expandFile({ ...known, mode: "changes" }, target));
    ask(target, line);
  };
  const openFile = (target: string): void => {
    update((known) => ({ ...known, mode: "files" }));
    actions.openFile(target);
    if (target !== path) places.current.files = { top: 0, codeX: 0 };
    pendingFile.current = target;
  };
  /** An opened file goes to its first change once its text is there. */
  const pendingFile = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (state.mode !== "files" || pendingFile.current === undefined || pendingFile.current !== path || state.openFile?.content === undefined) return;
    pendingFile.current = undefined;
    ask(path, marks.blockStarts[0]);
  }, [state.mode, state.openFile, marks]);
  const setMode = (mode: ReviewMode): void => {
    if (mode === state.mode) return;
    setRequest(undefined);
    const first = currentPath ?? files[0]?.path;
    if (mode === "files" && path === undefined && first !== undefined) openFile(first);
    else update((known) => ({ ...known, mode }));
  };

  // Find

  const [find, setFind] = useState<FindState>({ isOpen: false, query: "", result: NO_MATCHES, focusToken: 0, revealToken: 0 });
  const seed = useRef<string | undefined>(undefined);
  const search = (query: string, kept?: FindResult): FindResult => {
    const current = kept?.currentIndex === undefined ? undefined : kept.matches[kept.currentIndex];
    const lines = state.mode === "files" ? openFileLines(path !== undefined && state.previewPaths.has(path) ? [] : snapshot.lines) : changedLines(snapshot.files, state.layout, state.previewPaths);
    return findMatches(query, lines, current);
  };
  const setQuery = (query: string): void => setFind((known) => {
    const result = search(query);
    return { ...known, query, result, revealToken: known.revealToken + (result.matches.length > 0 ? 1 : 0) };
  });
  const openFind = (): void => {
    if (find.isOpen) return setFind((known) => ({ ...known, focusToken: known.focusToken + 1 }));
    const query = seed.current || find.query;
    const result = search(query);
    setFind((known) => ({ isOpen: true, query, result, focusToken: known.focusToken + 1, revealToken: known.revealToken + (result.matches.length > 0 ? 1 : 0) }));
  };
  const step = (delta: 1 | -1): void => setFind((known) => (known.result.matches.length === 0 ? known : { ...known, result: stepMatch(known.result, delta), revealToken: known.revealToken + 1 }));
  const closeFind = (): void => {
    setFind((known) => ({ ...known, isOpen: false, query: "", result: NO_MATCHES }));
    root.current?.querySelector<HTMLElement>(".rv-scroller")?.focus({ preventScroll: true });
  };
  // What is searched changed: matches follow without scrolling, and the current one stays if it still exists.
  useEffect(() => {
    if (find.isOpen && find.query.trim() !== "") setFind((known) => ({ ...known, result: search(known.query, known.result) }));
  }, [snapshot.files, snapshot.lines, state.mode, state.layout, state.previewPaths]);
  const match = find.result.currentIndex === undefined ? undefined : find.result.matches[find.result.currentIndex];

  const typed = (event: KeyboardEvent): void => {
    const isCommand = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (!isCommand || event.altKey || event.isComposing) return;
    if (key === "f" && !event.shiftKey) openFind();
    else if (key === "g") step(event.shiftKey ? -1 : 1);
    else if (event.key === "Enter" && event.shiftKey) setSending(true);
    else return;
    event.preventDefault();
  };

  const shortcuts = useRef(typed);
  shortcuts.current = typed;
  // On the page, not on an element: they work wherever the keyboard is, as menu shortcuts do.
  useEffect(() => {
    const listen = (event: KeyboardEvent): void => shortcuts.current(event);
    addEventListener("keydown", listen);
    return () => removeEventListener("keydown", listen);
  }, []);

  // The reader's actions on rows

  const begun = ({ state: next, outcome }: review.DraftResult): void => {
    if (outcome === "blocked") actions.beep();
    else update(() => next);
    if (outcome !== "none") setDraftFocus((known) => ({ token: (known?.token ?? 0) + 1, how: outcome === "blocked" ? "whole" : "inPlace" }));
  };
  const readNewSide = (target: string): void => {
    if (!review.needsNewSide(latest.current, target)) return;
    update((known) => review.newSideLoading(known, target));
    actions.readNewSide(target);
  };
  /** A gap that was clicked before its file was read: it opens when the text arrives. */
  const pendingReveal = useRef<{ path: string; first: number; direction: "up" | "down" | "all" } | undefined>(undefined);
  // Before anybody can act on what was drawn: `update` writes the whole state, and after a pick it would bring the old one back.
  useLayoutEffect(() => {
    const wanted = pendingReveal.current;
    const side = wanted && state.newSides.get(wanted.path)?.state;
    if (!wanted || side === "loading") return;
    pendingReveal.current = undefined;
    if (side === "text") update((known) => review.revealLines(known, wanted.path, wanted.first, wanted.direction));
  }, [state.newSides]);

  const openMenu = (target: { path: string; isFolder?: boolean; isKnownMissing: boolean }, at: { x: number; y: number }): void => {
    if (!repository) return;
    const names = { openInDefaultApp: t("hud.review.file.openInDefaultApp"), revealInFinder: t("hud.review.file.revealInFinder"), revealFolderInFinder: t("hud.review.file.revealFolderInFinder"), copyPath: t("hud.review.file.copyPath") };
    const symbols = { openInDefaultApp: "arrow.up.forward.app", revealInFinder: "folder", revealFolderInFinder: "folder", copyPath: "doc.on.doc" } as const;
    const entries = fileMenu({ isFolder: target.isFolder === true, isKnownMissing: target.isKnownMissing }).map(({ action, isEnabled }): MenuEntry => ({ title: names[action], symbol: symbols[action], isEnabled, run: () => actions.fileAction(action, target.path) }));
    setMenu({ ...at, entries: [...entries.slice(0, -1), "separator", entries.at(-1)!] });
  };

  const viewerActions: ViewerActions = {
    toggleCollapsed: (target) => update((known) => review.toggleCollapsed(known, target)),
    toggleViewed: (target) => update((known) => review.toggleViewed(known, target)),
    openFile,
    setPreview: (target, isOn) => {
      update((known) => review.setPreview(known, target, isOn));
      // From either viewer: Changes shows the same preview, and nothing else would read the file for it.
      const file = review.diffFile(latest.current, target);
      if (isOn && file && review.canPreview(file)) readNewSide(target);
    },
    expand: (target, first, direction) => {
      if (state.newSides.get(target)?.state === "text") return update((known) => review.revealLines(known, target, first, direction));
      pendingReveal.current = { path: target, first, direction };
      readNewSide(target);
    },
    editComment: (id) => begun(review.beginEditing(latest.current, id, newId)),
    deleteComment: (id) => update((known) => review.deleteComment(known, id)),
    openMenu,
    renderMarkdown: props.renderMarkdown,
    comment: (anchor, excerpt) => begun(review.beginDraft(latest.current, anchor, excerpt, newId)),
    draftText: (draftText) => update((known) => ({ ...known, draftText })),
    submitDraft: (text) => { update((known) => review.submitDraft(known, text, newId)); focusViewer(); },
    cancelDraft: () => { update(review.cancelDraft); focusViewer(); },
    currentPath: setCurrentPath,
    topLine: (line) => { topLine.current = line; },
    selectionSeed: (text) => { seed.current = text; },
  };
  const focusViewer = (): void => root.current?.querySelector<HTMLElement>(".rv-scroller")?.focus({ preventScroll: true });

  const viewer = (
    <Viewer
      key={state.mode} snapshot={snapshot} marks={marks} find={find.result} draftText={state.draftText} fontScale={props.fontScale} place={places.current[state.mode]} actions={viewerActions}
      {...(match ? { reveal: { token: find.revealToken, match } } : {})}
      {...(request && request.path === (state.mode === "files" ? path : request.path) ? { request } : {})}
      {...(draftFocus ? { draftFocus } : {})} {...(props.syntax ? { syntax: props.syntax } : {})} {...(props.onViewport ? { onViewport: props.onViewport } : {})}
    />
  );
  // The request was carried out by the viewer drawn above; a viewer built later starts from its own place.
  useEffect(() => { if (request && (state.mode === "changes" || state.openFile?.content)) setRequest((known) => (known === request ? undefined : known)); }, [request]);

  const timeline = useMemo(() => buildTimeline({
    commits, includesWorkingTree: props.viewedBranch === undefined, ...(props.workingTree ? { summary: props.workingTree } : {}), ...(repository?.baseRef === undefined ? {} : { baseRef: repository.baseRef }),
  }), [commits, props.viewedBranch, props.workingTree, repository?.baseRef]);
  const selection = timelineSelection(state.scope, timeline);
  const filesRow = Math.max(0, timeline.nodes.findIndex((node) => node.id === (filesRevision === "workingTree" ? WORKING_TREE_ID : filesRevision.commit)));

  const sidebar = sidebarWidth(dragged.sidebar ?? props.sidebarWidth, size.width);
  const savedHeight = dragged.timeline ?? props.timelineHeight;
  const gitHeight = savedHeight === undefined ? undefined : timelineHeight(savedHeight, size.height);
  const git = useRef<HTMLDivElement>(null);
  /** As it was laid out: a drag from the fitted size starts there, and a screen reader hears it. */
  const [laidOutHeight, setLaidOutHeight] = useState(0);
  useLayoutEffect(() => {
    if (!git.current) return;
    const measure = (): void => setLaidOutHeight(git.current?.offsetHeight ?? 0);
    const observer = new ResizeObserver(measure);
    observer.observe(git.current);
    measure();
    return () => observer.disconnect();
  }, [isGit]);
  const listing = props.listing.state === "loaded" ? props.listing.value : undefined;
  const emptyTree = state.mode === "files"
    ? props.listing.state === "loading" ? t("hud.review.loading") : t("hud.review.sidebar.noFiles")
    : props.diffState.state === "failed" ? failureText(props.diffState.failure) : state.diff ? emptyDiffTitle(state.scope) : t("hud.review.loading");
  const branch = props.viewedBranch ?? repository?.branchName;
  const folder = lastComponent(repository?.root ?? props.cwd) ?? props.title;

  return (
    <div class="rv-window">
      <header class="rv-toolbar">
        <div class="rv-location">
          <MiddleCut class="rv-location-title" text={repository && branch !== undefined ? `${folder} \u00b7 ${branch}` : folder} />
          <MiddleCut class="rv-location-detail" text={!isGit ? (props.cwd ?? "") : state.mode === "files" ? filesText(filesRevision, named) : scopeName} />
        </div>
        <SegmentedControl label={t("hud.review.mode.accessibilityLabel")} selected={state.mode} onSelect={setMode} segments={[{ id: "changes", title: t("hud.review.mode.changes") }, { id: "files", title: t("hud.review.mode.files") }]} />
        {state.mode === "changes" && isGit && (
          <SegmentedControl
            label={t("hud.review.layout.accessibilityLabel")} selected={state.layout} segments={[{ id: "unified", title: t("hud.review.layout.unified"), symbol: "text.alignleft" }, { id: "split", title: t("hud.review.layout.split"), symbol: "rectangle.split.2x1" }]}
            onSelect={(layout) => { if (layout === state.layout) return; update((known) => ({ ...known, layout })); if (currentPath !== undefined) ask(currentPath); }}
          />
        )}
        {repository && <SegmentedControl label={t("hud.review.wrap")} value={t(state.wrapsLines ? "hud.review.wrap.on" : "hud.review.wrap.off")} selected={state.wrapsLines ? "wrap" as const : undefined} segments={[{ id: "wrap", title: t("hud.review.wrap"), symbol: "arrow.turn.down.left" }]} onSelect={() => update((known) => ({ ...known, wrapsLines: !known.wrapsLines }))} />}
        <IconButton symbol="arrow.clockwise" size={16} class={props.hasNewChanges ? "rv-refresh rv-has-changes" : "rv-refresh"} label={t("hud.review.refresh")} {...(props.hasNewChanges ? { help: t("hud.review.refresh.newChanges.help"), value: t("hud.review.refresh.newChanges") } : {})} onClick={() => actions.refresh()} />
      </header>
      <div class="rv-body" ref={root}>
        <div class="rv-side" style={{ width: `${sidebar}px` }}>
          {isGit && <>
            <div ref={git}>
              <GitPanel
                branch={branch ?? ""} areBranchesLoading={props.branches.state === "loading"} timeline={timeline} maxHeight={size.height * TIMELINE_HEIGHT.fitFraction}
                branches={(query) => branchPicker({ branches: props.branches.state === "loaded" ? props.branches.value : [], pinned: props.pinnedBranches, otherPickles: props.otherPickles, query, ...(repository.branchName === undefined ? {} : { currentBranch: repository.branchName }), ...(repository.baseRef === undefined ? {} : { baseRef: repository.baseRef }) })}
                commitsState={props.commits.state === "failed" ? { failed: failureText(props.commits.failure) } : props.commits.state}
                {...(selection ? { selection } : {})} {...(state.mode === "files" ? { filesRow } : {})} {...(gitHeight === undefined ? {} : { height: gitHeight })}
                onPick={(rows, settles) => { const scope = scopeForRows(rows, timeline); if (scope) actions.selectScope(scope, settles); }}
                onFilesRow={(row) => { const node = timeline.nodes[row]; if (node) actions.selectFilesRevision(node.commit ? { commit: node.commit.hash } : "workingTree"); }}
                onBranch={actions.selectBranch} onPin={actions.togglePin} onCopyHash={actions.copyText}
              />
            </div>
            <ResizeHandle
              axis="y" value={laidOutHeight} step={TIMELINE_HEIGHT.step} label={t("hud.review.timeline.resize")} help={t("hud.review.timeline.resize.help")}
              onDrag={(height) => setDragged({ timeline: timelineHeight(height, size.height) })} onReset={() => actions.setTimelineHeight(undefined)}
              onDone={(height) => { setDragged({}); actions.setTimelineHeight(timelineHeight(height, size.height)); }}
            />
          </>}
          <Sidebar
            mode={state.mode} isGitRepository={isGit} files={files} viewedPaths={snapshot.viewedPaths} commentCount={(target) => review.commentCount(state, target)} emptyText={emptyTree} fontScale={props.fontScale}
            {...(listing ? { listing } : {})} {...((state.mode === "files" ? path : currentPath) === undefined ? {} : { currentPath: state.mode === "files" ? path! : currentPath! })}
            onOpen={(target) => (state.mode === "files" ? openFile(target) : showChanges(target))} onToggleViewed={viewerActions.toggleViewed} onMenu={openMenu}
          />
        </div>
        <ResizeHandle
          axis="x" value={sidebar} step={SIDEBAR_WIDTH.step} label={t("hud.review.sidebar.resize")} help={t("hud.review.sidebar.resize.help")}
          onDrag={(width) => setDragged({ sidebar: sidebarWidth(width, size.width) })} onReset={() => actions.setSidebarWidth(undefined)}
          onDone={(width) => { setDragged({}); actions.setSidebarWidth(sidebarWidth(width, size.width)); }}
        />
        <main class="rv-main">
          {find.isOpen && <FindBar mode={state.mode} query={find.query} result={find.result} focusToken={find.focusToken} onQuery={setQuery} onStep={step} onClose={closeFind} />}
          {state.mode === "changes" ? <Changes {...props} scopeName={scopeName} onFiles={() => setMode("files")}>{viewer}</Changes> : (
            <FilePane
              revision={filesRevision} marks={marks} isPreview={path !== undefined && state.previewPaths.has(path)} topLine={() => topLine.current} renderMarkdown={props.renderMarkdown}
              {...(path === undefined ? {} : { path })} {...(state.openFile?.content ? { content: state.openFile.content } : {})} {...(openDiffFile ? { diffFile: openDiffFile } : {})}
              onPreview={(isOn) => viewerActions.setPreview(path!, isOn)} onLine={(line) => ask(path!, line)}
              onShowInChanges={(atTopLine) => showChanges(path!, atTopLine && sameRevision(review.changesNumbering(state).newSide, filesRevision) ? topLine.current : undefined)}
              onOpenInApp={() => actions.fileAction("openInDefaultApp", path!)} onReveal={() => actions.fileAction("revealInFinder", path!)} onMenu={(at) => openMenu({ path: path!, isKnownMissing: openDiffFile?.status === "deleted" }, at)}
            >{viewer}</FilePane>
          )}
          <SendBar pendingCount={review.pendingComments(state).length} overallNote={props.overallNote} sendState={props.sendState} onOpen={() => setSending(true)} />
        </main>
      </div>
      {menu && <ContextMenu at={menu} entries={menu.entries} onClose={() => setMenu(undefined)} />}
      {isSending && (
        <SendSheet
          pending={review.pendingComments(state)} overallNote={props.overallNote} sendState={props.sendState} isPickleRunning={props.isPickleRunning} shortHash={shortHash}
          message={(overallNote) => reviewMessage({ scopeText: scopeName, scope: state.scope, comments: state.comments, overallNote, shortHash })}
          onNote={actions.setOverallNote} onDelete={viewerActions.deleteComment} onSend={actions.send} onClose={() => setSending(false)}
        />
      )}
      <CloseAfterSend sendState={props.sendState} onSent={() => setSending(false)} />
    </div>
  );
}

const lastComponent = (path: string | undefined): string | undefined => path?.split(/[/\\]/).filter((part) => part !== "").at(-1);

/** The sheet closes when a send went through, and stays with the reason when it did not. */
function CloseAfterSend({ sendState, onSent }: { sendState: SendState; onSent: () => void }): null {
  const wasSending = useRef(false);
  useEffect(() => {
    if (wasSending.current && sendState.kind === "idle") onSent();
    wasSending.current = sendState.kind === "sending";
  }, [sendState.kind]);
  return null;
}

/** The changes viewer, or why there is nothing in it. */
function Changes(props: ReviewWindowProps & { scopeName: string; onFiles: () => void; children: JSX.Element }): JSX.Element {
  const { repository, diffState, state, actions } = props;
  const toFiles = { title: t("hud.review.mode.files"), run: props.onFiles };
  if (repository.state === "loaded" && !repository.value?.isGitRepository) return <EmptyState symbol="folder" title={t("hud.changes.notGitRepository")} detail={t("hud.review.notGitRepository.detail")} action={toFiles} />;
  if (diffState.state === "failed") return <EmptyState symbol="exclamationmark.triangle" title={t("hud.review.error.title")} detail={failureText(diffState.failure)} action={{ title: t("hud.review.refresh"), run: () => actions.refresh() }} />;
  if (!state.diff) return <Loading />;
  if (state.diff.files.length > 0) return props.children;
  const showsBranch = state.scope.kind === "uncommitted" && repository.state === "loaded" && repository.value !== undefined && supportsBranchScope(repository.value);
  return <EmptyState symbol="checkmark.circle" title={emptyDiffTitle(state.scope)} detail={props.scopeName} action={showsBranch ? { title: t("hud.review.empty.showBranch"), run: () => actions.selectScope({ kind: "branch" }, false) } : toFiles} />;
}
