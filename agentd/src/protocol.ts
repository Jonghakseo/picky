import { inboxRequestsCommandSchemas, inboxRequestsEventSchemas } from "./features/inbox-requests/schema.js";
import { VaultUseApprovalPresentationSchema, vaultRequestsCommandSchemas, vaultRequestsEventSchemas } from "./features/vault-requests/schema.js";
import { z } from "zod";
import { AgentCycleSchema, AsyncWorkSummarySchema, AsyncTaskSchema, CompletionTicketSchema, AsyncTaskDetailSchema, AsyncControlStateSchema, AsyncTaskCommandSchema, AsyncTaskCommandResultSchema, ReleaseApprovalSchema } from "./domain/async-task-contract.js";
import { ANNOTATION_STEP_PATTERN, ANNOTATION_TEXT_MAX_LENGTH } from "./domain/annotation-validation.js";
import { PICKY_CLIENT_PROFILES } from "./domain/client-profile.js";
import { CronSessionDelegateInfoSchema } from "./domain/cron-session-delegate.js";
import { normalizeMainAgentName } from "./domain/main-agent-name.js";
import { CommandBaseSchema, DaemonInstanceSchema, EventBaseSchema, isoTimestamp, PickyCliCallerContextSchema, PickyCliIdentitySchema, PROTOCOL_VERSION, ThinkingLevelSchema } from "./protocol-base.js";
import { PickyGithubActivityReferenceSchema } from "./protocol-github-activity.js";
import { PickyInboxItemReferenceSchema } from "./protocol-inbox-item.js";
import { PickyReplyReferenceSchema } from "./protocol-reply-reference.js";
import { PickyMeetingReferenceSchema } from "./protocol-meeting-reference.js";
import { BrowserMetadataSchema } from "./protocol-browser-metadata.js";
export { BrowserMetadataSchema } from "./protocol-browser-metadata.js";
import { PickyMessagePresentationSchema, type PickyMessagePresentation } from "./protocol-message-presentation.js";
import { isClearableMetaPatchField, metaPatchFields, type ClearableMetaPatchField, type MetaPatchField } from "./protocol-session-fields.js";
import { settingsCommandSchemas, settingsEventSchemas } from "./features/settings/schema.js";
import { coreSettingsCommandSchemas, coreSettingsEventSchemas } from "./features/core-settings/schema.js";
import { packageCommandSchemas, packageEventSchemas } from "./features/package/schema.js";
import { piOAuthCommandSchemas, piOAuthEventSchemas } from "./features/pi-oauth/schema.js";
import { hubCommandSchemas, hubEventSchemas } from "./features/hub/schema.js";
import { connectorsCommandSchemas, connectorsEventSchemas } from "./features/connectors/schema.js";
import { taskVaultCommandSchemas, taskVaultEventSchemas } from "./features/task-vault/schema.js";
import { usageLimitsCommandSchemas, usageLimitsEventSchemas } from "./features/usage-limits/schema.js";
import { memoryCommandSchemas, memoryEventSchemas } from "./features/memory/schema.js";
import { mainTasksCommandSchemas, mainTasksEventSchemas } from "./features/main-tasks/schema.js";
import { alarmsCommandSchemas, alarmsEventSchemas } from "./features/alarms/schema.js";
import { cronJobsCommandSchemas, cronJobsEventSchemas } from "./features/cron-jobs/schema.js";
import { memoryDreamingCommandSchemas, memoryDreamingEventSchemas } from "./features/memory-dreaming/schema.js";
import { meetingNotesCommandSchemas, meetingNotesEventSchemas } from "./features/meeting-notes/schema.js";
import { virtualMeetingCommandSchemas, virtualMeetingEventSchemas } from "./features/virtual-meeting/schema.js";
import { pickleTitlesCommandSchemas, pickleTitlesEventSchemas } from "./features/pickle-titles/schema.js";
import { pickleInputRoutesCommandSchemas, pickleInputRoutesEventSchemas } from "./features/pickle-input-routes/schema.js";
import { scheduledRunsCommandSchemas, scheduledRunsEventSchemas } from "./features/scheduled-runs/schema.js";
import { subagentsCommandSchemas, subagentsEventSchemas } from "./features/subagents/schema.js";
import { debugCommandSchemas, debugEventSchemas, refineDebugCommand } from "./features/debug/schema.js";
import { deviceControlCommandSchemas, deviceControlEventSchemas } from "./features/device-control/schema.js";
import { feedbackCommandSchemas, feedbackEventSchemas } from "./features/feedback/schema.js";
import { appControlCommandSchemas, appControlEventSchemas } from "./features/app-control/schema.js";
import { mainStatusCommandSchemas, mainStatusEventSchemas } from "./features/main-status/schema.js";

// The envelope primitives live in `protocol-base.ts` so feature slices can
// extend them without importing this module back (see features/slice-contract.ts).
export { PROTOCOL_VERSION };

export const SessionStatusSchema = z.enum([
  "queued",
  "running",
  "waiting_for_input",
  "blocked",
  "completed",
  "failed",
  "cancelled",
]);

export type SessionStatus = z.infer<typeof SessionStatusSchema>;

const MainAgentDisplayNameSchema = z.string().refine((value) => {
  try {
    normalizeMainAgentName(value);
    return true;
  } catch {
    return false;
  }
}, { message: "Invalid main agent display name" });
const BoundsSchema = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() });
const PointSchema = z.object({ x: z.number(), y: z.number() });
const CursorContextSchema = z.object({
  globalPoint: PointSchema,
  displayPoint: PointSchema,
  screenshotPixel: PointSchema,
});

const InkMarkSchema = z.object({
  id: z.string().min(1),
  source: z.enum(["voice", "text"]),
  kind: z.string().default("freehand-highlight"),
  screenId: z.string().optional(),
  // A single point is a click mark; two or more form a freehand stroke.
  points: z.array(PointSchema).min(1),
  bounds: BoundsSchema,
  strokeWidth: z.number().positive(),
  opacity: z.number().min(0).max(1),
});

const ScreenshotSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  path: z.string().min(1),
  screenId: z.string().optional(),
  bounds: BoundsSchema.optional(),
  screenshotWidthInPixels: z.number().int().positive().optional(),
  screenshotHeightInPixels: z.number().int().positive().optional(),
  isCursorScreen: z.boolean().optional(),
  cursor: CursorContextSchema.optional(),
});

/**
 * The screen context that actually travelled with one user message, kept on the journal entry
 * so the conversation can show it again. Only the local paths and a few plain fields are kept;
 * the image bytes stay in Picky's temporary screenshot folder and can disappear later, in which
 * case clients simply draw nothing. Built by `domain/screen-context-attachment.ts`.
 */
export const PickyScreenContextAttachmentSchema = z.object({
  screenshots: z.array(z.object({
    path: z.string().min(1),
    label: z.string().optional(),
    widthInPixels: z.number().int().positive().optional(),
    heightInPixels: z.number().int().positive().optional(),
    isCursorScreen: z.boolean().optional(),
  })).min(1),
  appName: z.string().optional(),
  windowTitle: z.string().optional(),
  url: z.string().optional(),
  selectedText: z.string().optional(),
  capturedAt: isoTimestamp.optional(),
});
export type PickyScreenContextAttachment = z.infer<typeof PickyScreenContextAttachmentSchema>;

export const PickyContextPacketSchema = z.object({
  id: z.string().min(1),
  source: z.enum(["voice", "text", "voice-follow-up", "text-follow-up", "system", "cli"]),
  capturedAt: isoTimestamp,
  transcript: z.string().optional(),
  // Short line shown as the user's bubble in place of `transcript` (e.g. a guide follow-up whose
  // model-facing instruction should not appear in the conversation). The prompt keeps `transcript`.
  displayTranscript: z.string().max(200).optional(),
  selectedText: z.string().optional(),
  cwd: z.string().optional(),
  activeApp: z
    .object({ bundleId: z.string().optional(), name: z.string().optional(), pid: z.number().int().optional() })
    .optional(),
  activeWindow: z
    .object({ title: z.string().optional(), frame: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }).optional() })
    .optional(),
  browser: BrowserMetadataSchema.optional(),
  // The inbox item the user is writing about (docs/inbox-plan.md 4.7). Only the id and title travel; the agent reads the body
  // with its `inbox` tool, which is where an external script's text is marked as data.
  inboxItem: PickyInboxItemReferenceSchema.optional(),
  // The meeting the user is asking about. Only the id and title travel; the agent reads the meeting with `picky meeting-show`.
  meeting: PickyMeetingReferenceSchema.optional(),
  // Set only on the Host's pull request hand-off (docs/github-connector-plan.md 5.3). The model reads `transcript`/the command text; the
  // conversation draws this reference instead. A malformed value is dropped so the hand-off still reaches the Pickle.
  githubActivity: PickyGithubActivityReferenceSchema.optional().catch(undefined),
  // The earlier message the user is replying to (excerpt only). A malformed value is dropped so the message itself still goes.
  replyTo: PickyReplyReferenceSchema.optional().catch(undefined),
  screenshots: z.array(ScreenshotSchema).default([]),
  inkMarks: z.array(InkMarkSchema).default([]),
  warnings: z.array(z.string()).default([]),
});

export type PickyContextPacket = z.infer<typeof PickyContextPacketSchema>;

export { PickyMessagePresentationSchema, type PickyMessagePresentation };

export const PickyMainAgentMessageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  text: z.string(),
  createdAt: isoTimestamp,
  // Set only on a reply Picky authored instead of the agent (see PickyMessagePresentationSchema);
  // `text` keeps the English or verbatim fallback for the CLI, the web app, and older apps.
  presentation: PickyMessagePresentationSchema.optional().catch(undefined),
  // Screen context sent with a user message. Malformed values are dropped, like `toolImage`.
  screenContext: PickyScreenContextAttachmentSchema.optional().catch(undefined),
  inboxItem: PickyInboxItemReferenceSchema.optional().catch(undefined),
  meeting: PickyMeetingReferenceSchema.optional().catch(undefined),
  replyTo: PickyReplyReferenceSchema.optional().catch(undefined),
});
export type PickyMainAgentMessage = z.infer<typeof PickyMainAgentMessageSchema>;
const PickyMainAgentContextUsageSchema = z.object({
  tokens: z.number().nullable(),
  contextWindow: z.number(),
  percent: z.number().nullable(),
});
export const PickyMainAgentStateSchema = z.object({
  sessionFilePath: z.string().optional(),
  cwd: z.string().optional(),
  messages: z.array(PickyMainAgentMessageSchema).default([]),
  compactSummary: z.string().optional(),
  epochStartedAt: isoTimestamp.optional(),
  epochTurnCount: z.number().int().nonnegative().optional(),
  lastRolloverAt: isoTimestamp.optional(),
  lastRolloverReason: z.string().optional(),
  contextUsage: PickyMainAgentContextUsageSchema.optional(),
});
export type PickyMainAgentState = z.infer<typeof PickyMainAgentStateSchema>;

