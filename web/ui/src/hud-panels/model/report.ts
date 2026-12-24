/**
 * Reports: how one is named, what the side panel stacks, where it goes, a window's tabs, and search and outline over the rendered
 * blocks. Swift: Picky/HUD/Artifacts/PickyReportDocument.swift, PickyReportSidePanelPath.swift, PickyReportSidePanelController.swift,
 * PickyReportViewer.swift, PickyReportMarkdownModel.swift (outline and search) and PickyGeneratedReportNaming.swift.
 */
import type { PickySessionMessage } from "@src/protocol";
import type { SymbolName } from "../../icon/Icon";
import { t } from "../copy";
import { folded } from "./tool-history";

export interface ReportDocument {
  /** Stable for one message, so opening it again selects what is open. */
  id: string;
  sessionId: string;
  /** "10:15 response": the panel's header and the first half of a tab. */
  title: string;
  markdown: string;
}

export const documentId = {
  message: (sessionId: string, messageId: string) => `${sessionId}:message:${messageId}`,
  subagentRun: (sessionId: string, invocationId: string, runId: number) => `${sessionId}:subagent-run:${invocationId}:${runId}`,
  toolCall: (sessionId: string, toolCallId: string) => `${sessionId}:tool-call:${toolCallId}`,
  workProcess: (sessionId: string) => `${sessionId}:work-process`,
};

/* Names ----------------------------------------------------------------------------------------------------------------------- */

/** Always 24 hours, so a tab keeps its width. */
export const reportTime = (at: string, locale: string): string => new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(at));

/** The room's `reportTitle` puts the Pickle's name there: the phone's sheet has no window around it that says it. */
export function reportTitle(message: Pick<PickySessionMessage, "kind" | "createdAt">, locale: string): string {
  const time = reportTime(message.createdAt, locale);
  if (message.kind === "user_text") return t("hud.report.document.request", time);
  return message.kind === "agent_text" ? t("hud.report.document.response", time) : t("hud.report.document.message", time);
}

export const subagentReportTitle = (agent: string, runId: number): string => t("hud.report.document.subagentResponse", agent, runId);

const SUMMARY_CHARACTERS = 40;

/** The first heading, else the first line, as plain text. Code fences and table rows do not name a report. */
export function reportSummary(markdown: string): string | undefined {
  const lines = markdown.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "" && !line.startsWith("```") && !line.startsWith("|"));
  const plain = withoutMarks(lines.find((line) => line.startsWith("#")) ?? lines[0] ?? "");
  const characters = [...plain];
  if (characters.length === 0) return undefined;
  return characters.length <= SUMMARY_CHARACTERS ? plain : `${characters.slice(0, SUMMARY_CHARACTERS - 1).join("")}\u2026`;
}

