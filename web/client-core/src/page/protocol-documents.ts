/** The windows of one Pickle: its review, its reports, its tool history. A shell gives each a page; client-core tells the page what to show. */
import type { PickyAgentSession } from "@src/protocol";
import type { ShellWindow } from "./protocol";

export type DocumentWindow = Extract<ShellWindow, { kind: "review" | "report" | "toolHistory" }>;
export type DocumentKind = DocumentWindow["kind"];
/** `window/<kind>:<session id>`. */
export type WindowTopic = `window/${DocumentKind}:${string}`;

export interface WindowRequest {
  /** Grows with every request, over all windows. */
  revision: number;
  window: DocumentWindow;
}

export interface WindowState {
  /** `missing`: the Pickle was deleted. An archived one is still there. */
  availability: "loading" | "missing" | "ready";
  pickle: Pick<PickyAgentSession, "title" | "titleOrigin" | "status" | "cwd"> | null;
  /**
   * What the window was opened for and did not say it is done with (`window.done`), oldest first. A report window gets one for each of
   * its tabs, the others only the newest. Empty for a page nobody asked for, such as one after client-core started again: its address
   * says what it was opened for.
   */
  requests: WindowRequest[];
}

/** An unsent line comment. `anchor` is the review page's own (`LineAnchor` in web/ui/src/review/model/types.ts). */
export interface SavedReviewComment {
  id: string;
  anchor: { path: string; sourcePath?: string; side: "old" | "new"; startLine: number; endLine: number; revision: "workingTree" | { commit: string } };
  excerpt: string;
  text: string;
}
export interface SavedReview {
  comments: SavedReviewComment[];
  overallNote: string;
}

/** One question of a load or a check of the review window, for the log. */
export interface ReviewTiming {
  name: string;
  ms: number;
  bytes: number;
  failure?: string;
}

type OnSession<Extra = unknown> = { sessionId: string } & Extra;

/**
 * A report's file. A message and the answer of a subagent's run are named: client-core has all of their text, and what a page has may be cut.
 * `markdown` is for a message whose report says something else than its text.
 */
export type ReportCopy = { fileName: string } & ({ sessionId: string; messageId: string } | { sessionId: string; run: { invocationId: string; runId: number } } | { markdown: string });

export interface DocumentCommands {
  /** The window closed, or closed the tab of `window`: requests up to `through` are over. */
  "window.done": { args: OnSession<{ kind: DocumentKind; through: number; window?: DocumentWindow }>; result: null };
  /**
   * `saved` survives a restart; one that cannot be read counts as none. `kept` is what the window put aside with `review.keep` since
   * client-core started.
   */
  "review.load": { args: OnSession; result: { saved: SavedReview | null; kept: Record<string, unknown> | null } };
  /** Replaces the unsent work of a Pickle; empty work removes it. Nothing is saved for a Pickle that was deleted. */
  "review.save": { args: OnSession<SavedReview>; result: null };
  /** For the next window of this Pickle, until client-core ends. */
  "review.keep": { args: OnSession<{ view: Record<string, unknown> }>; result: null };
  /** The branches pinned in a repository, in the order they were pinned. */
  "review.pins": { args: { root: string }; result: { branches: string[] } };
  "review.setPins": { args: { root: string; branches: string[] }; result: null };
  /**
   * A file of the reviewed repository as it is on disk now; `path` is relative to the repository. `open` needs the file, `reveal` shows
   * the closest folder that is left, `resolve` only names it. `path: null`: nothing is there, or the path leaves the repository
   * (`outside`).
   */
  "review.file": { args: OnSession<{ path: string; action: "open" | "reveal" | "resolve" }>; result: { path: string | null; outside?: true } };
  /** Writes one line to the log. It names the last part of the Pickle's folder and nothing else of the computer. */
  "review.log": { args: OnSession<{ sequence: "load" | "check"; totalMs: number; queries: ReviewTiming[]; changed?: boolean }>; result: null };
  /** Writes the Markdown copy of a report that was opened. The page shows the report without waiting for it. */
  "report.keep": { args: ReportCopy; result: null };
  /** Writes the Markdown copy of a report that is on screen and shows it in the file manager. */
  "report.reveal": { args: ReportCopy; result: null };
  /** The system's warning sound. */
  "shell.beep": { args: Record<string, never>; result: null };
}