export { ThinkingLevelSchema, type ThinkingLevel } from "./protocol-base.js";
export { DaemonInstanceSchema, type DaemonInstance } from "./protocol-base.js";
export const ModelCycleDirectionSchema = z.enum(["forward", "backward"]);
export type ModelCycleDirection = z.infer<typeof ModelCycleDirectionSchema>;
const PickySlashCommandSourceSchema = z.enum(["extension", "prompt", "skill", "builtin"]);
const PickySlashCommandSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  source: PickySlashCommandSourceSchema,
});
export const PickyAutocompleteItemSchema = z.object({
  value: z.string(),
  label: z.string(),
  description: z.string().optional(),
});
export type PickyAutocompleteItem = z.infer<typeof PickyAutocompleteItemSchema>;
export const PickyRewindTargetSchema = z.object({
  entryId: z.string().min(1),
  role: z.enum(["user", "assistant"]),
  /** Cleaned one-line text (at most 200 characters). For `table` the header cells, for `code` the first line. */
  preview: z.string(),
  previewKind: z.enum(["text", "table", "code", "empty"]).optional(),
  codeLanguage: z.string().optional(),
  /** Longer cleaned text (about 400 characters) for a tooltip; absent when it would repeat `preview`. */
  detail: z.string().optional(),
  imageCount: z.number().int().nonnegative().optional(),
  /** How an answer ended; absent means an ordinary one. */
  status: z.enum(["normal", "cancelled", "failed", "empty"]).optional(),
  /** False for the newest answer: nothing follows it, so nothing can be removed. Absent means selectable. */
  selectable: z.boolean().optional(),
  createdAt: isoTimestamp.optional(),
});
export type PickyRewindTarget = z.infer<typeof PickyRewindTargetSchema>;
const PickyChangedFileSchema = z.object({ path: z.string(), status: z.string(), summary: z.string().optional() });
export const PickyArtifactSchema = z.object({ id: z.string(), kind: z.string(), title: z.string(), path: z.string().optional(), url: z.string().url().optional(), updatedAt: isoTimestamp });
export type PickyArtifact = z.infer<typeof PickyArtifactSchema>;
export const PickySubagentToolSummarySchema = z.object({
  action: z.enum(["batch", "chain"]),
  agents: z.array(z.string().min(1)).min(1),
});
export type PickySubagentToolSummary = z.infer<typeof PickySubagentToolSummarySchema>;
export const PickyToolActivitySchema = z.object({
  toolCallId: z.string(),
  name: z.string(),
  status: z.enum(["running", "succeeded", "failed"]),
  preview: z.string().optional(),
  argsPreview: z.string().optional(),
  resultPreview: z.string().optional(),
  resultJSONPreview: z.string().optional(),
  resultPreviewTruncated: z.boolean().optional(),
  resultPreviewRepaired: z.boolean().optional(),
  subagentSummary: PickySubagentToolSummarySchema.optional(),
  startedAt: isoTimestamp.optional(),
  endedAt: isoTimestamp.optional(),
  /** Execution time Pi measured with a monotonic clock; preferred over `endedAt - startedAt`. */
  durationMs: z.number().int().nonnegative().optional(),
});
export type PickyToolActivity = z.infer<typeof PickyToolActivitySchema>;
export const PickyMainActivitySchema = z.object({
  kind: z.enum(["thinking", "tool"]),
  toolCallId: z.string().optional(),
  toolName: z.string().optional(),
  status: z.enum(["running", "succeeded", "failed"]).optional(),
  argsPreview: z.string().optional(),
  thinkingPreview: z.string().optional(),
  /** A finished `read` that returned an image: the absolute path on disk, so the phone can show it. */
  imagePath: z.string().optional(),
  imageMimeType: z.string().optional(),
});
export type PickyMainActivity = z.infer<typeof PickyMainActivitySchema>;
export const PickyTodoTaskSchema = z.object({
  id: z.string(),
  content: z.string(),
  status: z.enum(["pending", "in_progress", "completed"]),
  activeForm: z.string().optional(),
  notes: z.string().optional(),
});
export type PickyTodoTask = z.infer<typeof PickyTodoTaskSchema>;
export const PickyTodoStateSchema = z.object({
  tasks: z.array(PickyTodoTaskSchema),
  updatedAt: isoTimestamp,
});
export type PickyTodoState = z.infer<typeof PickyTodoStateSchema>;
export const PickySubagentRunSchema = z.object({
  runId: z.number().int(),
  agent: z.string(),
  task: z.string(),
  displayTask: z.string().optional(),
  status: z.enum(["running", "done", "error"]),
  errorClass: z.string().optional(),
  startedAt: isoTimestamp.optional(),
  elapsedMs: z.number().nonnegative().optional(),
  batchId: z.string().optional(),
  pipelineId: z.string().optional(),
  pipelineStepIndex: z.number().int().optional(),
  resultPreview: z.string().optional(),
  resultText: z.string().optional(),
  model: z.string().optional(),
  invocationId: z.string().optional(),
  lastActivity: z.object({
    toolName: z.string().optional(),
    toolCallCount: z.number().int().nonnegative().optional(),
    lastLine: z.string().optional(),
    contextUsage: z.object({
      tokens: z.number().nullable(),
      contextWindow: z.number().positive(),
      percent: z.number().nullable(),
    }).optional(),
  }).optional(),
});
export type PickySubagentRun = z.infer<typeof PickySubagentRunSchema>;
export const PickySubagentInvocationSchema = z.object({
  invocationId: z.string(),
  action: z.enum(["run", "batch", "chain"]),
  planned: z.array(z.object({ agent: z.string(), task: z.string() })),
  completed: z.boolean().optional(),
});
export type PickySubagentInvocation = z.infer<typeof PickySubagentInvocationSchema>;
// An image a tool returned to the model (today: Pi's `read` on an image file). Only the local
// path travels; the HUD loads the file itself so base64 never lands in the session journal.
export const PickyToolImageSchema = z.object({
  toolCallId: z.string().optional(),
  toolName: z.string(),
  path: z.string(),
  mimeType: z.string().optional(),
});
export type PickyToolImage = z.infer<typeof PickyToolImageSchema>;
const PickyExtensionUiQuestionOptionSchema = z.preprocess(
  (option) => typeof option === "string" ? { value: option, label: option } : option,
  z.object({ value: z.string(), label: z.string(), description: z.string().optional() }),
);
const PickyExtensionUiQuestionSchema = z.object({
  id: z.string().optional(),
  type: z.enum(["radio", "checkbox", "text"]),
  prompt: z.string().optional(),
  label: z.string().optional(),
  options: z.array(PickyExtensionUiQuestionOptionSchema).optional(),
  allowOther: z.boolean().optional(),
  required: z.boolean().optional(),
  placeholder: z.string().optional(),
  default: z.union([z.string(), z.array(z.string())]).optional(),
});
/**
 * Semantic identity for a confirmation Picky's own tools ask for. Like `PickyMessagePresentationSchema`,
 * the daemon never picks a language: the app renders the title, description, and Allow / Don't allow
 * buttons from its catalog and fills in the user's own values from `params` verbatim. The English
 * `title`/`description`/option labels stay on the request for the CLI, the phone PWA, and older apps.
 */
export const PickyExtensionUiPresentationSchema = z.discriminatedUnion("code", [
  z.object({ code: z.literal("connectorGmailSearch"), params: z.object({ query: z.string() }) }),
  z.object({ code: z.literal("connectorGmailReadThread"), params: z.object({ threadId: z.string() }) }),
  // `to` is the recipients joined with ", ".
  z.object({ code: z.literal("connectorGmailCreateDraft"), params: z.object({ to: z.string(), subject: z.string() }) }),
  VaultUseApprovalPresentationSchema,
]);
export type PickyExtensionUiPresentation = z.infer<typeof PickyExtensionUiPresentationSchema>;
export const PickyExtensionNotifyTypeSchema = z.enum(["info", "warning", "error"]);
export type PickyExtensionNotifyType = z.infer<typeof PickyExtensionNotifyTypeSchema>;
export const PickyExtensionUiRequestSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  method: z.enum(["select", "confirm", "input", "editor", "askUserQuestion", "notify", "setStatus", "setWidget", "setTitle", "set_editor_text"]),
  title: z.string().optional(),
  prompt: z.string().optional(),
  description: z.string().optional(),
  options: z.array(z.string()).optional(),
  questions: z.array(PickyExtensionUiQuestionSchema).optional(),
  text: z.string().optional(),
  notifyType: PickyExtensionNotifyTypeSchema.optional(),
  // Set only on confirmations Picky authored; unknown or malformed values read as absent.
  presentation: PickyExtensionUiPresentationSchema.optional().catch(undefined),
  createdAt: isoTimestamp,
});
export type PickyExtensionUiRequest = z.infer<typeof PickyExtensionUiRequestSchema>;

export const PickyQueueModeSchema = z.enum(["one-at-a-time", "all"]);
export type PickyQueueMode = z.infer<typeof PickyQueueModeSchema>;
export const PickyQueueItemSchema = z.object({
  id: z.string().optional(),
  text: z.string(),
  // The user-facing instruction for this entry. `text` is what the runtime holds, which for a
  // Picky steering/follow-up submission is the built prompt envelope (boilerplate + captured
  // context). agentd resolves the original instruction here so the app renders and restores it
  // without re-implementing envelope parsing. Absent on queue items persisted before this field
  // existed; readers fall back to `text`.
  displayText: z.string().optional(),
  enqueuedAt: isoTimestamp,
  // Display-only evidence that this queued prompt carries structured screenshots. The queue
  // projection never contains image data, and a count alone is not a restorable attachment.
  attachedImagesCount: z.number().int().nonnegative().optional(),
});
export type PickyQueueItem = z.infer<typeof PickyQueueItemSchema>;
/** A queued input a stop set aside, with any screen images, until the user sends, edits, or deletes it (`application/held-input-coordinator.ts`). */
export const PickyHeldInputSchema = z.object({
  id: z.string().min(1), kind: z.enum(["steering", "followUp"]), text: z.string(), enqueuedAt: isoTimestamp, heldAt: isoTimestamp,
  attachedImagesCount: z.number().int().nonnegative().optional(),
  // The screenshots it carries, so a daemon started later can still send them.
  screenContext: PickyScreenContextAttachmentSchema.optional().catch(undefined),
});
export type PickyHeldInput = z.infer<typeof PickyHeldInputSchema>;
/**
 * One timed message held by the delayed-action Pi extension for this session. The daemon
 * projects the extension's on-disk store (`PI_DELAYED_ACTION_DIR`) rather than owning the
 * schedule itself, so the extension stays the single source of truth for firing.
 */
