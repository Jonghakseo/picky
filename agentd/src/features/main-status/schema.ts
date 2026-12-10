import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema, isoTimestamp } from "../../protocol-base.js";
import { MainDelegationDecisionSchema, MainTaskSchema } from "../main-tasks/schema.js";

/**
 * `picky status`: what the main agent is doing right now, asked by a client that keeps no view of it. The desktop app and the
 * phone learn the same from the events they are sent as it changes; the CLI connects for one command and asks once.
 */
const MainPendingQuestionSchema = z.object({
  requestId: z.string().min(1),
  method: z.string().min(1),
  title: z.string().optional(),
  prompt: z.string().optional(),
  askedAt: isoTimestamp,
});

export const mainStatusCommandSchemas = [
  CommandBaseSchema.extend({ type: z.literal("getMainAgentStatus") }),
] as const;

export const mainStatusEventSchemas = [
  EventBaseSchema.extend({
    type: z.literal("mainAgentStatus"),
    commandId: z.string().min(1),
    /** The name the user gave the main agent. */
    name: z.string(),
    /** A turn is in flight: the main agent is thinking or running a tool. */
    working: z.boolean(),
    /** The question the main agent waits on the user for, if any. */
    pendingQuestion: MainPendingQuestionSchema.optional(),
    /** The main agent's Tasks and its open questions about handing work to a Pickle. Empty on a daemon that runs no Tasks. */
    tasks: z.array(MainTaskSchema),
    decisions: z.array(MainDelegationDecisionSchema),
    /** Tasks the primary runs outside the main conversation (scheduled jobs' and meetings' runs), for the Host's work count. */
    otherTaskRuns: z.number().int().nonnegative().optional(),
  }),
] as const;
