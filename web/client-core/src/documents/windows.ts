/** What each window of a Pickle was opened for (Picky/HUD/Review/PickyReviewWindowPresenter.swift and its two neighbours): one window per Pickle and kind. */
import { z } from "zod";
import { Id } from "../commands/context";
import type { DocumentKind, DocumentWindow, WindowRequest, WindowTopic } from "../page/protocol-documents";

const At = z.string().min(1).max(64);

/** The windows of a Pickle, as a page asks for them (`shell.openWindow`). */
export const DOCUMENT_WINDOWS = [
  z.object({ kind: z.literal("review"), sessionId: Id, show: z.enum(["uncommitted", "branch"]).optional() }),
  z.object({
    kind: z.literal("report"), sessionId: Id, messageId: Id.optional(), path: z.string().min(1).max(4_096).optional(), run: z.object({ invocationId: Id, runId: z.number().int() }).optional(), noRoom: z.literal(true).optional(),
  }),
  z.object({ kind: z.literal("toolHistory"), sessionId: Id, toolCallId: Id.optional(), start: At.optional(), end: At.optional() }),
] as const;

export const isDocument = (window: { kind: string }): window is DocumentWindow => window.kind === "review" || window.kind === "report" || window.kind === "toolHistory";
export const windowTopic = (kind: DocumentKind, sessionId: string): WindowTopic => `window/${kind}:${sessionId}`;

/** What two requests of one window are about: the tab of a report window, or the window itself. */
const subjectOf = (window: DocumentWindow): string => (window.kind === "report" ? JSON.stringify([window.messageId, window.path, window.run?.invocationId, window.run?.runId]) : "");

export class DocumentWindows {
  private readonly requests = new Map<WindowTopic, WindowRequest[]>();
  private revision = 0;

  constructor(private readonly onChanged: (topic: WindowTopic) => void) {}

  of(topic: WindowTopic): WindowRequest[] {
    return this.requests.get(topic) ?? [];
  }

  /** Returns how to take the request back, for a shell that opened nothing. */
  open(window: DocumentWindow): () => void {
    const topic = windowTopic(window.kind, window.sessionId);
    const request = { revision: (this.revision += 1), window };
    this.put(topic, [...this.of(topic).filter((held) => subjectOf(held.window) !== subjectOf(window)), request]);
    return () => this.put(topic, this.of(topic).filter((held) => held !== request));
  }

  /** A request that came after `through` is of a window that is just being opened. */
  done(kind: DocumentKind, sessionId: string, through: number, window?: DocumentWindow): void {
    const topic = windowTopic(kind, sessionId);
    this.put(topic, this.of(topic).filter((held) => held.revision > through || (window !== undefined && subjectOf(held.window) !== subjectOf(window))));
  }

  private put(topic: WindowTopic, requests: WindowRequest[]): void {
    if (requests.length === 0) this.requests.delete(topic);
    else this.requests.set(topic, requests);
    this.onChanged(topic);
  }
}