export const PickyScheduledMessageSchema = z.object({
  id: z.string().min(1),
  text: z.string(),
  dueAt: isoTimestamp,
  createdAt: isoTimestamp,
});
export type PickyScheduledMessage = z.infer<typeof PickyScheduledMessageSchema>;
export const PickyActivitySummarySchema = z.object({
  read: z.number().int().default(0),
  bash: z.number().int().default(0),
  edit: z.number().int().default(0),
  write: z.number().int().default(0),
  todo: z.number().int().optional(),
  subagent: z.number().int().optional(),
  thinking: z.number().int().default(0),
  other: z.number().int().default(0),
});
export type PickyActivitySummary = z.infer<typeof PickyActivitySummarySchema>;
export const PickyAssistantRunMetadataSchema = z.object({
  model: z.string().optional(),
  thinkingLevel: ThinkingLevelSchema.optional(),
});
export type PickyAssistantRunMetadata = z.infer<typeof PickyAssistantRunMetadataSchema>;
export const PickyCommandReceiptSchema = z.object({
  command: z.string().min(1),
  status: z.enum(["submitted", "failed"]),
  detail: z.string().optional(),
});
export type PickyCommandReceipt = z.infer<typeof PickyCommandReceiptSchema>;
/** Pi compaction outcome attached to the "Session compacted" system message. */
export const PickyCompactionResultSchema = z.object({
  tokensBefore: z.number().nonnegative(),
  tokensAfter: z.number().nonnegative().optional(),
  summary: z.string().optional(),
});
export type PickyCompactionResult = z.infer<typeof PickyCompactionResultSchema>;
export const PickyMainAgentModelOptionSchema = z.object({
  provider: z.string().min(1),
  modelId: z.string().min(1),
  displayName: z.string().min(1),
  pattern: z.string().min(1),
  fastModeSupported: z.boolean().optional(),
});
export type PickyMainAgentModelOption = z.infer<typeof PickyMainAgentModelOptionSchema>;
export const PickySessionRuntimeModelOptionSchema = PickyMainAgentModelOptionSchema;
export const PickySessionRuntimeModelIdentitySchema = z.object({
  provider: z.string().min(1),
  modelId: z.string().min(1),
});
export const PickyRuntimeModelScopeModeSchema = z.enum(["all", "exact"]);
export const PickyRuntimeModelScopeSchema = z.object({
  mode: PickyRuntimeModelScopeModeSchema,
  patterns: z.array(z.string()),
  editable: z.boolean(),
  revision: z.string().min(1).optional(),
  /** Optional for older Picky app/daemon pairs. */
  resolvedModelIds: z.array(z.string().min(1)).optional(),
  reason: z.enum(["advancedPatterns"]).optional(),
});

export const PickyQuestionAnswerRowSchema = z.object({ label: z.string(), value: z.string() });
export type PickyQuestionAnswerRow = z.infer<typeof PickyQuestionAnswerRowSchema>;
// Submitted askUserQuestion answer per question key: option values or typed text.
export const PickyQuestionAnswerValuesSchema = z.record(z.string(), z.union([z.string(), z.array(z.string())]));
export type PickyQuestionAnswerValues = z.infer<typeof PickyQuestionAnswerValuesSchema>;

export const PickySessionMessageSchema = z.object({
  id: z.string(),
  kind: z.enum(["user_text", "agent_text", "agent_thinking", "agent_question", "agent_error", "agent_activity", "command_receipt", "subagent_invocation", "system"]),
  createdAt: isoTimestamp,
  originatedBy: z.enum(["user", "main_agent", "pi_extension"]).optional(),
  text: z.string().optional(),
  question: PickyExtensionUiRequestSchema.optional(),
  cancelledAt: isoTimestamp.optional(),
  // What the user answered on an agent_question, for the collapsed bubble summary.
  answerRows: z.array(PickyQuestionAnswerRowSchema).optional().catch(undefined),
  // The raw picks behind answerRows, so the answered bubble can show the locked form.
  answerValues: PickyQuestionAnswerValuesSchema.optional().catch(undefined),
  activitySnapshot: PickyActivitySummarySchema.optional(),
  assistantRun: PickyAssistantRunMetadataSchema.optional(),
  errorContext: z.string().optional(),
  errorMessage: z.string().optional(),
  notifyType: PickyExtensionNotifyTypeSchema.optional(),
  // Pi's `customType` for role="custom" extension messages. Pi labels these in
  // the terminal and lets extensions register a per-type renderer that honors
  // an `expanded` flag; preserving the tag lets the HUD apply the same
  // labeled/collapsible treatment to any extension, present or future.
  customType: z.string().optional(),
  commandReceipt: PickyCommandReceiptSchema.optional(),
  compaction: PickyCompactionResultSchema.optional(),
  subagentInvocation: PickySubagentInvocationSchema.optional(),
  // Count of image attachments that travelled with this user_text via the
  // structured context channel (PTT / QuickInput screenshots). Kept for older
  // readers; clients draw `screenContext` instead. Absent without attachments.
  attachedImagesCount: z.number().int().nonnegative().optional(),
  // What those screenshots were (paths plus app, window, URL, and selection) so clients can show
  // the sent images under the bubble. Absent on older entries; malformed values are dropped.
  screenContext: PickyScreenContextAttachmentSchema.optional().catch(undefined),
  // Inbox item this user_text was about; absent on older entries, malformed values are dropped.
  inboxItem: PickyInboxItemReferenceSchema.optional().catch(undefined),
  // The pull request activity a Host hand-off carried; clients draw it as one line instead of `text`, the instruction for the model.
  // Absent on older entries; malformed values are dropped and `text` shows as before.
  githubActivity: PickyGithubActivityReferenceSchema.optional().catch(undefined),
  // The earlier message this user_text replied to, drawn above the bubble. Absent on older entries; malformed values are dropped.
  replyTo: PickyReplyReferenceSchema.optional().catch(undefined),
  // Carried on a `system` message (not a new kind) so an older daemon still loads the journal
  // and an older app falls back to the plain `text`. Malformed values are dropped.
  toolImage: PickyToolImageSchema.optional().catch(undefined),
  // Set only on messages Picky authored; see PickyMessagePresentationSchema. Codes grow over time,
  // and a journal written by a newer daemon must still load after a downgrade: an unknown or
  // malformed presentation is dropped and the English `text`/`errorMessage` fallback stands.
  presentation: PickyMessagePresentationSchema.optional().catch(undefined),
});
export type PickySessionMessage = z.infer<typeof PickySessionMessageSchema>;

export const PickySessionLastRequestSourceSchema = z.enum(["steer", "followUp", "handoff", "extensionAnswer", "transcript"]);
export const PickySessionLastRequestSchema = z.object({
  source: PickySessionLastRequestSourceSchema,
  text: z.string(),
});

// Automatic recovery after the daemon could not tear down a Pickle's runtime.
// `restarting`: a fresh runtime is being attached on a forked Pi session file.
// `restarted`: recovery succeeded and the work in flight did not continue.
// `failed`: the Pickle cannot continue; duplicating it is the way forward.
export const PickyRuntimeRecoverySchema = z.object({
  phase: z.enum(["restarting", "restarted", "failed"]),
  updatedAt: isoTimestamp,
});
export type PickyRuntimeRecovery = z.infer<typeof PickyRuntimeRecoverySchema>;

const PickyRenameTitleSchema = z.string()
  .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u, "Name cannot contain line breaks or control characters")
  .trim().min(1).refine((title) => [...title].length <= 200, "Name must contain at most 200 Unicode characters");

// The caller context schema lives in `protocol-base.ts` so feature slices can use it; re-exported for existing importers.
export { PickyCliCallerContextSchema };

// Lives in `protocol-base.ts` too: the `picky` CLI reads it on every call and must not build this whole file's schemas for it.
export { PickyCliIdentitySchema };

export const PickyAgentSessionSchema = z.object({
  id: z.string(),
  revision: z.number().int().nonnegative().default(0),
  title: z.string(),
  titleOrigin: z.literal("user").optional(),
  status: SessionStatusSchema,
  cwd: z.string().optional(),
  piSessionFilePath: z.string().optional(),
  createdAt: isoTimestamp,
  updatedAt: isoTimestamp,
  lastSummary: z.string().optional(),
  thinkingPreview: z.string().optional(),
  finalAnswer: z.string().optional(),
  logs: z.array(z.string()).default([]),
  tools: z.array(PickyToolActivitySchema).default([]),
  todoState: PickyTodoStateSchema.optional(),
  subagentRuns: z.array(PickySubagentRunSchema).default([]),
  agentCycle: AgentCycleSchema.optional(),
  asyncWorkSummary: AsyncWorkSummarySchema.optional(),
  asyncTasks: z.array(AsyncTaskSchema).refine((tasks) => AsyncTaskDetailSchema.safeParse({ tasks, tickets: [] }).success, "Invalid task identities or roots").optional(),
  completionTickets: z.array(CompletionTicketSchema).optional(),
  asyncControl: AsyncControlStateSchema.optional(),
  asyncArchiveIntentId: z.string().min(1).max(256).optional(),
  asyncControlJournal: z.array(z.object({ fingerprint: z.string(), result: AsyncTaskCommandResultSchema, resolvedBy: z.string().optional() })).optional(),
  artifacts: z.array(PickyArtifactSchema).default([]),
  changedFiles: z.array(PickyChangedFileSchema).default([]),
  messages: z.array(PickySessionMessageSchema).default([]),
  // `false` marks a bridge list summary whose empty messages collection is
  // deliberately not an authoritative journal.
  messageJournalAvailable: z.boolean().optional(),
  queuedSteers: z.array(PickyQueueItemSchema).default([]),
  queuedFollowUps: z.array(PickyQueueItemSchema).default([]),
  // Timed messages owned by the delayed-action extension, sorted by dueAt. Projected
  // alongside the queues because the HUD presents both in one scheduled-messages surface.
  scheduledMessages: z.array(PickyScheduledMessageSchema).default([]),
  // Queued inputs a stop set aside for the user to send, edit, or delete; shown in the same scheduled surface.
  heldInputs: z.array(PickyHeldInputSchema).default([]),
  steeringMode: PickyQueueModeSchema.default("one-at-a-time"),
  followUpMode: PickyQueueModeSchema.default("one-at-a-time"),
  activitySummary: PickyActivitySummarySchema.default({ read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 }),
  contextUsage: z.object({
    tokens: z.number().nullable(),
    contextWindow: z.number(),
    percent: z.number().nullable(),
  }).optional(),
  currentAssistantRun: PickyAssistantRunMetadataSchema.optional(),
  pendingExtensionUiRequest: PickyExtensionUiRequestSchema.optional(),
  notifyMainOnCompletion: z.boolean().optional(),
  // Completion alert through the client's own system notifications, a channel
  // independent of notifyMainOnCompletion (forwarding to the main agent). The
  // name predates non-macOS clients; such a client maps it to its native
  // notification mechanism. Renaming is deferred until one exists because the
  // field is persisted in session JSON (decisions.tsv 1-e).
  notifyMacOSOnCompletion: z.boolean().optional(),
  // Present only while the user hid this Pickle's unread dot for completed
  // replies. Failures and questions still mark it (domain/session-unread.ts).
  muteCompletionUnread: z.boolean().optional(),
  archived: z.boolean().optional(),
  archivedAt: isoTimestamp.optional(),
  pinned: z.boolean().optional(),
  // Set when the session settles into a status the user should look at
  // (completed, failed, waiting_for_input) and cleared when it goes back to
  // work, is read, or is archived. Absent means read. The owning daemon decides
  // it (domain/session-unread.ts) so every client shows the same mark.
  unread: z.boolean().optional(),
  // Newest user-authored input the daemon accepted for this session, typed so
  // clients never reconstruct it from log-line prefixes.
  lastRequest: PickySessionLastRequestSchema.optional(),
  // Provider fast mode chosen for this Pickle. Absent means off; a new Pickle
  // always starts off. `fastModeSupported` reports whether the current model
  // honours it, so clients only offer the toggle where it has an effect.
  fastMode: z.boolean().optional(),
  fastModeSupported: z.boolean().optional(),
  // Present only while the daemon recovers, or has just recovered or given up
  // recovering, this Pickle's runtime. Cleared by the next accepted user input.
  runtimeRecovery: PickyRuntimeRecoverySchema.optional(),
  promptCache: z.object({ usedAt: isoTimestamp, expiresAt: isoTimestamp, freeCompaction: z.boolean() }).optional(), // runtime/prompt-cache-lifetime.ts
});

