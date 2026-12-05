import { z } from "zod";
import { GithubAgentOperationSchema, GithubAgentResultSchema } from "../../domain/github-follow.js";
import { InboxAgentOperationSchema, InboxAgentResultSchema } from "../../domain/inbox.js";
import { CommandBaseSchema, EventBaseSchema } from "../../protocol-base.js";
import { PickyMessagePresentationSchema } from "../../protocol-message-presentation.js";

/**
 * What an agent's tools ask of the Host on the daemon's link to it, and what the Host asks back. The daemon asks the holder of
 * `inboxRequests` / `githubRequests` (the Host's link) and the Host, which keeps the mailbox (docs/inbox-plan.md 4.5, 4.6) and the
 * followed pull requests (docs/github-connector-plan.md 11.3), answers. No app takes part.
 *
 * Also here: a scheduled job's inbox tool call to the primary (`runTaskInboxTool`, docs/inbox-plan.md 4.5). The job runs in a Task
 * worker, a separate Pi process: its `inbox_post` or `inbox` sends the call on the Host's session endpoint, the primary checks that
 * the worker is the run in flight of a scheduled job, runs the real tool as that job (`cron` source, over `inboxRequested`), and
 * answers with the text the worker's model reads. `key` proves the caller is the worker process the primary started for `taskId`;
 * it is never logged.
 */
export const inboxRequestsCommandSchemas = [
  // The holder of `inboxRequests` answers `inboxRequested`: the result of the operation, or why it was refused (`errorCode` is the mailbox's code).
  CommandBaseSchema.extend({
    type: z.literal("completeInboxRequest"),
    requestId: z.string().min(1),
    result: InboxAgentResultSchema.optional(),
    errorCode: z.string().min(1).optional(),
    errorMessage: z.string().min(1).optional(),
  }),
  // The holder of `githubRequests` answers `githubRequested`: the result of the operation, or why it was refused (`errorCode` is the Host's code).
  CommandBaseSchema.extend({
    type: z.literal("completeGithubRequest"),
    requestId: z.string().min(1),
    result: GithubAgentResultSchema.optional(),
    errorCode: z.string().min(1).optional(),
    errorMessage: z.string().min(1).optional(),
  }),
  // The Host leaves a system line in a Pickle's conversation without starting a turn: the user merged its pull request from the chip's
  // popover (docs/github-connector-plan.md 5.6). The Pickle reads it on its next turn, so it learns the remote moved. Owner-routed, `record` class.
  // `text` is the English line the Pickle, the CLI, and older apps read; `presentation` lets the app show the same note in its own language.
  CommandBaseSchema.extend({
    type: z.literal("recordSystemNote"),
    sessionId: z.string().min(1),
    text: z.string().min(1).max(500),
    presentation: PickyMessagePresentationSchema.optional().catch(undefined),
  }),
  // A scheduled job's Task worker uses its inbox tool; the primary runs it (see above).
  CommandBaseSchema.extend({
    type: z.literal("runTaskInboxTool"),
    taskId: z.string().min(1).max(200),
    key: z.string().min(1).max(200),
    /** The worker's tool call id. */
    callId: z.string().min(1).max(200),
    /** `inbox_post` or `inbox`. */
    tool: z.string().min(1).max(64),
    /** The tool's arguments as the model gave them; the primary checks them against the tool's own parameters. */
    params: z.unknown().optional(),
  }),
] as const;

export const inboxRequestsEventSchemas = [
  // To the holder of `inboxRequests` (the Host): an agent of `sessionId` uses its mailbox tool. The daemon names the session it hosts.
  EventBaseSchema.extend({
    type: z.literal("inboxRequested"),
    requestId: z.string().min(1),
    sessionId: z.string().min(1),
    operation: InboxAgentOperationSchema,
  }),
  // To the holder of `githubRequests` (the Host): the Pickle of `sessionId` uses its pull request tool. The daemon names the session it hosts.
  EventBaseSchema.extend({
    type: z.literal("githubRequested"),
    requestId: z.string().min(1),
    sessionId: z.string().min(1),
    operation: GithubAgentOperationSchema,
  }),
  /** The primary's answer to `runTaskInboxTool`, to the connection that asked: the tool's text, or why it failed (for the model to read). */
  EventBaseSchema.extend({
    type: z.literal("taskInboxToolResult"),
    commandId: z.string().min(1),
    ok: z.boolean(),
    text: z.string().optional(),
    errorMessage: z.string().optional(),
  }),
] as const;
