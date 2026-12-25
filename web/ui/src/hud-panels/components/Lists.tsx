/**
 * Lists beside the conversation: what a Pickle saved or linked (Picky/HUD/Conversation/PickyArtifactTrayView.swift over the rows of
 * Picky/HUD/Artifacts/) and the archived Pickles (PickyHUDArchivedSessionsListView.swift), with the questions archiving asks.
 */
import type { PickyArtifact } from "@src/protocol";
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../../icon/Icon";
import { Mark, type MarkName } from "../../icon/Mark";
import { artifactTitle, displayUrl, linkBadgeKind, linkBadgeReference, type LinkBadgeKind } from "../../room/policy/artifact-links";
import { t } from "../copy";
import { CONFIRM_DELETE_MS, type ArchiveError, type ArchiveMode } from "../model/archive";
import { fileArtifacts, fileRow, type FileAvailability } from "../model/artifacts";
import { homeRelative, type PathPlace } from "../model/paths";
import { panelStyle } from "../pending-tokens";
import { AlertDialog, classes, MiddleText, useCopy, type PanelActions } from "./parts";

/* Artifacts -------------------------------------------------------------------------------------------------------------------- */

const LOGOS: Readonly<Record<Exclude<LinkBadgeKind, "generic">, MarkName>> = {
  github: "github-logo", slack: "slack-logo", notion: "notion-logo", jira: "jira-logo", sentry: "sentry-logo", linear: "linear-logo", figma: "figma-logo",
  googleDocs: "google-docs-logo", googleSheets: "google-sheets-logo", googleSlides: "google-slides-logo", googleDrive: "google-drive-logo",
};

export interface ArtifactListProps {
  /** `files`: what the Pickle saved, newest first. `links`: its links and reports, in the Host's order. */
  kind: "files" | "links";
  artifacts: readonly PickyArtifact[];
  place: PathPlace;
  /** Whether a file is still there; the page looks before it shows the list. */
  exists(path: string): boolean;
  /** The icon of a site without a logo here, in place of the link symbol; it shows the symbol itself until there is one. */
  siteIcon?: (url: string, size: number) => ComponentChildren;
  actions: Pick<PanelActions, "copyText" | "openUrl" | "revealFile">;
}

export function ArtifactList({ kind, artifacts, place, exists, siteIcon, actions }: ArtifactListProps): JSX.Element {
  const shown = kind === "files" ? fileArtifacts(artifacts) : artifacts.filter((artifact) => artifact.kind !== "file");
  return (
    <section class="pn pn-tray" style={panelStyle} aria-label={kind === "files" ? t("hud.artifacts.accessibilityLabel") : t("hud.artifactTray.title")}>
      <h2>{t("hud.artifactTray.title")}</h2>
      {shown.length === 0 ? <p class="pn-tray-empty">{t("hud.artifacts.empty")}</p> : <ul class="pn-tray-list">{shown.map((artifact) => <ArtifactRow key={artifact.id} artifact={artifact} place={place} exists={exists} {...(siteIcon ? { siteIcon } : {})} actions={actions} />)}</ul>}
    </section>
  );
}

