/**
 * The line under the card's header and the details it opens: folder, repository, changes, pull request and links
 * (Picky/HUD/Conversation/PickyConversationContextLineView.swift). The room draws it in place of its own line, which opens a phone's
 * panel; what belongs in a window of its own (the review) is asked of the shell, and the room's panel stands in where there is none.
 */
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { PickyArtifact } from "@src/protocol";
import { ArtifactList } from "@ui/hud-panels/components/Lists";
import { homeRelative, fileName, type PathPlace } from "@ui/hud-panels/model/paths";
import { Icon } from "@ui/icon/Icon";
import { Mark, type MarkName } from "@ui/icon/Mark";
import { t } from "@ui/i18n";
import { contextLine } from "@ui/room/policy/context-line";
import { gitSummaryPresentation, type GitMetricPair } from "@ui/room/policy/git-summary";
import type { CommandFailure, SessionStatus } from "../../../client-core/src/page/protocol";
import type { Anchor } from "../dock/model";
import { Layer } from "../hud/Popups";
import type { PageSource } from "../page/source";
import type { CardFiles } from "./files";
import { useGit, type Git } from "./git";
import { linkBadges, trayArtifacts, type LinkBadge } from "./links";
import { PullRequestChip } from "./github/PullRequestChip";
import { PullRequestPopover } from "./github/PullRequestPopover";
import { allowsLink, chipOf, pullRequestId, stateWord, type Chip } from "./github/presentation";
import type { PullRequest } from "./github/pull-request";

export interface ContextLineProps {
  source: PageSource;
  sessionId: string;
  cwd: string | undefined;
  status: SessionStatus | undefined;
  updatedAt: string | undefined;
  artifacts: readonly PickyArtifact[];
  pull: PullRequest | undefined;
  /** What the user unlinked from this Pickle. */
  unlinked: ReadonlyArray<{ repo: string; number: number; url: string; title?: string | undefined }>;
  files: CardFiles;
  place: PathPlace;
  now: number;
  locale: string;
  openUrl(url: string): void;
  copyText(text: string): void;
  /** Of what is not committed, of the whole branch, or of whatever has changes. */
  openReview(show?: "uncommitted" | "branch"): void;
  openIntegrations(styleId?: string): void;
  onUnlinked(repo: string, number: number): void;
  onUnopened(path: string, failure: CommandFailure): void;
  /** Push or pull ended with an error. */
  onRemoteFailed(action: "push" | "pull"): void;
}

const COPIED_MS = 1_200;
const LOGOS: Readonly<Partial<Record<LinkBadge["kind"], MarkName>>> = {
  github: "github-logo", slack: "slack-logo", notion: "notion-logo", jira: "jira-logo", sentry: "sentry-logo", linear: "linear-logo", figma: "figma-logo",
  googleDocs: "google-docs-logo", googleSheets: "google-sheets-logo", googleSlides: "google-slides-logo", googleDrive: "google-drive-logo",
};

type Open = { kind: "details" | "pullRequest" | "tray"; at: Anchor };