export type PickyAgentSessionParsed = z.infer<typeof PickyAgentSessionSchema>;
export type PickyAgentSession = Omit<PickyAgentSessionParsed, "revision" | "messages" | "queuedSteers" | "queuedFollowUps" | "scheduledMessages" | "heldInputs" | "steeringMode" | "followUpMode" | "activitySummary" | "subagentRuns"> & Partial<Pick<PickyAgentSessionParsed, "revision" | "messages" | "queuedSteers" | "queuedFollowUps" | "scheduledMessages" | "heldInputs" | "steeringMode" | "followUpMode" | "activitySummary" | "subagentRuns">>;

// Projection v2 patches only scalar metadata. Collections and specialized state
// have explicit mutations so a field's ownership cannot be hidden in metaPatch.
// The patch is derived from the session schema and the field table in
// `protocol-session-fields.ts`: every key is optional (absent = unchanged), and
// a clearable field also accepts `null`.
type SessionShape = typeof PickyAgentSessionSchema.shape;
type PresentValue<Schema> = Schema extends z.ZodOptional<infer Inner> ? Inner : Schema;
type MetaPatchShape = {
  [K in MetaPatchField]: z.ZodOptional<K extends ClearableMetaPatchField ? z.ZodNullable<PresentValue<SessionShape[K]>> : PresentValue<SessionShape[K]>>;
};

/**
 * The value a patch may set for a session field: the field schema without its
 * `.optional()`. Wrappers that change parse outcomes (`.default`, `.catch`,
 * `.nullable`) would make the patch accept or rewrite values the session schema
 * rejects, so they are refused rather than silently carried into the patch.
 */
function presentValueSchema(field: string, schema: z.ZodType): z.ZodType {
  const value = schema instanceof z.ZodOptional ? schema.unwrap() as z.ZodType : schema;
  if (value instanceof z.ZodOptional || value instanceof z.ZodDefault || value instanceof z.ZodCatch || value instanceof z.ZodNullable) {
    throw new Error(`metaPatch field ${field} must be a plain or .optional() session schema`);
  }
  return value;
}

export const PickySessionMetaPatchSchema = z.object(Object.fromEntries(metaPatchFields.map((field) => {
  const value = presentValueSchema(field, PickyAgentSessionSchema.shape[field]);
  return [field, (isClearableMetaPatchField(field) ? value.nullable() : value).optional()];
})) as MetaPatchShape).strict();

export const PickySessionProjectionMutationVariantSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("metaPatch"), patch: PickySessionMetaPatchSchema }),
  z.object({ type: z.literal("messageAppend"), message: PickySessionMessageSchema }),
  z.object({ type: z.literal("messageReplace"), messageId: z.string(), message: PickySessionMessageSchema }),
  z.object({ type: z.literal("messageRemove"), messageId: z.string() }),
  z.object({ type: z.literal("messagesImport"), messages: z.array(PickySessionMessageSchema) }),
  z.object({ type: z.literal("logAppend"), line: z.string() }),
  z.object({ type: z.literal("logsSet"), logs: z.array(z.string()) }),
  z.object({ type: z.literal("toolUpsert"), tool: PickyToolActivitySchema }),
  z.object({ type: z.literal("toolsSet"), tools: z.array(PickyToolActivitySchema) }),
  z.object({ type: z.literal("todoSet"), todoState: PickyTodoStateSchema.nullable() }),
  z.object({ type: z.literal("subagentRunsSet"), runs: z.array(PickySubagentRunSchema) }),
  z.object({ type: z.literal("asyncTaskDetailSet"), detail: AsyncTaskDetailSchema.nullable() }),
  z.object({ type: z.literal("asyncControlSet"), control: AsyncControlStateSchema.nullable() }),
  z.object({ type: z.literal("artifactUpsert"), artifact: PickyArtifactSchema }),
  z.object({ type: z.literal("artifactsSet"), artifacts: z.array(PickyArtifactSchema) }),
  z.object({ type: z.literal("changedFilesSet"), changedFiles: z.array(PickyChangedFileSchema) }),
  // `scheduledMessages` and `heldInputs` default so a daemon paired with an older Picky app build keeps
  // decoding the mutation; the daemon itself always emits the fields.
  z.object({ type: z.literal("queueSet"), queuedSteers: z.array(PickyQueueItemSchema), queuedFollowUps: z.array(PickyQueueItemSchema), scheduledMessages: z.array(PickyScheduledMessageSchema).default([]), heldInputs: z.array(PickyHeldInputSchema).default([]), steeringMode: PickyQueueModeSchema, followUpMode: PickyQueueModeSchema }),
  z.object({ type: z.literal("activitySet"), activitySummary: PickyActivitySummarySchema }),
  z.object({ type: z.literal("finalAnswerSet"), finalAnswer: z.string().nullable() }),
  z.object({ type: z.literal("extensionUiRequestSet"), request: PickyExtensionUiRequestSchema.nullable() }),
]);
export const PickySessionProjectionMutationSchema = PickySessionProjectionMutationVariantSchema.superRefine((mutation, context) => {
  if (mutation.type === "messageReplace" && mutation.messageId !== mutation.message.id) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "messageId must match message.id",
      path: ["messageId"],
    });
  }
});
export type PickySessionProjectionMutation = z.infer<typeof PickySessionProjectionMutationSchema>;

export const PickyPointerOverlayRequestSchema = z.object({
  id: z.string().min(1),
  contextId: z.string().optional(),
  contextGeneration: z.number().int().nonnegative().optional(),
  screenId: z.string().optional(),
  x: z.number().finite(),
  y: z.number().finite(),
  label: z.string().optional(),
  clamped: z.boolean().optional(),
  screenBounds: BoundsSchema,
  screenshotSize: z.object({ width: z.number().positive(), height: z.number().positive() }),
});
export type PickyPointerOverlayRequest = z.infer<typeof PickyPointerOverlayRequestSchema>;

// `target` and `hover` are guide-mode rectangles: the app rings the spot and waits for the user to click (`target`) or rest the pointer (`hover`) there.
// `step` is a guide step with no spot to point at (scroll, type): the app draws no ring and shows only the Done pill.
const PickyAnnotationShapeSchema = z.enum(["rect", "line", "path", "target", "hover", "step"]);
const PickyAnnotationPathCommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.enum(["move", "line"]), x: z.number().finite(), y: z.number().finite() }),
  z.object({
    type: z.literal("cubic"),
    c1x: z.number().finite(), c1y: z.number().finite(),
    c2x: z.number().finite(), c2y: z.number().finite(),
    x: z.number().finite(), y: z.number().finite(),
  }),
]);
function refineGuideAnnotation(
  annotation: { shape: z.infer<typeof PickyAnnotationShapeSchema> } & Partial<Record<"x" | "y" | "w" | "h" | "x1" | "y1" | "x2" | "y2", number>> & { spotlight?: boolean; step?: string },
  context: z.RefinementCtx,
): void {
  const issue = (message: string, key: string): void => context.addIssue({ code: z.ZodIssueCode.custom, message, path: [key] });
  if (annotation.shape === "step") {
    for (const key of ["x", "y", "w", "h", "x1", "y1", "x2", "y2", "spotlight"] as const) {
      if (annotation[key] !== undefined) issue(`step does not support ${key}`, key);
    }
  } else if (annotation.shape === "target" || annotation.shape === "hover") {
    for (const key of ["x", "y", "w", "h"] as const) {
      if (annotation[key] === undefined) issue(`${annotation.shape} requires ${key}`, key);
    }
    if (annotation.spotlight !== undefined) issue(`${annotation.shape} does not support spotlight`, "spotlight");
  } else if (annotation.step !== undefined) {
    issue(`${annotation.shape} does not support step`, "step");
  }
}

export const PickyAnnotationOverlayAnnotationSchema = z.object({
  id: z.string().min(1),
  shape: PickyAnnotationShapeSchema,
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  w: z.number().nonnegative().finite().optional(),
  h: z.number().nonnegative().finite().optional(),
  x1: z.number().finite().optional(),
  y1: z.number().finite().optional(),
  x2: z.number().finite().optional(),
  y2: z.number().finite().optional(),
  commands: z.array(PickyAnnotationPathCommandSchema).min(2).max(32).optional(),
  spotlight: z.boolean().optional(),
  label: z.string().optional(),
  text: z.string().trim().min(1).max(ANNOTATION_TEXT_MAX_LENGTH).optional(),
  replaceText: z.string().trim().min(1).max(ANNOTATION_TEXT_MAX_LENGTH).optional(),
  // Guide-mode progress such as "2/3"; only `target`, `hover`, and `step` carry it.
  step: z.string().regex(ANNOTATION_STEP_PATTERN).optional(),
  clamped: z.boolean().optional(),
}).superRefine((annotation, context) => {
  refineGuideAnnotation(annotation, context);
  if (annotation.shape !== "rect" && annotation.text !== undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: `${annotation.shape} does not support text`, path: ["text"] });
  }
  if (annotation.shape !== "rect" && annotation.replaceText !== undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: `${annotation.shape} does not support replaceText`, path: ["replaceText"] });
  }
  if (annotation.shape === "path") {
    if (!annotation.commands) context.addIssue({ code: z.ZodIssueCode.custom, message: "path requires commands", path: ["commands"] });
    if (annotation.spotlight !== undefined) context.addIssue({ code: z.ZodIssueCode.custom, message: "path does not support spotlight", path: ["spotlight"] });
  } else if (annotation.commands !== undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: `${annotation.shape} does not support commands`, path: ["commands"] });
  }
});

export const PickyAnnotationOverlayRequestSchema = z.object({
  id: z.string().min(1),
  mode: z.enum(["replace", "append", "clear"]),
  annotations: z.array(PickyAnnotationOverlayAnnotationSchema).max(24),
  contextId: z.string().optional(),
  contextGeneration: z.number().int().nonnegative().optional(),
  screenId: z.string().optional(),
  screenBounds: BoundsSchema.optional(),
  screenshotSize: z.object({ width: z.number().positive(), height: z.number().positive() }).optional(),
});
export type PickyAnnotationOverlayRequest = z.infer<typeof PickyAnnotationOverlayRequestSchema>;

export const PickyVisualNarrationSegmentIdentitySchema = z.object({
  contextId: z.string().min(1),
  contextGeneration: z.number().int().nonnegative(),
  turnToken: z.string().min(1),
  segmentId: z.string().min(1),
  ordinal: z.number().int().nonnegative(),
});
export type PickyVisualNarrationSegmentIdentity = z.infer<typeof PickyVisualNarrationSegmentIdentitySchema>;

export const PickyPreparedVisualNarrationVisualSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("point"), request: PickyPointerOverlayRequestSchema }),
  z.object({ kind: z.literal("annotations"), request: PickyAnnotationOverlayRequestSchema }),
]);
export type PickyPreparedVisualNarrationVisual = z.infer<typeof PickyPreparedVisualNarrationVisualSchema>;

