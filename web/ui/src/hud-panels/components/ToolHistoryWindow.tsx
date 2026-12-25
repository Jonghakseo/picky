/**
 * The tool history window: every call of a turn or of the whole conversation, each opening in place
 * (Picky/HUD/ToolHistory/PickyToolHistoryViewerWindowView.swift, PickyToolHistoryEntryView.swift, PickyToolHistoryDetailView.swift,
 * PickyToolHistoryContentView.swift).
 */
import type { PickyToolActivity } from "@src/protocol";
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { Icon } from "../../icon/Icon";
import { currentLocale, t } from "../copy";
import { jsonObject, stringOf } from "../model/json";
import { openablePath, type PathPlace } from "../model/paths";
import type { ToolDetail, ToolDetails } from "../model/tool-detail";
import {
  bashOutput, durationText, filterEntries, HISTORY_CATEGORIES, isFiltering, lineCount, nameColumnCharacters, needsOriginalArguments, NO_FILTER, recordView, statusText, ToolEntries,
  type HistoryFilter, type RecordView, type TodoItem, type ToolEntry, type ToolHistoryRange,
} from "../model/tool-history";
import { panelStyle, TEXT_BLOCK_LINES } from "../pending-tokens";
import { AlertDialog, classes, commandKey, hasCommand, HeadText, isTyping, keepKeyboard, Menu, MenuButton, MiddleText, Spinner, ToolButton, useChanges, useWindowKeyboard, type MenuItem, type PanelActions } from "./parts";
import { StatusIcon } from "./WorkProcessPanel";

export interface ToolHistoryWindowProps {
  /** The Pickle's name. */
  title: string;
  tools: readonly PickyToolActivity[];
  /** The range the window was opened with; both ends open is the whole conversation. */
  range: ToolHistoryRange;
  details: ToolDetails;
  place: PathPlace;
  actions: PanelActions;
  /** Reads the calls again. */
  onRefresh(): void;
  onClose(): void;
}

const isWhole = (range: ToolHistoryRange): boolean => range.start === undefined && range.end === undefined;

