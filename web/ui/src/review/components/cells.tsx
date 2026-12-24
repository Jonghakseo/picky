/**
 * The rows with controls: file headers, hunk rows, notices, comment cards and previews. Ports PickyReviewDiffRowCells.swift
 * and `PickyReviewCommentCell` (PickyReviewTableKit.swift).
 */
import { render, type JSX } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { anchorLabel, counted, expandTitle, hiddenLabel, minus, noLinesNotice, plus, statusLabel, t, truncatedDiffNotice } from "../copy";
import { expandButtons, hunkSection, type ExpandDirection, type HiddenLines } from "../model/context";
import { changedLineCount } from "../model/diff";
import { collapseReason, isGeneratedPath, STATUS_SYMBOLS } from "../model/policies";
import type { MarkdownPreview, ReviewRow, ReviewSnapshot, RowSegment } from "../model/rows";
import { canPreview } from "../model/state";
import { anchorIsVisible, type FileDiff, type FileStatus, type ReviewComment } from "../model/types";
import type { CellRenderer } from "../view/viewport";
import { ReviewIcon } from "./ReviewIcon";

export interface CellActions {
  toggleCollapsed(path: string): void;
  toggleViewed(path: string): void;
  openFile(path: string): void;
  setPreview(path: string, isOn: boolean): void;
  expand(path: string, first: number, direction: ExpandDirection): void;
  editComment(id: string): void;
  deleteComment(id: string): void;
  openMenu(file: { path: string; isKnownMissing: boolean }, at: { x: number; y: number }): void;
  previewResized(path: string, height: number): void;
  renderMarkdown(markdown: string): JSX.Element;
}

export function StatusIcon({ status, size = 14 }: { status: FileStatus; size?: number }): JSX.Element {
  return <span class={`rv-status rv-status-${status}`}><ReviewIcon name={STATUS_SYMBOLS[status]} size={size} label={statusLabel(status)} /></span>;
}

/** A button drawn inside a row. The viewer keeps the keyboard, so it is no tab stop; screen readers reach it all the same. */
function RowButton({ label, class: name = "", onClick, children, ...rest }: { label: string; class?: string; onClick: () => void; children: preact.ComponentChildren } & Record<`aria-${string}`, boolean | string | undefined>): JSX.Element {
  return (
    <button type="button" tabIndex={-1} class={`rv-button ${name}`} title={label} aria-label={label} {...rest} onClick={(event) => { event.stopPropagation(); onClick(); }}>
      {children}
    </button>
  );
}

