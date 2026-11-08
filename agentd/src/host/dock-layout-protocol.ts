import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema } from "../protocol-base.js";
import { DockLayoutSchema } from "./dock-layout-policy.js";

/**
 * The dock layout messages of the Host's session endpoint (docs/multi-platform-plan.md 5.2 and 6.5, step 2e).
 *
 * They belong to the Host and to no daemon: the Host answers these commands itself and never forwards them, so a
 * daemon needs no handler for them and `CommandEnvelopeSchema` does not list them (`dock-layout-protocol.test.ts` pins
 * that). A client opts in by naming `dockLayout` in `registerAppCapabilities`; the Host removes that name before it
 * passes the registration on, because a daemon rejects a capability it does not know.
 *
 * Fixtures: `contracts/dock-layout-protocol/*.json`, one per message. The layout inside them has the format of
 * `contracts/dock-layout/`.
 *
 * The moves are id-anchored: they name the neighbour a session or group lands next to, never an index. An index
 * measured on an older snapshot lands in the wrong slot once the Host can change the layout under a client.
 */

export const DOCK_LAYOUT_CAPABILITY = "dockLayout";

const PlacementSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("before"), anchorId: z.string().min(1) }),
  z.object({ kind: z.literal("after"), anchorId: z.string().min(1) }),
  z.object({ kind: z.literal("end") }),
]);

/** At the top level an anchor is a sibling (an ungrouped session's id or a group's id); in a group it is a member's id. */
const SessionDestinationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("topLevel"), placement: PlacementSchema }),
  z.object({ kind: z.literal("group"), groupId: z.string().min(1), placement: PlacementSchema }),
]);

export const DockLayoutCommandSchema = z.discriminatedUnion("type", [
  /**
   * Hands over the app's own copy. Accepted once; later offers change nothing and are answered with the current snapshot.
   * The Host applies the optional inputs in this order: the expand migration, the legacy replay onto an empty layout,
   * the sessions of `appendOrder` the layout lacks (in that order), then every other session it knows that the layout
   * lacks. Only the app knows creation times, so it decides `appendOrder`; the Host reads no projection field.
   */
  CommandBaseSchema.extend({
    type: z.literal("seedDockLayout"),
    layout: DockLayoutSchema,
    expandAllGroups: z.boolean().optional(),
    /** The pre-grouping order, newest first as the Mac app's selection store keeps it. */
    legacyManualOrder: z.array(z.string().min(1)).optional(),
    appendOrder: z.array(z.string().min(1)).optional(),
  }),
  /** The caller names the group, so a retry is recognised and the creator knows its id without a reply field. */
  CommandBaseSchema.extend({
    type: z.literal("createDockGroup"),
    groupId: z.string().min(1),
    name: z.string().optional(),
    memberSessionIds: z.array(z.string().min(1)).optional(),
    /** The colour the creator showed; without it the Host picks a random accent (`pickNewGroupColor`). */
    colorRaw: z.number().int().optional(),
  }),
  CommandBaseSchema.extend({ type: z.literal("renameDockGroup"), groupId: z.string().min(1), name: z.string() }),
  CommandBaseSchema.extend({ type: z.literal("setDockGroupColor"), groupId: z.string().min(1), colorRaw: z.number().int() }),
  CommandBaseSchema.extend({ type: z.literal("setDockGroupCollapsedDefault"), groupId: z.string().min(1), isCollapsed: z.boolean() }),
  /**
   * The members return to the top level where the group was. They never leave the layout with it: a session that exists is
   * in the layout. Deleting a group together with its Pickles is the app archiving each member, then this.
   */
  CommandBaseSchema.extend({ type: z.literal("removeDockGroup"), groupId: z.string().min(1) }),
  CommandBaseSchema.extend({ type: z.literal("addDockGroupMembers"), groupId: z.string().min(1), sessionIds: z.array(z.string().min(1)).min(1) }),
  /** Takes sessions out of their groups to the bottom of the top level. */
  CommandBaseSchema.extend({ type: z.literal("removeDockGroupMembers"), sessionIds: z.array(z.string().min(1)).min(1) }),
  CommandBaseSchema.extend({ type: z.literal("moveDockSession"), sessionId: z.string().min(1), destination: SessionDestinationSchema }),
  CommandBaseSchema.extend({ type: z.literal("moveDockGroup"), groupId: z.string().min(1), placement: PlacementSchema }),
]);
export type DockLayoutCommand = z.infer<typeof DockLayoutCommandSchema>;

/**
 * Sent to a client that registered `dockLayout`, before any session frame of its bootstrap, and again after every
 * change. The snapshot that answers a command carries that command's id, followed by the command's `ack`.
 */
export const DockLayoutSnapshotEventSchema = EventBaseSchema.extend({
  type: z.literal("dockLayoutSnapshot"),
  commandId: z.string().optional(),
  /** Grows by one on every change. */
  revision: z.number().int().nonnegative(),
  /** False until the app handed its copy over. An empty layout with `seeded: true` is a dock emptied on purpose. */
  seeded: z.boolean(),
  layout: DockLayoutSchema,
});
export type DockLayoutSnapshotEvent = z.infer<typeof DockLayoutSnapshotEventSchema>;

/** The `code` of the `error` event that answers a command of this protocol, besides `invalidCommand` for one that does not parse. */
export const DockLayoutErrorCodeSchema = z.enum([
  "dockLayoutNotRegistered",
  "dockLayoutNotSeeded",
  "dockGroupNotFound",
  "dockGroupExists",
  "dockSessionUnknown",
  "dockSessionNotInGroup",
  "dockLayoutWriteFailed",
]);
export type DockLayoutErrorCode = z.infer<typeof DockLayoutErrorCodeSchema>;

export const DOCK_LAYOUT_COMMAND_TYPES: ReadonlySet<string> = new Set(
  DockLayoutCommandSchema.options.map((option) => option.shape.type.value as string),
);
