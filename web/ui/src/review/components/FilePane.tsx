/** The Files viewer around its lines: the header, and what shows when there are none. Port of `PickyReviewFilesPane`. */
import type { JSX } from "preact";
import { counted, t, truncatedFileNotice } from "../copy";
import { neighborBlock, type ChangeMarks } from "../model/change-marks";
import { isMarkdownPath } from "../model/state";
import type { FileContent, FileDiff, Revision } from "../model/types";
import { StatusIcon } from "./cells";
import { EmptyState, IconButton, InlineNotice, Loading, SegmentedControl, TextButton } from "./controls";

export interface FilePaneProps {
  /** Absent: nothing was opened. */
  readonly path?: string;
  readonly content?: FileContent;
  readonly revision: Revision;
  /** The same file in the diff on screen. */
  readonly diffFile?: FileDiff;
  readonly marks: ChangeMarks;
  readonly isPreview: boolean;
  readonly topLine: () => number;
  readonly renderMarkdown: (markdown: string) => JSX.Element;
  readonly onPreview: (isOn: boolean) => void;
  readonly onLine: (line: number) => void;
  /** Back to the diff; with a line only when both show the same version. */
  readonly onShowInChanges: (atTopLine: boolean) => void;
  readonly onOpenInApp: () => void;
  readonly onReveal: () => void;
  readonly onMenu: (at: { x: number; y: number }) => void;
  /** The viewer of the lines. */
  readonly children: JSX.Element;
}

export function FilePane(props: FilePaneProps): JSX.Element {
  if (props.path === undefined) return <EmptyState symbol="sidebar.left" title={t("hud.review.file.noSelection")} />;
  return <div class="rv-file-pane"><Header {...props} path={props.path} /><Body {...props} /></div>;
}

function Header({ path, content, revision, diffFile, marks, isPreview, topLine, onPreview, onLine, onShowInChanges, onOpenInApp, onReveal, onMenu }: FilePaneProps & { path: string }): JSX.Element {
  const isText = content?.state === "text";
  const go = (direction: "previous" | "next"): void => {
    const line = neighborBlock(marks, topLine(), direction);
    if (line !== undefined) onLine(line);
  };
  return (
    <header class="rv-open-file">
      {diffFile && <StatusIcon status={diffFile.status} />}
      <span class="rv-path" title={path} onContextMenu={(event) => { event.preventDefault(); onMenu({ x: event.clientX, y: event.clientY }); }}><bdi>{path}</bdi></span>
      {isText && <span class="rv-line-count">{counted.lines(content.lines.length)}</span>}
      <span class="rv-spacer" />
      {isText && isMarkdownPath(path) && (
        <SegmentedControl
          label={t("hud.review.markdown.accessibilityLabel")} selected={isPreview ? "preview" : "code"} onSelect={(id) => onPreview(id === "preview")}
          segments={[{ id: "code", title: t("hud.review.markdown.code") }, { id: "preview", title: t("hud.review.markdown.preview") }]}
        />
      )}
      {marks.blockStarts.length > 0 && !isPreview && <>
        <IconButton symbol="chevron.up" size={14} label={t("hud.review.file.previousChange")} onClick={() => go("previous")} />
        <IconButton symbol="chevron.down" size={14} label={t("hud.review.file.nextChange")} onClick={() => go("next")} />
      </>}
      {diffFile && <TextButton onClick={() => onShowInChanges(true)}>{t("hud.review.openInChanges")}</TextButton>}
      <span class="rv-rule" />
      {/* Both act on the file as it is on disk now, so an older version says so. */}
      <IconButton symbol="arrow.up.forward.app" size={14} label={t(revision === "workingTree" ? "hud.review.file.openInDefaultApp" : "hud.review.file.openCurrentInDefaultApp")} onClick={onOpenInApp} />
      <IconButton symbol="folder" size={14} label={t("hud.review.file.revealInFinder")} onClick={onReveal} />
    </header>
  );
}

function Body({ content, revision, diffFile, isPreview, renderMarkdown, onShowInChanges, children }: FilePaneProps): JSX.Element {
  if (!content) return <Loading />;
  if (content.state === "text") {
    const notice = content.isTruncated ? <InlineNotice text={truncatedFileNotice()} /> : null;
    if (content.lines.length === 0) return <>{notice}<EmptyState symbol="doc" title={t("hud.review.file.empty")} /></>;
    if (!isPreview) return <>{notice}{children}</>;
    return <>{notice}<InlineNotice text={t("hud.review.markdown.notice.files")} /><div class="rv-file-preview rv-preview-body">{renderMarkdown(content.lines.join("\n"))}</div></>;
  }
  if (content.state === "binary") return <EmptyState symbol="doc.badge.ellipsis" title={t("hud.review.file.binary")} />;
  if (content.state === "unreadable") return <EmptyState symbol="exclamationmark.triangle" title={t("hud.review.file.unreadable")} />;
  return (
    <EmptyState
      symbol="trash" title={t(revision === "workingTree" ? "hud.review.file.missing" : "hud.review.file.missingAtCommit")}
      {...(diffFile ? { action: { title: t("hud.review.openInChanges"), run: () => onShowInChanges(false) } } : {})}
    />
  );
}
