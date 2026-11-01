import { statSync } from "node:fs";
import { resolve } from "node:path";
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_MAX_ATTACHMENTS,
  FEEDBACK_MESSAGE_MAX_CHARS,
  type FeedbackCategory,
  type FeedbackDiagnostics,
} from "../features/feedback/schema.js";

/** `--diagnostics` values on the command line; `logs` reads better than the wire's `logsOnly`. */
export const FEEDBACK_DIAGNOSTICS_OPTIONS = ["off", "logs", "full"] as const;
type DiagnosticsOption = (typeof FEEDBACK_DIAGNOSTICS_OPTIONS)[number];

export class FeedbackInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FeedbackInputError";
  }
}

export interface FeedbackCliOptions {
  category: string;
  diagnostics: string;
  attach?: string[];
  stdin?: boolean;
}

export interface FeedbackCommandFields {
  type: "submitFeedback";
  category: FeedbackCategory;
  message: string;
  diagnostics: FeedbackDiagnostics;
  attachmentPaths: string[];
}

/**
 * Turns `picky feedback` arguments into the wire command. The message comes from the argument or,
 * with `--stdin`, from standard input (a report usually spans lines). Attachment paths resolve
 * against the caller's working directory here, because the app does not share it.
 */
export function buildFeedbackCommand(
  messageArgument: string | undefined,
  stdinText: string | undefined,
  options: FeedbackCliOptions,
  cwd: string,
): FeedbackCommandFields {
  if (options.stdin && messageArgument !== undefined) throw new FeedbackInputError("Give the report either as an argument or with --stdin, not both.");
  const message = (options.stdin ? stdinText ?? "" : messageArgument ?? "").trim();
  if (!message) throw new FeedbackInputError("The report is empty. Describe what happened, as an argument or with --stdin.");
  if (message.length > FEEDBACK_MESSAGE_MAX_CHARS) {
    throw new FeedbackInputError(`The report is ${message.length} characters; keep it under ${FEEDBACK_MESSAGE_MAX_CHARS}.`);
  }
  if (!(FEEDBACK_CATEGORIES as readonly string[]).includes(options.category)) {
    throw new FeedbackInputError(`--category must be one of ${FEEDBACK_CATEGORIES.join(", ")}.`);
  }
  if (!(FEEDBACK_DIAGNOSTICS_OPTIONS as readonly string[]).includes(options.diagnostics)) {
    throw new FeedbackInputError(`--diagnostics must be one of ${FEEDBACK_DIAGNOSTICS_OPTIONS.join(", ")}.`);
  }
  const attachmentPaths = [...new Set((options.attach ?? []).map((path) => resolve(cwd, path)))];
  if (attachmentPaths.length > FEEDBACK_MAX_ATTACHMENTS) {
    throw new FeedbackInputError(`Attach at most ${FEEDBACK_MAX_ATTACHMENTS} files.`);
  }
  for (const path of attachmentPaths) {
    let isFile = false;
    try {
      isFile = statSync(path).isFile();
    } catch {
      throw new FeedbackInputError(`Cannot read the attachment ${path}.`);
    }
    if (!isFile) throw new FeedbackInputError(`The attachment ${path} is not a file.`);
  }
  return {
    type: "submitFeedback",
    category: options.category as FeedbackCategory,
    message,
    diagnostics: wireDiagnostics(options.diagnostics as DiagnosticsOption),
    attachmentPaths,
  };
}

function wireDiagnostics(option: DiagnosticsOption): FeedbackDiagnostics {
  return option === "logs" ? "logsOnly" : option;
}

export async function readFeedbackStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}