// App-owned Pickle dock group snapshot for CLI commands.
export const PickyAppCapabilitySchema = z.enum([
  "externalEntry",
  "pushToTalkControl",
  "settingsControl",
  // The app answers `debugAppRequested` and publishes app-side trace records.
  "debugControl",
  // The app runs device-control requests (`deviceControlRequested`) against other Mac apps and answers with `completeDeviceControl`.
  "deviceControl",
  // The app stores a `picky feedback` report in its feedback outbox (`feedbackSubmissionRequested`) and answers with `completeFeedbackSubmission`.
  "feedback",
  // The app opens one of its windows, or stops or restarts the main conversation the way its own controls do (`appControlRequested`), and answers with `completeAppControl`.
  "appControl",
  // Accepted but not emitted by Picky until the atomic v2 protocol cutover.
  "sessionProjectionV2",
  // The Host's own connection to the primary (docs/multi-platform-plan.md 6.7, step 2f). The primary asks its holder to create a
  // Pickle in a child daemon of its own (`pickleCreationRequested`) and the holder answers with `completePickleCreation`.
  // It is not a desktop bridge capability: no app serves it, so it never makes a client a desktop client.
  "pickleCreation",
  // The Host's own connection to each daemon (docs/multi-platform-plan.md 6.7, step 2g). A daemon asks its holder to route a finished
  // Pickle's completion (`pickleCompletionRequested`) and the holder answers with `completePickleCompletion`. Like `pickleCreation` it
  // is not a desktop bridge capability: no app serves it.
  "pickleCompletion",
  // The Host's own connection to each child daemon. The child asks its holder whether it may release itself while its Pickle is quiet
  // (`pickleIdleReleaseRequested`) and the holder answers with `completePickleIdleRelease`. Like `pickleCompletion` it is not a desktop
  // bridge capability: no app serves it.
  "pickleIdleRelease",
  // The Host's own connection to each daemon. An agent's mailbox tool (`inboxRequested`, docs/inbox-plan.md) or pull request tool (`githubRequested`,
  // docs/github-connector-plan.md) asks its holder, which answers with `completeInboxRequest` / `completeGithubRequest`. Not a desktop bridge capability.
  "inboxRequests", "githubRequests",
  // Likewise an agent's Vault tool (`vaultRequested`, docs/vault-implementation.md 7.2) and the holder's `completeVaultRequest`.
  "vaultRequests",
]);

/**
 * What a connected client can render. Optional on the wire: a client that omits
 * it is classified from its capabilities (see `domain/client-profile.ts`).
 */
export const PickyClientProfileSchema = z.enum(PICKY_CLIENT_PROFILES);

export const DockGroupSchema = z.object({
  id: z.string(),
  name: z.string(),
  color: z.number().int(),
  memberSessionIds: z.array(z.string()),
  collapsed: z.boolean(),
});
export type DockGroup = z.infer<typeof DockGroupSchema>;

