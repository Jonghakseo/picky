/**
 * One viewer: the changes, or the open file. Hands what to draw to a `ReviewViewport` and what the reader does to the page.
 */
import { render, type JSX } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef } from "preact/hooks";
import { currentLocale } from "../../i18n";
import type { ChangeMarks } from "../model/change-marks";
import { draftAnchor, draftExcerpt } from "../model/draft-anchor";
import type { FindMatch, FindResult } from "../model/find";
import type { ReviewSnapshot } from "../model/rows";
import { lineAnchor, sameScope, type LineAnchor } from "../model/types";
import type { SyntaxSource } from "../syntax/spans";
import { CanvasMeasure } from "../view/measure";
import { reviewMetrics, type ReviewMetrics } from "../view/metrics";
import { ReviewViewport, type ShownLine } from "../view/viewport";
import { t } from "../copy";
import { cellRenderer, type CellActions } from "./cells";
import { CodeScrollbar } from "./CodeScrollbar";
import { DraftEditor } from "./DraftEditor";

/** Asks a viewer to go somewhere, once per `token`. Without a line: a file's header, or the open file's start. */
export interface ScrollRequest {
  readonly token: number;
  readonly path: string;
  readonly line?: number;
}

/** Where a viewer was, for when it is built again. */
export interface ReadingPlace {
  top: number;
  codeX: number;
}

export interface ViewerProps {
  readonly snapshot: ReviewSnapshot;
  readonly marks?: ChangeMarks;
  readonly find: FindResult;
  /** The match to show, once per token. */
  readonly reveal?: { readonly token: number; readonly match: FindMatch };
  readonly request?: ScrollRequest;
  readonly draftFocus?: { readonly token: number; readonly how: "inPlace" | "whole" };
  readonly draftText: string;
  readonly fontScale: number;
  readonly syntax?: SyntaxSource;
  /** Kept by the caller across viewers; read when this one is built, written as it scrolls. */
  readonly place: ReadingPlace;
  readonly actions: ViewerActions;
  /** For tests and tools. */
  readonly onViewport?: (viewport: ReviewViewport) => void;
}

export interface ViewerActions extends Omit<CellActions, "previewResized"> {
  comment(anchor: LineAnchor, excerpt: string): void;
  draftText(text: string): void;
  submitDraft(text: string): void;
  cancelDraft(): void;
  currentPath(path: string): void;
  topLine(line: number): void;
  selectionSeed(text: string | undefined): void;
}

function keepsPlace(previous: ReviewSnapshot, next: ReviewSnapshot): boolean {
  if (previous.mode !== next.mode || previous.layout !== next.layout) return false;
  if (next.mode === "files") return previous.lines === next.lines && previous.segments[0]?.path === next.segments[0]?.path;
  return sameScope(previous.scope, next.scope) && previous.files.length === next.files.length && previous.files.every((file, index) => file.path === next.files[index]!.path);
}

let canvas: CanvasRenderingContext2D | undefined;
/** Code is measured in the family the page's styles name; a new size is another measure. */
function measureFor(host: HTMLElement): (metrics: ReviewMetrics) => CanvasMeasure {
  let known: CanvasMeasure | undefined;
  return ({ codeSize }) => {
    const font = `400 ${codeSize}px ${getComputedStyle(host).getPropertyValue("--hud-font-family-mono").trim() || "monospace"}`;
    if (known?.font !== font) {
      canvas ??= document.createElement("canvas").getContext("2d")!;
      known = new CanvasMeasure(canvas, font);
    }
    return known;
  };
}