function FileHeader({ file, snapshot, actions }: { file: FileDiff; snapshot: ReviewSnapshot; actions: CellActions }): JSX.Element {
  const { path } = file;
  const isCollapsed = snapshot.collapsedPaths.has(path) || file.isBinary;
  const isViewed = snapshot.viewedPaths.has(path);
  const comments = snapshot.comments.filter(({ anchor }) => anchor.path === path && anchorIsVisible(anchor, snapshot.numbering)).length;
  const title = file.previousPath === undefined ? path : `${file.previousPath} \u2192 ${path}`;
  const isPreview = snapshot.previews.has(snapshot.files.indexOf(file));
  return (
    <div
      class="rv-file-header" onClick={() => actions.toggleCollapsed(path)}
      onContextMenu={(event) => { event.preventDefault(); actions.openMenu({ path, isKnownMissing: file.status === "deleted" }, { x: event.clientX, y: event.clientY }); }}
    >
      <button type="button" tabIndex={-1} class="rv-file-name" title={title} aria-label={path} aria-expanded={!isCollapsed} data-viewed={isViewed ? "" : undefined}>
        <span class="rv-chevron"><ReviewIcon name={isCollapsed ? "chevron.right" : "chevron.down"} size={12} /></span>
        <StatusIcon status={file.status} />
        {/* Cut from the front: the text runs right to left, and the mark keeps its own order. */}
        <span class="rv-path"><bdi>{title}</bdi></span>
      </button>
      {isGeneratedPath(path) && <span class="rv-generated">{t("hud.review.generatedTag")}</span>}
      {comments > 0 && <span class="rv-comment-count"><ReviewIcon name="text.bubble" size={14} />{comments}</span>}
      <span class="rv-counts"><span class="rv-plus">{plus(file.additions)}</span> <span class="rv-minus">{minus(file.deletions)}</span></span>
      {canPreview(file) && (
        <span class="rv-preview-switch" role="group" aria-label={t("hud.review.markdown.accessibilityLabel")}>
          {([[false, t("hud.review.markdown.code")], [true, t("hud.review.markdown.preview")]] as const).map(([isOn, label]) => (
            <RowButton key={label} label={label} class="rv-segment" aria-pressed={isOn === isPreview} onClick={() => isOn !== isPreview && actions.setPreview(path, isOn)}>{label}</RowButton>
          ))}
        </span>
      )}
      {!file.isBinary && file.status !== "deleted" && <RowButton label={t("hud.review.mode.files")} class="rv-open" onClick={() => actions.openFile(path)}><ReviewIcon name="doc.text" size={15} /></RowButton>}
      <RowButton label={t("hud.review.viewed")} class="rv-viewed" aria-pressed={isViewed} onClick={() => actions.toggleViewed(path)}>
        <span class="rv-checkbox">{isViewed && <ReviewIcon name="checkmark" size={12} />}</span>
        {t("hud.review.viewed")}
      </RowButton>
    </div>
  );
}

const EXPAND_SYMBOLS = { all: "arrow.up.and.down", up: "arrow.up.to.line.compact", down: "arrow.down.to.line.compact" } as const;

function HunkRow({ header, hidden, isBelow, onExpand }: { header: string; hidden: HiddenLines | undefined; isBelow: boolean; onExpand: (direction: ExpandDirection) => void }): JSX.Element {
  return (
    <div class="rv-hunk-row">
      <span class="rv-hunk-gutter">
        {hidden ? expandButtons(hidden, isBelow).map((direction) => (
          <RowButton key={direction} label={expandTitle(direction)} class="rv-expand" onClick={() => onExpand(direction)}><ReviewIcon name={EXPAND_SYMBOLS[direction]} size={12} /></RowButton>
        )) : <span class="rv-ellipsis"><ReviewIcon name="ellipsis" size={14} /></span>}
      </span>
      {hidden && <span class="rv-hidden">{hiddenLabel(hidden)}</span>}
      <span class="rv-hunk-header">{hidden ? hunkSection(header) : header}</span>
    </div>
  );
}

function Notice({ message, detail, onExpand }: { message: string; detail?: string; onExpand?: () => void }): JSX.Element {
  return (
    <div class="rv-notice-row" data-expandable={onExpand ? "" : undefined} onClick={onExpand}>
      <span class="rv-notice-icon"><ReviewIcon name={onExpand ? "arrow.up.and.down.text.horizontal" : "doc.badge.ellipsis"} size={14} /></span>
      <span class="rv-notice-text">{message}{detail && <span class="rv-notice-detail">{`  \u00b7  ${detail}`}</span>}</span>
      {onExpand && <button type="button" tabIndex={-1} class="rv-expand-file"><ReviewIcon name="chevron.down" size={12} />{t("hud.review.expand")}</button>}
    </div>
  );
}

function FileNotice({ file, onExpand }: { file: FileDiff; onExpand: () => void }): JSX.Element {
  if (!file.isBinary && file.hunks.length === 0) return <Notice message={noLinesNotice(file)} />;
  const reason = collapseReason(file);
  if (reason === "binary") return <Notice message={t("hud.review.binary")} />;
  return <Notice message={reason === "generated" ? t("hud.review.collapsed.generated") : t("hud.review.collapsed.large")} detail={counted.changedLines(changedLineCount(file))} onExpand={onExpand} />;
}

