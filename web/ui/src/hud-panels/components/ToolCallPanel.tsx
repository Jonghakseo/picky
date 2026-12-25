/**
 * One tool call beside the card, with the turn's other calls a step away (Picky/HUD/ToolHistory/PickyToolCallPanelView.swift): a row
 * of facts, the command, and what it produced. Long output scrolls instead of wrapping, so code keeps its columns.
 */
import type { PickyToolActivity } from "@src/protocol";
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { Icon } from "../../icon/Icon";
import { counted, t } from "../copy";
import { openablePath, type PathPlace } from "../model/paths";
import { buildToolCard, toolCardCopyText, type CardDiffLine, type ToolCard } from "../model/tool-card";
import { bodySection, CARD_SYMBOLS, commandSection, factMarks, noteText, placeholderText, subjectText, titleText } from "../model/tool-card-text";
import { hasOriginal, isSettled, loadAction, loadNote, PENDING_RETRY_MS, type ToolDetails } from "../model/tool-detail";
import { durationText, type ToolEntry } from "../model/tool-history";
import { hudTokens } from "../../desktop/tokens/hud";
import { classes, CopyButton, HeadText, isTyping, OpenFileLink, PanelHeader, Spinner, ToolButton, ToolDivider, useChanges, type BackAction, type PanelActions } from "./parts";

const { lineLimit, matchLimit } = hudTokens.toolCallPanelBody;
const { commandFold } = hudTokens.toolCallPanelContent;

export interface ToolCallPanelProps {
  /** The turn's calls, in order, and their entries (`ToolEntries.in`). */
  tools: readonly PickyToolActivity[];
  entries: readonly ToolEntry[];
  selectedId: string;
  /** Kept by the page while the panel is open; `close()` it with the panel. */
  details: ToolDetails;
  place: PathPlace;
  back?: BackAction | undefined;
  actions: PanelActions;
  /** Also marks the row in the conversation's call list. */
  onSelect(toolCallId: string): void;
  onDetach(): void;
  onClose(): void;
}