export const CommandEnvelopeSchema = z.discriminatedUnion("type", [
  CommandBaseSchema.extend({ type: z.literal("getAsyncControlContext"), sessionId: z.string().min(1) }),
  CommandBaseSchema.extend({ type: z.literal("asyncTaskCommand"), command: AsyncTaskCommandSchema }),
  // The last step of releasing an archived tracked Pickle's child: the child checks the approval it issued
  // (`prepareRuntimeRelease`) against itself, finishes its session writes, acknowledges, and exits. The ids
  // are the approval's, so a child respawned for a restore, which has the same stored token, rejects a replay.
  CommandBaseSchema.extend({ type: z.literal("commitRuntimeRelease"), sessionId: z.string().min(1), releaseToken: z.string().min(1), daemonInstanceId: z.string().min(1), runtimeInstanceId: z.string().min(1) }),
  // Host-only (the Host's session endpoint rejects them from clients). The Host lends a child session's write lease to the
  // child it is about to start, and hands it back once that child's process is gone (docs/multi-platform-plan.md 6.5, 2c-2b-2).
  CommandBaseSchema.extend({ type: z.literal("lendSessionLease"), sessionId: z.string().min(1) }),
  CommandBaseSchema.extend({ type: z.literal("returnSessionLease"), sessionId: z.string().min(1) }),
  // Host-only: answered with `lentSessionLeases`. A Host that restarted asks which sessions this primary still has lent.
  CommandBaseSchema.extend({ type: z.literal("listLentSessionLeases") }),
  CommandBaseSchema.extend({ type: z.literal("routeTask"), context: PickyContextPacketSchema }),
  CommandBaseSchema.extend({ type: z.literal("createTask"), context: PickyContextPacketSchema }),
  // `sessionId` names the Pickle being created, so a Host can route the command to its child daemon.
  // A child accepts only its own configured id; the primary never creates a Pickle under a client-chosen id.
  // `newWorktree`: the Host makes a new worktree of the repository at `context.cwd` and starts the Pickle there (`host/creation-worktrees.ts`); a daemon never sees it.
  CommandBaseSchema.extend({ type: z.literal("createEmptyPickleSession"), sessionId: z.string().min(1).optional(), context: PickyContextPacketSchema, dockGroupId: z.string().min(1).optional(), newWorktree: z.boolean().optional(), notifyMainOnCompletion: z.boolean().optional(), notifyMacOSOnCompletion: z.boolean().optional() }),
  // `sessionId` names the Pickle being created, as on createEmptyPickleSession; the Pi handoff extension sends none to the primary.
  CommandBaseSchema.extend({ type: z.literal("createPickleFromHandoff"), sessionId: z.string().min(1).optional(), context: PickyContextPacketSchema, title: z.string().min(1), instructions: z.string().min(1), cwd: z.string().min(1).optional(), notifyMainOnCompletion: z.boolean().optional(), notifyMacOSOnCompletion: z.boolean().optional() }),
  // The holder of `pickleCreation` answers `pickleCreationRequested`: the session the Host created in a child, or why it could not.
  // `session` is what the child reported for a Pickle it created from instructions (id, title, status are enough for a caller).
  CommandBaseSchema.extend({ type: z.literal("completePickleCreation"), requestId: z.string().min(1), createdSessionId: z.string().min(1).optional(), title: z.string().min(1).optional(), cwd: z.string().optional(), session: PickyAgentSessionSchema.optional(), errorMessage: z.string().min(1).optional() }),
  // The holder of `pickleCompletion` answers `pickleCompletionRequested`: the completion was delivered where it was meant to go, or why it was not.
  CommandBaseSchema.extend({ type: z.literal("completePickleCompletion"), requestId: z.string().min(1), errorMessage: z.string().min(1).optional() }),
  // The holder of `pickleIdleRelease` answers `pickleIdleReleaseRequested`. Approved, it is also the commit: the child checks again, fences
  // its session, answers and exits. Denied, the child stays up. It names no session (the request id does), so a client's copy is refused.
  CommandBaseSchema.extend({ type: z.literal("completePickleIdleRelease"), requestId: z.string().min(1), approved: z.boolean() }),
  CommandBaseSchema.extend({ type: z.literal("registerAppCapabilities"), capabilities: z.array(PickyAppCapabilitySchema).min(1), profile: PickyClientProfileSchema.optional() }),
  ...settingsCommandSchemas,
  ...coreSettingsCommandSchemas,
  ...feedbackCommandSchemas,
  ...appControlCommandSchemas,
  ...mainStatusCommandSchemas,
  CommandBaseSchema.extend({ type: z.literal("submitMainFromExternal"), text: z.string().min(1), captureContext: z.boolean().default(true), cwd: z.string().min(1).optional() }),
  // `empty`: a blank Pickle that waits for its first message and runs nothing. `title` and `instructions` are then ignored; the CLI still sends placeholders for a daemon older than the flag.
  CommandBaseSchema.extend({ type: z.literal("createPickleFromExternal"), title: z.string().min(1), instructions: z.string().min(1), empty: z.boolean().optional(), captureContext: z.boolean().default(true), cwd: z.string().min(1).optional(), group: z.string().min(1).optional(), notifyMainOnCompletion: z.boolean().optional(), notifyMacOSOnCompletion: z.boolean().optional() }),
  CommandBaseSchema.extend({ type: z.literal("createPickleFromMain"), title: z.string().min(1), instructions: z.string().min(1), cwd: z.string().min(1).optional(), group: z.string().min(1).optional() }),
  CommandBaseSchema.extend({ type: z.literal("completeExternalEntryRequest"), requestId: z.string().min(1), context: PickyContextPacketSchema.optional(), errorMessage: z.string().min(1).optional() }),
  CommandBaseSchema.extend({ type: z.literal("listPickles") }),
  // The Host's list of every Pickle asks each daemon for the Pickle sessions whose write lease it holds; the answer is a `pickleSessionsSnapshot` with this command's id.
  CommandBaseSchema.extend({ type: z.literal("listOwnedSessions") }),
  // `messages`: also return the last N lines of the conversation (what was said and asked; no tool activity), for `picky pickle-show --messages`.
  CommandBaseSchema.extend({ type: z.literal("getPickle"), sessionId: z.string().min(1), messages: z.number().int().min(1).max(200).optional() }),
  CommandBaseSchema.extend({ type: z.literal("controlPickle"), pickleAction: z.enum(["steer", "followUp", "abort"]), sessionId: z.string().min(1), text: z.string().min(1).optional() }),
  CommandBaseSchema.extend({ type: z.literal("setPickleArchived"), archiveMode: z.enum(["continue", "stopThenArchive"]).optional(), sessionId: z.string().min(1), archived: z.boolean() }),
  CommandBaseSchema.extend({ type: z.literal("deletePickle"), sessionId: z.string().min(1) }),
  // CLI-originated per-Pickle completion channels. Omitted channels stay unchanged;
  // the daemon rejects a command that names neither.
  CommandBaseSchema.extend({ type: z.literal("setPickleNotifications"), sessionId: z.string().min(1), notifyMainOnCompletion: z.boolean().optional(), notifyMacOSOnCompletion: z.boolean().optional() }),
  // Replies with `pickleSessionUpdated` once the primary-hosted session reaches a terminal status.
  CommandBaseSchema.extend({ type: z.literal("awaitPickleSessionTerminal"), sessionId: z.string().min(1) }),
  CommandBaseSchema.extend({ type: z.literal("listDockGroups") }),
  CommandBaseSchema.extend({
    type: z.literal("manageDockGroups"),
    groupAction: z.enum(["create", "addMembers", "removeMembers", "removeGroup", "archiveGroup"]),
    archiveMode: z.enum(["continue", "stopThenArchive"]).optional(),
    groupId: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    sessionIds: z.array(z.string().min(1)).max(50).optional(),
  }),
  // Legacy senders supply only sessionId/prompt/cwd. New durable child
  // completions add the optional envelope fields below during this epoch.
  CommandBaseSchema.extend({
    type: z.literal("notifyMainOfPickleCompletion"),
    sessionId: z.string().min(1),
    prompt: z.string().min(1),
    cwd: z.string().optional(),
    completionId: z.string().min(1).optional(),
    title: z.string().min(1).optional(),
    status: SessionStatusSchema.optional(),
    summary: z.string().optional(),
    notifyMainOnCompletion: z.boolean().optional(),
    notifyMacOSOnCompletion: z.boolean().optional(),
  }),
  // `sessionId` names the copy, so a Host can start its child daemon; `sourceSessionId` is the Pickle copied. The primary never creates under a client-chosen id.
  CommandBaseSchema.extend({ type: z.literal("duplicatePickleSession"), sessionId: z.string().min(1), sourceSessionId: z.string().min(1) }),
  // Continues a Pickle whose working folder is gone. Without `cwd` the folder is recreated empty
  // at its stored path; with `cwd` the Pickle moves to that existing folder.
  CommandBaseSchema.extend({ type: z.literal("recoverWorkingDirectory"), sessionId: z.string().min(1), cwd: z.string().min(1).optional() }),
  CommandBaseSchema.extend({ type: z.literal("pinPickleSession"), context: PickyContextPacketSchema, title: z.string().min(1).optional() }),
  CommandBaseSchema.extend({ type: z.literal("whoami"), callerContext: PickyCliCallerContextSchema }),
  CommandBaseSchema.extend({ type: z.literal("validateCliCaller"), callerContext: PickyCliCallerContextSchema }),
  CommandBaseSchema.extend({ type: z.literal("renamePickle"), sessionId: z.string().min(1), title: PickyRenameTitleSchema, callerContext: PickyCliCallerContextSchema.optional() }),
  CommandBaseSchema.extend({ type: z.literal("renameSession"), sessionId: z.string().min(1), title: PickyRenameTitleSchema, callerContext: PickyCliCallerContextSchema.optional() }),
  CommandBaseSchema.extend({ type: z.literal("setNotifyMainOnCompletion"), sessionId: z.string(), enabled: z.boolean() }),
  CommandBaseSchema.extend({ type: z.literal("setNotifyMacOSOnCompletion"), sessionId: z.string(), enabled: z.boolean() }),
  // `enabled: true` hides the unread dot when the Pickle completes; failures and questions still show it.
  CommandBaseSchema.extend({ type: z.literal("setMuteCompletionUnread"), sessionId: z.string().min(1), enabled: z.boolean() }),
  // The user looked at the session: clears its unread mark on the owning daemon.
  CommandBaseSchema.extend({ type: z.literal("markSessionRead"), sessionId: z.string().min(1) }),
  // A hint that the user is about to use the session: starts a sleeping Pickle's child. It changes nothing and answers at once.
  CommandBaseSchema.extend({ type: z.literal("warmSession"), sessionId: z.string().min(1) }),
  CommandBaseSchema.extend({ type: z.literal("adoptSessionArchive"), sessionId: z.string().min(1) }), // an archive only the app remembers (`AsyncControlCoordinator.adoptArchive`)
  CommandBaseSchema.extend({ type: z.literal("setSessionArchived"), archiveMode: z.enum(["continue", "stopThenArchive"]).optional(), sessionId: z.string(), archived: z.boolean() }),
  CommandBaseSchema.extend({ type: z.literal("deleteSession"), sessionId: z.string() }),
  CommandBaseSchema.extend({ type: z.literal("cycleSessionThinkingLevel"), sessionId: z.string() }),
  CommandBaseSchema.extend({ type: z.literal("listSessionRuntimeOptions"), sessionId: z.string() }),
  CommandBaseSchema.extend({
    type: z.literal("setGlobalModelScope"),
    mode: PickyRuntimeModelScopeModeSchema,
    patterns: z.array(z.string().min(1)).optional(),
    expectedRevision: z.string().min(1),
  }),
  CommandBaseSchema.extend({ type: z.literal("setSessionModel"), sessionId: z.string(), provider: z.string().min(1), modelId: z.string().min(1) }),
  CommandBaseSchema.extend({ type: z.literal("setSessionThinkingLevel"), sessionId: z.string(), thinkingLevel: ThinkingLevelSchema }),
  CommandBaseSchema.extend({ type: z.literal("setSessionFastMode"), sessionId: z.string(), enabled: z.boolean() }),
  CommandBaseSchema.extend({ type: z.literal("cycleSessionModel"), sessionId: z.string(), direction: ModelCycleDirectionSchema.default("forward") }),
  CommandBaseSchema.extend({ type: z.literal("clearQueue"), sessionId: z.string(), kind: z.enum(["steering", "followUp", "all"]) }),
  // Per-item queue edits. `itemId` is the `PickyQueueItem.id` the daemon projected; the
  // daemon fails with `queueItemNotFound` when Pi already consumed that entry.
  CommandBaseSchema.extend({ type: z.literal("removeQueuedInput"), sessionId: z.string(), itemId: z.string().min(1) }),
  CommandBaseSchema.extend({ type: z.literal("editQueuedFollowUp"), sessionId: z.string(), itemId: z.string().min(1), text: z.string().min(1) }),
  CommandBaseSchema.extend({ type: z.literal("sendQueuedFollowUpNow"), sessionId: z.string(), itemId: z.string().min(1) }),
  // Timed messages delegated to the delayed-action extension. `delayedActionUnavailable`
  // means the extension is not installed in this session's Pi runtime.
  CommandBaseSchema.extend({ type: z.literal("scheduleMessage"), sessionId: z.string(), text: z.string().min(1), delayMs: z.number().int().positive() }),
  CommandBaseSchema.extend({ type: z.literal("cancelScheduledMessage"), sessionId: z.string(), scheduledId: z.string().min(1) }),
  CommandBaseSchema.extend({ type: z.literal("editScheduledMessage"), sessionId: z.string(), scheduledId: z.string().min(1), text: z.string().min(1) }),
  CommandBaseSchema.extend({ type: z.literal("sendScheduledMessageNow"), sessionId: z.string(), scheduledId: z.string().min(1) }),
  CommandBaseSchema.extend({ type: z.literal("syncTerminalSession"), sessionId: z.string(), baselinePiMessageId: z.string().min(1).optional() }),
  CommandBaseSchema.extend({ type: z.literal("setTerminalSessionTailEnabled"), sessionId: z.string(), enabled: z.boolean() }),
  CommandBaseSchema.extend({ type: z.literal("followUp"), sessionId: z.string(), text: z.string().min(1), context: PickyContextPacketSchema.optional(), visualDslEnabled: z.boolean().optional() }),
  CommandBaseSchema.extend({ type: z.literal("steer"), sessionId: z.string(), text: z.string().min(1), context: PickyContextPacketSchema.optional(), visualDslEnabled: z.boolean().optional() }),
  // `response` stops only the model turn and leaves background async tasks running;
  // omitted or `all` also stops them (the original abort contract).
  CommandBaseSchema.extend({ type: z.literal("abort"), sessionId: z.string(), scope: z.enum(["response", "all"]).optional() }),
  CommandBaseSchema.extend({ type: z.literal("listMainMessages") }),
  CommandBaseSchema.extend({ type: z.literal("listMainAgentModels") }),
  ...piOAuthCommandSchemas,
  CommandBaseSchema.extend({ type: z.literal("setDefaultCwd"), defaultCwd: z.string().min(1) }),
  CommandBaseSchema.extend({ type: z.literal("setMainAgentModel"), mainAgentModelPattern: z.string() }),
  CommandBaseSchema.extend({ type: z.literal("setDisabledBuiltinTools"), disabledBuiltinTools: z.array(z.string()) }),
  CommandBaseSchema.extend({ type: z.literal("setMainAgentTTSEnabled"), enabled: z.boolean() }),
  CommandBaseSchema.extend({ type: z.literal("resetMainAgent") }),
  CommandBaseSchema.extend({ type: z.literal("abortMainAgent") }),
  CommandBaseSchema.extend({ type: z.literal("setMainAgentThinkingLevel"), mainAgentThinkingLevel: ThinkingLevelSchema }),
  CommandBaseSchema.extend({ type: z.literal("setMainAgentFastMode"), enabled: z.boolean() }),
  // Names the shared policy rejects fail at the wire boundary; the server stores the normalized form.
  CommandBaseSchema.extend({ type: z.literal("setMainAgentDisplayName"), mainAgentDisplayName: MainAgentDisplayNameSchema }),
  CommandBaseSchema.extend({ type: z.literal("listSlashCommands"), sessionId: z.string() }),
  CommandBaseSchema.extend({ type: z.literal("getAutocompleteCapabilities"), sessionId: z.string() }),
  CommandBaseSchema.extend({
    type: z.literal("autocompleteQuery"),
    sessionId: z.string(),
    generation: z.number().int().nonnegative(),
    lines: z.array(z.string()).min(1).max(1_000),
    cursorLine: z.number().int().nonnegative(),
    cursorCol: z.number().int().nonnegative(),
    force: z.boolean().optional(),
    draftRevision: z.number().int().nonnegative(),
    draftFingerprint: z.string().min(1),
  }),
  CommandBaseSchema.extend({
    type: z.literal("autocompleteApply"),
    sessionId: z.string(),
    generation: z.number().int().nonnegative(),
    lines: z.array(z.string()).min(1).max(1_000),
    cursorLine: z.number().int().nonnegative(),
    cursorCol: z.number().int().nonnegative(),
    force: z.boolean().optional(),
    draftRevision: z.number().int().nonnegative(),
    draftFingerprint: z.string().min(1),
    item: PickyAutocompleteItemSchema,
    prefix: z.string(),
  }),
  CommandBaseSchema.extend({ type: z.literal("listRewindTargets"), sessionId: z.string() }),
  CommandBaseSchema.extend({ type: z.literal("getToolHistoryDetail"), sessionId: z.string().min(1), toolCallId: z.string().min(1), expectedSessionFile: z.string().min(1), part: z.enum(["arguments", "result"]), cursor: z.string().min(1).max(128).optional() }),
  CommandBaseSchema.extend({ type: z.literal("rewindSession"), sessionId: z.string(), entryId: z.string().min(1) }),
  // Only valid right after a rewind, until the next input or another rewind; the daemon refuses it afterwards.
  CommandBaseSchema.extend({ type: z.literal("undoRewind"), sessionId: z.string() }),
  // Recovery snapshots are unicast only and require a socket already locked to
  // the v2 projection dialect.
  CommandBaseSchema.extend({ type: z.literal("getSessionProjectionSnapshot"), requestId: z.string().min(1), sessionId: z.string().min(1) }),
  CommandBaseSchema.extend({ type: z.literal("answerExtensionUi"), sessionId: z.string(), requestId: z.string(), value: z.unknown().optional() }),
  CommandBaseSchema.extend({ type: z.literal("answerMainExtensionUi"), requestId: z.string().min(1), value: z.unknown().optional() }),
  // The app asks the user something through the main agent's question (device control approval for a phone-started turn).
  // The primary posts it as the main pending question and answers this command's `commandId` with `mainQuestionAnswered`.
  CommandBaseSchema.extend({ type: z.literal("askMainQuestion"), request: PickyExtensionUiRequestSchema.refine((request) => request.method === "askUserQuestion", "askMainQuestion needs an askUserQuestion request") }),
  CommandBaseSchema.extend({ type: z.literal("withdrawMainQuestion"), requestId: z.string().min(1) }),
  ...packageCommandSchemas,
  CommandBaseSchema.extend({ type: z.literal("reloadPlugins") }),
  ...hubCommandSchemas,
  ...usageLimitsCommandSchemas,
  ...connectorsCommandSchemas,
  ...taskVaultCommandSchemas,
  ...memoryCommandSchemas,
  ...memoryDreamingCommandSchemas,
  ...meetingNotesCommandSchemas,
  ...virtualMeetingCommandSchemas,
  ...pickleTitlesCommandSchemas,
  ...pickleInputRoutesCommandSchemas,
  ...scheduledRunsCommandSchemas,
  ...subagentsCommandSchemas,
  ...mainTasksCommandSchemas,
  ...alarmsCommandSchemas,
  ...inboxRequestsCommandSchemas,
  ...vaultRequestsCommandSchemas,
  ...cronJobsCommandSchemas,
  ...debugCommandSchemas,
  ...deviceControlCommandSchemas,
]).superRefine((command, context) => {
  refineDebugCommand(command, context);
  if (command.type === "getSessionProjectionSnapshot" && command.id !== command.requestId) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["requestId"],
      message: "getSessionProjectionSnapshot requestId must equal command id",
    });
  }
  if (command.type === "setGlobalModelScope" && command.mode === "exact" && (command.patterns?.length ?? 0) === 0) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["patterns"],
      message: "exact model scope requires at least one model",
    });
  }
});