export function ContextLine(props: ContextLineProps): JSX.Element | null {
  const { source, sessionId, cwd, artifacts, pull, unlinked, now, locale, openUrl } = props;
  const links = trayArtifacts(artifacts);
  const git = useGit(source, cwd, { status: props.status, updatedAt: props.updatedAt, links: links.flatMap(({ url }) => (url ? [url] : [])) });
  const [open, setOpen] = useState<Open | undefined>(undefined);
  const [running, setRunning] = useState<"push" | "pull" | undefined>(undefined);
  const line = contextLine(git.state?.summary ?? null, cwd);
  // The pull request can leave the Pickle while its popover is up.
  const isGone = pull === undefined;
  useEffect(() => { if (isGone) setOpen((held) => (held?.kind === "pullRequest" ? undefined : held)); }, [isGone]);
  const isPopoverOpen = open?.kind === "pullRequest";
  const latest = useRef(pull);
  latest.current = pull;
  useEffect(() => {
    if (!isPopoverOpen) return;
    latest.current?.opened();
    return () => latest.current?.closed();
  }, [isPopoverOpen]);
  if (!cwd && links.length === 0) return null;

  const isRepository = git.state?.summary?.isGitRepo === true;
  const workspace = isRepository ? line?.workspace : cwd && fileName(cwd, props.place);
  const summary = [workspace, line?.branch].filter(Boolean).join(" - ") || t("hud.context.section.links");
  const counts = [line?.uncommitted?.insertions, line?.uncommitted?.deletions].filter((part) => part !== undefined);
  const lines = git.state?.summary ? git.state.summary.uncommitted.insertions + git.state.summary.uncommitted.deletions : 0;
  const changesHelp = lines === 1 ? t("hud.context.diff.open.help.one", lines) : t("hud.context.diff.open.help.other", lines);
  const looked = git.pullRequest;
  const branchPull = !pull && looked && !unlinked.some((held) => pullRequestId(held) === pullRequestId({ repo: repositoryOf(looked.url), number: looked.number })) ? looked : undefined;
  const chip = pull ? chipOf(pull.summary, { watching: pull.inputs.watching, unread: pull.session.unread }) : undefined;
  const toggle = (kind: Open["kind"]) => (event: MouseEvent): void => {
    const at = (event.currentTarget as HTMLElement).getBoundingClientRect();
    setOpen(open?.kind === kind ? undefined : { kind, at });
  };
  const close = (): void => setOpen(undefined);

  const remote = async (action: "push" | "pull"): Promise<void> => {
    if (running || !cwd) return;
    setRunning(action);
    const outcome = await source.command("repository.remote", { cwd, action });
    setRunning(undefined);
    git.refresh();
    // Without an answer git may well have finished: only the new counts can tell.
    if (outcome.ok ? outcome.value.exitCode !== 0 : !isUnknownEnd(outcome.error)) props.onRemoteFailed(action);
    else if (action === "push" && outcome.ok) void source.command("github.refresh", { sessionId });
  };
  const remoteButton = (action: "push" | "pull", count: number): JSX.Element => {
    const label = running === action ? (action === "push" ? t("hud.context.remote.push.running") : t("hud.context.remote.pull.running")) : action === "push" ? t("hud.context.remote.push.help", count) : t("hud.context.remote.pull.help", count);
    return (
      <button type="button" class={`cx-remote is-${action}${running === action ? " is-running" : ""}`} disabled={running !== undefined} title={label} aria-label={label} onClick={() => void remote(action)}>
        <span>{action === "push" ? "\u2191" : "\u2193"}{count}</span>{running === action ? <i class="gh-spinner" /> : null}
      </button>
    );
  };

  return (
    <div class="cx-line">
      <button type="button" class="cx-summary" title={`${summary}\n${t("hud.context.details.help")}`} aria-label={t("hud.context.details.accessibilityLabel")} aria-description={summary} aria-haspopup="dialog" aria-expanded={open?.kind === "details"} onClick={toggle("details")}>
        {isRepository ? null : <Icon name={cwd ? "folder" : "link"} size={11} />}
        {isRepository && line?.workspace && line.branch ? <><span class="cx-folder">{line.workspace}</span><span class="cx-dash">-</span><span class="cx-branch">{line.branch}</span></> : <span class="cx-folder">{summary}</span>}
      </button>
      {counts.length > 0 ? <button type="button" class="cx-counts" title={changesHelp} aria-label={t("hud.context.summary.uncommitted.accessibilityValue", t("hud.context.section.git"), counts.join(" "))} onClick={() => props.openReview("uncommitted")}><Pair pair={line!.uncommitted!} /></button> : null}
      {counts.length > 0 && line && (line.ahead > 0 || line.behind > 0) ? <span class="cx-divider" /> : null}
      {line && line.ahead > 0 ? remoteButton("push", line.ahead) : null}
      {line && line.behind > 0 ? remoteButton("pull", line.behind) : null}
      {chip ? <button type="button" class="cx-pull" title={chip.label} aria-label={chip.label} aria-description={t("hud.github.pr.chip.hint")} aria-haspopup="dialog" aria-expanded={isPopoverOpen} onClick={toggle("pullRequest")}><PullRequestChip chip={chip} /></button>
        : branchPull ? <BranchPull pull={branchPull} openUrl={openUrl} /> : null}
      {cwd ? <button type="button" class="cx-icon" title={t("hud.context.review.help")} aria-label={t("hud.context.review.help")} aria-description={t("hud.context.review.accessibilityHint")} onClick={() => props.openReview()}><Icon name="doc.text.magnifyingglass" size={12} /></button> : null}
      <button type="button" class={`cx-icon cx-chevron${open?.kind === "details" ? " is-open" : ""}`} tabIndex={-1} aria-hidden="true" aria-haspopup="dialog" aria-expanded={open?.kind === "details"} title={t("hud.context.details.help")} onClick={toggle("details")}><Icon name="chevron.down" size={10.5} /></button>

      {open?.kind === "details" ? (
        <Layer at={open.at} side="top" role="dialog" label={t("hud.context.details.accessibilityLabel")} class="cx-layer" onClose={close}>
          <Details {...props} git={git} links={links} chip={chip ? <PullRequestLink chip={chip} url={pull!.summary.url} title={pull!.summary.title} openUrl={openUrl} /> : branchPull ? <BranchPull pull={branchPull} openUrl={openUrl} /> : null}
            shown={[...(pull ? [pull.summary.url] : branchPull ? [branchPull.url] : []), ...unlinked.map(({ url }) => url)]} review={(show) => { close(); props.openReview(show); }} />
        </Layer>
      ) : null}
      {isPopoverOpen && pull ? (
        <Layer at={open.at} side="top" role="dialog" label={chip!.label} class="gh-layer" onClose={close}>
          <PullRequestPopover pull={pull} now={now} locale={locale} openUrl={openUrl} showConversation={close} openIntegrations={(styleId) => { close(); props.openIntegrations(styleId); }} unlink={() => { close(); props.onUnlinked(pull.summary.repo, pull.summary.number); }} />
        </Layer>
      ) : null}
    </div>
  );
}

