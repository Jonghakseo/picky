/**
 * The file tree beside the viewers. Names are never cut: the tree scrolls sideways while counts and checkboxes stay at the
 * visible edge. Port of Picky/HUD/Review/PickyReviewSidebar.swift.
 */
import type { JSX } from "preact";
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { hudTokens } from "../../desktop/tokens/hud";
import { currentLocale } from "../../i18n";
import { counted, t } from "../copy";
import { REVIEW_LIMITS } from "../model/policies";
import { buildTree, collapsedFolders, filterPaths, flattenTree, folderIds, foldersWithout, INITIAL_FOLDERS, isFolder, resetFileFolders, resetFilteredFolders, revealInFolders, toggleFolder, treePaths, withCollapsedFolders, type FolderTree, type TreeRow } from "../model/tree";
import type { FileDiff, FileListing, ReviewMode } from "../model/types";
import { StatusIcon } from "./cells";
import { FilterField, IconButton } from "./controls";
import { ReviewIcon } from "./ReviewIcon";

const { rowHeight, rowSpacing, indent, itemSpacing, chevronWidth } = hudTokens.reviewSidebar;
const STRIDE = rowHeight + rowSpacing;
const OVERSCAN = 6;

export interface SidebarProps {
  readonly mode: ReviewMode;
  readonly isGitRepository: boolean;
  readonly files: readonly FileDiff[];
  readonly viewedPaths: ReadonlySet<string>;
  readonly commentCount: (path: string) => number;
  readonly listing?: FileListing;
  /** The file at the top of the diff, or the open one. */
  readonly currentPath?: string;
  /** What an empty tree says when nothing is filtered. */
  readonly emptyText: string;
  readonly fontScale: number;
  readonly onOpen: (path: string) => void;
  readonly onToggleViewed: (path: string) => void;
  readonly onMenu: (target: { path: string; isFolder: boolean; isKnownMissing: boolean }, at: { x: number; y: number }) => void;
}

let canvas: CanvasRenderingContext2D | undefined;
const widths = new Map<string, number>();

function textWidth(text: string, size: number, family: string): number {
  const key = `${size}|${text}`;
  let width = widths.get(key);
  if (width === undefined) {
    canvas ??= document.createElement("canvas").getContext("2d")!;
    canvas.font = `400 ${size}px ${family}`;
    if (widths.size > 60_000) widths.clear();
    widths.set(key, (width = Math.ceil(canvas.measureText(text).width)));
  }
  return width;
}