function ArtifactRow({ artifact, place, exists, siteIcon, actions }: Omit<ArtifactListProps, "kind" | "artifacts"> & { artifact: PickyArtifact }): JSX.Element {
  const [isCopied, copy] = useCopy(actions.copyText);
  const badge = linkBadgeKind(artifact);
  const file = artifact.url ? undefined : fileRow(artifact, place, exists);
  const state: FileAvailability = file?.availability ?? "available";
  const where = artifact.url ? displayUrl(artifact.url) : file?.path ? homeRelative(file.path, place) : artifact.kind;
  const subtitle = state === "missing" ? t("hud.artifactTray.missingSubtitle", where) : where;
  const reference = badge === null ? undefined : linkBadgeReference(artifact, badge);
  const value = artifact.url ?? artifact.path;
  const open = (): void => { if (artifact.url) actions.openUrl(artifact.url); else if (file?.path) void actions.revealFile(file.path); };
  return (
    <li class="pn-artifact" data-state={state}>
      <button type="button" class="pn-artifact-open" disabled={state !== "available"} title={artifact.url ? t("hud.artifactTray.openURL") : state === "missing" ? t("hud.artifactTray.missing") : t("hud.artifactTray.revealPath")} onClick={open}>
        <span class="pn-artifact-icon">{badge === "generic" && siteIcon && artifact.url ? siteIcon(artifact.url, 15) : badge === null || badge === "generic" ? <Icon name={badge === "generic" ? "link" : artifact.path === undefined ? "doc.text" : "doc"} size={15} /> : <Mark name={LOGOS[badge]} size={15} />}</span>
        <span class="pn-artifact-text">
          <span class="pn-artifact-title"><MiddleText text={artifactTitle(artifact)} />{reference === undefined || artifactTitle(artifact).includes(reference) ? null : <span class="pn-artifact-reference">{reference}</span>}</span>
          {artifact.url ? <span class="pn-artifact-where">{subtitle}</span> : <MiddleText class="pn-artifact-where" text={subtitle} />}
        </span>
      </button>
      {value === undefined ? null : <button type="button" class={classes("pn-artifact-copy", isCopied && "is-copied")} title={isCopied ? t("hud.artifactTray.copied") : t("hud.artifactTray.copy")} aria-label={isCopied ? t("hud.artifactTray.copied") : t("hud.artifactTray.copy")} onClick={() => copy(value)}><Icon name={isCopied ? "checkmark" : "doc.on.doc"} size={13} /></button>}
    </li>
  );
}

/* Archived Pickles ------------------------------------------------------------------------------------------------------------- */

export interface ArchivedPickle { id: string; title: string; cwd?: string }

export interface ArchivedListProps {
  /** In the Host's order: archived last, first. Undefined until the first page came. */
  rows: readonly ArchivedPickle[] | undefined;
  count: number;
  place: PathPlace;
  /** False inside the Hub's settings, whose row has the title. */
  showsHeader?: boolean;
  /** The next page is asked for near the end of the list. */
  onMore?: (() => void) | undefined;
  /** Each answers with the reason it failed, or undefined. */
  onRestore(id: string): Promise<string | undefined>;
  onDelete(id: string): Promise<string | undefined>;
  onDeleteAll(): Promise<string | undefined>;
}