/** The Host's worker died under it, or nobody answered: git may have been past the point of no return (`runRemote`). */
const isUnknownEnd = ({ uncertain, code }: CommandFailure): boolean => uncertain || code === "repositoryUnavailable";

const repositoryOf = (url: string): string => (URL.canParse(url) ? new URL(url).pathname.split("/").filter(Boolean).slice(0, 2).join("/") : "");

function Pair({ pair }: { pair: GitMetricPair }): JSX.Element {
  return <>{pair.insertions ? <span class="cx-added">{pair.insertions}</span> : null}{pair.deletions ? <span class="cx-removed">{pair.deletions}</span> : null}</>;
}

function PullRequestLink({ chip, url, title, openUrl }: { chip: Chip; url: string; title: string; openUrl: (url: string) => void }): JSX.Element {
  const help = t("hud.context.pr.open.help", String(chip.number), title, stateWord(chip.state));
  // Only what the branch says of it: the reviews and CI are on the line above.
  const plain: Chip = { ...chip, review: "none", unresolved: 0, ci: "none", isUnread: false };
  return <button type="button" class="cx-pull" title={help} aria-label={help} onClick={() => { if (allowsLink(url)) openUrl(url); }}><PullRequestChip chip={plain} /></button>;
}

const BranchPull = ({ pull, openUrl }: { pull: NonNullable<Git["pullRequest"]>; openUrl: (url: string) => void }): JSX.Element => (
  <PullRequestLink chip={{ number: pull.number, state: pull.state, ...(pull.state === "open" ? {} : { word: stateWord(pull.state) }), review: "none", unresolved: 0, ci: "none", isUnread: false, label: "" }} url={pull.url} title={pull.title} openUrl={openUrl} />
);

