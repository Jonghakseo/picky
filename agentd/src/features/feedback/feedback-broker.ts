import { randomUUID } from "node:crypto";
import type { WebSocket } from "ws";
import { logAgentd } from "../../local-log.js";
import type { parseCommand } from "../../protocol.js";
import type { FeedbackCategory, FeedbackDiagnostics } from "./schema.js";

export const APP_FEEDBACK_UNAVAILABLE = "Picky app is not connected, so feedback cannot be sent right now";
const APP_FEEDBACK_TIMEOUT = "Picky app did not confirm the feedback in time";
// The app answers once the report and copies of its files are stored in its outbox, which can mean
// copying up to 250 MB of attachments; the upload itself happens afterwards.
const FEEDBACK_TIMEOUT_MS = 120_000;

/** Carries an app-provided error code to the CLI unchanged. */
export class FeedbackSubmissionError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "FeedbackSubmissionError";
  }
}

export interface FeedbackSubmissionRequest {
  category: FeedbackCategory;
  message: string;
  diagnostics: FeedbackDiagnostics;
  attachmentPaths: string[];
  caller?: "mainAgent";
}

type CompleteFeedbackSubmission = Extract<ReturnType<typeof parseCommand>, { type: "completeFeedbackSubmission" }>;
type FeedbackSubmissionRequestedEvent = { type: "feedbackSubmissionRequested"; requestId: string } & FeedbackSubmissionRequest;

interface Pending {
  resolve: (feedbackId: string) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  /** Only this recipient app socket may complete the request. */
  app: WebSocket;
}

interface FeedbackBrokerDependencies {
  firstFeedbackApp: () => WebSocket | undefined;
  send: (ws: WebSocket, event: FeedbackSubmissionRequestedEvent) => void;
}

/** Owns the pending feedback round trips to the app, in the shape of `SettingsControlBroker`. */
export class FeedbackBroker {
  private pending = new Map<string, Pending>();

  constructor(private readonly dependencies: FeedbackBrokerDependencies) {}

  request(request: FeedbackSubmissionRequest, timeoutMs = FEEDBACK_TIMEOUT_MS): Promise<string> {
    const app = this.dependencies.firstFeedbackApp();
    if (!app) return Promise.reject(this.unavailableError());
    const requestId = `feedback-${randomUUID()}`;
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(requestId)) return;
        reject(new FeedbackSubmissionError("APP_FEEDBACK_TIMEOUT", APP_FEEDBACK_TIMEOUT));
      }, timeoutMs);
      this.pending.set(requestId, { resolve, reject, timer, app });
      this.dependencies.send(app, { type: "feedbackSubmissionRequested", requestId, ...request });
    });
  }

  complete(ws: WebSocket, command: CompleteFeedbackSubmission): void {
    const pending = this.pending.get(command.requestId);
    if (!pending) throw new Error(`Unknown feedback request: ${command.requestId}`);
    if (pending.app !== ws) {
      logAgentd("ignored feedback completion from non-recipient app socket", { requestId: command.requestId });
      return;
    }
    this.pending.delete(command.requestId);
    clearTimeout(pending.timer);
    if (command.errorCode || command.errorMessage) {
      pending.reject(new FeedbackSubmissionError(command.errorCode ?? "FEEDBACK_FAILED", command.errorMessage ?? "Picky could not store the feedback"));
      return;
    }
    if (!command.feedbackId) {
      pending.reject(new FeedbackSubmissionError("FEEDBACK_INVALID_RESULT", `Missing feedback id for request: ${command.requestId}`));
      return;
    }
    pending.resolve(command.feedbackId);
  }

  rejectAll(): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(this.unavailableError());
    }
    this.pending.clear();
  }

  rejectForApp(ws: WebSocket): void {
    for (const [requestId, pending] of this.pending) {
      if (pending.app !== ws) continue;
      clearTimeout(pending.timer);
      pending.reject(this.unavailableError());
      this.pending.delete(requestId);
    }
  }

  private unavailableError(): FeedbackSubmissionError {
    return new FeedbackSubmissionError("APP_FEEDBACK_UNAVAILABLE", APP_FEEDBACK_UNAVAILABLE);
  }
}