type CommandEnvelope = z.infer<typeof CommandEnvelopeSchema>;

const QuickReplyOriginSourceSchema = z.enum(["voice", "text", "voiceFollowUp", "textFollowUp", "system", "cli", "unknown"]);
const QuickReplyKindSchema = z.preprocess((value) => {
  if (typeof value !== "string") return value;
  const normalized = value.trim().toLowerCase();
  if (["picklecompletion", "pickle-completion", "pickle_completion"].includes(normalized)) return "pickleCompletion";
  if (["taskcompletion", "task-completion", "task_completion"].includes(normalized)) return "taskCompletion";
  if (["handoffack", "handoff-ack", "handoff_ack"].includes(normalized)) return "handoffAck";
  return value;
}, z.enum(["main", "pickleCompletion", "taskCompletion", "router", "handoffAck", "error", "unknown"]));

// Projection v2 frames are emitted only to sockets locked to the v2 dialect.
export const PickySessionProjectionTransactionEventSchema = EventBaseSchema.extend({
  type: z.literal("sessionProjectionTransaction"),
  sessionId: z.string(),
  epoch: z.string(),
  baseRevision: z.number().int().nonnegative(),
  revision: z.number().int().nonnegative(),
  mutations: z.array(PickySessionProjectionMutationSchema).min(1),
});
export const PickySessionProjectionSnapshotEventSchema = EventBaseSchema.extend({
  type: z.literal("sessionProjectionSnapshot"),
  requestId: z.string().optional(),
  sessionId: z.string(),
  epoch: z.string(),
  revision: z.number().int().nonnegative(),
  complete: z.boolean(),
  omittedFields: z.array(z.string()),
  projection: PickyAgentSessionSchema,
});
export const PickySessionProjectionBootstrapCompleteEventSchema = EventBaseSchema.extend({
  type: z.literal("sessionProjectionBootstrapComplete"),
  epoch: z.string().min(1),
  bootstrapId: z.string().min(1),
  /**
   * Only a Host sets this, daemons never do. `true` means the Host could not hear from every
   * daemon (one was starting, reconnecting, gone, or slow), so `sessionIds` may omit live
   * sessions. A client must not remove any session on a partial completion.
   */
  partial: z.boolean().optional(),
  sessionIds: z.array(z.string().min(1)).superRefine((sessionIds, context) => {
    const seen = new Set<string>();
    sessionIds.forEach((sessionId, index) => {
      if (seen.has(sessionId)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "sessionIds must not contain duplicates",
          path: [index],
        });
      }
      seen.add(sessionId);
    });
  }),
});

