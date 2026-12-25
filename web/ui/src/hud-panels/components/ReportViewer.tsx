/**
 * A message as a report, in the side panel or as the tabs of a Pickle's report window
 * (Picky/HUD/Artifacts/PickyReportViewer.swift, PickyReportWindowComponents.swift). The text is a reading document (src/reading/); search, outline
 * and the reading place work on the blocks it drew, so they follow whatever it draws.
 */
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../../icon/Icon";
import { ReadingDocument } from "../../reading/ReadingDocument";
import { t } from "../copy";
import { matchingBlocks, OUTLINE_PUSHED_FROM, outlineOf, sameBlock, sectionSummary, stepMatch, tabTitle, zoomed, type OutlineEntry, type ReportBlock, type ReportDocument } from "../model/report";
import { panelStyle } from "../pending-tokens";
import { glide } from "./glide";
import { classes, commandKey, hasCommand, isTyping, keepKeyboard, MenuButton, PanelHeader, ToolButton, ToolDivider, useCopy, useWindowKeyboard, type BackAction, type PanelActions } from "./parts";

/** Kept by the page for every report, and across restarts. */
export interface ReportPreferences { zoom: number; showsOutline: boolean }

/** What was being read: the block at the top, how far it was from the edge, and the blocks it was one of. */
export interface ReadingPlace { id: string; index: number; offset: number; blocks: ReportBlock[] }

export interface Reading { place?: ReadingPlace | undefined; query?: string | undefined; /** The match the reader was at, named as `currentMatch`. */ match?: string | undefined }

interface ViewerProps {
  document: ReportDocument;
  preferences: ReportPreferences;
  onPreferences(next: ReportPreferences): void;
  actions: Pick<PanelActions, "copyText" | "openUrl">;
  /** Shows the report's saved Markdown file in the file manager. */
  onRevealFile(): void;
  /** Opens a path the text names. */
  onOpenPath(path: string): void;
  /** Outlives the viewer: the same report opens again where the reader was, and a search that was open is open again (`PickyReportSidePanelContent`). */
  reading?: Reading;
  /** Counts the reports that were opened here, the same one again too: each is searched from its start. */
  openings?: number;
}

export interface ReportPanelProps extends ViewerProps { back?: BackAction | undefined; onDetach(): void; onClose(): void }

/** The side panel's report page. */
export const ReportPanel = ({ back, onDetach, onClose, ...viewer }: ReportPanelProps): JSX.Element => (
  <ReportViewer {...viewer} onClose={onClose} chrome={(tools, outline) => (
    <PanelHeader back={back} title={viewer.document.title} subtitle={sectionSummary(outline) ?? ""}>
      {tools}
      <ToolDivider />
      <ToolButton symbol="macwindow" label={t("hud.report.sidePanel.detach")} onClick={onDetach} />
      <ToolButton symbol="xmark" label={t("hud.report.sidePanel.close")} onClick={onClose} />
    </PanelHeader>
  )} />
);

export interface ReportWindowProps extends Omit<ViewerProps, "document"> {
  /** The Pickle as the dock shows it. `color` is a CSS color: the dock group's. */
  pickle: { title: string; groupName?: string; color: string };
  tabs: readonly ReportDocument[];
  selectedId: string;
  onSelectTab(id: string): void;
  onCloseTab(id: string): void;
  onOpenPickle(): void;
}