function CommentCard({ comment, actions }: { comment: ReviewComment; actions: CellActions }): JSX.Element {
  return (
    <article class="rv-card" data-card data-sent={comment.isSent ? "" : undefined} aria-label={`${t("hud.review.comment.mine")} ${anchorLabel(comment.anchor)}`} onDblClick={() => !comment.isSent && actions.editComment(comment.id)}>
      <header>
        <strong>{t("hud.review.comment.mine")}</strong>
        <span class="rv-card-line">{anchorLabel(comment.anchor)}</span>
        {comment.isSent ? <span class="rv-sent">{t("hud.review.comment.sent")}</span> : <>
          <RowButton label={t("hud.review.comment.edit")} class="rv-card-action" onClick={() => actions.editComment(comment.id)}>{t("hud.review.comment.edit")}</RowButton>
          <RowButton label={t("hud.review.comment.delete")} class="rv-card-action" onClick={() => actions.deleteComment(comment.id)}>{t("hud.review.comment.delete")}</RowButton>
        </>}
      </header>
      <p class="rv-comment-text">{comment.text}</p>
    </article>
  );
}

function PreviewCell({ path, preview, actions }: { path: string; preview: MarkdownPreview; actions: CellActions }): JSX.Element {
  const cell = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // Tables and pictures settle after the first layout; the row follows without moving what is being read.
    const observer = new ResizeObserver(() => cell.current && actions.previewResized(path, cell.current.offsetHeight));
    observer.observe(cell.current!);
    return () => observer.disconnect();
  }, [path, actions]);
  return (
    <div ref={cell}>
      <div class="rv-preview-notice"><span class="rv-notice-icon"><ReviewIcon name="doc.richtext" size={12} /></span>{t("hud.review.markdown.notice")}</div>
      <div class="rv-preview-body">
        {preview.state === "text" ? actions.renderMarkdown(preview.markdown)
          : preview.state === "loading" ? <span class="rv-loading"><span class="rv-spinner" />{t("hud.review.markdown.loading")}</span> : t("hud.review.markdown.unavailable")}
      </div>
    </div>
  );
}

/** Draws the cells for a viewport. `probe` measures comment text, outside the view. */
export function cellRenderer(actions: CellActions, probe: HTMLElement): CellRenderer {
  const cell = (row: ReviewRow, segment: RowSegment, snapshot: ReviewSnapshot): JSX.Element | null => {
    const file = snapshot.files[segment.file]!;
    const hidden = (gap: HiddenLines | undefined, header: string, isBelow: boolean): JSX.Element =>
      <HunkRow header={header} hidden={gap} isBelow={isBelow} onExpand={(direction) => gap && actions.expand(file.path, gap.first, direction)} />;
    switch (row.type) {
      case "fileHeader": return <FileHeader file={file} snapshot={snapshot} actions={actions} />;
      case "notice": return <FileNotice file={file} onExpand={() => actions.toggleCollapsed(file.path)} />;
      case "truncated": return <Notice message={truncatedDiffNotice()} />;
      case "hunk": return hidden(snapshot.gaps.get(segment.file)?.above.get(row.hunk), file.hunks[row.hunk]!.header, false);
      case "hiddenBelow": return hidden(snapshot.gaps.get(segment.file)?.below, "", true);
      case "preview": return <PreviewCell key={file.path} path={file.path} preview={snapshot.previews.get(segment.file) ?? { state: "loading" }} actions={actions} />;
      case "comment": {
        const comment = snapshot.comments.find((item) => item.id === row.id);
        return comment ? <CommentCard key={comment.id} comment={comment} actions={actions} /> : null;
      }
      default: return null;
    }
  };
  return {
    render(element, row, segment, snapshot) {
      render(cell(row, segment, snapshot), element);
    },
    clear: (element) => render(null, element),
    measureComment(text, width) {
      probe.style.width = `${width - 24}px`;
      probe.textContent = text;
      return probe.offsetHeight;
    },
  };
}