export function ArchivedList({ rows, count, place, showsHeader = true, onMore, onRestore, onDelete, onDeleteAll }: ArchivedListProps): JSX.Element {
  const [armed, setArmed] = useState<string | undefined>(undefined);
  const [asksForAll, setAsksForAll] = useState(false);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (armed === undefined) return;
    const timer = setTimeout(() => setArmed(undefined), CONFIRM_DELETE_MS);
    return () => clearTimeout(timer);
  }, [armed]);
  // A row that left takes its half-made decision along.
  useEffect(() => { if (armed !== undefined && !rows?.some((row) => row.id === armed)) setArmed(undefined); }, [rows]);

  const run = async (work: Promise<string | undefined>, words: (reason: string) => string): Promise<void> => {
    setFailure(undefined);
    const reason = await work;
    if (reason !== undefined) setFailure(words(reason));
  };
  /** The row goes away with its buttons: the keyboard stays in the list. */
  const leave = (index: number): void => { requestAnimationFrame(() => { if (document.activeElement === document.body) (list.current?.children[Math.min(index, list.current.children.length - 1)]?.querySelector("button") as HTMLElement | null)?.focus(); }); };
  const failed = (reason: string): string => t("hud.archivedList.deleteFailed", reason);
  const remove = async (id: string, index: number): Promise<void> => {
    if (armed !== id) return setArmed(id);
    setArmed(undefined);
    await run(onDelete(id), failed);
    leave(index);
  };
  return (
    <section class="pn pn-archived" style={panelStyle} aria-label={t("hud.archivedList.title")}>
      {showsHeader ? (
        <header>
          <h2>{t("hud.archivedList.title")}</h2>
          {count > 0 ? <><span class="pn-archived-count">{count}</span><span class="pn-spacer" /><button type="button" class="pn-archived-all" aria-label={t("hud.archive.deleteAll.accessibility")} onClick={() => { setArmed(undefined); setAsksForAll(true); }}>{t("hud.archivedList.deleteAll")}</button></> : null}
        </header>
      ) : null}
      {failure === undefined ? null : <p class="pn-archived-failure" role="alert">{failure}</p>}
      {rows?.length === 0 ? <p class="pn-archived-empty">{t("hud.archivedList.empty")}</p> : null}
      {rows && rows.length > 0 ? (
        <ul ref={list} onScroll={({ currentTarget: node }) => { if (onMore && node.scrollTop + node.clientHeight > node.scrollHeight - 80) onMore(); }}>
          {rows.map((row, index) => (
            <li key={row.id} onClick={(event) => { if (armed !== row.id && !(event.target as Element).closest("button")) setArmed(undefined); }}>
              <span class="pn-archived-title" title={row.title}>{row.title}</span>
              {row.cwd?.trim() ? <MiddleText class="pn-archived-folder" text={homeRelative(row.cwd.trim(), place)} /> : null}
              <span class="pn-archived-buttons">
                <button type="button" aria-label={t("hud.archive.restore.accessibility")} onClick={() => { setArmed(undefined); void run(onRestore(row.id), (reason) => reason).then(() => leave(index)); }}>{t("hud.archivedList.restore")}</button>
                <button type="button" data-armed={armed === row.id || undefined} title={t("hud.archive.delete.accessibility")} aria-label={armed === row.id ? t("hud.archive.confirmDelete.accessibility") : t("hud.archive.delete.accessibility")} onClick={() => void remove(row.id, index)}>{armed === row.id ? t("hud.archivedList.confirmDelete") : t("hud.archivedList.delete")}</button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {asksForAll ? (
        <AlertDialog title={t("hud.archivedList.confirmDeleteAllTitle", count)} message={t("hud.archivedList.confirmDeleteAllMessage")} onCancel={() => setAsksForAll(false)} buttons={[
          { title: t("hud.archivedList.confirmDeleteAllCancel"), perform: () => setAsksForAll(false) },
          { title: t("hud.archivedList.confirmDeleteAllConfirm"), role: "destructive", perform: () => { setAsksForAll(false); void run(onDeleteAll(), failed); } },
        ]} />
      ) : null}
    </section>
  );
}

/** The question or the error of an `ArchiveQueue`, one at a time. */
export function ArchiveDialogs({ choice, error, onChoose, onCancel, onDismissError, copyText }: { choice: { title?: string } | undefined; error: ArchiveError | undefined; onChoose(mode: ArchiveMode): void; onCancel(): void; onDismissError(): void; copyText(text: string): void }): JSX.Element | null {
  if (choice) {
    return (
      <AlertDialog key="choice" title={choice.title === undefined ? t("hud.asyncTasks.archiveChoice.title") : t("hud.asyncTasks.archiveChoice.namedTitle", choice.title)} message={t("hud.asyncTasks.archiveChoice.message")} onCancel={onCancel} buttons={[
        { title: t("hud.asyncTasks.archiveChoice.cancel"), perform: onCancel },
        { title: t("hud.asyncTasks.archiveChoice.stop"), perform: () => onChoose("stopThenArchive") },
        { title: t("hud.asyncTasks.archiveChoice.continue"), role: "primary", perform: () => onChoose("continue") },
      ]} />
    );
  }
  if (!error) return null;
  const { details } = error;
  return (
    <AlertDialog key="error" title={error.title} message={error.message} onCancel={onDismissError} buttons={[
      ...(details === undefined ? [] : [{ title: t("hud.asyncTasks.error.copyDetails"), perform: () => copyText(details) }]),
      { title: t("common.close"), role: "primary", perform: onDismissError },
    ]} />
  );
}