/** The window of one Pickle's reports, a tab for each message. The page puts the window's own buttons beside the title row. */
export function ReportWindow({ pickle, tabs, selectedId, onSelectTab, onCloseTab, onOpenPickle, ...viewer }: ReportWindowProps): JSX.Element | null {
  const document = tabs.find((tab) => tab.id === selectedId) ?? tabs[0];
  const list = useRef<HTMLDivElement>(null);
  if (!document) return null;
  const move = (event: KeyboardEvent, index: number): void => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (event.key === "Delete") onCloseTab(tabs[index]!.id);
    else if (step !== undefined) {
      const next = (index + step + tabs.length) % tabs.length;
      onSelectTab(tabs[next]!.id);
      list.current?.querySelectorAll<HTMLElement>("[role=tab]")[next]?.focus();
    }
  };
  return (
    <main class="pn pn-report-window" style={{ ...panelStyle, "--pn-pickle": pickle.color }}>
      <ReportViewer {...viewer} document={document} isWindow chrome={(tools) => (
        <header class="pn-window-header">
          <div class="pn-window-title" data-window-drag>
            <span class="pn-pickle-dot" aria-hidden="true" />
            <h1>{pickle.title}</h1>
            {pickle.groupName === undefined ? null : <span class="pn-pickle-group">{pickle.groupName}</span>}
            <ToolButton symbol="arrow.uturn.backward" label={t("hud.report.openPickle")} onClick={onOpenPickle} />
            <span class="pn-spacer" />
            {tools}
          </div>
          <div ref={list} class="pn-tabs" role="tablist">
            {tabs.map((tab, index) => {
              const title = tabTitle(tab);
              return (
                <div key={tab.id} class="pn-tab" data-selected={tab === document || undefined}>
                  <button type="button" role="tab" aria-selected={tab === document} tabIndex={tab === document ? 0 : -1} title={title} onClick={() => onSelectTab(tab.id)} onKeyDown={(event) => move(event, index)}>{title}</button>
                  <button type="button" class="pn-tab-close" tabIndex={-1} title={t("hud.report.tab.close")} aria-label={t("hud.report.tab.close")} onClick={() => onCloseTab(tab.id)}><Icon name="xmark" size={10} /></button>
                </div>
              );
            })}
          </div>
        </header>
      )} />
    </main>
  );
}

const NOWHERE = { current: null };

/** A list's items are blocks of their own, as on the Mac. */
const BLOCKS = ":scope > :not(ul, ol), :scope > :is(ul, ol) > li";
const blockNodes = (body: HTMLElement | null): HTMLElement[] => [...(body?.querySelector(".rd")?.querySelectorAll<HTMLElement>(BLOCKS) ?? [])];
/** What the block says: a diagram by its source and not by its drawing, a table with its cells apart (`PickyReportBlockPresentation.plainText`). */
function textOf(node: Node): string {
  if (!(node instanceof HTMLElement)) return node.textContent ?? "";
  if (node.dataset.source !== undefined) return node.dataset.source;
  if (node.tagName === "BR") return "\n";
  return [...node.childNodes].map(textOf).join(/^(?:TABLE|THEAD|TBODY|TR)$/.test(node.tagName) ? " " : "");
}
const blockOf = (node: HTMLElement): ReportBlock => ({ text: textOf(node), ...(/^H[1-3]$/.test(node.tagName) ? { level: Number(node.tagName[1]) } : {}) });

