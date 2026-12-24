/**
 * The top of the sidebar: which branch is shown and which of its commits. A click shows one row, the handles stretch the pick
 * over more, "From Here" picks up to the newest. Port of Picky/HUD/Review/PickyReviewGitPanel.swift.
 */
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { currentLocale } from "../../i18n";
import { counted, relativeDate, runText, t } from "../copy";
import type { ReviewCommit } from "../model/documents";
import { dragRows, moveRows, type BranchDetail, type BranchPickerContent, type BranchSection, type RowRun, type Timeline, type TimelineNode } from "../model/timeline";
import { ContextMenu, FilterField, Loading, type MenuEntry } from "./controls";
import { ReviewIcon } from "./ReviewIcon";

export interface GitPanelProps {
  readonly branch: string;
  readonly branches: (query: string) => BranchPickerContent;
  readonly areBranchesLoading: boolean;
  readonly timeline: Timeline;
  readonly commitsState: "loading" | "loaded" | { readonly failed: string };
  readonly selection?: RowRun;
  /** Files viewer: the row whose files are shown. The pick stays as a quiet range without handles. */
  readonly filesRow?: number;
  /** A dragged height; otherwise the commits fit up to `maxHeight`. */
  readonly height?: number;
  readonly maxHeight: number;
  /** `settles`: the pick may still move, so its diff waits until it rests. */
  readonly onPick: (rows: RowRun, settles: boolean) => void;
  readonly onFilesRow: (row: number) => void;
  readonly onBranch: (name: string) => void;
  readonly onPin: (name: string) => void;
  readonly onCopyHash: (hash: string) => void;
}

export function GitPanel(props: GitPanelProps): JSX.Element {
  const [isOpen, setOpen] = useState(false);
  const { commitsState, timeline, height, maxHeight } = props;
  return (
    <section class="rv-git" style={height === undefined ? {} : { height: `${height}px` }}>
      <div class="rv-branch-anchor">
        <button type="button" class="rv-branch" title={props.branch} aria-label={`${t("hud.review.branch.picker")}, ${props.branch}`} aria-haspopup="dialog" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
          <ReviewIcon name="arrow.triangle.branch" size={14} /><MiddleCut text={props.branch} /><ReviewIcon name="chevron.up.chevron.down" size={14} />
        </button>
        {isOpen && <BranchPicker {...props} onClose={() => setOpen(false)} />}
      </div>
      {typeof commitsState === "object" ? <p class="rv-git-error">{commitsState.failed}</p>
        : commitsState === "loading" && timeline.nodes.length === 0 ? <Loading />
          : <TimelineList {...props} maxHeight={height === undefined ? maxHeight : undefined} />}
    </section>
  );
}

/** One line cut in its middle, as names whose end matters are: the end never shrinks. */
export function MiddleCut({ text, class: name = "" }: { text: string; class?: string }): JSX.Element {
  const tail = Math.min(12, Math.floor(text.length / 2));
  return <span class={`rv-middle ${name}`} title={text}><span>{text.slice(0, text.length - tail)}</span><span>{text.slice(text.length - tail)}</span></span>;
}

const nodeName = (node: TimelineNode): string => (node.commit ? node.commit.subject : t("hud.review.timeline.workingTree"));

function Counts({ additions, deletions }: { additions: number; deletions: number }): JSX.Element {
  return <><span class="rv-plus">+{additions}</span> <span class="rv-minus">{`\u2212${deletions}`}</span></>;
}

function CommitMeta({ commit }: { commit: ReviewCommit }): JSX.Element {
  return <><code>{commit.shortHash}</code>{` \u00b7 ${relativeDate(commit.date)}`}{commit.filesChanged > 0 && <>{" \u00b7 "}<Counts {...commit} /></>}</>;
}

function NodeMeta({ node }: { node: TimelineNode }): JSX.Element {
  if (node.commit) return <CommitMeta commit={node.commit} />;
  if (!node.summary) return <>{"\u00a0"}</>;
  return node.summary.filesChanged === 0 ? <>{t("hud.review.timeline.workingTree.empty")}</> : <>{`${counted.files(node.summary.filesChanged)} \u00b7 `}<Counts {...node.summary} /></>;
}

