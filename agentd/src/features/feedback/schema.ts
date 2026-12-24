import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema } from "../../protocol-base.js";
import { isAbsoluteFilePath } from "../../platform/absolute-path.js";

/**
 * `picky feedback`: a bug report, idea, or other note for the Picky team, sent
 * the same way as the feedback form in Picky Hub. The Mac app owns the
 * delivery (its bundled Slack token, the diagnostics bundle built from macOS
 * logs, and the durable outbox that retries), so the daemon only carries the
 * request to the app that registered `feedback` and returns its answer.
 */
export const FEEDBACK_CATEGORIES = ["bug", "idea", "other"] as const;
export const FEEDBACK_DIAGNOSTICS = ["off", "logsOnly", "full"] as const;
/** Matches the feedback form's own limit on picked files. */
export const FEEDBACK_MAX_ATTACHMENTS = 5;
/** Slack caps a message near 40,000 characters; the report is the main part of it. */
export const FEEDBACK_MESSAGE_MAX_CHARS = 12_000;

const FeedbackCategorySchema = z.enum(FEEDBACK_CATEGORIES);
const FeedbackDiagnosticsSchema = z.enum(FEEDBACK_DIAGNOSTICS);
const FeedbackMessageSchema = z.string().trim().min(1).max(FEEDBACK_MESSAGE_MAX_CHARS);
/** Absolute paths; the CLI resolves them against its own working directory. */
const FeedbackAttachmentPathsSchema = z.array(z.string().min(1).refine((path) => isAbsoluteFilePath(path), "attachment paths must be absolute")).max(FEEDBACK_MAX_ATTACHMENTS);

export const feedbackCommandSchemas = [
  CommandBaseSchema.extend({
    type: z.literal("submitFeedback"),
    category: FeedbackCategorySchema,
    message: FeedbackMessageSchema,
    diagnostics: FeedbackDiagnosticsSchema,
    attachmentPaths: FeedbackAttachmentPathsSchema.optional(),
  }),
  CommandBaseSchema.extend({
    type: z.literal("completeFeedbackSubmission"),
    requestId: z.string().min(1),
    feedbackId: z.string().min(1).optional(),
    errorCode: z.string().min(1).optional(),
    errorMessage: z.string().min(1).optional(),
  }),
] as const;

export const feedbackEventSchemas = [
  EventBaseSchema.extend({
    type: z.literal("feedbackSubmissionRequested"),
    requestId: z.string().min(1),
    category: FeedbackCategorySchema,
    message: FeedbackMessageSchema,
    diagnostics: FeedbackDiagnosticsSchema,
    attachmentPaths: FeedbackAttachmentPathsSchema,
    caller: z.literal("mainAgent").optional(),
  }),
  EventBaseSchema.extend({
    type: z.literal("feedbackSubmissionAck"),
    commandId: z.string().min(1),
    /** The app's outbox job id: the report is stored and will be sent, retried if needed. */
    feedbackId: z.string().min(1),
  }),
] as const;

export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];
export type FeedbackDiagnostics = (typeof FEEDBACK_DIAGNOSTICS)[number];