function ReportViewer({ document: report, preferences, onPreferences, actions, onRevealFile, onOpenPath, onClose, isWindow = false, chrome, reading: kept, openings = 0 }: ViewerProps & { /** The panel's; a window closes by its page. */ onClose?: () => void; isWindow?: boolean; chrome: (tools: JSX.Element, outline: OutlineEntry[]) => JSX.Element }): JSX.Element {
  const [blocks, setBlocks] = useState<ReportBlock[]>([]);
  const [query, setQuery] = useState<string | undefined>(kept?.query);
  const [match, setMatch] = useState(0);
  const [active, setActive] = useState<number | undefined>(undefined);
  const [width, setWidth] = useState(0);
  const [isCopied, copy] = useCopy(actions.copyText, `${openings}\n${report.id}\n${report.markdown}`);
  const root = useRef<HTMLDivElement>(null);
  useWindowKeyboard(isWindow ? root : NOWHERE);
  const scroller = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const own = useRef<Reading>({});
  const reading = kept ?? own.current;
  useLayoutEffect(() => { reading.query = query; }, [query]);

  const outline = outlineOf(blocks);
  const hasOutline = outline.length >= 2;
  const showsOutline = hasOutline && preferences.showsOutline;
  const matches = matchingBlocks(blocks, query ?? "");
  const current = matches[match];

  const track = (): void => {
    const edge = scroller.current!.getBoundingClientRect().top;
    const tops = blockNodes(body.current).map((node) => node.getBoundingClientRect().top - edge);
    // Before the blocks are read there is no place yet, and one that was kept must not be lost.
    if (tops.length === 0 || blocks.length === 0) return;
    const index = tops.reduce((best, top, at) => (Math.abs(top) < Math.abs(tops[best]!) ? at : best), 0);
    reading.place = scroller.current!.scrollTop <= 0 ? undefined : { id: report.id, index, offset: tops[index]!, blocks };
    const headings = outline.filter((entry) => tops[entry.block]! <= 16);
    setActive((headings.at(-1) ?? outline[0])?.block);
  };

  // The diagrams arrive after the first drawing, so blocks are read from what is drawn, whenever it changes.
  useLayoutEffect(() => {
    const read = (): void => setBlocks((held) => {
      const next = blockNodes(body.current).map(blockOf);
      return JSON.stringify(next) === JSON.stringify(held) ? held : next;
    });
    read();
    const observer = new MutationObserver(read);
    observer.observe(body.current!, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [report.id, report.markdown]);
  useLayoutEffect(() => {
    const held = reading.place;
    if (!held) scroller.current!.scrollTop = 0;
    else if (held.id === report.id && held.blocks !== blocks && blocks.length > 0) {
      const node = blockNodes(body.current)[sameBlock(held.blocks, held.index, blocks)];
      if (node) scroller.current!.scrollTop += node.getBoundingClientRect().top - scroller.current!.getBoundingClientRect().top - held.offset;
    }
    track();
  }, [blocks]);
  // Another message starts at the top.
  useLayoutEffect(() => {
    if (reading.place?.id === report.id) return;
    reading.place = undefined;
    scroller.current!.scrollTop = 0;
  }, [report.id]);
  // Another text, or the same one opened again, is searched from its start.
  useLayoutEffect(() => setMatch(0), [report.id, report.markdown, openings]);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry!.contentRect.width)));
    observer.observe(root.current!);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const nodes = blockNodes(body.current);
    for (const [index, node] of nodes.entries()) {
      if (matches.includes(index)) node.dataset.match = index === current ? "current" : "other";
      else delete node.dataset.match;
    }
  });
  const stopGlide = useRef<() => void>(() => {});
  useEffect(() => () => stopGlide.current(), []);
  const scrollTo = (index: number, at: "start" | "center"): void => {
    const node = blockNodes(body.current)[index]?.getBoundingClientRect();
    if (!node) return;
    const view = scroller.current!;
    stopGlide.current();
    stopGlide.current = glide(view, view.scrollTop + node.top - view.getBoundingClientRect().top - (at === "center" ? (view.clientHeight - node.height) / 2 : 0));
  };
  const currentMatch = current === undefined ? undefined : `${report.id}:${current}:${blocks[current]!.text}`;
  // Before the next paint, so that a reader who scrolls right after a key is not taken back. The match a kept search was at when its panel
  // closed is no other one: the place stays (`onChange(of: currentMatchID)`).
  useLayoutEffect(() => {
    if (blocks.length === 0 || currentMatch === reading.match) return;
    reading.match = currentMatch;
    if (current !== undefined) scrollTo(current, "center");
  }, [blocks, currentMatch]);

  const openSearch = (): void => { setQuery((held) => held ?? ""); setMatch(0); requestAnimationFrame(() => field.current?.select()); };
  const closeSearch = (): void => { setQuery(undefined); setMatch(0); root.current?.focus({ preventScroll: true }); };
  const toggleOutline = (): void => {
    if (document.activeElement?.closest(".pn-outline")) root.current?.focus({ preventScroll: true });
    onPreferences({ ...preferences, showsOutline: !preferences.showsOutline });
  };
  const step = (by: 1 | -1): void => setMatch((held) => stepMatch(held, matches.length, by));

  const onKeyDown = (event: KeyboardEvent): void => {
    if (isTyping(event)) return;
    const key = commandKey(event);
    const command = hasCommand(event);
    if (event.key === "Escape" && query !== undefined) closeSearch();
    else if (event.key === "Escape" && showsOutline) toggleOutline();
    else if (command && key === "f") openSearch();
    else if (command && event.shiftKey && key === "o" && hasOutline) toggleOutline();
    else if (command && (key === "=" || key === "+")) onPreferences({ ...preferences, zoom: zoomed(preferences.zoom, 1) });
    else if (command && key === "-") onPreferences({ ...preferences, zoom: zoomed(preferences.zoom, -1) });
    else if (command && key === "0") onPreferences({ ...preferences, zoom: 1 });
    // The key that opens the panel from the card closes it here. In a window it would reload the page.
    else if (command && key === "r") onClose?.();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const isPushed = width >= OUTLINE_PUSHED_FROM;
  const tools = (
    <span class="pn-report-tools">
      {hasOutline ? <ToolButton symbol="list.bullet.indent" isActive={preferences.showsOutline} label={t("hud.report.outline.toggle")} help={t("hud.report.outline.help")} aria-pressed={preferences.showsOutline} onClick={toggleOutline} /> : null}
      <ToolButton symbol="magnifyingglass" isActive={query !== undefined} label={t("hud.report.search")} help={t("hud.report.search.help")} onClick={openSearch} />
      <ToolButton symbol={isCopied ? "checkmark" : "doc.on.doc"} isActive={isCopied} isDisabled={report.markdown === ""} label={isCopied ? t("hud.report.copied") : t("hud.report.copy")} help={t("hud.report.copyMarkdown.help")} onClick={() => copy(report.markdown)}>{isCopied ? <span>{t("hud.report.copied")}</span> : null}</ToolButton>
      <MenuButton symbol="ellipsis" label={t("hud.report.more")} items={[{ title: t("hud.report.revealInFinder"), perform: onRevealFile }]} />
    </span>
  );
  return (
    <div ref={root} class="pn-report" tabIndex={-1} style={{ "--pn-zoom": preferences.zoom }} onKeyDown={onKeyDown} {...(isWindow ? keepKeyboard(() => root.current) : {})}>
      {chrome(tools, outline)}
      {query === undefined ? null : (
        <div class="pn-search" role="search">
          <input ref={field} class="pn-field" type="text" value={query} placeholder={t("hud.report.search.placeholder")} aria-label={t("hud.report.search.field.accessibilityLabel")}
            onInput={(event) => { setQuery(event.currentTarget.value); setMatch(0); }}
            onKeyDown={(event) => { if (event.key === "Enter" && !isTyping(event)) { event.preventDefault(); step(event.shiftKey ? -1 : 1); } }} />
          <span class="pn-search-count" role="status">{t("hud.report.search.matchCount", matches.length === 0 ? 0 : match + 1, matches.length)}</span>
          <ToolButton symbol="chevron.up" label={t("hud.report.search.previous")} isDisabled={matches.length === 0} onClick={() => step(-1)} />
          <ToolButton symbol="chevron.down" label={t("hud.report.search.next")} isDisabled={matches.length === 0} onClick={() => step(1)} />
          <ToolButton symbol="xmark" label={t("hud.report.search.close")} onClick={closeSearch} />
        </div>
      )}
      <div class={classes("pn-report-body", showsOutline && isPushed && "is-pushed")}>
        {showsOutline ? (
          <>
            {isPushed ? null : <div class="pn-outline-backdrop" onClick={toggleOutline} />}
            <nav class="pn-outline" aria-label={t("hud.report.outline")}>
              {outline.map((entry) => (
                <button key={entry.block} type="button" data-level={entry.level} aria-current={active === entry.block ? "location" : undefined} onClick={() => {
                  setActive(entry.block);
                  scrollTo(entry.block, "start");
                  if (!isPushed) toggleOutline();
                }}>{entry.title}</button>
              ))}
            </nav>
          </>
        ) : null}
        <div ref={scroller} class="pn-scroll pn-report-scroll" tabIndex={0} onScroll={track}>
          <div ref={body} class="pn-report-text">
            {report.markdown.trim() === "" ? <p class="pn-report-empty">{t("hud.report.empty")}</p> : <ReadingDocument preset="report" text={report.markdown} onOpenLink={actions.openUrl} onOpenFile={onOpenPath} />}
          </div>
        </div>
      </div>
    </div>
  );
}