function TimelineList({ timeline, selection, filesRow, maxHeight, onPick, onFilesRow, onCopyHash }: Omit<GitPanelProps, "maxHeight"> & { maxHeight: number | undefined }): JSX.Element {
  const list = useRef<HTMLDivElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const anchor = useRef<number | undefined>(undefined);
  const drag = useRef<{ edge: "top" | "bottom"; rows: RowRun } | undefined>(undefined);
  /** The run under a dragged handle, which follows the pointer before the page answers. */
  const [dragged, setDragged] = useState<RowRun>();
  const [menu, setMenu] = useState<{ row: number; x: number; y: number }>();
  const [handles, setHandles] = useState<{ top: number; bottom: number }>();
  const isFiles = filesRow !== undefined;
  const shown = dragged ?? selection;
  const isPicked = (row: number): boolean => shown !== undefined && row >= shown[0] && row <= shown[1];
  const rowElement = (row: number): HTMLElement | null => rows.current?.querySelector(`[data-row="${row}"]`) ?? null;

  useLayoutEffect(() => {
    const [top, bottom] = shown && !isFiles ? [rowElement(shown[0]), rowElement(shown[1])] : [null, null];
    const next = top && bottom ? { top: top.offsetTop, bottom: bottom.offsetTop + bottom.offsetHeight } : undefined;
    setHandles((known) => (known?.top === next?.top && known?.bottom === next?.bottom ? known : next));
  });

  const typed = (event: KeyboardEvent): void => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const delta = event.key === "ArrowUp" ? -1 : 1;
    let visible: number;
    if (isFiles) onFilesRow((visible = Math.min(Math.max(filesRow + delta, 0), timeline.nodes.length - 1)));
    else {
      if (!selection) return;
      const moved = moveRows(selection, anchor.current, delta, event.shiftKey, timeline.nodes.length);
      anchor.current = moved.anchor;
      onPick(moved.rows, true);
      visible = moved.rows[delta < 0 ? 0 : 1];
    }
    rowElement(visible)?.scrollIntoView({ block: "nearest" });
    event.preventDefault();
  };

  const rowAt = (clientY: number): number => {
    for (let row = 0; row < timeline.nodes.length; row += 1) if (clientY < (rowElement(row)?.getBoundingClientRect().bottom ?? 0)) return row;
    return timeline.nodes.length - 1;
  };
  const stretch = (event: PointerEvent, isDone: boolean): void => {
    if (!drag.current) return;
    const next = dragRows(drag.current.rows, drag.current.edge, rowAt(event.clientY));
    const isSame = dragged ? dragged[0] === next[0] && dragged[1] === next[1] : next[0] === drag.current.rows[0] && next[1] === drag.current.rows[1];
    if (!isSame) {
      setDragged(next);
      onPick(next, true);
    }
    if (!isDone) return;
    if (dragged) onPick(next, false);
    drag.current = undefined;
    setDragged(undefined);
  };
  const handle = (edge: "top" | "bottom"): JSX.Element | null => handles === undefined || !shown ? null : (
    <span
      class="rv-handle" data-edge={edge} data-dragging={drag.current?.edge === edge ? "" : undefined} style={{ top: `${handles[edge]}px` }} title={t("hud.review.timeline.handle.help")} aria-hidden="true"
      onPointerDown={(event) => { drag.current = { edge, rows: shown }; event.currentTarget.setPointerCapture(event.pointerId); event.preventDefault(); }}
      onPointerMove={(event) => stretch(event, false)} onPointerUp={(event) => stretch(event, true)}
    />
  );

  const menuEntries = (row: number): MenuEntry[] => {
    const { commit } = timeline.nodes[row]!;
    return [
      ...(isFiles ? [] : [
        { title: t(commit ? "hud.review.timeline.onlyThisCommit" : "hud.review.timeline.onlyWorkingTree"), run: () => onPick([row, row], false) },
        ...(row > 0 ? [{ title: t("hud.review.timeline.fromHere.help"), run: () => onPick([0, row], false) }] : []),
      ]),
      ...(commit ? [...(isFiles ? [] : ["separator" as const]), { title: t("hud.review.timeline.copyHash"), run: () => onCopyHash(commit.hash) }] : []),
    ];
  };

  return (
    <div class="rv-timeline" ref={list} role="listbox" aria-multiselectable={!isFiles} tabIndex={0} aria-label={t("hud.review.timeline.accessibilityLabel")} onKeyDown={typed} style={maxHeight === undefined ? { flex: "1 1 0" } : { maxHeight: `${maxHeight}px` }}>
      <div class="rv-timeline-rows" ref={rows}>
        {timeline.nodes.map((node, row) => {
          const isShown = isFiles ? row === filesRow : isPicked(row);
          const label = node.commit ? `${node.commit.subject}, ${node.commit.shortHash}, ${relativeDate(node.commit.date)}` : nodeName(node);
          return (
            <div
              key={node.id} class="rv-timeline-row" role="option" data-row={row} aria-selected={isShown} aria-label={isFiles && isShown ? `${label}, ${t("hud.review.timeline.viewing")}` : label}
              data-picked={isPicked(row) ? "" : undefined} data-joins={`${isPicked(row) && isPicked(row - 1) ? "above " : ""}${isPicked(row) && isPicked(row + 1) ? "below" : ""}`} data-quiet={isFiles ? "" : undefined}
              data-kind={node.commit ? "commit" : "working-tree"} data-last={row === timeline.nodes.length - 1 && timeline.baseRef === undefined && !timeline.isTruncated ? "" : undefined}
              onClick={() => { anchor.current = row; list.current?.focus({ preventScroll: true }); if (isFiles) onFilesRow(row); else onPick([row, row], false); }}
              onContextMenu={(event) => { event.preventDefault(); setMenu({ row, x: event.clientX, y: event.clientY }); }}
            >
              <span class="rv-rail" aria-hidden="true" />
              <span class="rv-timeline-text"><span class="rv-timeline-title">{nodeName(node)}</span><span class="rv-timeline-meta"><NodeMeta node={node} /></span></span>
              {isFiles && isShown && <span class="rv-eye" title={t("hud.review.timeline.viewing")}><ReviewIcon name="eye" size={14} /></span>}
              {!isFiles && row > 0 && !dragged && (
                <button type="button" class="rv-from-here" tabIndex={-1} title={t("hud.review.timeline.fromHere.help")} onClick={(event) => { event.stopPropagation(); onPick([0, row], false); }}><ReviewIcon name="arrow.up.to.line" size={12} />{t("hud.review.timeline.fromHere")}</button>
              )}
              {dragged && row === dragged[1] && <span class="rv-run">{runText(dragged, timeline)}</span>}
            </div>
          );
        })}
        {(timeline.baseRef !== undefined || timeline.isTruncated) && (
          <div class="rv-timeline-end"><span class="rv-rail" aria-hidden="true" />{timeline.baseRef === undefined ? t("hud.review.timeline.olderHidden") : t("hud.review.timeline.base", timeline.baseRef)}</div>
        )}
        {handle("top")}{handle("bottom")}
      </div>
      {menu && <ContextMenu at={menu} entries={menuEntries(menu.row)} onClose={() => setMenu(undefined)} />}
    </div>
  );
}