export function ToolHistoryWindow({ title, tools, range, details, place, actions, onRefresh, onClose }: ToolHistoryWindowProps): JSX.Element {
  const [showsWhole, setShowsWhole] = useState(isWhole(range));
  const [filter, setFilter] = useState<HistoryFilter>(NO_FILTER);
  const [showsSearch, setShowsSearch] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const search = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLElement>(null);
  useWindowKeyboard(root);
  // Opened again for another turn, the window shows that one.
  useEffect(() => setShowsWhole(isWhole(range)), [range.start, range.end]);
  const known = useMemo(() => new ToolEntries(place), [place.home, place.cwd]);
  const entries = useMemo(() => known.in(showsWhole ? {} : range, tools), [known, tools, showsWhole, range.start, range.end]);
  const shown = useMemo(() => filterEntries(entries, filter), [entries, filter]);
  const filters = isFiltering(filter);
  const setQuery = (query: string): void => setFilter((held) => ({ ...held, query }));
  const openSearch = (): void => { setShowsSearch(true); requestAnimationFrame(() => search.current?.focus()); };
  const closeSearch = (): void => { setShowsSearch(false); setQuery(""); };
  const toggleRow = (id: string): void => setExpanded((held) => { const next = new Set(held); if (!next.delete(id)) next.add(id); return next; });

  const onKeyDown = (event: KeyboardEvent): void => {
    if (isTyping(event) || !hasCommand(event) || event.shiftKey) return;
    const key = commandKey(event);
    if (key !== "f" && key !== "w") return;
    event.preventDefault();
    if (key === "f") openSearch();
    else onClose();
  };
  const options: MenuItem[] = [
    ...HISTORY_CATEGORIES.map((category): MenuItem => ({
      title: category, isChecked: filter.categories.has(category),
      perform: () => setFilter((held) => { const categories = new Set(held.categories); if (!categories.delete(category)) categories.add(category); return { ...held, categories }; }),
    })),
    "divider",
    { title: t("hud.toolHistory.failuresOnly"), isChecked: filter.failuresOnly, perform: () => setFilter((held) => ({ ...held, failuresOnly: !held.failuresOnly })) },
    { title: t("hud.toolHistory.filter.clear"), isDisabled: !filters, perform: () => setFilter(NO_FILTER) },
    "divider",
    { title: t("hud.toolHistory.collapseAll"), perform: () => setExpanded(new Set()) },
    { title: t("hud.toolHistory.refresh"), perform: onRefresh },
  ];
  return (
    <main ref={root} class="pn pn-history" style={{ ...panelStyle, "--pn-name-column": `${nameColumnCharacters(shown.map((entry) => entry.displayName))}ch` }} tabIndex={-1} onKeyDown={onKeyDown} {...keepKeyboard(() => root.current)}>
      <header class="pn-history-header" data-window-drag>
        <h1 title={title}>{title}</h1>
        <span class="pn-spacer" />
        {isWhole(range) ? null : (
          <MenuButton label={t("hud.toolHistory.viewOptions")} items={[
            { title: t("hud.toolHistory.scope.turn"), isChecked: !showsWhole, perform: () => setShowsWhole(false) },
            { title: t("hud.toolHistory.scope.session"), isChecked: showsWhole, perform: () => setShowsWhole(true) },
          ]}>{showsWhole ? t("hud.toolHistory.scope.session") : t("hud.toolHistory.scope.turn")}</MenuButton>
        )}
        <ToolButton symbol="magnifyingglass" label={t("hud.toolHistory.search.accessibilityLabel")} aria-pressed={showsSearch} onClick={showsSearch ? closeSearch : openSearch} />
        <MenuButton symbol={filters ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle"} isActive={filters} label={t("hud.toolHistory.viewOptions")} items={options} />
      </header>
      {showsSearch ? (
        <div class="pn-history-search">
          <input ref={search} class="pn-field" type="text" value={filter.query} placeholder={t("hud.toolHistory.search.placeholder")} aria-label={t("hud.toolHistory.search.accessibilityLabel")} onInput={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => { if (event.key === "Escape" && !isTyping(event)) { event.preventDefault(); event.stopPropagation(); closeSearch(); } }} />
        </div>
      ) : null}
      {filters ? <p class="pn-history-count"><span role="status">{t("hud.toolHistory.filter.resultCount", shown.length, entries.length)}</span><button type="button" class="pn-link" onClick={() => setFilter(NO_FILTER)}>{t("hud.toolHistory.filter.clear")}</button></p> : null}
      <div class="pn-scroll pn-history-list">
        {shown.length === 0 ? <p class="pn-history-empty">{entries.length === 0 ? t("hud.toolHistory.empty") : t("hud.toolHistory.filter.empty")}</p> : shown.map((entry) => (
          <HistoryRow key={entry.id} entry={entry} isExpanded={expanded.has(entry.id)} onToggle={() => toggleRow(entry.id)} details={details} place={place} actions={actions} />
        ))}
      </div>
    </main>
  );
}

interface RowProps { entry: ToolEntry; details: ToolDetails; place: PathPlace; actions: PanelActions }

function HistoryRow({ entry, isExpanded, onToggle, ...rest }: RowProps & { isExpanded: boolean; onToggle: () => void }): JSX.Element {
  return (
    <article class={classes("pn-entry", isExpanded && "is-expanded")}>
      <button type="button" class="pn-entry-row" title={entry.title} aria-expanded={isExpanded} onClick={onToggle}>
        <StatusIcon status={entry.status} />
        <span class="pn-entry-name" title={entry.name}><MiddleText text={entry.displayName} /></span>
        <span class="pn-entry-title">{entry.title.split("\n")[0]}</span>
        {entry.context === undefined ? null : <HeadText class="pn-entry-context" text={entry.context} />}
        <span class="pn-spacer" />
        {entry.status === "running" ? <span class="pn-status pn-tone-info">{t("hud.conversation.status.running")}</span>
          : entry.durationMs === undefined ? null : <span class="pn-facts-duration" title={t("hud.toolHistory.duration", entry.durationMs)}>{durationText(entry.durationMs)}</span>}
        <span class="pn-chevron"><Icon name={isExpanded ? "chevron.down" : "chevron.right"} size={12} /></span>
      </button>
      {isExpanded ? <div class="pn-entry-detail"><EntryDetailView entry={entry} {...rest} /></div> : null}
    </article>
  );
}

type Extra = "arguments" | "response" | "attempted" | "timing";

function EntryDetailView({ entry, details, place, actions }: RowProps): JSX.Element {
  const { arguments: args, result } = details.of(entry.id);
  useChanges((listener) => { const stops = [args.subscribe(listener), result.subscribe(listener)]; return () => stops.forEach((stop) => stop()); }, [args, result]);
  const [extra, setExtra] = useState<Extra | undefined>(undefined);
  useEffect(() => {
    if (result.state === "idle") void result.load();
    if (args.state === "idle") void args.load();
    // A closed row stops its reads and drops the text.
    return () => { result.cancel(); args.cancel(); };
  }, [args, result]);
  const wasRunning = useRef(entry.status === "running");
  useEffect(() => {
    if (wasRunning.current && entry.status !== "running" && result.state === "pending") void result.load();
    wasRunning.current = entry.status === "running";
  }, [entry.status]);

  const isFailed = entry.status === "failed";
  const argumentsText = args.state === "ready" ? args.text : undefined;
  const view = useMemo(() => recordView(entry, argumentsText, result.structuredResult), [entry.name, entry.status, argumentsText, result.structuredResult]);
  const parsed = useMemo(() => jsonObject(argumentsText), [argumentsText]);
  const output = entry.category === "bash" && result.state === "ready" ? bashOutput(result.text) : undefined;
  const isGone = args.state === "sourceChanged" || result.state === "sourceChanged";
  // The stored preview stands in only while the original cannot be read and still belongs to this conversation.
  const stored = !isGone && (result.state === "unsupported" || result.state === "unavailable" || result.state === "failed") ? entry.result : undefined;
  const path = entry.category === "read" || entry.category === "edit" || entry.category === "write" ? ["path", "file", "file_path", "filePath"].map((key) => stringOf(parsed[key])).find((value) => value !== undefined) : undefined;
  const command = entry.category === "bash" ? stringOf(parsed.command) : undefined;
  const toggle = (which: Extra): void => setExtra(extra === which ? undefined : which);
  const response = (isRaw: boolean): JSX.Element => <ResultText result={result} stored={stored} isFailed={isFailed} output={isRaw ? undefined : output} />;

  const more: MenuItem[] = [
    ...(isFailed && view ? [{ title: t("hud.toolHistory.attempted"), perform: () => setExtra("attempted") }] : []),
    { title: t("hud.toolHistory.timing"), perform: () => setExtra("timing") },
    ...(args.state === "failed" || args.state === "unavailable" || args.state === "pending" ? [{ title: t("hud.toolHistory.retryArguments"), perform: () => void args.load() }] : []),
  ];
  const plainHead = (
    <>
      {path === undefined ? null : <FileLink path={path} place={place} actions={actions} />}
      {command === undefined ? null : <TextBlock text={`$ ${command}`} tone="secondary" />}
    </>
  );
  return (
    <>
      <div class="pn-entry-actions">
        {output?.exitCode === undefined ? null : <span class={output.exitCode === 0 ? "pn-tone-secondary" : "pn-tone-destructive"}>{t("hud.toolHistory.exitCode", output.exitCode)}</span>}
        {output ? <span class="pn-tone-secondary">{t("hud.toolHistory.outputLineCount", lineCount(output.body))}</span> : null}
        <span class="pn-spacer" />
        <button type="button" class="pn-text-action" disabled={result.state !== "ready" && !stored} onClick={() => actions.copyText(stored?.text ?? result.text)}>{stored ? t("hud.toolHistory.detail.copyPreview") : t("hud.toolHistory.detail.copyAll")}</button>
        <button type="button" class="pn-text-action" aria-pressed={extra === "arguments"} onClick={() => toggle("arguments")}>{t("hud.toolHistory.detail.arguments")}</button>
        <button type="button" class="pn-text-action" aria-pressed={extra === "response"} onClick={() => toggle("response")}>{t("hud.toolHistory.rawResponse")}</button>
        <MenuButton symbol="ellipsis" label={t("hud.toolHistory.more")} items={more} />
      </div>
      {isGone ? <p class="pn-note">{t("hud.toolHistory.detail.sourceChanged")}</p>
        : isFailed ? <>{plainHead}{response(false)}</>
          : view ? <><RecordViewer view={view} place={place} actions={actions} />{(view.kind === "ask" && view.state === "unavailable") || result.state !== "ready" ? response(false) : null}</>
            : (
              <>
                {plainHead}
                {entry.detail.kind === "subagent" ? <><p class="pn-note">{entry.detail.agents.join(", ")}</p>{entry.detail.task === undefined ? null : <p class="pn-prose pn-text">{entry.detail.task}</p>}</> : null}
                {response(false)}
                {/* A tool that changes things must not pass for a complete view while its input is missing. */}
                {needsOriginalArguments(entry.name) && args.state !== "ready" ? <p class="pn-note">{t("hud.toolHistory.argumentsUnavailable")}</p> : null}
              </>
            )}
      {result.attachmentsOmitted ? <p class="pn-note">{t("hud.toolHistory.detail.attachmentsOmitted")}</p> : null}
      {extra === undefined ? null : (
        <section class="pn-extra">
          <header>
            <h3>{{ arguments: t("hud.toolHistory.detail.arguments"), response: t("hud.toolHistory.rawResponse"), attempted: t("hud.toolHistory.attempted"), timing: t("hud.toolHistory.timing") }[extra]}</h3>
            <button type="button" class="pn-extra-close" aria-label={t("hud.toolHistory.detail.close")} onClick={() => setExtra(undefined)}><Icon name="xmark" size={12} /></button>
          </header>
          {extra === "response" ? response(true) : null}
          {extra === "arguments" ? (argumentsText === undefined ? <p class="pn-note">{t("hud.toolHistory.argumentsUnavailable")}</p> : <TextBlock text={argumentsText} />) : null}
          {extra === "attempted" && view ? <RecordViewer view={view} place={place} actions={actions} /> : null}
          {extra === "timing" ? <Timing entry={entry} /> : null}
        </section>
      )}
    </>
  );
}

function Timing({ entry }: { entry: ToolEntry }): JSX.Element {
  if (entry.startedAt === undefined && entry.durationMs === undefined) return <p class="pn-note">{t("hud.toolHistory.detail.empty")}</p>;
  return (
    <p class="pn-timing pn-text">
      {entry.startedAt === undefined ? null : <span>{new Intl.DateTimeFormat(currentLocale(), { timeStyle: "medium" }).format(new Date(entry.startedAt))}</span>}
      {entry.durationMs === undefined ? null : <span>{t("hud.toolHistory.duration", entry.durationMs)}</span>}
    </p>
  );
}

function ResultText({ result, stored, isFailed, output }: { result: ToolDetail; stored: ToolEntry["result"]; isFailed: boolean; output: ReturnType<typeof bashOutput> | undefined }): JSX.Element {
  const problem = { pending: t("hud.toolHistory.detail.pending"), unavailable: t("hud.toolHistory.detail.unavailable"), sourceChanged: t("hud.toolHistory.detail.sourceChanged"), unsupported: t("hud.toolHistory.detail.unsupported"), failed: t("hud.toolHistory.detail.failed") };
  const tone = isFailed ? "destructive" : "body";
  return (
    <>
      {result.state === "idle" || result.state === "loading" ? <p class="pn-note pn-loading" role="status"><Spinner />{t("hud.toolHistory.detail.loading")}</p>
        : result.state !== "ready" ? <p class="pn-note" role="status">{problem[result.state]}</p>
          // Merged stdout and stderr: no line can be called an error, so a failed command keeps its color and gets an edge.
          : output ? <TextBlock text={output.body} hasEdge={isFailed} /> : <TextBlock text={result.text} tone={tone} />}
      {stored ? <><p class="pn-note">{stored.isTruncated ? t("hud.toolHistory.detail.storedPreviewTruncated") : t("hud.toolHistory.detail.storedPreview")}</p><TextBlock text={stored.text} tone={tone} /></> : null}
      {result.state === "pending" || result.state === "unavailable" || result.state === "failed" ? <button type="button" class="pn-link" onClick={() => void result.load()}>{t("hud.toolHistory.detail.retry")}</button> : null}
    </>
  );
}

/** As high as its text up to 16 lines, then it scrolls both ways; lines never wrap. */
const TextBlock = ({ text, tone = "body", hasEdge = false }: { text: string; tone?: "body" | "secondary" | "destructive"; hasEdge?: boolean }): JSX.Element =>
  <pre class={classes("pn-block", `is-${tone}`, hasEdge && "has-edge")} style={{ "--pn-block-lines": TEXT_BLOCK_LINES }} tabIndex={0}>{text || t("hud.toolHistory.detail.empty")}</pre>;

function FileLink({ path, place, actions }: { path: string; place: PathPlace; actions: PanelActions }): JSX.Element {
  const [menu, setMenu] = useState<{ x: number; y: number } | undefined>(undefined);
  const [hasFailed, setFailed] = useState(false);
  const file = openablePath(path, place);
  const attempt = async (opened: Promise<boolean>): Promise<void> => { if (!(await opened)) setFailed(true); };
  const items: MenuItem[] = [
    ...(file === undefined ? [] : [{ title: t("hud.artifacts.action.open"), perform: () => void attempt(actions.openFile(file)) }, { title: t("hud.artifacts.action.reveal"), perform: () => void attempt(actions.revealFile(file)) }, "divider" as const]),
    { title: t("hud.toolHistory.file.copyPath"), perform: () => actions.copyText(file ?? path) },
  ];
  const onContextMenu = (event: MouseEvent): void => { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY }); };
  return (
    <div class="pn-file" onContextMenu={onContextMenu}>
      {file === undefined ? <span class="pn-file-path pn-text">{path}</span>
        : <button type="button" class="pn-file-path is-link" title={t("hud.toolHistory.file.open.help")} aria-label={t("hud.toolHistory.file.open.accessibilityLabel", path)} onClick={() => void attempt(actions.openFile(file))}>{path}</button>}
      {menu ? <Menu items={items} at={menu} onClose={() => setMenu(undefined)} /> : null}
      {hasFailed ? <AlertDialog title={t("hud.toolHistory.file.unavailable")} message={path} onCancel={() => setFailed(false)} buttons={[{ title: t("hud.toolHistory.detail.close"), role: "primary", perform: () => setFailed(false) }]} /> : null}
    </div>
  );
}