export function Viewer(props: ViewerProps): JSX.Element {
  const host = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLDivElement>(null);
  const viewport = useRef<ReviewViewport | undefined>(undefined);
  const drawn = useRef<ReviewSnapshot>(props.snapshot);
  // Callbacks reach the newest props without building the viewport again.
  const latest = useRef(props);
  latest.current = props;
  const metrics = useMemo(() => reviewMetrics(props.fontScale), [props.fontScale]);
  const locale = currentLocale();

  useLayoutEffect(() => {
    // Read before the new viewport reports where it starts.
    const { top, codeX } = props.place;
    const actions = new Proxy({} as CellActions, {
      get: (_, name: keyof ViewerActions | "previewResized") => (name === "previewResized"
        ? (path: string, height: number) => viewport.current?.setPreviewHeight(path, height)
        : (latest.current.actions[name] as (...values: unknown[]) => unknown)),
    });
    const picked = (lines: readonly ShownLine[], side: "old" | "new" | undefined): void => {
      const { snapshot } = latest.current;
      const [first] = lines;
      if (!first) return;
      if (snapshot.mode === "files") {
        const numbers = lines.map((line) => Number(line.key.slice("line:".length)));
        latest.current.actions.comment(lineAnchor({ path: first.path, side: "new", startLine: numbers[0]!, endLine: numbers.at(-1)! }), draftExcerpt(lines.map((line) => line.text)));
        return;
      }
      // Lines between hunks are hidden, so a comment never spans them: it keeps to the first hunk picked.
      const own = lines.filter((line) => line.hunk === first.hunk && line.path === first.path);
      const anchor = draftAnchor(snapshot.files.find((file) => file.path === first.path)!, own.map((line) => line.line!), side);
      if (anchor) latest.current.actions.comment(anchor, draftExcerpt(own.map((line) => line.text)));
    };
    const view = new ReviewViewport(host.current!, { snapshot: props.snapshot, metrics, find: props.find, locale, ...(props.marks ? { marks: props.marks } : {}) }, {
      onPick: picked,
      onCancelDraft: () => latest.current.actions.cancelDraft(),
      onCurrentPath: (path) => latest.current.actions.currentPath(path),
      onTopLine: (line) => latest.current.actions.topLine(line),
      onPosition: ({ top, codeX }) => Object.assign(latest.current.place, { top, codeX }),
      onSelectionSeed: (text) => latest.current.actions.selectionSeed(text),
      onUnfold: (path) => latest.current.actions.toggleCollapsed(path),
    }, cellRenderer(actions, probe.current!), measureFor(host.current!), props.syntax);
    viewport.current = view;
    drawn.current = props.snapshot;
    if (!props.request) {
      view.scrollTo(top);
      view.setCodeX(codeX);
    }
    props.onViewport?.(view);
    // The bundled fonts may arrive after the first layout; widths are measured again then.
    void document.fonts?.ready.then(() => viewport.current === view && view.update({ ...view.input }, true));
    return () => {
      viewport.current = undefined;
      render(null, view.draftSlot);
      view.destroy();
    };
  }, [props.syntax]);

  useLayoutEffect(() => {
    const view = viewport.current!;
    const { snapshot, marks, find } = props;
    if (view.input.snapshot === snapshot && view.input.metrics === metrics && view.input.marks === marks && view.input.locale === locale) {
      if (view.input.find !== find) view.updateFind(find);
      return;
    }
    view.update({ snapshot, metrics, find, locale, ...(marks ? { marks } : {}) }, keepsPlace(drawn.current, snapshot));
    drawn.current = snapshot;
  }, [props.snapshot, props.marks, props.find, metrics, locale]);

  useLayoutEffect(() => {
    viewport.current!.scroller.setAttribute("aria-label", t(props.snapshot.mode === "files" ? "hud.review.files.accessibilityLabel" : "hud.review.changes.accessibilityLabel"));
  }, [props.snapshot.mode, locale]);

  const { draft, mode } = props.snapshot;
  useLayoutEffect(() => {
    const { draftSlot } = viewport.current!;
    if (!draft || draft.origin !== mode) return render(null, draftSlot);
    render(
      <DraftEditor
        key={draft.id} draft={draft} initialText={props.draftText} onSubmit={props.actions.submitDraft} onCancel={props.actions.cancelDraft}
        onText={(text) => { props.actions.draftText(text); viewport.current?.revealDraftInput(); }}
      />, draftSlot);
  });

  useLayoutEffect(() => {
    const { request } = props;
    if (!request) return;
    if (mode === "files") viewport.current!.scrollToLine(request.line ?? 1);
    else viewport.current!.scrollToFile(request.path, request.line);
  }, [props.request?.token]);

  // What was asked of an earlier viewer is done: one built again starts where it was left.
  const done = useRef({ focus: props.draftFocus?.token, reveal: props.reveal?.token });
  useLayoutEffect(() => {
    if (!props.draftFocus || done.current.focus === props.draftFocus.token) return;
    done.current.focus = props.draftFocus.token;
    viewport.current!.focusDraft(props.draftFocus.how);
  }, [props.draftFocus?.token]);

  useEffect(() => {
    if (!props.reveal || done.current.reveal === props.reveal.token) return;
    done.current.reveal = props.reveal.token;
    viewport.current!.showMatch(props.reveal.match);
  }, [props.reveal?.token]);

  return (
    <div class="rv-viewer" ref={host}>
      <div class="rv-probe rv-comment-text" ref={probe} aria-hidden="true" />
      <CodeScrollbar viewport={viewport} />
    </div>
  );
}
