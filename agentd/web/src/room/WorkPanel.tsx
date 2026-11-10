/**
 * The work panel as a sheet: what the Pickle produced and what it changed.
 *
 * Source: the HUD utility panel (Picky/HUD/Artifacts/ and the changes tab).
 * The phone drops the terminal tab: a terminal needs a keyboard and a wide
 * window, and the HUD keeps that work on the Mac.
 */
import { useEffect, useState } from "preact/hooks";
import type { JSX } from "preact";

import type { PickyAgentSession } from "../../../src/protocol";
import type { RoomActions } from "./contract";
import { onTablistKeyDown, useDialog } from "../ui/use-dialog";
import { locale, t } from "./i18n";
import {
  artifactAction,
  artifactCopyValue,
  artifactSubtitle,
  artifactTitle,
  linkBadgeKind,
  linkBadgeLabel,
  splitArtifacts,
} from "./policy/artifact-links";
import { dateDividerTitle } from "./format";
import {
  changeCounts,
  defaultCommitHash,
  diffLineKind,
  diffStatusLetter,
  parseCommitsResult,
  parseDiffResult,
  type ChangesScope,
  type CommitsResult,
  type DiffCommit,
  type DiffFile,
  type DiffResult,
  type DiffScope,
} from "./policy/diff";
import {
  changesTabCounts,
  compactWorkspacePath,
  gitRemoteOutcome,
  gitSummaryPresentation,
  parseGitSummary,
  type ChangesTabCounts,
  type GitMetricPair,
  type GitRemoteAction,
  type GitSummary,
} from "./policy/git-summary";
import { Branch, Checkmark, DocOnDoc, Folder } from "./icons";
import "./styles/work-parity.css";

export type WorkTab = "artifacts" | "changes";

export interface WorkPanelProps {
  sessionId: string;
  session?: PickyAgentSession;
  actions: RoomActions;
  onDismiss: () => void;
}

