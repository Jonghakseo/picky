/**
 * Reading a call's original arguments and result from the Pi session file, page by page. Ports of PickyToolHistoryDetailModel.swift
 * and PickyToolCallLoadPolicy.swift. How the question reaches the Host is the page's: it hands a `ToolDetailLoader`.
 */
import type { PickyToolActivity } from "@src/protocol";

export type ToolDetailPart = "arguments" | "result";

/** The daemon's `toolHistoryDetailResult`, as far as the panels read it. */
export interface ToolDetailPage {
  status: "ready" | "pending" | "unavailable" | "sourceChanged" | "unsupported";
  text?: string;
  nextCursor?: string;
  structuredResult?: string;
  details?: string;
  attachmentsOmitted?: boolean;
}

/** Rejects when the question could not be asked or was not answered. */
export type ToolDetailLoader = (toolCallId: string, part: ToolDetailPart, cursor: string | undefined) => Promise<ToolDetailPage>;

export type ToolDetailState = "idle" | "loading" | "ready" | "pending" | "unavailable" | "sourceChanged" | "unsupported" | "failed";

/** One page answered `pending` is asked for this often, this far apart, before the state says so. */
export const PENDING_PAGE_ATTEMPTS = 3;
export const PENDING_PAGE_DELAY_MS = 250;

/** One part of one call. Pages are joined and shown as one text after the last. */
export class ToolDetail {
  state: ToolDetailState = "idle";
  text = "";
  structuredResult: string | undefined;
  details: string | undefined;
  attachmentsOmitted = false;
  private generation = 0;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly loader: (cursor: string | undefined) => Promise<ToolDetailPage>, private readonly pause: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms))) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Reads from the first page. A retry is the same: an expired cursor would be refused again. */
  async load(): Promise<void> {
    if (this.state === "sourceChanged") return;
    const generation = this.reset("loading");
    const isCurrent = (): boolean => generation === this.generation;
    try {
      let [text, attachmentsOmitted] = ["", false];
      let first: ToolDetailPage | undefined;
      for (let cursor: string | undefined; ; ) {
        let page = await this.loader(cursor);
        for (let attempt = 1; isCurrent() && page.status === "pending" && attempt < PENDING_PAGE_ATTEMPTS; attempt += 1) {
          await this.pause(PENDING_PAGE_DELAY_MS);
          if (isCurrent()) page = await this.loader(cursor);
        }
        // An answer to a read that was cancelled or replaced meanwhile.
        if (!isCurrent()) return;
        if (page.status !== "ready") return this.settle({ state: page.status });
        first ??= page;
        text += page.text ?? "";
        attachmentsOmitted ||= page.attachmentsOmitted === true;
        cursor = page.nextCursor;
        if (cursor === undefined) return this.settle({ state: "ready", text, attachmentsOmitted, structuredResult: first.structuredResult, details: first.details });
      }
    } catch {
      if (isCurrent()) this.settle({ state: "failed" });
    }
  }

  cancel(): void {
    if (this.state !== "idle") this.reset("idle");
  }

  /** The session's file is another one now: what was read no longer describes the call. */
  invalidate(): void {
    this.reset("sourceChanged");
  }

  private reset(state: ToolDetailState): number {
    this.generation += 1;
    this.settle({ state, text: "", structuredResult: undefined, details: undefined, attachmentsOmitted: false });
    return this.generation;
  }

  private settle(next: { state: ToolDetailState; text?: string; structuredResult?: string | undefined; details?: string | undefined; attachmentsOmitted?: boolean }): void {
    Object.assign(this, next);
    for (const listener of [...this.listeners]) listener();
  }
}

/** The originals of one Pickle's calls, kept while a panel or window shows them, so stepping back to a call does not read it again. */
export class ToolDetails {
  private readonly held = new Map<string, Record<ToolDetailPart, ToolDetail>>();

  constructor(private readonly loader: ToolDetailLoader, private sessionFile: string | undefined, private readonly pause?: (ms: number) => Promise<void>) {}

  of(toolCallId: string): Record<ToolDetailPart, ToolDetail> {
    const known = this.held.get(toolCallId);
    if (known) return known;
    const make = (part: ToolDetailPart): ToolDetail =>
      // Without a session file there is nothing to ask the Host for.
      new ToolDetail((cursor) => (this.sessionFile === undefined ? Promise.resolve({ status: "unavailable" }) : this.loader(toolCallId, part, cursor)), this.pause);
    const made = { arguments: make("arguments"), result: make("result") };
    this.held.set(toolCallId, made);
    return made;
  }

  /** A fork or a new conversation, and calls that left the list, close what was read of them. */
  update(tools: readonly PickyToolActivity[], sessionFile: string | undefined): void {
    const [known, isSameFile] = [new Set(tools.map((tool) => tool.toolCallId)), sessionFile === this.sessionFile];
    this.sessionFile = sessionFile;
    for (const [id, parts] of this.held) {
      if (isSameFile && known.has(id)) continue;
      parts.arguments.invalidate();
      parts.result.invalidate();
      this.held.delete(id);
    }
  }

  close(): void {
    for (const parts of this.held.values()) {
      parts.arguments.cancel();
      parts.result.cancel();
    }
    this.held.clear();
  }
}

/* When the panel reads, and what it says meanwhile (PickyToolCallLoadPolicy.swift) --------------------------------------------- */

/** Reads tried again, a second apart, for a finished call whose result was not in the file yet. */
export const PENDING_RETRY_LIMIT = 3;
export const PENDING_RETRY_MS = 1_000;

/** Commands run from the composer (`user-bash-…`) are not in the Pi session file; their preview is all there is. */
export const hasOriginal = (toolCallId: string): boolean => !toolCallId.startsWith("user-bash-");

export interface LoadSituation { state: ToolDetailState; isRunning: boolean; hasOriginal: boolean; pendingRetries: number }

export function loadAction({ state, isRunning, hasOriginal: original, pendingRetries }: LoadSituation): "none" | "load" | "retryAfterPause" {
  if (!original) return "none";
  if (state === "idle") return "load";
  return state === "pending" && !isRunning && pendingRetries < PENDING_RETRY_LIMIT ? "retryAfterPause" : "none";
}

export type LoadNote = "none" | "loading" | "storedPreview" | "storedPreviewRetryable";

export function loadNote({ state, isRunning, hasOriginal: original, pendingRetries }: LoadSituation): LoadNote {
  if (!original || state === "ready") return "none";
  if (state === "idle" || state === "loading") return "loading";
  if (state === "pending" && isRunning) return "none";
  if (state === "pending" && pendingRetries < PENDING_RETRY_LIMIT) return "loading";
  // A changed conversation keeps its reads closed; the tool history window reopens it.
  return state === "unsupported" || state === "sourceChanged" ? "storedPreview" : "storedPreviewRetryable";
}

/** Whether the text on screen is final, so an empty one may be called "No output". */
export const isSettled = (state: ToolDetailState, original: boolean): boolean => !original || !["idle", "loading", "pending"].includes(state);