/* Details --------------------------------------------------------------------------------------------------------------------- */

interface DetailsProps extends ContextLineProps { git: Git; links: PickyArtifact[]; chip: JSX.Element | null; shown: string[]; review: (show: "uncommitted" | "branch") => void }

function Details({ source, sessionId, cwd, git, artifacts, links, chip, shown, unlinked, files, place, openUrl, copyText, onUnopened, review }: DetailsProps): JSX.Element {
  const [isCopied, setCopied] = useState(false);
  const [tray, setTray] = useState<Anchor | undefined>(undefined);
  /** Paths of reports that are not there any more, looked up when the tray opens. */
  const [missing, setMissing] = useState<ReadonlySet<string> | undefined>(undefined);
  useEffect(() => {
    if (!isCopied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [isCopied]);
  const summary = git.state?.summary;
  const metrics = summary ? gitSummaryPresentation(summary) : undefined;
  const badges = linkBadges(artifacts, shown);
  const openTray = async (at: Anchor): Promise<void> => {
    const paths = links.flatMap(({ url, path }) => (url || !path ? [] : [path]));
    const found = await Promise.all(paths.map(async (path) => (await files.describe(path)) !== undefined));
    setMissing(new Set(paths.filter((_, index) => !found[index])));
    setTray(at);
  };
  const webUrl = git.state?.webUrl;
  const repository = <><Icon name="chevron.left.forwardslash.chevron.right" size={11.5} /><span>{metrics?.repositoryName}</span></>;
  const totalLines = summary?.branch ? summary.branch.insertions + summary.branch.deletions : (summary?.uncommitted.insertions ?? 0) + (summary?.uncommitted.deletions ?? 0);
  const label = metrics?.uncommitted ? t("hud.context.diff.branch.uncommitted.accessibilityLabel", totalLines, summary!.uncommitted.insertions + summary!.uncommitted.deletions) : t("hud.context.diff.branch.accessibilityLabel", totalLines);
  return (
    <div class="cx-details">
      {cwd ? (
        <>
          <h3>{t("hud.context.section.workspace")}</h3>
          <div class="cx-row">
            <button type="button" class="cx-cwd" title={t("hud.context.workspace.open.help")} onClick={() => void files.reveal(cwd).then((result) => { if (!result.ok) onUnopened(cwd, result.error); })}><Icon name="folder" size={11.5} /><span>{homeRelative(cwd, place)}</span></button>
            <button type="button" class={`cx-icon cx-copy${isCopied ? " is-copied" : ""}`} title={isCopied ? t("hud.context.workspace.copy.copied") : t("hud.context.workspace.copy.help")} aria-label={isCopied ? t("hud.context.workspace.copy.copied") : t("hud.context.workspace.copy.help")} onClick={() => { copyText(cwd); setCopied(true); }}><Icon name={isCopied ? "checkmark" : "doc.on.doc"} size={11} /></button>
          </div>
        </>
      ) : null}
      {metrics ? (
        <>
          <h3>{t("hud.context.section.git")}</h3>
          <div class="cx-row is-git">
            {webUrl ? <button type="button" class="cx-repository" title={t("hud.context.link.open.help", webUrl)} onClick={() => openUrl(webUrl)}>{repository}</button> : <span class="cx-repository">{repository}</span>}
            {metrics.branchLabel ? <><i class="cx-dot" /><button type="button" class="cx-branch-label" title={t("hud.context.branch.open.help", summary?.branchName ?? "")} onClick={() => review("branch")}>{metrics.branchLabel}</button></> : null}
            {metrics.total ? <span class="cx-metrics" role="img" aria-label={label}><Pair pair={metrics.total.pair} />{metrics.uncommitted ? <span class="cx-uncommitted">(<Pair pair={metrics.uncommitted} />)</span> : null}</span> : null}
          </div>
        </>
      ) : null}
      {links.length > 0 || chip || unlinked.length > 0 ? (
        <>
          <h3>{t("hud.context.section.links")}</h3>
          <div class="cx-row is-links">
            {links.length > 0 ? <button type="button" class="cx-badge cx-tray" title={t("hud.artifactTray.help", links.length)} aria-label={t("hud.artifactTray.accessibilityLabel", links.length)} aria-haspopup="dialog" aria-expanded={tray !== undefined} onClick={(event) => (tray ? setTray(undefined) : void openTray(event.currentTarget.getBoundingClientRect()))}><Icon name="tray.full" size={9.5} />{links.length}</button> : null}
            {chip}
            {badges.map((badge) => <button key={badge.id} type="button" class={`cx-badge${badge.text ? "" : " is-bare"}`} data-kind={badge.kind} title={t("hud.context.link.open.help", badge.title)} aria-label={t("hud.context.link.open.help", badge.title)} onClick={() => openUrl(badge.url)}>{LOGOS[badge.kind] ? <Mark name={LOGOS[badge.kind]!} size={11} /> : <SiteIcon source={source} url={badge.url} size={11} />}{badge.text}</button>)}
          </div>
          {unlinked.map((held) => <Unlinked key={pullRequestId(held)} source={source} sessionId={sessionId} pull={held} openUrl={openUrl} />)}
        </>
      ) : null}
      {tray ? (
        <Layer at={tray} side="top" role="dialog" label={t("hud.artifactTray.title")} class="cx-tray-layer" onClose={() => setTray(undefined)}>
          <ArtifactList kind="links" artifacts={artifacts} place={place} exists={(path) => !missing?.has(path)} siteIcon={(url, size) => <SiteIcon source={source} url={url} size={size} />} actions={{ copyText, openUrl, revealFile: async (path) => (await files.reveal(path)).ok }} />
        </Layer>
      ) : null}
    </div>
  );
}

/** The link symbol until the site's own icon is here, and for good where it has none. */
function SiteIcon({ source, url, size }: { source: PageSource; url: string; size: number }): JSX.Element {
  const [icon, setIcon] = useState<string | undefined>(undefined);
  useEffect(() => {
    let isOver = false;
    void source.command("link.icon", { url }).then((outcome) => { if (!isOver && outcome.ok && outcome.value?.icon) setIcon(outcome.value.icon); });
    return () => { isOver = true; };
  }, [url]);
  return icon === undefined ? <Icon name="link" size={size * 0.86} /> : <img class="cx-site" src={icon} alt="" width={size} height={size} onError={() => setIcon(undefined)} />;
}

function Unlinked({ source, sessionId, pull, openUrl }: { source: PageSource; sessionId: string; pull: ContextLineProps["unlinked"][number]; openUrl: (url: string) => void }): JSX.Element {
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const relink = async (): Promise<void> => {
    setFailure(undefined);
    const outcome = await source.command("github.relink", { sessionId, repo: pull.repo, number: pull.number });
    if (!outcome.ok) setFailure([t("hud.github.pr.relink.failed"), outcome.error.message.trim()].filter(Boolean).join(" "));
  };
  return (
    <div class="cx-unlinked">
      <div class="cx-row">
        <button type="button" class="cx-unlinked-title" onClick={() => { if (allowsLink(pull.url)) openUrl(pull.url); }}><Mark name="github-logo" size={11} /><span>#{pull.number}{pull.title ? ` ${pull.title}` : ""}</span></button>
        <button type="button" class="gh-link" aria-label={t("hud.github.pr.relink.accessibility", String(pull.number))} onClick={() => void relink()}>{t("hud.github.pr.relink")}</button>
      </div>
      {failure ? <p class="cx-failure" role="alert">{failure}</p> : null}
    </div>
  );
}