export function Sidebar(props: SidebarProps): JSX.Element {
  const { mode, files, listing, viewedPaths, currentPath } = props;
  const [query, setQuery] = useState("");
  const [changedOnly, setChangedOnly] = useState(false);
  const [folders, setFolders] = useState(INITIAL_FOLDERS);
  const isFiltering = query.trim() !== "";
  const tree: FolderTree = mode === "changes" ? "changes" : changedOnly ? "changedFiles" : "files";
  const byPath = useMemo(() => new Map(files.map((file) => [file.path, file])), [files]);
  const locale = currentLocale();

  const all = useMemo(() => buildTree(treePaths({ mode, changedOnly, diffPaths: [...byPath.keys()], listed: listing?.paths ?? [] }), locale), [mode, changedOnly, byPath, listing, locale]);
  const nodes = useMemo(() => (isFiltering ? buildTree(filterPaths(all.flatMap((node) => node.filePaths), query), locale) : all), [all, query, locale]);
  // A large repository opens with only the folders that hold changes unfolded.
  const defaults = useMemo(() => foldersWithout(new Set(byPath.keys()), mode === "files" && !changedOnly ? all : []), [all, byPath, mode, changedOnly]);
  const collapsed = collapsedFolders(folders, tree, isFiltering, () => defaults);
  const rows = useMemo(() => flattenTree(nodes, collapsed), [nodes, collapsed]);

  const seen = useRef({ listing, query, mode, open: undefined as string | undefined });
  useLayoutEffect(() => {
    const previous = seen.current;
    const open = mode === "files" ? currentPath : previous.open;
    setFolders((state) => {
      let next = state;
      if (previous.listing !== listing) next = resetFileFolders(next);
      if (previous.query !== query || previous.mode !== mode) next = resetFilteredFolders(next);
      if (open !== undefined && previous.open !== open) next = revealInFolders(next, open, () => defaults);
      return next;
    });
    seen.current = { listing, query, mode, open };
  }, [listing, query, mode, currentPath]);

  const ids = useMemo(() => folderIds(nodes), [nodes]);
  const areAllFolded = ids.size > 0 && [...ids].every((id) => collapsed.has(id));
  const viewed = files.filter((file) => viewedPaths.has(file.path)).length;
  const folderToggle = t(areAllFolded ? "hud.review.sidebar.expandFolders" : "hud.review.sidebar.collapseFolders");
  return (
    <section class="rv-sidebar">
      <header>
        <strong>{counted.files(mode === "changes" ? files.length : (listing?.paths.length ?? 0))}</strong>
        {mode === "changes" && files.length > 0 && <span>{t("hud.review.sidebar.viewedProgress", viewed, files.length)}</span>}
        {ids.size > 0 && <IconButton symbol={areAllFolded ? "arrow.up.left.and.arrow.down.right" : "arrow.down.right.and.arrow.up.left"} size={14} label={folderToggle} onClick={() => setFolders((state) => withCollapsedFolders(state, tree, isFiltering, areAllFolded ? new Set() : ids))} />}
      </header>
      {mode === "changes" && files.length > 0 && <div class="rv-progress" aria-hidden="true"><div style={{ width: `${(viewed / files.length) * 100}%` }} /></div>}
      <FilterField value={query} placeholder={t("hud.review.sidebar.filter")} onInput={setQuery} />
      {mode === "files" && props.isGitRepository && (
        <label class="rv-changed-only"><input type="checkbox" checked={changedOnly} onChange={(event) => setChangedOnly(event.currentTarget.checked)} />{t("hud.review.sidebar.changedOnly")}</label>
      )}
      {rows.length === 0
        ? <p class="rv-tree-empty">{isFiltering ? t("hud.review.sidebar.noMatches") : props.emptyText}</p>
        : <TreeList {...props} rows={rows} byPath={byPath} collapsed={collapsed} follows={mode === "changes" && !isFiltering} onToggleFolder={(id) => setFolders((state) => toggleFolder(state, id, tree, isFiltering, () => defaults))} />}
    </section>
  );
}

function TreeList(props: SidebarProps & { rows: readonly TreeRow[]; byPath: ReadonlyMap<string, FileDiff>; collapsed: ReadonlySet<string>; follows: boolean; onToggleFolder: (id: string) => void }): JSX.Element {
  const { rows, mode, currentPath, fontScale } = props;
  const list = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 0 });
  const widest = useMemo(() => {
    const family = list.current ? getComputedStyle(list.current).fontFamily : "sans-serif";
    // Room for the icons, the fade, and the widest thing at the edge.
    return rows.reduce((widest, { node, depth }) => Math.max(widest, depth * indent + 4 + chevronWidth + itemSpacing * 2 + 16 * fontScale + textWidth(node.name, 12 * fontScale, family) + 8 + 64 + 12), 0);
  }, [rows, fontScale, view.height > 0]);

  useLayoutEffect(() => {
    const node = list.current!;
    const measure = (): void => {
      node.style.setProperty("--rv-edge", `${node.scrollLeft + node.clientWidth}px`);
      setView((known) => (known.top === node.scrollTop && known.height === node.clientHeight ? known : { top: node.scrollTop, height: node.clientHeight }));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    node.addEventListener("scroll", measure, { passive: true });
    measure();
    return () => {
      observer.disconnect();
      node.removeEventListener("scroll", measure);
    };
  }, []);

  // Following the diff scrolls up or down just enough to show its file, never sideways.
  useLayoutEffect(() => {
    const node = list.current!;
    const index = props.follows ? rows.findIndex((row) => row.node.path === currentPath) : -1;
    if (index < 0) return;
    const top = index * STRIDE;
    if (top < node.scrollTop) node.scrollTop = top;
    else if (top + rowHeight > node.scrollTop + node.clientHeight) node.scrollTop = top + rowHeight - node.clientHeight;
  }, [currentPath]);

  const first = Math.max(0, Math.floor(view.top / STRIDE) - OVERSCAN);
  const shown = rows.slice(first, Math.ceil((view.top + view.height) / STRIDE) + OVERSCAN);
  const isCut = mode === "files" && props.listing?.isTruncated === true;
  return (
    <div class="rv-tree" ref={list} role="tree" tabIndex={-1}>
      <div class="rv-tree-content" style={{ height: `${rows.length * STRIDE + (isCut ? 24 : 0)}px`, width: `${widest}px` }}>
        {shown.map((row, index) => <TreeItem key={row.node.id} {...props} row={row} top={(first + index) * STRIDE} />)}
        {isCut && <p class="rv-tree-cut" style={{ top: `${rows.length * STRIDE}px` }}>{counted.listedFiles(REVIEW_LIMITS.listedFiles)}</p>}
      </div>
    </div>
  );
}