export const EventEnvelopeVariantSchema = z.discriminatedUnion("type", [
  EventBaseSchema.extend({ type: z.literal("asyncTaskCommandResult"), result: AsyncTaskCommandResultSchema }),
  EventBaseSchema.extend({ type: z.literal("asyncControlContext"), requiresArchiveChoice: z.boolean().optional(), noRuntimeOwner: z.boolean().optional(), releasesRuntime: z.boolean().optional(), archiveIntentId: z.string().optional(), releasePrepared: ReleaseApprovalSchema.optional(), requestId: z.string(), sessionId: z.string(), daemonInstanceId: z.string(), runtimeInstanceId: z.string().optional(), workRevision: z.number().int().nonnegative(), controlGeneration: z.number().int().nonnegative(), admissionState: z.enum(["open", "closing", "closed"]), tracking: z.enum(["ready", "reconciling", "unsupported"]), expectedProviders: z.array(z.string()), readyProviders: z.array(z.string()) }),
  EventBaseSchema.extend({ type: z.literal("hello"), serverName: z.literal("picky-agentd"), supportedProtocolVersions: z.array(z.string()), instance: DaemonInstanceSchema.optional() }),
  EventBaseSchema.extend({
    type: z.literal("quickReply"),
    contextId: z.string(),
    text: z.string().min(1),
    originSource: QuickReplyOriginSourceSchema.optional(),
    replyKind: QuickReplyKindSchema.optional(),
    // Failure is independent of completion routing (Task/Pickle notifications).
    isError: z.boolean().optional(),
    isFinal: z.boolean().optional(),
    sessionId: z.string().optional(),
    inputId: z.string().optional(),
    didStreamNarration: z.boolean().optional(),
    // Same meaning as on PickyMainAgentMessage: the app shows and speaks its own sentence.
    presentation: PickyMessagePresentationSchema.optional().catch(undefined),
  }),
  EventBaseSchema.extend({ type: z.literal("mainTurnSettled"), contextId: z.string(), isFinal: z.boolean().optional() }),
  EventBaseSchema.extend({
    type: z.literal("mainNarrationChunk"),
    contextId: z.string(),
    text: z.string().min(1),
    // What separated this sentence from the one before it in the reply. Absent means a space.
    leadingBreak: z.enum(["paragraph", "line", "none"]).optional(),
    originSource: QuickReplyOriginSourceSchema.optional(),
    replyKind: QuickReplyKindSchema.optional(),
    sessionId: z.string().optional(),
  }),
  EventBaseSchema.extend({
    type: z.literal("mainVisualNarrationSegmentPrepared"),
    identity: PickyVisualNarrationSegmentIdentitySchema,
    visual: PickyPreparedVisualNarrationVisualSchema,
  }),
  EventBaseSchema.extend({
    type: z.literal("mainVisualNarrationSegmentSentence"),
    identity: PickyVisualNarrationSegmentIdentitySchema,
    index: z.number().int().nonnegative(),
    text: z.string().min(1),
    originSource: QuickReplyOriginSourceSchema.optional(),
    replyKind: QuickReplyKindSchema.optional(),
    sessionId: z.string().optional(),
  }),
  EventBaseSchema.extend({
    type: z.literal("mainVisualNarrationSegmentCommitted"),
    identity: PickyVisualNarrationSegmentIdentitySchema,
    text: z.string().min(1).optional(),
    sentenceCount: z.number().int().nonnegative(),
    originSource: QuickReplyOriginSourceSchema.optional(),
    replyKind: QuickReplyKindSchema.optional(),
    sessionId: z.string().optional(),
  }),
  EventBaseSchema.extend({ type: z.literal("mainMessagesSnapshot"), messages: z.array(PickyMainAgentMessageSchema) }),
  EventBaseSchema.extend({ type: z.literal("mainMessageAppended"), message: PickyMainAgentMessageSchema }),
  EventBaseSchema.extend({
    type: z.literal("mainAgentSessionInfoUpdated"),
    sessionFilePath: z.string().optional(),
    cwd: z.string().optional(),
  }),
  EventBaseSchema.extend({ type: z.literal("mainAgentModelsSnapshot"), models: z.array(PickyMainAgentModelOptionSchema) }),
  EventBaseSchema.extend({
    type: z.literal("sessionRuntimeOptionsSnapshot"),
    sessionId: z.string(),
    requestId: z.string().min(1),
    models: z.array(PickySessionRuntimeModelOptionSchema),
    /** Optional fields keep older app/daemon pairings compatible. */
    allModels: z.array(PickySessionRuntimeModelOptionSchema).optional(),
    globalScope: PickyRuntimeModelScopeSchema.optional(),
    projectScope: PickyRuntimeModelScopeSchema.optional(),
    effectiveScope: PickyRuntimeModelScopeSchema.optional(),
    thinkingLevels: z.array(ThinkingLevelSchema),
    currentModel: PickySessionRuntimeModelIdentitySchema.optional(),
  }),
  EventBaseSchema.extend({ type: z.literal("mainActivityUpdated"), activity: PickyMainActivitySchema.optional() }),
  EventBaseSchema.extend({ type: z.literal("mainExtensionUiRequested"), request: PickyExtensionUiRequestSchema }),
  // The main agent's pending question is no longer pending: answered or cancelled. The name predates answers settling it too.
  EventBaseSchema.extend({ type: z.literal("mainExtensionUiCancelled"), requestId: z.string() }),
  // The answer to an `askMainQuestion`: `value` is the answer JSON exactly as a client sends it to `answerMainExtensionUi`, or `{ "cancelled": true }`.
  EventBaseSchema.extend({ type: z.literal("mainQuestionAnswered"), commandId: z.string().min(1), requestId: z.string().min(1), value: z.unknown().optional() }),
  ...piOAuthEventSchemas,
  PickySessionProjectionTransactionEventSchema,
  PickySessionProjectionSnapshotEventSchema,
  PickySessionProjectionBootstrapCompleteEventSchema,
  EventBaseSchema.extend({ type: z.literal("sessionResourcesReloaded"), sessionId: z.string() }),
  EventBaseSchema.extend({
    type: z.literal("pluginsReloaded"),
    requestId: z.string().optional(),
    pickyReloaded: z.boolean(),
    pickleReloadedCount: z.number().int().nonnegative(),
    pickleAbortedCount: z.number().int().nonnegative(),
    pickleDeferredCount: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative().optional(),
  }),
  ...hubEventSchemas,
  ...usageLimitsEventSchemas,
  ...connectorsEventSchemas,
  ...taskVaultEventSchemas,
  ...memoryEventSchemas,
  ...memoryDreamingEventSchemas,
  ...meetingNotesEventSchemas,
  ...virtualMeetingEventSchemas,
  ...pickleTitlesEventSchemas,
  ...pickleInputRoutesEventSchemas,
  ...scheduledRunsEventSchemas,
  ...subagentsEventSchemas,
  ...mainTasksEventSchemas,
  ...alarmsEventSchemas,
  ...inboxRequestsEventSchemas,
  ...vaultRequestsEventSchemas,
  ...cronJobsEventSchemas,
  ...packageEventSchemas,
  EventBaseSchema.extend({ type: z.literal("extensionUiRequest"), request: PickyExtensionUiRequestSchema }),
  EventBaseSchema.extend({ type: z.literal("pointerOverlayRequested"), request: PickyPointerOverlayRequestSchema }),
  EventBaseSchema.extend({ type: z.literal("annotationOverlayRequested"), request: PickyAnnotationOverlayRequestSchema }),
  // To the holder of `pickleCreation` (the Host): create a Pickle in a child daemon of its own. The primary resolved the context,
  // the folder, and the notification defaults; the Host mints the session id. `empty` is a blank Pickle that waits for a first message.
  EventBaseSchema.extend({
    type: z.literal("pickleCreationRequested"),
    requestId: z.string().min(1),
    context: PickyContextPacketSchema,
    title: z.string().min(1).optional(),
    instructions: z.string().min(1).optional(),
    empty: z.boolean().optional(),
    cwd: z.string().min(1).optional(),
    /** The dock group the Pickle joins by name; the Host places it, creating the group when none has the name. */
    group: z.string().min(1).optional(),
    notifyMainOnCompletion: z.boolean(),
    notifyMacOSOnCompletion: z.boolean(),
  }),
  // To the holder of `pickleCompletion` (the Host): a Pickle finished, and its daemon asks where the completion goes. The daemon
  // snapshotted the notification channels when the work ended; the Host decides and de-duplicates by `completionId`.
  EventBaseSchema.extend({
    type: z.literal("pickleCompletionRequested"),
    requestId: z.string().min(1),
    sessionId: z.string().min(1),
    prompt: z.string(),
    cwd: z.string().optional(),
    completionId: z.string().min(1),
    title: z.string(),
    status: z.literal("completed"),
    summary: z.string().optional(),
    notifyMainOnCompletion: z.boolean(),
    notifyMacOSOnCompletion: z.boolean(),
  }),
  // To the holder of `pickleIdleRelease` (the Host): this child's Pickle has been quiet for `quietMs`, and the child asks to release itself.
  // `viewedOnly`: no turn ran in this child and it was not started to create the Pickle (woken only by viewing or a hint).
  EventBaseSchema.extend({
    type: z.literal("pickleIdleReleaseRequested"),
    requestId: z.string().min(1),
    sessionId: z.string().min(1),
    quietMs: z.number().int().nonnegative(),
    viewedOnly: z.boolean(),
    // The cron extension's delegate for this Pickle's Pi session (domain/cron-session-delegate.ts); absent without that extension.
    cronSessionDelegate: CronSessionDelegateInfoSchema.optional(),
  }),
  // From the Host to each desktop client: show the macOS banner for a completion whose macOS channel is on. Only the app knows whether
  // the Pickle's card is open (then no banner), so the Host sends the notice and the app decides.
  EventBaseSchema.extend({
    type: z.literal("pickleCompletionNotice"),
    completionId: z.string().min(1),
    sessionId: z.string().min(1),
    title: z.string(),
    status: z.literal("completed"),
    summary: z.string().optional(),
  }),
  EventBaseSchema.extend({
    type: z.literal("externalEntryRequested"),
    requestId: z.string().min(1),
    kind: z.enum(["submitMain", "createPickle"]),
    text: z.string().optional(),
    title: z.string().optional(),
    instructions: z.string().optional(),
    cwd: z.string().optional(),
  }),
  // CLI/external replies for Pickle bridge commands. Addressed to the requesting
  // socket only and never part of the app's session projection stream.
  EventBaseSchema.extend({ type: z.literal("cliIdentity"), commandId: z.string(), identity: PickyCliIdentitySchema }),
  EventBaseSchema.extend({ type: z.literal("pickleSessionsSnapshot"), commandId: z.string().min(1), sessions: z.array(PickyAgentSessionSchema) }),
  EventBaseSchema.extend({ type: z.literal("pickleSessionUpdated"), commandId: z.string().min(1), session: PickyAgentSessionSchema }),
  EventBaseSchema.extend({
    type: z.literal("externalEntryAck"),
    commandId: z.string().min(1),
    kind: z.enum(["submitMain", "createPickle"]),
    sessionId: z.string().min(1).optional(),
    contextId: z.string().min(1).optional(),
    errorMessage: z.string().min(1).optional(),
    /** The caller asked for the desktop context, but no app was connected to capture it: the entry went ahead without it. */
    contextOmitted: z.literal(true).optional(),
  }),
  EventBaseSchema.extend({
    type: z.literal("externalEntryAccepted"),
    commandId: z.string().min(1),
    kind: z.enum(["submitMain", "createPickle"]),
    contextId: z.string().min(1),
    sessionId: z.string().min(1).optional(),
  }),
  EventBaseSchema.extend({ type: z.literal("dockGroupsSnapshot"), groups: z.array(DockGroupSchema) }),
  ...settingsEventSchemas,
  ...coreSettingsEventSchemas,
  ...feedbackEventSchemas,
  ...debugEventSchemas,
  ...deviceControlEventSchemas,
  ...appControlEventSchemas,
  ...mainStatusEventSchemas,
  EventBaseSchema.extend({ type: z.literal("slashCommandsSnapshot"), sessionId: z.string(), requestId: z.string().optional(), commands: z.array(PickySlashCommandSchema) }),
  EventBaseSchema.extend({
    type: z.literal("autocompleteCapabilitiesSnapshot"),
    sessionId: z.string(),
    requestId: z.string(),
    generation: z.number().int().nonnegative(),
    triggerCharacters: z.array(z.string()),
  }),
  EventBaseSchema.extend({
    type: z.literal("autocompleteSuggestionsSnapshot"),
    sessionId: z.string(),
    requestId: z.string(),
    generation: z.number().int().nonnegative(),
    draftRevision: z.number().int().nonnegative(),
    draftFingerprint: z.string().min(1),
    cursorLine: z.number().int().nonnegative(),
    cursorCol: z.number().int().nonnegative(),
    prefix: z.string().optional(),
    items: z.array(PickyAutocompleteItemSchema),
  }),
  EventBaseSchema.extend({
    type: z.literal("autocompleteCompletionApplied"),
    sessionId: z.string(),
    requestId: z.string(),
    generation: z.number().int().nonnegative(),
    draftRevision: z.number().int().nonnegative(),
    draftFingerprint: z.string().min(1),
    lines: z.array(z.string()).min(1),
    cursorLine: z.number().int().nonnegative(),
    cursorCol: z.number().int().nonnegative(),
  }),
  EventBaseSchema.extend({ type: z.literal("rewindTargetsSnapshot"), sessionId: z.string(), requestId: z.string().optional(), targets: z.array(PickyRewindTargetSchema) }),
  EventBaseSchema.extend({
    type: z.literal("toolHistoryDetailResult"),
    sessionId: z.string(), requestId: z.string(), toolCallId: z.string(), expectedSessionFile: z.string(),
    part: z.enum(["arguments", "result"]),
    status: z.enum(["ready", "pending", "unavailable", "sourceChanged", "unsupported"]),
    structuredResult: z.string().max(16384).optional(),
    details: z.string().max(65536).optional(),
    text: z.string().max(32768).optional(), nextCursor: z.string().optional(), reason: z.string().optional(), attachmentsOmitted: z.boolean().optional(),
  }),
  EventBaseSchema.extend({
    type: z.literal("sessionRewound"),
    sessionId: z.string(),
    editorText: z.string().optional(),
    removedIds: z.array(z.string()),
    /** Messages the user sent that left the conversation (the picked message included when it went back to the input box). */
    removedMessageCount: z.number().int().nonnegative().optional(),
    /** True when `undoRewind` is accepted right now. */
    undoAvailable: z.boolean().optional(),
  }),
  EventBaseSchema.extend({ type: z.literal("sessionRewindUndone"), sessionId: z.string(), restoredIds: z.array(z.string()) }),
  // Live-only presence signal: true while the model streams reply text, false at
  // the end of that segment. Deliberately not a persisted session field, because
  // assistant deltas must not trigger a durable session write, and a dead turn's
  // writing state has no meaning after reconnect or restart.
  EventBaseSchema.extend({ type: z.literal("sessionReplyWritingUpdated"), sessionId: z.string(), writing: z.boolean() }),
  // Live-only presence signal, same contract as sessionReplyWritingUpdated: true
  // while the model streams a tool call's arguments, false once the tool starts,
  // the model streams text or thinking, or the turn ends. A separate event so an
  // app that predates it ignores it instead of misreading it as reply writing.
  EventBaseSchema.extend({ type: z.literal("sessionToolCallPreparingUpdated"), sessionId: z.string(), preparing: z.boolean() }),
  // Live-only presence signal, same contract as sessionReplyWritingUpdated: Pi is
  // waiting to re-send a failed model request (rate limit, 5xx, network). `retry`
  // carries the attempt and the provider's code and message so the user can see
  // why the turn is stuck; null once the model makes progress or the turn ends.
  // `retryAt`: when Pi sends the request again (ISO 8601), so the app can count down.
  // `waitingForNetwork`: the request waits for the Mac to get back online instead of
  // counting retries, so `attempt` and `maxAttempts` are 0.
  EventBaseSchema.extend({
    type: z.literal("sessionAutoRetryUpdated"),
    sessionId: z.string(),
    retry: z.object({
      attempt: z.number().int().nonnegative(),
      maxAttempts: z.number().int().nonnegative(),
      errorCode: z.string().optional(),
      errorMessage: z.string(),
      retryAt: z.string().optional(),
      waitingForNetwork: z.literal(true).optional(),
    }).nullable(),
  }),
  EventBaseSchema.extend({
    type: z.literal("terminalSessionSyncOutcome"),
    sessionId: z.string(),
    baselineFound: z.boolean(),
    importedMessageCount: z.number().int().nonnegative(),
    activeLastMessageId: z.string().optional(),
    baselinePiMessageId: z.string().optional(),
  }),
  // Host-only reply to `listLentSessionLeases`: the sessions whose write lease the primary has lent out.
  EventBaseSchema.extend({ type: z.literal("lentSessionLeases"), requestId: z.string(), sessionIds: z.array(z.string()) }),
  EventBaseSchema.extend({ type: z.literal("error"), code: z.string(), message: z.string(), commandId: z.string().optional() }),
  // Positive per-command acknowledgement, unicast after a command handler
  // resolves. Lets clients race ack/error deterministically instead of
  // treating "no error within a timeout" as success.
  EventBaseSchema.extend({ type: z.literal("ack"), commandId: z.string() }),
  /**
   * Sent only by a Host, before the replies to a command it delivers to every live daemon
   * (`reloadPlugins`, `reloadPiAuthentication`): how many daemons will answer it. A daemon never sends it.
   */
  EventBaseSchema.extend({ type: z.literal("commandFanout"), commandId: z.string().min(1), daemonCount: z.number().int().positive() }),
]);

export const EventEnvelopeSchema = EventEnvelopeVariantSchema.superRefine((event, context) => {
  if (event.type === "sessionProjectionTransaction") {
    for (const mutation of event.mutations) {
      if (mutation.type === "asyncTaskDetailSet" && mutation.detail?.tasks.some((task) => task.sessionId !== event.sessionId)) {
        context.addIssue({ code: z.ZodIssueCode.custom, message: "Async task session must match transaction" });
      }
    }
  }
  if (event.type === "sessionProjectionSnapshot") {
    if (event.omittedFields.some((field) => field === "agentCycle" || field === "asyncWorkSummary")) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "Safety metadata cannot be omitted" });
    }
    const projection = event.projection;
    if (projection.asyncTasks !== undefined && projection.completionTickets !== undefined) {
      const detail = AsyncTaskDetailSchema.safeParse({ tasks: projection.asyncTasks, tickets: projection.completionTickets });
      if (!detail.success || projection.asyncTasks.some((task) => task.sessionId !== event.sessionId)) {
        context.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid async task projection relationships" });
      }
    }
  }
  if (event.type === "sessionProjectionTransaction") {
    if (event.revision <= event.baseRevision) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "revision must be greater than baseRevision",
        path: ["revision"],
      });
    }

    event.mutations.forEach((mutation, index) => {
      if (mutation.type === "extensionUiRequestSet" && mutation.request?.sessionId !== undefined && mutation.request.sessionId !== event.sessionId) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "extension UI request sessionId must match transaction sessionId",
          path: ["mutations", index, "request", "sessionId"],
        });
      }
    });
  }

  if (event.type === "sessionProjectionSnapshot") {
    const sessionFields = new Set(Object.keys(PickyAgentSessionSchema.shape));
    const seenOmittedFields = new Set<string>();

    event.omittedFields.forEach((field, index) => {
      if (!sessionFields.has(field)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "omittedFields must contain persisted session fields",
          path: ["omittedFields", index],
        });
      }
      if (seenOmittedFields.has(field)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "omittedFields must not contain duplicates",
          path: ["omittedFields", index],
        });
      }
      seenOmittedFields.add(field);
    });

    if (event.complete && event.omittedFields.length > 0) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "complete snapshots must not omit fields",
        path: ["omittedFields"],
      });
    }
  }
});

export type EventEnvelope = z.infer<typeof EventEnvelopeSchema>;

export function parseCommand(input: unknown): CommandEnvelope {
  return CommandEnvelopeSchema.parse(input);
}