/** Emphasis, code spans and links lose their marks; underscores inside names such as SESSION_COOKIE stay. */
function withoutMarks(line: string): string {
  return line.replace(/^#+/, "").replace(/^- /, "").replace(/^\* /, "").replace(/^> /, "")
    .replace(/\*\*(.+?)\*\*/g, "$1").replace(/(?<![\p{L}\p{N}_])__(.+?)__(?![\p{L}\p{N}_])/gu, "$1").replace(/\*(.+?)\*/g, "$1")
    .replace(/(?<![\p{L}\p{N}_])_(.+?)_(?![\p{L}\p{N}_])/gu, "$1").replace(/~~(.+?)~~/g, "$1").replace(/`([^`]*)`/g, "$1").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").trim();
}

export function tabTitle(document: ReportDocument): string {
  const summary = reportSummary(document.markdown);
  return summary ? `${document.title} \u00b7 ${summary}` : document.title;
}

/** The kind of message in a saved report's file name, and an id without what a file name may not hold (Windows refuses `:` as well). */
export function reportFileName(message: Pick<PickySessionMessage, "kind" | "id" | "notifyType">): string {
  const kind = message.kind === "user_text" ? "request" : message.kind === "agent_text" ? "response" : message.kind !== "system" ? "message" : message.notifyType === undefined ? "system" : "notify";
  return `${kind}-${message.id.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+|[.-]+$/g, "").slice(0, 96) || "report"}.md`;
}

/* Blocks: what search marks, the outline lists and a refresh keeps ------------------------------------------------------------- */

export interface ReportBlock { text: string; /** 1 to 3 for a heading the outline lists. */ level?: number }

export interface OutlineEntry { block: number; level: number; title: string }

export const outlineOf = (blocks: readonly ReportBlock[]): OutlineEntry[] => blocks.flatMap((block, index) => (block.level === undefined ? [] : [{ block: index, level: block.level, title: block.text }]));

/** Up to three headings of the top level, beside the panel's title. */
export function sectionSummary(outline: readonly OutlineEntry[]): string | undefined {
  const top = Math.min(...outline.map((entry) => entry.level));
  return outline.filter((entry) => entry.level === top).slice(0, 3).map((entry) => entry.title).join(" \u00b7 ") || undefined;
}

export const matchingBlocks = (blocks: readonly ReportBlock[], query: string): number[] => {
  const term = folded(query.trim());
  return term === "" ? [] : blocks.flatMap((block, index) => (folded(block.text).includes(term) ? [index] : []));
};

/** The next match, around both ends. */
export const stepMatch = (current: number, count: number, step: 1 | -1): number => (count === 0 ? 0 : (current + step + count) % count);

/** The block to go back to after the text changed: the same text, counted among its repeats, else the same place. */
export function sameBlock(before: readonly ReportBlock[], index: number, after: readonly ReportBlock[]): number {
  const text = before[index]?.text;
  const same = after.flatMap((block, at) => (block.text === text ? [at] : []));
  const repeat = before.slice(0, index).filter((block) => block.text === text).length;
  return same[Math.min(repeat, same.length - 1)] ?? Math.min(index, after.length - 1);
}

/** Beside the text only while 500 points of text stay: the outline's 192, a divider, and the text's own insets. */
export const OUTLINE_PUSHED_FROM = 192 + 1 + 48 + 500;

export const REPORT_ZOOM = { minimum: 0.7, maximum: 2.5, step: 0.1 } as const;
export const zoomed = (zoom: number, steps: number): number => Math.min(REPORT_ZOOM.maximum, Math.max(REPORT_ZOOM.minimum, Math.round((zoom + steps * REPORT_ZOOM.step) * 10) / 10));

/* The side panel --------------------------------------------------------------------------------------------------------------- */

/** One panel shows a report, tool calls or the work process. `id` is a `documentId`. */
export type PanelPage =
  | { kind: "report"; id: string; sessionId: string; document: ReportDocument }
  | { kind: "toolCalls"; id: string; sessionId: string; backTitle: string }
  | { kind: "workProcess"; id: string; sessionId: string };

/**
 * Opening from inside the panel stacks a page, from anywhere else it starts again; opening what is already on top from outside
 * closes the panel (`PickyReportSidePanelController.present` and the routers' toggles).
 */
export function openPage(path: readonly PanelPage[], page: PanelPage, origin: "panel" | "outside"): PanelPage[] {
  if (path.at(-1)?.id === page.id) return origin === "outside" ? [] : [...path.slice(0, -1), page];
  return origin === "panel" && path[0]?.sessionId === page.sessionId ? [...path, page] : [page];
}

export const goBack = (path: readonly PanelPage[]): PanelPage[] => (path.length > 1 ? path.slice(0, -1) : [...path]);

export function backTitle(path: readonly PanelPage[]): string | undefined {
  const page = path.at(-2);
  if (!page) return undefined;
  return page.kind === "report" ? page.document.title : page.kind === "workProcess" ? t("hud.workProcess.title") : page.backTitle;
}

export interface Rect { x: number; y: number; width: number; height: number }
export type PanelSide = "left" | "right";

export const SIDE_PANEL = { preferredWidth: 600, minimumWidth: 420, gap: 10, screenMargin: 8 } as const;

/**
 * Beside the card, away from a side dock, or on the roomier side with a dock above or below (`PickyReportSidePanelLayout`). The y
 * axis grows downward here. Undefined when no usable side has room for the minimum width.
 */
export function sidePanelFrame(card: Rect, workArea: Rect, dockSide: "left" | "right" | "top" | "bottom"): { side: PanelSide; frame: Rect } | undefined {
  const { preferredWidth, minimumWidth, gap, screenMargin } = SIDE_PANEL;
  const room = { left: card.x - gap - (workArea.x + screenMargin), right: workArea.x + workArea.width - screenMargin - (card.x + card.width + gap) };
  const sides: PanelSide[] = dockSide === "right" ? ["left"] : dockSide === "left" ? ["right"] : room.left >= room.right ? ["left", "right"] : ["right", "left"];
  const side = sides.find((candidate) => room[candidate] >= minimumWidth);
  const top = Math.max(card.y, workArea.y);
  const bottom = Math.min(card.y + card.height, workArea.y + workArea.height - screenMargin);
  if (side === undefined || card.width <= 0 || bottom <= top) return undefined;
  const width = Math.min(preferredWidth, room[side]);
  const x = side === "left" ? card.x - gap - width : card.x + card.width + gap;
  const [left, upper] = [Math.floor(x), Math.floor(top)];
  return { side, frame: { x: left, y: upper, width: Math.ceil(x + width) - left, height: Math.ceil(bottom) - upper } };
}

/** The icon of a message's "open as report" button: where the report will open. */
export const openReportSymbol = (side: PanelSide | undefined): SymbolName => (side === "left" ? "sidebar.left" : side === "right" ? "sidebar.right" : "macwindow");
export const openReportHelp = (side: PanelSide | undefined): string => (side === undefined ? t("hud.message.openReport.help") : t("hud.message.openReportPanel.help"));

/** The button sits on the send time at the bubble's end; a bubble shorter than both gets this much space above it. */
export const REPORT_BUTTON = { size: 22, gap: 3 } as const;
export const reportButtonInset = (bubbleHeight: number, timeHeight: number, timeBottomInset: number, buttons = 1): number =>
  Math.max(0, Math.ceil(buttons * (REPORT_BUTTON.size + REPORT_BUTTON.gap) + timeHeight + timeBottomInset - bubbleHeight));

/* The report window ----------------------------------------------------------------------------------------------------------- */

export interface ReportTabs { tabs: ReportDocument[]; selected: string }

/** Adds the message's tab or refreshes it, and selects it. */
export function openTab({ tabs }: Pick<ReportTabs, "tabs">, document: ReportDocument): ReportTabs {
  const isOpen = tabs.some((tab) => tab.id === document.id);
  return { tabs: isOpen ? tabs.map((tab) => (tab.id === document.id ? document : tab)) : [...tabs, document], selected: document.id };
}

/** Closing the selected tab selects the one before it. Undefined when none is left: the window closes. */
export function closeTab(state: ReportTabs, id: string): ReportTabs | undefined {
  const index = state.tabs.findIndex((tab) => tab.id === id);
  const tabs = state.tabs.filter((tab) => tab.id !== id);
  if (tabs.length === 0) return undefined;
  return { tabs, selected: state.selected === id ? tabs[Math.max(0, index - 1)]!.id : state.selected };
}

/**
 * Where a Pickle's report window opens (`PickyReportWindowPlacement`): where it was in this run, else the saved frame moved right
 * and down until its corner is not on another report window's.
 */
export function reportWindowFrame(saved: Rect, remembered: Rect | undefined, open: readonly Rect[]): Rect {
  if (remembered) return remembered;
  let frame = saved;
  for (let tries = 0; tries < open.length && open.some((other) => Math.abs(other.x - frame.x) <= 4 && Math.abs(other.y - frame.y) <= 4); tries += 1) frame = { ...frame, x: frame.x + 28, y: frame.y + 28 };
  return frame;
}

/** First position: the top right of the work area, 24 points in. Report 860x680, tool history 900x720. */
export function firstWindowFrame(size: { width: number; height: number }, workArea: Rect): Rect {
  const [width, height] = [Math.min(size.width, workArea.width - 48), Math.min(size.height, workArea.height - 48)];
  return { x: workArea.x + workArea.width - width - 24, y: workArea.y + 24, width, height };
}
export const REPORT_WINDOW = { width: 860, height: 680, minimumWidth: 620, minimumHeight: 420 } as const;
export const HISTORY_WINDOW = { width: 900, height: 720, minimumWidth: 620, minimumHeight: 420 } as const;