const SECTION_TITLES: Record<BranchSection["kind"], (section: BranchSection) => string> = {
  thisPickle: () => t("hud.review.branch.section.thisPickle"),
  otherPickles: () => t("hud.review.branch.section.otherPickles"),
  pinned: () => t("hud.review.branch.section.pinned"),
  recent: () => t("hud.review.branch.section.recent"),
  results: ({ total }) => counted.branchResults(total ?? 0),
};

function detailText(detail: BranchDetail): string {
  switch (detail.kind) {
    case "none": return "";
    case "thisPickle": return t("hud.review.branch.section.thisPickle");
    case "pickle": return detail.title || t("hud.review.branch.section.otherPickles");
    case "base": return t("hud.review.branch.base");
    case "date": return relativeDate(detail.date);
  }
}

/** The matched part of a name stands out. */
function Matched({ name, query }: { name: string; query: string }): JSX.Element {
  const term = query.trim().toLowerCase();
  const at = term === "" ? -1 : name.toLowerCase().indexOf(term);
  if (at < 0) return <span class="rv-branch-name">{name}</span>;
  return <span class="rv-branch-name" data-matched>{name.slice(0, at)}<b>{name.slice(at, at + term.length)}</b>{name.slice(at + term.length)}</span>;
}

function BranchPicker({ branch: current, branches, areBranchesLoading, onBranch, onPin, onClose }: GitPanelProps & { onClose: () => void }): JSX.Element {
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(0);
  const [menu, setMenu] = useState<{ name: string; title: string; x: number; y: number }>();
  const panel = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const { sections, hiddenCount } = branches(query);
  const rows = sections.flatMap((section) => section.rows);
  useEffect(() => {
    field.current!.focus();
    const outside = (event: Event): void => { if (!panel.current!.parentElement!.contains(event.target as Node)) onClose(); };
    addEventListener("pointerdown", outside, true);
    return () => removeEventListener("pointerdown", outside, true);
  }, []);
  useEffect(() => panel.current!.querySelector("[data-focused]")?.scrollIntoView({ block: "nearest" }), [focused]);
  const choose = (name: string): void => {
    onClose();
    onBranch(name);
  };
  const typed = (event: KeyboardEvent): void => {
    if (event.isComposing) return;
    if (event.key === "ArrowUp") setFocused(Math.max(focused - 1, 0));
    else if (event.key === "ArrowDown") setFocused(Math.min(focused + 1, Math.max(rows.length - 1, 0)));
    else if (event.key === "Enter" && rows[focused]) choose(rows[focused].name);
    else if (event.key === "Escape") onClose();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  let index = -1;
  return (
    <div class="rv-branches" role="dialog" aria-label={t("hud.review.branch.picker")} ref={panel} lang={currentLocale()}>
      <div class="rv-branches-search"><FilterField inputRef={field} value={query} placeholder={t("hud.review.branch.search")} onInput={(next) => { setQuery(next); setFocused(0); }} onKeyDown={typed} /></div>
      {areBranchesLoading ? <Loading /> : rows.length === 0 ? <p class="rv-branches-none">{t("hud.review.branch.noResults")}</p> : (
        <div class="rv-branches-list" role="listbox">
          {sections.map((section) => (
            <div key={section.kind} role="group" aria-label={SECTION_TITLES[section.kind](section)}>
              <h3>{SECTION_TITLES[section.kind](section)}</h3>
              {section.rows.map((row) => {
                index += 1;
                const pin = t(row.isPinned ? "hud.review.branch.unpin" : "hud.review.branch.pin");
                return (
                  <div key={row.name} class="rv-branch-row" role="option" aria-selected={row.name === current} data-focused={index === focused ? "" : undefined} title={row.name} onClick={() => choose(row.name)} onContextMenu={(event) => { event.preventDefault(); setMenu({ name: row.name, title: pin, x: event.clientX, y: event.clientY }); }}>
                    <ReviewIcon name={row.isPinned ? "pin.fill" : "arrow.triangle.branch"} size={14} />
                    <Matched name={row.name} query={query} />
                    <span class="rv-branch-detail">{detailText(row.detail)}</span>
                    <button type="button" class="rv-pin" tabIndex={-1} title={pin} aria-label={pin} onClick={(event) => { event.stopPropagation(); onPin(row.name); }}><ReviewIcon name={row.isPinned ? "pin.slash" : "pin"} size={14} /></button>
                    {row.name === current && <ReviewIcon name="checkmark" size={12} class="rv-branch-check" />}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
      {menu && <ContextMenu at={menu} entries={[{ title: menu.title, run: () => onPin(menu.name) }]} onClose={() => setMenu(undefined)} />}
      {hiddenCount > 0 && <footer>{counted.moreBranches(hiddenCount)}</footer>}
    </div>
  );
}
