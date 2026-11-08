import { z } from "zod";
import { GithubAgentOperationSchema, GithubAgentResultSchema } from "../../domain/github-follow.js";
import { InboxAgentOperationSchema, InboxAgentResultSchema } from "../../domain/inbox.js";
import { CommandBaseSchema, EventBaseSchema } from "../../protocol-base.js";
import { PickyMessagePresentationSchema } from "../../protocol-message-presentation.js";

/**
 * What an agent's tools ask of the Host on the daemon's link to it, and what the Host asks back. The daemon asks the holder of
 * `reminderRequests` / `githubRequests` (the Host's link) and the Host, which keeps the mailbox (docs/inbox-plan.md 4.5, 4.6) and the
 * followed pull requests (docs/github-connector-plan.md 11.3), answers. No app takes part.
 */
export const inboxRequestsCommandSchemas = [
  // The holder of `reminderRequests` answers `reminderRequested`: the result of the operation, or why it was refused (`errorCode` is the mailbox's code).
  CommandBaseSchema.extend({
    type: z.literal("completeReminderRequest"),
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
] as const;

export const inboxRequestsEventSchemas = [
  // To the holder of `reminderRequests` (the Host): an agent of `sessionId` uses its mailbox tool. The daemon names the session it hosts.
  EventBaseSchema.extend({
    type: z.literal("reminderRequested"),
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
] as const;
