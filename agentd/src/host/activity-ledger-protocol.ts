import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema } from "../protocol-base.js";
import { ActivityKindSchema, ActivityLedgerSchema } from "./activity-ledger-policy.js";

/**
 * What people do with Picky itself and the medals that earned, as the Host keeps them for the Statistics and Dashboard pages. Like
 * the Pickle folder messages (`pickle-folders-protocol.ts`) they belong to the Host and to no daemon, and a client opts in by naming
 * `hubActivity` in `registerAppCapabilities`.
 *
 * A client that registered is also what the Host counts: its messages, the marks and Tasks its daemons report, and the alarms that
 * ring are counted by the Host from what passes through it. A client reports only what the Host cannot see (`recordHubActivity`).
 * `getHubStatistics` keeps its messages; its answer to such a client is where the Pickle medals come from. `resetHubStatistics`
 * clears the classifications and leaves counts and medals alone.
 *
 * Fixtures: `contracts/hub-activity-protocol/*.json`, one per message.
 */

export const HUB_ACTIVITY_CAPABILITY = "hubActivity";

export const HubActivityCommandSchema = z.discriminatedUnion("type", [
  /** Something only the client sees. With an `activityId`, an id counted before adds nothing. */
  CommandBaseSchema.extend({
    type: z.literal("recordHubActivity"),
    activity: ActivityKindSchema.extract(["quickInput", "spokenReply", "reviewComment"]),
    count: z.number().int().min(1).max(10_000).optional(),
    activityId: z.string().min(1).max(256).optional(),
  }),
  /** Hands over a ledger a client kept itself. Accepted once and added to what the Host has counted. */
  CommandBaseSchema.extend({ type: z.literal("seedHubActivity"), ledger: ActivityLedgerSchema }),
]);
export type HubActivityCommand = z.infer<typeof HubActivityCommandSchema>;

/**
 * Sent to a client that registered `hubActivity`, before any session frame of its bootstrap, and again after every change. The
 * snapshot that answers a command carries that command's id, followed by the command's `ack`.
 */
export const HubActivitySnapshotEventSchema = EventBaseSchema.extend({
  type: z.literal("hubActivitySnapshot"),
  commandId: z.string().optional(),
  revision: z.number().int().nonnegative(),
  /** Whether a client's own ledger was handed over. */
  seeded: z.boolean(),
  /** Counts by kind and local day (`2026-11-05`). */
  activity: ActivityLedgerSchema.shape.days,
  /** `streak.2` (badge, and 1 to 3 for bronze to gold) to when it was earned, in epoch milliseconds. */
  earned: ActivityLedgerSchema.shape.medals,
});

export type HubActivityErrorCode = "hubActivityNotRegistered" | "hubActivityWriteFailed";

export const HUB_ACTIVITY_COMMAND_TYPES: ReadonlySet<string> = new Set(
  HubActivityCommandSchema.options.map((option) => option.shape.type.value as string),
);