const TODO_SYMBOLS = { done: "checkmark", active: "circle.dotted", pending: "circle", added: "plus", removed: "minus" } as const;
const todoLabel = (marker: TodoItem["marker"]): string =>
  ({ done: t("hud.todo.status.completed"), active: t("hud.todo.status.inProgress"), pending: t("hud.todo.status.pending"), added: t("hud.toolHistory.diff.added"), removed: t("hud.toolHistory.diff.removed") })[marker];

/** A record of what was asked for, from the saved input: never a cut preview, nor the file as it is now. */
function RecordViewer({ view, place, actions }: { view: RecordView; place: PathPlace; actions: PanelActions }): JSX.Element {
  switch (view.kind) {
    case "edit": return (
      <>
        {view.file === undefined ? null : <FileLink path={view.file} place={place} actions={actions} />}
        <div class="pn-changes" tabIndex={0}>{view.changes.map((change, index) => <div key={index} class="pn-change"><ChangeText text={change.oldText} isAdded={false} /><ChangeText text={change.newText} isAdded /></div>)}</div>
      </>
    );
    case "write": return <>{view.file === undefined ? null : <FileLink path={view.file} place={place} actions={actions} />}<TextBlock text={view.content} /></>;
    case "todo": {
      const done = view.items.filter((item) => item.marker === "done").length;
      return (
        <>
          {view.isSnapshot ? <p class="pn-note" aria-label={t("hud.toolHistory.todoProgress", done, view.items.length)}>{done} / {view.items.length}</p> : null}
          <ul class="pn-todos pn-text">{view.items.map((item, index) => <li key={index} class={`is-${item.marker}`}><Icon name={TODO_SYMBOLS[item.marker]} size={14} label={todoLabel(item.marker)} /><span>{item.text}</span></li>)}</ul>
        </>
      );
    }
    case "ask": return (
      <>
        <dl class="pn-asked pn-text">{view.questions.map((question, index) => (
          <div key={index}>
            <dt>{question.prompt}</dt>
            {view.state !== "answered" ? null : question.answers === undefined ? <dd class="is-quiet">{t("hud.toolHistory.ask.noAnswer")}</dd>
              : question.answers.length === 0 ? <dd class="is-quiet">{t("hud.toolHistory.ask.emptySelection")}</dd>
                : question.answers.map((answer, at) => <dd key={at}>{question.type === "text" ? null : <Icon name="checkmark" size={12} />}{answer}</dd>)}
          </div>
        ))}</dl>
        {view.state === "answered" ? null : <p class={classes("pn-note", view.state === "awaiting" && "is-waiting")}>{{ awaiting: t("hud.toolHistory.ask.awaiting"), cancelled: t("hud.toolHistory.ask.dismissed"), unavailable: t("hud.toolHistory.ask.unavailable") }[view.state]}</p>}
      </>
    );
  }
}

const ChangeText = ({ text, isAdded }: { text: string; isAdded: boolean }): JSX.Element => (
  <div class={classes("pn-change-text", isAdded ? "is-added" : "is-removed")} role="group" aria-label={isAdded ? t("hud.toolHistory.diff.added") : t("hud.toolHistory.diff.removed")}>
    <span aria-hidden="true">{isAdded ? "+" : "\u2212"}</span><pre>{text || " "}</pre>
  </div>
);
