/** What the current request thought and ran (Picky/HUD/WorkProcess/PickyWorkProcessPanelView.swift). */
import type { JSX } from "preact";
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { Icon } from "../../icon/Icon";
import { counted, t } from "../copy";
import { durationText, statusText, type ToolEntry, type ToolStatus } from "../model/tool-history";
import { foldedRun, thoughtLabel, workCopyText, WorkProcess, workSummary, type Thought, type WorkInput } from "../model/work-process";
import { FOLLOW_DISTANCE } from "../pending-tokens";
import { classes, CopyButton, MiddleText, PanelHeader, ToolButton, type BackAction, type PanelActions } from "./parts";

export interface WorkProcessPanelProps {
  /** A new object for every change of the Pickle. */
  work: WorkInput;
  back?: BackAction | undefined;
  actions: Pick<PanelActions, "copyText">;
  /** Opens a call on top of this page. */
  onOpenCall(toolCallId: string): void;
  /** Closes the panel and opens the request's calls in the tool history window. */
  onDetach(): void;
  onClose(): void;
}

export function WorkProcessPanel({ work, back, actions, onOpenCall, onDetach, onClose }: WorkProcessPanelProps): JSX.Element {
  const process = useRef(new WorkProcess());
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const items = useMemo(() => {
    if (process.current.update(work)) setExpanded(new Set());
    return process.current.items;
  }, [work]);
  const scroller = useRef<HTMLDivElement>(null);
  /** False once the reader scrolls up from the newest item, so new text stops pulling the list down. */
  const isFollowing = useRef(true);
  useLayoutEffect(() => {
    const node = scroller.current;
    if (node && isFollowing.current) node.scrollTop = node.scrollHeight;
  }, [items]);
  const onScroll = ({ currentTarget: node }: { currentTarget: HTMLElement }): void => { isFollowing.current = node.scrollTop + node.clientHeight >= node.scrollHeight - FOLLOW_DISTANCE; };

  return (
    <section class="pn-work" tabIndex={-1} aria-label={t("hud.workProcess.title")}>
      <PanelHeader back={back} symbol="list.bullet.rectangle" title={t("hud.workProcess.title")}>
        <CopyButton text={items.length === 0 ? undefined : workCopyText(items)} copyText={actions.copyText} />
        <ToolButton symbol="macwindow" label={t("hud.activity.summary.openHistoryWindow")} onClick={onDetach} />
        <ToolButton symbol="xmark" label={t("hud.report.sidePanel.close")} onClick={onClose} />
      </PanelHeader>
      {items.length === 0 ? (
        <div class="pn-empty"><strong>{t("hud.workProcess.empty.title")}</strong><p>{t("hud.workProcess.empty.body")}</p></div>
      ) : (
        <div ref={scroller} class="pn-scroll pn-work-list" tabIndex={0} onScroll={onScroll}>
          <p class="pn-status">{workSummary(items)}</p>
          {items.map((item) => (item.kind === "thought" ? <ThoughtView key={item.id} thought={item.thought} /> : (
            <ToolRun key={item.id} entries={item.entries} isExpanded={expanded.has(item.id)} onExpand={() => setExpanded((known) => new Set(known).add(item.id))} onOpenCall={onOpenCall} />
          )))}
          <p class="pn-work-footnote">{t("hud.workProcess.footnote")}</p>
        </div>
      )}
    </section>
  );
}

const ThoughtView = ({ thought }: { thought: Thought }): JSX.Element => (
  <article class={classes("pn-thought", thought.isLive && "is-live")}>
    <h3>{thoughtLabel(thought)}</h3>
    <p class="pn-text">{thought.text}</p>
  </article>
);

function ToolRun({ entries, isExpanded, onExpand, onOpenCall }: { entries: readonly ToolEntry[]; isExpanded: boolean; onExpand: () => void; onOpenCall: (id: string) => void }): JSX.Element {
  const { leading, hiddenCount, running } = foldedRun(entries, isExpanded);
  const list = useRef<HTMLDivElement>(null);
  const expand = (): void => {
    onExpand();
    // The row that was pressed is gone: the keyboard goes on with the first call it hid.
    requestAnimationFrame(() => list.current?.querySelectorAll<HTMLElement>("button")[leading.length]?.focus({ preventScroll: true }));
  };
  const row = (entry: ToolEntry): JSX.Element => <WorkToolRow key={entry.id} entry={entry} onOpen={() => onOpenCall(entry.id)} />;
  return (
    <div ref={list} class="pn-work-run">
      {leading.map(row)}
      {hiddenCount > 0 ? (
        <button type="button" class="pn-work-row is-more" aria-expanded="false" onClick={expand}>
          <span class="pn-work-icon"><Icon name="ellipsis" size={14} /></span>
          <span class="pn-work-more">{counted.moreTools(hiddenCount)}</span>
          <span class="pn-chevron"><Icon name="chevron.down" size={12} /></span>
        </button>
      ) : null}
      {running ? row(running) : null}
    </div>
  );
}

function WorkToolRow({ entry, onOpen }: { entry: ToolEntry; onOpen: () => void }): JSX.Element {
  const isRunning = entry.status === "running";
  return (
    <button type="button" class={classes("pn-work-row", isRunning && "is-running")} title={entry.title} aria-description={t("hud.toolCall.row.hint")} onClick={onOpen}>
      <StatusIcon status={entry.status} />
      <span class="pn-work-name">{entry.displayName}</span>
      <MiddleText class="pn-work-title" text={entry.title} />
      {isRunning ? <span class="pn-work-running">{t("hud.conversation.status.running")}</span> : <span class="pn-work-duration">{durationText(entry.durationMs)}</span>}
      <span class="pn-chevron"><Icon name="chevron.right" size={12} /></span>
    </button>
  );
}

const STATUS_SYMBOLS = { succeeded: "checkmark", failed: "xmark.circle", running: "ellipsis.circle" } as const;

/** `PickyToolHistoryStatusIcon`. */
export const StatusIcon = ({ status }: { status: ToolStatus }): JSX.Element => <span class={`pn-status-icon is-${status}`} title={statusText(status)}><Icon name={STATUS_SYMBOLS[status]} size={14} label={statusText(status)} /></span>;
