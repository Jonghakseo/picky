import { z } from "zod";
import { InboxAgentOperationSchema, InboxAgentResultSchema } from "../../domain/inbox.js";
import { CommandBaseSchema, EventBaseSchema } from "../../protocol-base.js";

/**
 * Agents' mailbox tools on the daemon's link to the Host (docs/inbox-plan.md 4.5, 4.6). The daemon asks the holder of
 * `inboxRequests` (the Host's link) and the Host, which keeps the mailbox, answers. No app takes part.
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
] as const;

export const inboxRequestsEventSchemas = [
  // To the holder of `inboxRequests` (the Host): an agent of `sessionId` uses its mailbox tool. The daemon names the session it hosts.
  EventBaseSchema.extend({
    type: z.literal("inboxRequested"),
    requestId: z.string().min(1),
    sessionId: z.string().min(1),
    operation: InboxAgentOperationSchema,
  }),
] as const;