export function WorkPanel({ sessionId, session, actions, onDismiss }: WorkPanelProps): JSX.Element {
  const [tab, setTab] = useState<WorkTab>("artifacts");
  const [scope, setScope] = useState<ChangesScope>("uncommitted");
  const [diff, setDiff] = useState<DiffResult | null>(null);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [commits, setCommits] = useState<CommitsResult | null>(null);
  const [commitHash, setCommitHash] = useState<string | null>(null);
  const [gitSummary, setGitSummary] = useState<GitSummary | null>(null);
  // Bumped when a push or pull ended: the summary and the open diff are asked again.
  const [refreshTick, setRefreshTick] = useState(0);
  const dialog = useDialog<HTMLDivElement>({ onDismiss });

  // Refreshed when the Pickle changes state, which is when its work lands.
  // A failed question leaves the summary empty; the folder row still shows.
  const sessionStatus = session?.status;
  useEffect(() => {
    let cancelled = false;
    void actions.query({ type: "session.gitSummary", sessionId }).then((result) => {
      if (cancelled) return;
      setGitSummary(result.ok ? parseGitSummary(result.data) : null);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, sessionStatus, refreshTick]);
  const tabCounts = changesTabCounts(gitSummary);

  // The commit list is asked each time the commit scope opens; the rows already shown stay until the new answer replaces them.
  const commitScope = tab === "changes" && scope === "commit";
  useEffect(() => {
    if (!commitScope) return;
    let cancelled = false;
    void actions.query({ type: "session.commits", sessionId }).then((result) => {
      if (cancelled) return;
      const parsed: CommitsResult = result.ok ? parseCommitsResult(result.data) : { kind: "failed" };
      setCommits(parsed);
      if (parsed.kind !== "commits") return;
      // The open commit stays while it is still in the list; otherwise the list opens on the branch's own newest work.
      setCommitHash((held) => (held && parsed.commits.some((commit) => commit.hash === held) ? held : (defaultCommitHash(parsed.commits) ?? null)));
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commitScope, sessionId, refreshTick]);

  useEffect(() => {
    if (tab !== "changes") return;
    const hash = scope === "commit" ? commitHash : null;
    setDiff(null);
    setDiffError(null);
    // The commit scope waits for a commit to be picked from the list.
    if (scope === "commit" && !hash) return;
    let cancelled = false;
    void actions
      .query(hash ? { type: "session.commitDiff", sessionId, hash } : { type: "session.diff", sessionId, scope: scope as DiffScope })
      .then((result) => {
        if (cancelled) return;
        if (!result.ok) {
          // The gateway's error text is English diagnostics; the phone shows its own copy by code.
          setDiffError(
            result.error.code === "macOffline"
              ? t("hud.changes.error", t("remote.mac.offline.title"))
              : t("remote.room.changes.failed"),
          );
          return;
        }
        setDiff(parseDiffResult(result.data));
      });
    return () => {
      cancelled = true;
    };
    // `actions` is rebuilt each render by the shell; the query inputs are the identity here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, scope, commitHash, sessionId, refreshTick]);

  return (
    <div class="sheet-backdrop work-sheet" onClick={onDismiss}>
      <div
        class="sheet-panel"
        role="dialog"
        aria-modal="true"
        aria-label={t("hud.utilityPanel.accessibilityLabel")}
        ref={dialog}
        onClick={(event: MouseEvent) => event.stopPropagation()}
      >
        <div class="sheet-head">
          <span class="sheet-title">{t("hud.utilityPanel.accessibilityLabel")}</span>
          <button class="sheet-close" type="button" onClick={onDismiss}>
            <span aria-hidden="true">✕</span>
            <span class="sr-only">{t("common.close")}</span>
          </button>
        </div>
        <GitSummarySection
          sessionId={sessionId}
          cwd={session?.cwd}
          summary={gitSummary}
          actions={actions}
          onRemoteDone={() => setRefreshTick((tick) => tick + 1)}
        />
        <div class="panel-tabs" role="tablist" onKeyDown={onTablistKeyDown}>
          {(["artifacts", "changes"] as WorkTab[]).map((option) => (
            <button
              key={option}
              id={`work-tab-${option}`}
              class={`panel-tab${tab === option ? " is-selected" : ""}`}
              type="button"
              role="tab"
              aria-selected={tab === option}
              aria-controls="work-tabpanel"
              tabIndex={tab === option ? 0 : -1}
              onClick={() => setTab(option)}
            >
              {t(option === "artifacts" ? "hud.utilityPanel.tab.artifacts" : "hud.utilityPanel.tab.changes")}
              {option === "changes" && tabCounts.uncommitted ? (
                <span class="panel-tab-counts">
                  <span class="sr-only">, {t("remote.room.work.git.uncommitted")}</span>
                  <MetricPair pair={tabCounts.uncommitted} />
                </span>
              ) : null}
            </button>
          ))}
        </div>
        <div class="sheet-body" id="work-tabpanel" role="tabpanel" aria-labelledby={`work-tab-${tab}`}>
          {tab === "artifacts" ? (
            <Artifacts session={session} actions={actions} />
          ) : (
            <Changes
              session={session}
              scope={scope}
              onScope={setScope}
              counts={tabCounts}
              diff={diff}
              error={diffError}
              commits={commits}
              commitHash={commitHash}
              onCommit={setCommitHash}
            />
          )}
        </div>
      </div>
    </div>
  );
}

interface GitRemoteFailure {
  action: GitRemoteAction;
  /** Nothing ran because the Mac was not reachable; the HUD's network advice would mislead. */
  offline: boolean;
}

function GitSummarySection({
  sessionId,
  cwd,
  summary,
  actions,
  onRemoteDone,
}: {
  sessionId: string;
  cwd?: string;
  summary: GitSummary | null;
  actions: RoomActions;
  onRemoteDone: () => void;
}): JSX.Element | null {
  const [running, setRunning] = useState<GitRemoteAction | null>(null);
  const [failure, setFailure] = useState<GitRemoteFailure | null>(null);
  const presentation = summary ? gitSummaryPresentation(summary) : undefined;
  const path = cwd?.trim();
  if (!presentation && !path) return null;

  // The Mac runs git in this room's folder (the gateway reads the folder from the session, never from the phone). Whatever
  // happened, the summary is asked again: when the end is not known it is the only thing that can tell.
  const run = (action: GitRemoteAction): void => {
    if (running) return;
    setRunning(action);
    setFailure(null);
    void actions.command({ type: "session.gitRemote", sessionId, action }).then((result) => {
      setRunning(null);
      const outcome = gitRemoteOutcome(result);
      if (outcome === "failed" || outcome === "macOffline") {
        setFailure({ action, offline: outcome === "macOffline" });
        actions.feedback?.("error");
      } else if (outcome === "succeeded") {
        actions.feedback?.("success");
      }
      onRemoteDone();
    });
  };

  return (
    <section class="work-git" aria-label={t("hud.context.details.accessibilityLabel")}>
      {presentation ? (
        <div class="work-git-row">
          <Branch size={14} class="work-git-icon" />
          {presentation.repositoryName ? <span class="work-git-repo">{presentation.repositoryName}</span> : null}
          {presentation.repositoryName && presentation.branchLabel ? (
            <span class="work-git-sep" aria-hidden="true">
              ·
            </span>
          ) : null}
          {presentation.branchLabel ? <span class="work-git-branch">{presentation.branchLabel}</span> : null}
          {presentation.ahead > 0 ? (
            <GitRemoteChip action="push" count={presentation.ahead} running={running} onRun={run} />
          ) : null}
          {presentation.behind > 0 ? (
            <GitRemoteChip action="pull" count={presentation.behind} running={running} onRun={run} />
          ) : null}
        </div>
      ) : null}
      {failure ? (
        <div class="work-git-failure" role="alert">
          {failure.offline ? (
            <>
              <strong>{t("remote.mac.offline.title")}</strong>
              <span>{t("remote.mac.offline.body")}</span>
            </>
          ) : (
            <>
              <strong>{t(failure.action === "push" ? "hud.gitRemote.push.failed.title" : "hud.gitRemote.pull.failed.title")}</strong>
              <span>{t("hud.gitRemote.failed.body")}</span>
            </>
          )}
        </div>
      ) : null}
      {presentation?.total ? (
        <div class="work-git-metrics">
          <span>{t(presentation.total.isBranch ? "remote.room.work.git.branchTotal" : "remote.room.work.git.uncommitted")}</span>
          <MetricPair pair={presentation.total.pair} />
          {presentation.uncommitted ? (
            <>
              <span class="work-git-sep" aria-hidden="true">
                ·
              </span>
              <span>{t("remote.room.work.git.uncommitted")}</span>
              <MetricPair pair={presentation.uncommitted} dim />
            </>
          ) : null}
        </div>
      ) : null}
      {path ? <WorkspacePath path={path} /> : null}
    </section>
  );
}

/** The `↑N` / `↓M` chip of the HUD's context line, as a button: one push or pull at a time, the others dimmed while it runs. */
function GitRemoteChip({
  action,
  count,
  running,
  onRun,
}: {
  action: GitRemoteAction;
  count: number;
  running: GitRemoteAction | null;
  onRun: (action: GitRemoteAction) => void;
}): JSX.Element {
  const isPush = action === "push";
  const isRunning = running === action;
  const label = isRunning
    ? t(isPush ? "hud.context.remote.push.running" : "hud.context.remote.pull.running")
    : t(isPush ? "hud.context.remote.push.help" : "hud.context.remote.pull.help", count);
  return (
    <button
      class={`work-git-position work-git-remote ${isPush ? "is-ahead" : "is-behind"}${isRunning ? " is-running" : ""}`}
      type="button"
      aria-label={label}
      title={label}
      aria-busy={isRunning}
      // The running chip keeps focus; the other one is out of play until it ends.
      disabled={running !== null && !isRunning}
      aria-disabled={isRunning || undefined}
      onClick={() => onRun(action)}
    >
      <span class="work-git-remote-text" aria-hidden="true">
        {isPush ? "↑" : "↓"}
        {count}
      </span>
      {isRunning ? <span class="work-git-spinner" aria-hidden="true" /> : null}
    </button>
  );
}

function MetricPair({ pair, dim = false }: { pair: GitMetricPair; dim?: boolean }): JSX.Element {
  return (
    <span class={`work-git-pair${dim ? " is-dim" : ""}`}>
      {pair.insertions ? <span class="work-git-add">{pair.insertions}</span> : null}
      {pair.deletions ? <span class="work-git-del">{pair.deletions}</span> : null}
    </span>
  );
}

/** A copy button that shows a check for a moment. Renders nothing where the browser has no clipboard. */
function CopyValueButton({
  value,
  label,
  copiedLabel,
  className,
  iconSize = 14,
}: {
  value: string;
  label: string;
  copiedLabel: string;
  className: string;
  iconSize?: number;
}): JSX.Element | null {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1_500);
    return () => clearTimeout(timer);
  }, [copied]);
  const clipboard = globalThis.navigator?.clipboard;
  if (!clipboard) return null;
  const text = copied ? copiedLabel : label;
  return (
    <button
      class={`${className}${copied ? " is-copied" : ""}`}
      type="button"
      aria-label={text}
      title={text}
      onClick={() => {
        void clipboard.writeText(value).then(
          () => setCopied(true),
          () => setCopied(false),
        );
      }}
    >
      {copied ? <Checkmark size={iconSize} /> : <DocOnDoc size={iconSize} />}
    </button>
  );
}

function WorkspacePath({ path }: { path: string }): JSX.Element {
  return (
    <div class="work-git-path">
      <Folder size={14} class="work-git-icon" />
      <span class="work-git-path-text">{compactWorkspacePath(path)}</span>
      <CopyValueButton
        value={path}
        label={t("hud.context.workspace.copy.help")}
        copiedLabel={t("hud.context.workspace.copy.copied")}
        className="work-git-copy"
      />
    </div>
  );
}

/**
 * What this Pickle produced. Files and links are told apart as on the Mac: the utility panel keeps the files, and the artifact
 * tray keeps the links and reports (`PickyArtifactTrayPresentation.trayArtifacts`), each link with a badge for where it points.
 */
function Artifacts({ session, actions }: { session?: PickyAgentSession; actions: RoomActions }): JSX.Element {
  const { files, links } = splitArtifacts(session?.artifacts ?? []);
  if (files.length === 0 && links.length === 0) return <div class="panel-empty">{t("hud.artifacts.empty")}</div>;
  const headed = files.length > 0 && links.length > 0;
  return (
    <div class="panel-list">
      {files.length > 0 ? <ArtifactSection heading={headed ? t("remote.room.work.artifacts.files") : undefined} artifacts={files} actions={actions} /> : null}
      {links.length > 0 ? <ArtifactSection heading={headed ? t("remote.room.work.artifacts.links") : undefined} artifacts={links} actions={actions} /> : null}
    </div>
  );
}

function ArtifactSection({
  heading,
  artifacts,
  actions,
}: {
  heading?: string;
  artifacts: PickyAgentSession["artifacts"];
  actions: RoomActions;
}): JSX.Element {
  return (
    <section class="artifact-section">
      {heading ? <h3 class="artifact-heading">{heading}</h3> : null}
      {artifacts.map((artifact) => {
        const action = artifactAction(artifact);
        const kind = artifact.kind === "file" ? null : linkBadgeKind(artifact);
        const copyValue = artifactCopyValue(artifact);
        const subtitle = artifact.url || artifact.path ? artifactSubtitle(artifact) : t("hud.artifactTray.missing");
        const open = (): void => {
          if (action.kind === "url") actions.openExternal(action.url);
          else if (action.kind === "path") actions.openFile(action.path);
        };
        return (
          <div class="panel-row artifact-row" key={artifact.id}>
            <button class="artifact-open" type="button" onClick={open} disabled={action.kind === "none"}>
              <span class="panel-row-text">
                <span class="panel-row-title">{artifactTitle(artifact)}</span>
                <span class="artifact-meta">
                  {kind ? <span class="artifact-badge">{linkBadgeLabel(artifact, kind)}</span> : null}
                  <span class="panel-row-detail">{subtitle}</span>
                </span>
              </span>
            </button>
            {copyValue ? (
              <CopyValueButton
                value={copyValue}
                label={t(artifact.kind === "file" ? "hud.artifacts.action.copyPath" : "hud.artifactTray.copy")}
                copiedLabel={t("hud.artifactTray.copied")}
                className="artifact-copy"
                iconSize={16}
              />
            ) : null}
          </div>
        );
      })}
    </section>
  );
}

const SCOPE_LABELS: Record<ChangesScope, string> = {
  uncommitted: "remote.room.work.git.uncommitted",
  branch: "remote.room.work.git.branchTotal",
  commit: "remote.room.work.scope.commit",
};

const SCOPES: readonly ChangesScope[] = ["uncommitted", "branch", "commit"];

function Changes({
  session,
  scope,
  onScope,
  counts,
  diff,
  error,
  commits,
  commitHash,
  onCommit,
}: {
  session?: PickyAgentSession;
  scope: ChangesScope;
  onScope: (scope: ChangesScope) => void;
  counts: ChangesTabCounts;
  diff: DiffResult | null;
  error: string | null;
  commits: CommitsResult | null;
  commitHash: string | null;
  onCommit: (hash: string) => void;
}): JSX.Element {
  const changed = session?.changedFiles ?? [];
  const files = diff?.kind === "files" ? diff.files : [];
  const isCommit = scope === "commit";
  // The commit scope has nothing to show until the list has rows to pick from.
  const hasCommits = commits?.kind === "commits" && commits.commits.length > 0;
  const showDiff = !isCommit || (hasCommits && commitHash !== null);
  return (
    <div class="panel-list">
      {/* The Mac review window's working scopes and its commit timeline: a segmented choice that refetches, not a tab set with panels of its own. */}
      <div class="panel-tabs" role="group">
        {SCOPES.map((option) => (
          <button
            key={option}
            class={`panel-tab${scope === option ? " is-selected" : ""}`}
            type="button"
            aria-pressed={scope === option}
            onClick={() => onScope(option)}
          >
            {t(SCOPE_LABELS[option])}
            {option !== "commit" && counts[option] ? (
              <span class="panel-tab-counts">
                <MetricPair pair={counts[option]} />
              </span>
            ) : null}
          </button>
        ))}
      </div>
      {isCommit ? <CommitList commits={commits} selected={commitHash} onSelect={onCommit} /> : null}
      {showDiff && error ? <div class="panel-empty">{error}</div> : null}
      {showDiff && !error && diff === null ? <div class="panel-empty">{t("hud.changes.loading")}</div> : null}
      {showDiff && diff?.kind === "notGitRepository" ? <div class="panel-empty">{t("hud.changes.notGitRepository")}</div> : null}
      {showDiff && diff?.kind === "noBranchBase" ? <div class="panel-empty">{t("hud.review.scope.branch.unavailable")}</div> : null}
      {showDiff && diff?.kind === "tooLarge" ? <div class="panel-empty">{t("remote.room.changes.tooLarge")}</div> : null}
      {showDiff && diff?.kind === "failed" ? <div class="panel-empty">{t("remote.room.changes.failed")}</div> : null}
      {showDiff && diff?.kind === "files" && files.length === 0 ? (
        isCommit ? (
          <div class="panel-empty">{t("hud.review.empty.commit")}</div>
        ) : changed.length > 0 ? (
          changed.map((file) => (
            <div class="panel-row" key={file.path}>
              <span class="panel-row-text">
                <span class="panel-row-title">{file.path}</span>
                {file.summary ? <span class="panel-row-detail">{file.summary}</span> : null}
              </span>
              <span class="panel-badge">{file.status}</span>
            </div>
          ))
        ) : (
          <div class="panel-empty">{t("hud.changes.empty")}</div>
        )
      ) : null}
      {showDiff && files.map((file) => <DiffFileView key={file.path} file={file} />)}
      {showDiff && diff?.kind === "files" && diff.filesTruncated ? <div class="panel-empty">{t("hud.changes.filesTruncated")}</div> : null}
    </div>
  );
}

/** The commits to pick one from, newest first (the review window's timeline). A commit already on the base branch is dimmed and said so. */
function CommitList({
  commits,
  selected,
  onSelect,
}: {
  commits: CommitsResult | null;
  selected: string | null;
  onSelect: (hash: string) => void;
}): JSX.Element {
  if (commits === null) return <div class="panel-empty">{t("hud.changes.loading")}</div>;
  if (commits.kind === "notGitRepository") return <div class="panel-empty">{t("hud.changes.notGitRepository")}</div>;
  if (commits.kind === "failed") return <div class="panel-empty">{t("remote.room.changes.failed")}</div>;
  if (commits.commits.length === 0) return <div class="panel-empty">{t("remote.room.work.commits.empty")}</div>;
  const now = Date.now();
  return (
    <div class="commit-list" role="group" aria-label={t("hud.review.timeline.accessibilityLabel")}>
      {commits.commits.map((commit) => (
        <CommitRow key={commit.hash} commit={commit} selected={commit.hash === selected} now={now} onSelect={onSelect} />
      ))}
    </div>
  );
}

function CommitRow({
  commit,
  selected,
  now,
  onSelect,
}: {
  commit: DiffCommit;
  selected: boolean;
  now: number;
  onSelect: (hash: string) => void;
}): JSX.Element {
  const meta = [commit.shortHash, commit.author, commit.date > 0 ? dateDividerTitle(commit.date, now, locale()) : ""].filter((part) => part !== "");
  return (
    <button
      class={`commit-row${selected ? " is-selected" : ""}${commit.isInBase ? " is-base" : ""}`}
      type="button"
      aria-pressed={selected}
      onClick={() => onSelect(commit.hash)}
    >
      <span class="panel-row-text">
        <span class="panel-row-title">{commit.subject || commit.shortHash}</span>
        <span class="panel-row-detail">{meta.join(" · ")}</span>
        {commit.isInBase ? <span class="commit-base-note">{t("remote.room.work.commits.inBase")}</span> : null}
      </span>
      <MetricPair pair={{ ...(commit.additions ? { insertions: `+${commit.additions}` } : {}), ...(commit.deletions ? { deletions: `-${commit.deletions}` } : {}) }} />
    </button>
  );
}

/** One file: its row, then each hunk as its header line followed by its lines. A binary or unreadable file has no lines to show. */
function DiffFileView({ file }: { file: DiffFile }): JSX.Element {
  return (
    <div>
      <div class="panel-row">
        <span class="panel-row-text">
          <span class="panel-row-title">{file.path}</span>
          <span class="panel-row-detail">
            {file.previousPath ? `${file.previousPath} → ` : ""}
            {changeCounts(file.additions, file.deletions)}
          </span>
        </span>
        <span class="panel-badge">{diffStatusLetter(file.status)}</span>
      </div>
      {file.isBinary ? <div class="panel-empty">{t("hud.review.file.binary")}</div> : null}
      {file.isUnreadable ? <div class="panel-empty">{t("hud.review.file.unreadable")}</div> : null}
      {file.hunks.length > 0 ? (
        <pre class="diff">
          {file.hunks.flatMap((hunk, hunkIndex) => [
            <span class="diff-line is-meta" key={`${hunkIndex}-header`}>
              {hunk.header}
            </span>,
            ...hunk.lines.map((line, index) => (
              <span class={`diff-line is-${diffLineKind(line)}`} key={`${hunkIndex}-${index}`}>
                {line === "" ? " " : line}
              </span>
            )),
          ])}
        </pre>
      ) : null}
      {file.isTruncated ? <div class="panel-empty">{t("hud.changes.diffTruncated")}</div> : null}
    </div>
  );
}
