import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema } from "../protocol-base.js";

/**
 * The recent and pinned Pickle folder messages of the Host's session endpoint (docs/multi-platform-plan.md step 2e). Like the
 * dock layout messages (`dock-layout-protocol.ts`) they belong to the Host and to no daemon: the Host answers these commands
 * itself and never forwards them, `CommandEnvelopeSchema` does not list them, and a client opts in by naming `pickleFolders`
 * in `registerAppCapabilities` (the Host removes that name before it passes the registration on).
 *
 * Fixtures: `contracts/pickle-folders-protocol/*.json`, one per message.
 */

export const PICKLE_FOLDERS_CAPABILITY = "pickleFolders";

const FolderSchema = z.string().min(1);

export const PickleFoldersCommandSchema = z.discriminatedUnion("type", [
  /** Hands over the app's own lists. Accepted once; later offers change nothing and are answered with the current snapshot. */
  CommandBaseSchema.extend({ type: z.literal("seedPickleFolders"), pinned: z.array(z.string()), recent: z.array(z.string()) }),
  /** A Pickle was started in this folder. Sent by a client that creates the Pickle itself; the Pickles the Host creates are recorded by the Host. */
  CommandBaseSchema.extend({ type: z.literal("recordPickleFolder"), cwd: FolderSchema }),
  CommandBaseSchema.extend({ type: z.literal("removeRecentPickleFolder"), cwd: FolderSchema }),
  /** Takes a folder out of the frequent ones: the Host forgets how often Pickles were started there. */
  CommandBaseSchema.extend({ type: z.literal("forgetFrequentPickleFolder"), cwd: FolderSchema }),
  CommandBaseSchema.extend({ type: z.literal("pinPickleFolder"), cwd: FolderSchema }),
  CommandBaseSchema.extend({ type: z.literal("unpinPickleFolder"), cwd: FolderSchema }),
  /** The pinned folders in the order given; pinned folders it leaves out stay at the end. */
  CommandBaseSchema.extend({ type: z.literal("reorderPinnedPickleFolders"), cwds: z.array(z.string()) }),
]);
export type PickleFoldersCommand = z.infer<typeof PickleFoldersCommandSchema>;

/**
 * Sent to a client that registered `pickleFolders`, before any session frame of its bootstrap, and again after every change.
 * The snapshot that answers a command carries that command's id, followed by the command's `ack`.
 */
export const PickleFoldersSnapshotEventSchema = EventBaseSchema.extend({
  type: z.literal("pickleFoldersSnapshot"),
  commandId: z.string().optional(),
  revision: z.number().int().nonnegative(),
  /** False until the app handed its copy over. */
  seeded: z.boolean(),
  pinned: z.array(z.string()),
  recent: z.array(z.string()),
  /** Most often started in the last 30 days first; never a pinned folder. May also be recent: the picker shows each folder once. */
  frequent: z.array(z.string()),
});
export type PickleFoldersSnapshotEvent = z.infer<typeof PickleFoldersSnapshotEventSchema>;

export const PickleFoldersErrorCodeSchema = z.enum(["pickleFoldersNotRegistered", "pickleFoldersNotSeeded", "pickleFoldersWriteFailed"]);
export type PickleFoldersErrorCode = z.infer<typeof PickleFoldersErrorCodeSchema>;

export const PICKLE_FOLDERS_COMMAND_TYPES: ReadonlySet<string> = new Set(
  PickleFoldersCommandSchema.options.map((option) => option.shape.type.value as string),
);