export function ToolCallPanel(props: ToolCallPanelProps): JSX.Element {
  const { entries, tools, selectedId, onSelect } = props;
  const index = entries.findIndex((entry) => entry.id === selectedId);
  const entry = entries[index];
  const tool = tools.find((item) => item.toolCallId === selectedId);
  const step = (by: 1 | -1): void => { const next = index < 0 ? undefined : entries[index + by]; if (next) onSelect(next.id); };
  const root = useRef<HTMLElement>(null);
  // At either end the button that was pressed turns off and drops the keyboard; the panel keeps it.
  useLayoutEffect(() => {
    const held = document.activeElement as HTMLButtonElement | null;
    if (held && root.current!.contains(held) && held.disabled) root.current!.focus({ preventScroll: true });
  }, [selectedId]);
  // Alt leaves the plain arrows to scroll the output.
  const onKeyDown = (event: KeyboardEvent): void => {
    if (isTyping(event) || !event.altKey || event.ctrlKey || event.metaKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    step(event.key === "ArrowUp" ? -1 : 1);
  };
  return (
    <section ref={root} class="pn-call" tabIndex={-1} onKeyDown={onKeyDown}>
      {entry && tool ? <CallContent {...props} entry={entry} tool={tool} index={index} onStep={step} /> : (
        <>
          <CallHeader {...props} index={index} onStep={step} />
          <div class="pn-empty"><p>{t("hud.toolHistory.empty")}</p></div>
        </>
      )}
    </section>
  );
}

function CallHeader({ card, isFailed = false, back, entries, index, onStep, onDetach, onClose, actions }: ToolCallPanelProps & { card?: ToolCard; isFailed?: boolean; index: number; onStep: (by: 1 | -1) => void }): JSX.Element {
  return (
    <PanelHeader back={back} symbol={isFailed ? "xmark.circle" : card ? CARD_SYMBOLS[card.icon] : "wrench.and.screwdriver"} isFailed={isFailed} title={card ? titleText(card.title) : ""}>
      {index < 0 ? null : <span class="pn-position" aria-hidden="true">{index + 1} / {entries.length}</span>}
      <ToolButton symbol="chevron.up" label={t("hud.toolCall.panel.previous")} help={t("hud.toolCall.panel.previousHelp")} isDisabled={index <= 0} onClick={() => onStep(-1)} />
      <ToolButton symbol="chevron.down" label={t("hud.toolCall.panel.next")} help={t("hud.toolCall.panel.nextHelp")} isDisabled={index < 0 || index >= entries.length - 1} onClick={() => onStep(1)} />
      <ToolDivider />
      <CopyButton text={card && toolCardCopyText(card)} copyText={actions.copyText} />
      <ToolButton symbol="macwindow" label={t("hud.activity.summary.openHistoryWindow")} onClick={onDetach} />
      <ToolButton symbol="xmark" label={t("hud.report.sidePanel.close")} onClick={onClose} />
    </PanelHeader>
  );
}

function CallContent(props: ToolCallPanelProps & { entry: ToolEntry; tool: PickyToolActivity; index: number; onStep: (by: 1 | -1) => void }): JSX.Element {
  const { entry, tool, details, place, actions } = props;
  const { arguments: args, result } = details.of(entry.id);
  useChanges((listener) => { const stops = [args.subscribe(listener), result.subscribe(listener)]; return () => stops.forEach((stop) => stop()); }, [args, result]);
  const [retries, setRetries] = useState(0);
  const [showsWholeCommand, setShowsWholeCommand] = useState(false);
  const isRunning = entry.status === "running";
  const original = hasOriginal(entry.id);
  const situation = { state: result.state, isRunning, hasOriginal: original, pendingRetries: retries };

  useEffect(() => {
    setRetries(0);
    setShowsWholeCommand(false);
    if (original && args.state === "idle") void args.load();
    // What is still being read when the page is left is given up; what was read stays for coming back.
    return () => { for (const part of [args, result]) if (part.state === "loading") part.cancel(); };
  }, [args, result]);
  const action = loadAction(situation);
  useEffect(() => {
    if (action === "load") void result.load();
    if (action !== "retryAfterPause") return;
    const timer = setTimeout(() => {
      setRetries((count) => count + 1);
      if (result.state === "pending") void result.load();
    }, PENDING_RETRY_MS);
    return () => clearTimeout(timer);
  }, [action, result, retries]);
  // A call that finishes while it is on screen fills in without being opened again.
  const last = useRef({ id: entry.id, isRunning });
  useEffect(() => {
    if (last.current.id === entry.id && last.current.isRunning && !isRunning && original && result.state !== "loading") {
      setRetries(0);
      void result.load();
    }
    last.current = { id: entry.id, isRunning };
  }, [entry.id, isRunning]);

  const isReady = result.state === "ready";
  const input = {
    name: tool.name, failed: entry.status === "failed", arguments: args.state === "ready" ? args.text : tool.argsPreview, result: isReady ? result.text : entry.result?.text,
    // The daemon sends a question's answer as its structured result, not as details.
    details: isReady ? (tool.name === "ask_user_question" ? result.structuredResult : result.details) : undefined,
  };
  const card = useMemo(() => buildToolCard({ ...input, place }), [input.name, input.failed, input.arguments, input.result, input.details, place.cwd, place.home]);
  const note = loadNote(situation);
  const retry = (): void => {
    setRetries(0);
    void result.load();
    if (args.state !== "ready") void args.load();
  };
  const section = bodySection(card);
  const lines = showsWholeCommand ? card.command : card.command.slice(0, commandFold);
  return (
    <>
      <CallHeader {...props} card={card} isFailed={entry.status === "failed"} />
      <div key={entry.id} class="pn-scroll pn-call-body" tabIndex={0}>
        <Facts card={card} entry={entry} place={place} actions={actions} isSettled={isSettled(result.state, original)} />
        {note === "loading" ? <p class="pn-status pn-loading" role="status"><Spinner />{t("hud.toolHistory.detail.loading")}</p> : null}
        {note === "storedPreview" || note === "storedPreviewRetryable" ? (
          <p class="pn-status" role="status">
            {entry.result?.isTruncated ? t("hud.toolHistory.detail.storedPreviewTruncated") : t("hud.toolHistory.detail.storedPreview")}
            {note === "storedPreviewRetryable" ? <><span aria-hidden="true"> · </span><button type="button" class="pn-link" onClick={retry}>{t("hud.toolHistory.detail.retry")}</button></> : null}
          </p>
        ) : null}
        {card.command.length > 0 ? (
          <Section title={commandSection(card)}>
            <div class="pn-code">
              <pre class="pn-command">{card.commandIsShell ? <span class="pn-prompt" aria-hidden="true">$ </span> : null}{lines.join("\n")}</pre>
              {card.command.length > commandFold ? (
                <button type="button" class="pn-link" aria-expanded={showsWholeCommand} onClick={() => setShowsWholeCommand(!showsWholeCommand)}>
                  {showsWholeCommand ? t("hud.toolCall.panel.commandLess") : counted.moreCommandLines(card.command.length - commandFold)}
                </button>
              ) : null}
            </div>
          </Section>
        ) : null}
        {section === undefined ? null : <Section title={section}><CallBody card={card} place={place} actions={actions} /></Section>}
        {card.note ? (
          <p class="pn-status">
            {noteText(card.note)}
            {card.note.kind === "outputTrimmed" && card.note.logPath !== undefined ? (
              <><span aria-hidden="true"> · </span><OpenFileLink path={openablePath(card.note.logPath, place)} title={card.note.logPath} label={t("hud.toolCall.note.openLog")} actions={actions} /></>
            ) : null}
          </p>
        ) : null}
      </div>
    </>
  );
}

const Section = ({ title, children }: { title: string; children: ComponentChildren }): JSX.Element => <section class="pn-section"><h3>{title}</h3>{children}</section>;

function Facts({ card, entry, place, actions, isSettled: settled }: { card: ToolCard; entry: ToolEntry; place: PathPlace; actions: PanelActions; isSettled: boolean }): JSX.Element {
  const subject = subjectText(card);
  const opens = card.openablePath !== undefined && (card.icon === "read" || card.icon === "write" || card.icon === "edit");
  return (
    <div class="pn-facts">
      {card.workingDirectory === undefined ? null : <span class="pn-facts-folder" title={card.workingDirectory}><Icon name="folder" size={13} /><HeadText text={card.workingDirectory} /></span>}
      {subject === undefined ? null : <span class={classes("pn-facts-subject pn-text", card.subjectIsCode && "is-code")}>{subject}</span>}
      {opens ? <OpenFileLink path={openablePath(card.openablePath!, place)} title={card.openablePath!} label={t("hud.toolCall.panel.openFile")} actions={actions} /> : null}
      <span class="pn-spacer" />
      {entry.status === "running" ? <span class="pn-tone-info">{t("hud.conversation.status.running")}</span> : card.placeholder && settled ? <span class="pn-tone-secondary">{placeholderText(card.placeholder)}</span> : null}
      {card.facts.flatMap(factMarks).map((mark, index) => <span key={index} class={`pn-tone-${mark.tone}`}>{mark.text}</span>)}
      {entry.durationMs !== undefined && entry.durationMs >= 100 ? <span class="pn-facts-duration">{durationText(entry.durationMs)}</span> : null}
    </div>
  );
}

function CallBody({ card, place, actions }: { card: ToolCard; place: PathPlace; actions: PanelActions }): JSX.Element | null {
  const { body } = card;
  switch (body.kind) {
    case "none": return null;
    case "code": return <CodeLines lines={body.lines} firstLineNumber={body.firstLineNumber} isFailed={card.failed} />;
    case "prose": return <p class="pn-prose pn-text">{body.lines.slice(0, lineLimit).join("\n")}</p>;
    case "matches": return (
      <div class="pn-code"><pre class="pn-lines" tabIndex={0}>{body.matches.slice(0, matchLimit).map((match, index) => <span key={index}>{index > 0 ? "\n" : ""}{match.location ? <span class="pn-prompt">{match.location}{"  "}</span> : null}{match.text}</span>)}</pre></div>
    );
    case "diff": return <DiffLines lines={body.lines} />;
    case "image": return <CallImage path={body.path} place={place} actions={actions} />;
    case "checklist": return (
      <ul class="pn-checklist">{body.items.map((item, index) => (
        <li key={index} class={`is-${item.status}`}>
          <Icon name={item.status === "completed" ? "checkmark.circle.fill" : item.status === "inProgress" ? "circle.lefthalf.filled" : "circle"} size={14} label={{ completed: t("hud.todo.status.completed"), inProgress: t("hud.todo.status.inProgress"), pending: t("hud.todo.status.pending") }[item.status]} />
          <span>{item.text}</span>
        </li>
      ))}</ul>
    );
    case "answers": return <dl class="pn-answers pn-text">{body.answers.map((answer, index) => <div key={index}><dt>{answer.question}</dt><dd>{answer.answer}</dd></div>)}</dl>;
    case "list": return <ul class="pn-list pn-text">{body.items.map((item, index) => <li key={index}><span class="pn-list-title">{item.title}</span>{item.detail === undefined ? null : <span class="pn-status">{item.detail}</span>}</li>)}</ul>;
  }
}

/** One text for all lines: a long file stays one node, and its columns line up. The numbers are neither selected nor read aloud. */
function CodeLines({ lines, firstLineNumber, isFailed }: { lines: readonly string[]; firstLineNumber: number | undefined; isFailed: boolean }): JSX.Element {
  const shown = lines.slice(0, lineLimit);
  return (
    <>
      <div class="pn-code pn-numbered">
        {firstLineNumber === undefined ? null : <pre class="pn-numbers" aria-hidden="true">{shown.map((_, index) => firstLineNumber + index).join("\n")}</pre>}
        <pre class={classes("pn-lines", isFailed && "is-failed")} tabIndex={0}>{shown.join("\n")}</pre>
      </div>
      {lines.length > shown.length ? <p class="pn-status">{t("hud.toolCall.panel.linesCapped", shown.length)}</p> : null}
    </>
  );
}

const DIFF_SIGNS = { added: "+", removed: "\u2212", context: " ", gap: " " } as const;

const DiffLines = ({ lines }: { lines: readonly CardDiffLine[] }): JSX.Element => (
  <div class="pn-code pn-diff pn-text">
    {lines.slice(0, lineLimit).map((line, index) => (
      <div key={index} class={`pn-diff-line is-${line.kind}`}><span class="pn-diff-number">{line.kind === "gap" ? "\u22ef" : line.number}</span><span class="pn-diff-sign">{DIFF_SIGNS[line.kind]}</span><span class="pn-diff-text">{line.text || " "}</span></div>
    ))}
  </div>
);

/** The image a read looked at, from disk. Temporary screenshots are often gone by now. */
function CallImage({ path, place, actions }: { path: string; place: PathPlace; actions: PanelActions }): JSX.Element | null {
  const [source, setSource] = useState<string | "missing" | undefined>(undefined);
  const file = openablePath(path, place);
  useEffect(() => {
    let isCurrent = true;
    setSource(undefined);
    void Promise.resolve(file === undefined ? undefined : actions.readImage(file)).catch(() => undefined).then((found) => { if (isCurrent) setSource(found ?? "missing"); });
    return () => { isCurrent = false; };
  }, [file]);
  if (source === undefined) return null;
  if (source === "missing") return <p class="pn-status">{t("hud.toolCall.panel.fileMissing")}</p>;
  return <div class="pn-image"><img src={source} alt="" onError={() => setSource("missing")} /><OpenFileLink path={file} title={path} label={t("hud.toolCall.panel.openFile")} actions={actions} /></div>;
}