function TreeItem({ row: { node, depth }, top, mode, byPath, collapsed, viewedPaths, currentPath, commentCount, onOpen, onToggleFolder, onToggleViewed, onMenu }: SidebarProps & { row: TreeRow; top: number; byPath: ReadonlyMap<string, FileDiff>; collapsed: ReadonlySet<string>; onToggleFolder: (id: string) => void }): JSX.Element {
  const { path } = node;
  const file = path === undefined ? undefined : byPath.get(path);
  const isCollapsed = isFolder(node) && collapsed.has(node.id);
  const isViewed = path !== undefined && viewedPaths.has(path);
  const comments = path !== undefined ? commentCount(path) : isCollapsed ? node.filePaths.reduce((total, item) => total + commentCount(item), 0) : 0;
  const changed = path === undefined && mode === "files" ? node.filePaths.filter((item) => byPath.has(item)).length : 0;
  const viewedInside = isCollapsed && mode === "changes" ? node.filePaths.filter((item) => viewedPaths.has(item)).length : undefined;
  const target = path === undefined ? { path: node.id.slice("dir:".length), isFolder: true, isKnownMissing: false } : { path, isFolder: false, isKnownMissing: file?.status === "deleted" };
  const label = path ?? node.name;
  return (
    <div
      class="rv-tree-row" role="treeitem" aria-level={depth + 1} aria-label={label} aria-selected={path !== undefined && path === currentPath} style={{ top: `${top}px` }}
      {...(path === undefined ? { "aria-expanded": !isCollapsed } : {})}
      onContextMenu={(event) => { event.preventDefault(); onMenu(target, { x: event.clientX, y: event.clientY }); }}
    >
      <button type="button" class="rv-tree-name" style={{ paddingLeft: `${depth * indent + 4}px` }} title={file ? `${label}  +${file.additions} \u2212${file.deletions}` : label} data-viewed={isViewed && mode === "changes" ? "" : undefined} onClick={() => (path === undefined ? onToggleFolder(node.id) : onOpen(path))}>
        <span class="rv-tree-chevron">{path === undefined && <ReviewIcon name={isCollapsed ? "chevron.right" : "chevron.down"} size={12} />}</span>
        {path === undefined ? <span class="rv-tree-icon"><ReviewIcon name="folder.fill" size={16} /></span> : file ? <StatusIcon status={file.status} /> : <span class="rv-tree-icon"><ReviewIcon name="doc" size={14} /></span>}
        <span>{node.name}</span>
      </button>
      <span class="rv-tree-edge">
        {comments > 0 && <span class="rv-comment-count" role="img" aria-label={counted.comments(comments)}><ReviewIcon name="text.bubble" size={14} />{comments}</span>}
        {changed > 0 && <span class="rv-changed-dot" title={counted.folderChanges(changed)} />}
        {viewedInside !== undefined && <span class="rv-folder-progress">{viewedInside === node.filePaths.length ? t("hud.review.sidebar.allViewed") : t("hud.review.sidebar.viewedProgress", viewedInside, node.filePaths.length)}</span>}
        {mode === "changes" && file && (
          <button type="button" role="checkbox" aria-checked={isViewed} class="rv-tree-viewed" title={t(isViewed ? "hud.review.viewed.unmark" : "hud.review.viewed.mark")} aria-label={`${t("hud.review.viewed")}, ${node.name}`} onClick={() => onToggleViewed(file.path)}>
            <span class="rv-checkbox">{isViewed && <ReviewIcon name="checkmark" size={12} />}</span>
          </button>
        )}
      </span>
    </div>
  );
}
